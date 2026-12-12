import type { Plugin } from '@opencode/plugin';
import type { FeedbackItem } from './feedback-inbox';
import { parseReference, type ForgeCatalog } from './forges';
import { CONCURRENCY, mapLimit } from './limit';
import { linkedOwner, type DirectorySession } from './linked-session';
import { targetStateKey, type TargetState } from './observed-target-state';
import { closedTargetUrls } from './session-cleanup';
import { scanAll } from './status-server-helpers';
import { targetsPrefix, type Target, type TitleMarks } from './target';

export const SWEEP_STORE_PREFIX = 'title-sweep/';
export const REFRESH_COOLDOWN_MS = 15 * 60_000;
export const PERIODIC_SWEEP_INTERVAL = 15 * 60_000;
export const STARTUP_REFRESH_MAX_TARGETS = 100;

export type StoredSessionRecord = {
  targets?: Target[];
  retired?: Target[];
  prefix?: string;
};

export type StartupSweepState = {
  marks?: TitleMarks;
  checked?: Record<string, number>;
};

export type SweepSession = {
  id: string;
  title?: string;
  parentID?: string;
  fork?: { sessionID?: string };
  metadata?: Record<string, unknown>;
  time?: { archived?: number; updated?: number; idle?: number };
  location: { directory: string };
};

export type SweepStorage = Plugin.Context['storage'];

export interface StartupSweepDependencies {
  directory: string;
  marks: TitleMarks;
  storage: SweepStorage;
  listSessions?: (input: {
    directory?: string;
    parentID?: string | null;
    archived?: boolean;
    limit?: number;
    cursor?: string;
  }) => Promise<{ data: SweepSession[]; cursor?: { next?: string } }>;
  getSession: (sessionID: string) => Promise<SweepSession | undefined>;
  forges?: ForgeCatalog;
  inboxItems?: () => Promise<readonly RetirementInboxItem[]>;
  watchLifecycle?: boolean;
  skipRetire?: (sessionID: string, url: string) => boolean;
  updateTitle: (sessionID: string) => Promise<void>;
  retireTargets: (sessionID: string, closedUrls: ReadonlySet<string>) => Promise<number>;
  onRetired?: (summary: { targets: number; sessions: number }) => Promise<void> | void;
  onPreviousMarks?: (marks: TitleMarks) => void;
  observe?: (states: TargetState[]) => void;
  isClosing: () => boolean;
  signal?: AbortSignal;
  now?: () => number;
  cooldownMs?: number;
  maxTargets?: number;
}

type Candidate = {
  sessionID: string;
  session: SweepSession;
  targets: Target[];
  retired: Target[];
  prefix: string | undefined;
};

export function isOwnedLiveRoot(
  session: SweepSession | undefined,
  directory: string,
): session is SweepSession {
  return (
    session !== undefined &&
    !session.parentID &&
    session.location.directory === directory &&
    session.time?.archived === undefined &&
    !linkedOwner(session as DirectorySession)
  );
}

function isRecentlyChecked(
  checkedAt: number | undefined,
  now: number,
  cooldownMs: number,
): boolean {
  return checkedAt !== undefined && now - checkedAt < cooldownMs;
}

function needsMarksUpdate(
  targets: readonly Target[],
  retired: readonly Target[],
  prefix: string | undefined,
  marks: TitleMarks,
): boolean {
  if (targets.length === 0 && retired.length === 0 && !prefix) return false;

  return targetsPrefix(targets, retired, marks) !== prefix;
}

function sameMarks(left: TitleMarks | undefined, right: TitleMarks | undefined): boolean {
  return left?.active === right?.active && left?.retired === right?.retired;
}

function sameChecked(
  left: Record<string, number> | undefined,
  right: Record<string, number> | undefined,
): boolean {
  const leftKeys = left ? Object.keys(left) : [];
  const rightKeys = right ? Object.keys(right) : [];

  if (leftKeys.length !== rightKeys.length) return false;

  return leftKeys.every((key) => left?.[key] === right?.[key]);
}

export function canonicalTargetKey(url: string): string {
  const parsed = parseReference(url);

  if (!parsed) return url;

  return targetStateKey(parsed.issue, parsed.ref);
}

type RetirementInboxItem = Pick<
  FeedbackItem,
  'sessionID' | 'url' | 'kind' | 'read' | 'delivery' | 'notifiedAt' | 'passiveContext'
>;

export function retirementInboxKeys(items: readonly RetirementInboxItem[]): Set<string> {
  return new Set(
    items.flatMap((item) => {
      if (item.read) return [];

      // Resume and summary have already queued the merge in the session. A
      // passive receipt only makes it available to later turns.
      if (
        item.kind === 'merged' &&
        (item.delivery === 'resume' || item.delivery === 'summary') &&
        item.notifiedAt !== undefined &&
        !item.passiveContext
      )
        return [];

      return [`${item.sessionID}\0${canonicalTargetKey(item.url)}`];
    }),
  );
}

export async function filterRetirableTargets(
  storage: SweepStorage,
  sessionID: string,
  targets: readonly Target[],
  inboxKeys: ReadonlySet<string>,
  options?: { watchLifecycle?: boolean },
): Promise<Set<string>> {
  const encoded = encodeURIComponent(sessionID);
  const lifecyclePrefix = `status/lifecycle/${encoded}/`;
  const [issues, lifecycle] = await Promise.all([
    scanAll(storage, `status/issues/${encoded}/`),
    scanAll(storage, lifecyclePrefix),
  ]);
  const watchLifecycle = options?.watchLifecycle ?? true;

  return new Set(
    targets
      .filter(
        ({ url }) =>
          !inboxKeys.has(`${sessionID}\0${canonicalTargetKey(url)}`) &&
          !hasPendingLifecycle(url, lifecyclePrefix, issues, lifecycle, watchLifecycle),
      )
      .map(({ url }) => url),
  );
}

function hasPendingLifecycle(
  url: string,
  lifecyclePrefix: string,
  issueRecords: { key: string; value: unknown }[],
  lifecycleRecords: { key: string; value: unknown }[],
  watchLifecycle: boolean,
): boolean {
  for (const { value } of issueRecords) {
    const record = value as { pending?: unknown; merge?: unknown } | undefined;

    if (record?.pending || record?.merge) return true;
  }

  const targetKey = canonicalTargetKey(url);

  for (const { key, value } of lifecycleRecords) {
    const record = value as { url?: string; state?: string; pending?: unknown[] } | undefined;

    if (!record) continue;
    let recordUrl = record.url;

    if (!recordUrl) {
      try {
        recordUrl = decodeURIComponent(key.slice(lifecyclePrefix.length));
      } catch {
        continue;
      }
    }

    if (canonicalTargetKey(recordUrl) !== targetKey) continue;
    if (Array.isArray(record.pending) && record.pending.length > 0) return true;
    if (watchLifecycle && record.state !== 'merged' && record.state !== 'closed') return true;
  }

  return false;
}

async function loadCandidates(
  deps: StartupSweepDependencies,
  options: {
    marksMatch: boolean;
    canRefreshForge: boolean;
    checked: Record<string, number>;
    now: number;
    cooldownMs: number;
  },
): Promise<{ candidates: Candidate[]; liveIDs?: Set<string>; hadError: boolean } | undefined> {
  const { marksMatch, canRefreshForge, checked, now, cooldownMs } = options;

  if (deps.listSessions) {
    const liveSessions: SweepSession[] = [];
    const liveIDs = new Set<string>();

    try {
      let page = await deps.listSessions({
        directory: deps.directory,
        parentID: null,
        archived: false,
        limit: 200,
      });

      for (;;) {
        for (const session of page.data) {
          if (liveIDs.has(session.id)) continue;
          liveIDs.add(session.id);
          if (isOwnedLiveRoot(session, deps.directory)) liveSessions.push(session);
        }

        if (deps.isClosing()) return undefined;

        const next = page.cursor?.next;

        if (!next) break;
        page = await deps.listSessions({ cursor: next, limit: 200 });
      }
    } catch {
      return undefined;
    }

    let hadError = false;
    const loaded = await mapLimit(liveSessions, CONCURRENCY, async (session) => {
      if (deps.isClosing()) return undefined;
      if (marksMatch && isRecentlyChecked(checked[session.id], now, cooldownMs)) return undefined;

      let stored: StoredSessionRecord | undefined;

      try {
        stored = (await deps.storage.get(`sessions/${session.id}`)) as
          StoredSessionRecord | undefined;
      } catch {
        hadError = true;
        return undefined;
      }

      if (!stored) return undefined;

      return {
        sessionID: session.id,
        session,
        targets: Array.isArray(stored.targets) ? stored.targets : [],
        retired: Array.isArray(stored.retired) ? stored.retired : [],
        prefix: stored.prefix,
      } satisfies Candidate;
    });

    return {
      candidates: loaded.filter((entry): entry is Candidate => entry !== undefined),
      liveIDs,
      hadError,
    };
  }

  let records: { key: string; value: unknown }[];

  try {
    records = await scanAll(deps.storage, 'sessions/');
  } catch {
    return undefined;
  }

  if (deps.isClosing()) return undefined;

  let hadError = false;
  const loaded = await mapLimit(records, CONCURRENCY, async ({ key, value }) => {
    if (deps.isClosing()) return undefined;

    const sessionID = key.slice('sessions/'.length);
    const stored = value as StoredSessionRecord | undefined;
    const targets = Array.isArray(stored?.targets) ? stored.targets : [];
    const retired = Array.isArray(stored?.retired) ? stored.retired : [];
    const needsMarks =
      !marksMatch && needsMarksUpdate(targets, retired, stored?.prefix, deps.marks);
    const needsForge =
      canRefreshForge &&
      targets.length > 0 &&
      !isRecentlyChecked(checked[sessionID], now, cooldownMs);

    if (!needsMarks && !needsForge) return undefined;

    let session: SweepSession | undefined;

    try {
      session = await deps.getSession(sessionID);
    } catch {
      hadError = true;
      return undefined;
    }

    if (!isOwnedLiveRoot(session, deps.directory)) return undefined;

    return {
      sessionID,
      session,
      targets,
      retired,
      prefix: stored?.prefix,
    } satisfies Candidate;
  });

  return {
    candidates: loaded.filter((entry): entry is Candidate => entry !== undefined),
    hadError,
  };
}

export async function runStartupSweep(deps: StartupSweepDependencies): Promise<void> {
  const sweepKey = `${SWEEP_STORE_PREFIX}${encodeURIComponent(deps.directory)}`;
  const now = (deps.now ?? Date.now)();
  const cooldownMs = deps.cooldownMs ?? REFRESH_COOLDOWN_MS;
  const maxTargets = deps.maxTargets ?? STARTUP_REFRESH_MAX_TARGETS;

  let previous: StartupSweepState | undefined;

  try {
    previous = (await deps.storage.get(sweepKey)) as StartupSweepState | undefined;
  } catch {
    return;
  }

  if (deps.isClosing()) return;

  if (previous?.marks) deps.onPreviousMarks?.(previous.marks);

  const marksMatch = sameMarks(previous?.marks, deps.marks);
  const canRefreshForge = Boolean(deps.forges);

  if (marksMatch && !canRefreshForge) return;

  const previousChecked: Record<string, number> = previous?.checked ? { ...previous.checked } : {};
  const loaded = await loadCandidates(deps, {
    marksMatch,
    canRefreshForge,
    checked: previousChecked,
    now,
    cooldownMs,
  });

  if (!loaded || deps.isClosing()) return;

  const { candidates, liveIDs } = loaded;
  let renameFailed = loaded.hadError;

  // Phase 1: reconcile stored prefixes when marks changed or on first sweep.
  if (!marksMatch) {
    const toRename = candidates.filter(
      (candidate) =>
        Boolean(candidate.session.title) &&
        needsMarksUpdate(candidate.targets, candidate.retired, candidate.prefix, deps.marks),
    );

    await mapLimit(toRename, CONCURRENCY, async (candidate) => {
      if (deps.isClosing()) return;

      try {
        await deps.updateTitle(candidate.sessionID);
      } catch {
        renameFailed = true;
      }
    });
  }

  if (deps.isClosing()) return;

  // Phase 2: batch-check active targets against the forge and retire closed ones.
  const nextChecked: Record<string, number> = {};

  for (const [sessionID, checkedAt] of Object.entries(previousChecked)) {
    if (!isRecentlyChecked(checkedAt, now, cooldownMs)) continue;
    if (liveIDs && !liveIDs.has(sessionID)) continue;
    nextChecked[sessionID] = checkedAt;
  }

  let retiredTargets = 0;
  let retiredSessions = 0;

  if (deps.forges) {
    const refreshable = candidates
      .filter(
        (candidate) =>
          candidate.targets.length > 0 &&
          !isRecentlyChecked(previousChecked[candidate.sessionID], now, cooldownMs),
      )
      .sort(
        (left, right) =>
          (right.session.time?.updated ?? right.session.time?.idle ?? 0) -
          (left.session.time?.updated ?? left.session.time?.idle ?? 0),
      );

    const selected: Candidate[] = [];
    const selectedUrls = new Set<string>();
    const batchTargets: Target[] = [];

    for (const candidate of refreshable) {
      const added = candidate.targets.filter((target) => !selectedUrls.has(target.url));

      if (selected.length > 0 && selectedUrls.size + added.length > maxTargets) continue;
      selected.push(candidate);
      for (const target of added) {
        selectedUrls.add(target.url);
        batchTargets.push(target);
      }

      if (selectedUrls.size >= maxTargets) break;
    }

    if (selected.length > 0 && !deps.isClosing()) {
      let observations: TargetState[] = [];
      const { closed, unchecked } = await closedTargetUrls(
        batchTargets,
        deps.forges,
        deps.directory,
        {
          signal: deps.signal,
          now: deps.now,
          observe: (states) => {
            observations = states;
          },
        },
      );

      if (deps.isClosing()) return;

      const closedSet = new Set(closed);
      const uncheckedSet = new Set(unchecked);

      let inboxReady = true;
      let inboxKeys = new Set<string>();

      if (closedSet.size > 0 && deps.inboxItems) {
        try {
          inboxKeys = retirementInboxKeys(await deps.inboxItems());
        } catch {
          inboxReady = false;
        }
      }

      if (deps.isClosing()) return;

      await mapLimit(selected, CONCURRENCY, async (candidate) => {
        if (deps.isClosing()) return;

        const hasUnchecked = candidate.targets.some((target) => uncheckedSet.has(target.url));
        const candidateClosed = candidate.targets.filter(
          (target) =>
            closedSet.has(target.url) && !deps.skipRetire?.(candidate.sessionID, target.url),
        );
        let retirable = new Set<string>();
        let deferred = false;

        if (candidateClosed.length > 0) {
          if (!inboxReady) {
            deferred = true;
          } else {
            try {
              retirable = await filterRetirableTargets(
                deps.storage,
                candidate.sessionID,
                candidateClosed,
                inboxKeys,
                { watchLifecycle: deps.watchLifecycle },
              );
              deferred = retirable.size < candidateClosed.length;
            } catch {
              deferred = true;
            }
          }
        }

        if (retirable.size > 0 && !deps.isClosing()) {
          try {
            const count = await deps.retireTargets(candidate.sessionID, retirable);

            if (count > 0) {
              retiredTargets += count;
              retiredSessions++;
            }
          } catch {
            deferred = true;
          }
        }

        if (!hasUnchecked && !deferred && !deps.isClosing()) {
          nextChecked[candidate.sessionID] = now;
        }
      });

      if (!deps.isClosing()) deps.observe?.(observations);
    }
  }

  if (deps.isClosing()) return;

  const nextMarks = marksMatch || !renameFailed ? deps.marks : previous?.marks;
  const hasChecked = Object.keys(nextChecked).length > 0;
  const nextState: StartupSweepState = {
    ...(nextMarks ? { marks: nextMarks } : {}),
    ...(hasChecked ? { checked: nextChecked } : {}),
  };
  const changed =
    !sameMarks(previous?.marks, nextState.marks) ||
    !sameChecked(previous?.checked, nextState.checked);

  if (changed) {
    try {
      await deps.storage.set(sweepKey, nextState);
    } catch {
      // Sweep state is an optimization; next startup will try again.
    }
  }

  if (retiredSessions > 0 && !deps.isClosing()) {
    try {
      await deps.onRetired?.({ targets: retiredTargets, sessions: retiredSessions });
    } catch {
      // Ignore notice failures during startup.
    }
  }
}
