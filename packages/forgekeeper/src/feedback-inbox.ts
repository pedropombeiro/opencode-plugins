import type { MergeBlockerReason, ReadyToMergeMode } from './forge';
import { parseReference, requestNoun } from './forges';
import type { AutomationStatus } from './review-automation';

export interface FeedbackProgress {
  resolvedThreads: number;
  totalThreads: number;
  standaloneComments?: number;
}

export const ISSUE_EDIT_APPROVAL =
  'Tell the user what you would change in the issue, and wait for their approval before editing it.';

export interface FeedbackItem {
  id: string;
  sessionID: string;
  url: string;
  title: string;
  links: string[];
  // The announced comments, for summarizing them. Copilot reviews have none.
  commentIDs?: string[];
  // When the newest of those comments was last written, in milliseconds.
  postedAt?: number;
  // Lifecycle events: the PR/MR started to conflict, its pipeline got a
  // failed job, a reviewer requested changes, it merged, or its issue is
  // outdated. `review-request`: someone asked for the
  // viewer's review, and `commentIDs` are author replies for context. Absent
  // for review feedback.
  kind?:
    | 'conflict'
    | 'merged'
    | 'ci-failed'
    | 'changes-requested'
    | 'merge-blocked'
    | 'ready-to-merge'
    | 'issue-outdated'
    | 'review-request'
    | 'approval';
  mergeBlocker?: MergeBlockerReason;
  readyMode?: ReadyToMergeMode;
  reviewers?: string[];
  requesterID?: string;
  changeReviewID?: string;
  approverKind?: 'automated' | 'bot' | 'human';
  approverID?: string;
  approvalToken?: string;
  approvalCycle?: number;
  // The pipeline a `ci-failed` update is about, so it clears once another
  // pipeline replaces it or it no longer fails.
  pipeline?: string;
  // What Forgekeeper knows or did about a lifecycle event, from forge data,
  // one sentence each, such as dependent PRs/MRs and their new targets.
  details?: string[];
  // How the update reaches its session, as the mode was when it was recorded.
  // Absent in inbox mode, so the update never starts a turn later.
  delivery?: 'passive' | 'summary' | 'resume';
  // When Forgekeeper recorded the update.
  at: number;
  notifiedAt?: number;
  // Selected for passive context after delivery and automation checks completed.
  passiveContext?: true;
  read?: true;
  automation?: AutomationStatus;
  automationAllowed?: boolean;
  // True when every comment in a review-feedback batch came from a human APPROVED review.
  humanApprovalOnly?: boolean;
  // Exact GitHub Copilot review ID for automated Copilot review items.
  copilotReviewID?: string;
  // Issue identity and announced problem IDs for `issue-outdated` items.
  issueKey?: string;
  issueProblemIDs?: string[];
  // Server-computed partial thread resolution progress for review feedback.
  progress?: FeedbackProgress;
  // Server-computed handoff state when every remaining unresolved comment awaits reviewer reply.
  waitingForReviewer?: true;
  // Server-computed eligibility for Act / Retry in clients.
  canAct?: boolean;
}

export interface InboxState {
  items: FeedbackItem[];
  paused: boolean;
  // Durable delivery receipts for approval event IDs, surviving acknowledgment
  // so a failed watcher write after inbox insertion never replays or duplicates.
  delivered?: string[];
}

// An absolute local time with its zone, which stays meaningful in a session's
// history, unlike a relative one such as "5 minutes ago".
export const formatTime = (at: number) =>
  new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(at);

// Whether the update is about a change to the PR/MR itself, which follows
// the lifecycle delivery mode.
const LIFECYCLE_KINDS = new Set<FeedbackItem['kind']>([
  'conflict',
  'merged',
  'ci-failed',
  'changes-requested',
  'merge-blocked',
  'ready-to-merge',
  'issue-outdated',
]);

export const isLifecycle = (item: Pick<FeedbackItem, 'kind'>) =>
  item.kind !== undefined && LIFECYCLE_KINDS.has(item.kind);

export const isReviewRequest = (item: Pick<FeedbackItem, 'kind'>) => item.kind === 'review-request';

export const isApproval = (item: Pick<FeedbackItem, 'kind'>) => item.kind === 'approval';

export const isMergeBlocked = (item: Pick<FeedbackItem, 'kind'>) => item.kind === 'merge-blocked';

export const isApprovalFollowUp = (item: Pick<FeedbackItem, 'kind'>) =>
  isApproval(item) || isMergeBlocked(item);

export function canActOnFeedback(
  item: Pick<
    FeedbackItem,
    'kind' | 'mergeBlocker' | 'approverKind' | 'automationAllowed' | 'humanApprovalOnly' | 'canAct'
  >,
): boolean {
  if (item.canAct !== undefined) return item.canAct;
  if (item.humanApprovalOnly) return false;
  if (isApproval(item)) return item.approverKind !== 'human' && !!item.automationAllowed;
  if (isMergeBlocked(item)) return (item.mergeBlocker ?? 'threads') === 'threads';
  if (item.kind && item.kind !== 'ci-failed') return false;

  return true;
}

export function listAllowsAct(
  items: readonly Pick<
    FeedbackItem,
    'kind' | 'mergeBlocker' | 'approverKind' | 'automationAllowed' | 'humanApprovalOnly' | 'canAct'
  >[],
): boolean {
  return items.length > 0 && items.every((item) => canActOnFeedback(item));
}

export const canReviewBlockingThreads = (item: Parameters<typeof canActOnFeedback>[0]) =>
  isMergeBlocked(item) && (item.mergeBlocker ?? 'threads') === 'threads' && canActOnFeedback(item);

// When an update's feedback happened: its newest comment, or for updates
// without comments, such as Copilot reviews, when Forgekeeper recorded it. A
// review request shows when it was made.
export const feedbackTime = (item: Pick<FeedbackItem, 'postedAt' | 'at' | 'kind'>) => {
  if (isReviewRequest(item)) return `Requested: ${formatTime(item.postedAt ?? item.at)}`;

  return item.postedAt === undefined
    ? `Detected: ${formatTime(item.at)}`
    : `Latest comment: ${formatTime(item.postedAt)}`;
};

export function formatFeedbackProgress(progress: FeedbackProgress): string {
  const threadWord = progress.totalThreads === 1 ? 'thread' : 'threads';
  const base = `${progress.resolvedThreads} of ${progress.totalThreads} ${threadWord} resolved`;

  if (!progress.standaloneComments) return base;

  const commentWord = progress.standaloneComments === 1 ? 'comment' : 'comments';

  return `${base} · ${progress.standaloneComments} ${commentWord}`;
}

export function sortFeedbackItems(items: readonly FeedbackItem[]): FeedbackItem[] {
  return [...items].sort(
    (a, b) => Number(Boolean(a.waitingForReviewer)) - Number(Boolean(b.waitingForReviewer)),
  );
}

export const sessionItems = (state: InboxState, sessionID: string | undefined): FeedbackItem[] =>
  sessionID ? state.items.filter((item) => item.sessionID === sessionID) : [];

// What a session's footer says about the inbox, or undefined to show nothing.
// It counts only the session's own updates, so a new session, which has no ID
// until its first message, shows nothing.
export function feedbackFooter(
  state: InboxState,
  sessionID: string | undefined,
): string | undefined {
  const count = sessionItems(state, sessionID).filter(
    (item) => !item.read && !item.waitingForReviewer,
  ).length;

  if (count === 0) return undefined;

  return `📥 ${count}${state.paused ? ' (paused)' : ''}`;
}

export function feedbackLinks(item: Pick<FeedbackItem, 'url' | 'links'>): string[] {
  return [...new Set([item.url, ...item.links])].filter((url) => {
    try {
      const target = new URL(url);

      return (
        target.protocol === 'https:' &&
        target.origin === new URL(item.url).origin &&
        !target.username &&
        !target.password
      );
    } catch {
      return false;
    }
  });
}

// The links `/forge-feedback` offers for an update: its comments first, so
// Enter opens the first comment, and then the PR/MR itself. Comment links
// differ only after `#`, so their titles show that part.
export function linkOptions(item: Pick<FeedbackItem, 'url' | 'links' | 'kind'>) {
  // Every option, the PR/MR's own link included, passes the same filter.
  const links = feedbackLinks(item);
  const comments = links.filter((url) => url !== item.url);
  // A failed-job update links its jobs, named by the end of their path.
  const jobs = item.kind === 'ci-failed';

  return [
    ...comments.map((url, index) => ({
      title:
        item.kind === 'issue-outdated'
          ? 'Issue'
          : `${jobs ? 'Failed job' : 'Comment'} ${comments.length > 1 ? `${index + 1} of ${comments.length} ` : ''}(${
              jobs
                ? new URL(url).pathname.split('/').filter(Boolean).slice(-2).join('/')
                : new URL(url).hash || 'no anchor'
            })`,
      description: url,
      value: url,
    })),
    ...(links.includes(item.url)
      ? [
          {
            title: `${requestNoun(parseReference(item.url)?.ref.forge)} overview`,
            description: item.url,
            value: item.url,
          },
        ]
      : []),
  ];
}

export function createFeedbackInbox(options: {
  read: () => Promise<InboxState | undefined>;
  initiallyPaused?: boolean;
  write: (state: InboxState) => Promise<void>;
  changed: (state: InboxState) => void;
  notify?: (item: FeedbackItem) => Promise<void | 'passive'>;
  // Whether automatic delivery is on for the item's kind of update now. One
  // that isn't waits, undelivered, until it's on again.
  enabled?: (item: FeedbackItem) => boolean;
  select?: (item: FeedbackItem) => Promise<boolean>;
  now?: () => number;
}) {
  let queue = Promise.resolve();
  const run = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task);

    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  const read = async (): Promise<InboxState> =>
    (await options.read()) ?? { items: [], paused: options.initiallyPaused ?? false };
  const change = (update: (state: InboxState) => InboxState, adding = false) =>
    run(async () => {
      const previous = await read();

      if (adding && previous.paused) throw new Error('Feedback monitoring is paused');
      const state = update(previous);

      await options.write(state);
      options.changed(state);
      return state;
    });
  // Deliveries run outside the queue, because they can take a while, such as
  // reading comments for a summary, and listing, pausing, or acknowledging
  // updates mustn't wait for them. Each update is delivered once at a time:
  // a retry that finds it in flight waits for that delivery instead.
  const delivering = new Map<string, Promise<void>>();
  const deliver = (id: string): Promise<void> => {
    const running = delivering.get(id);

    if (running) return running;

    const task = (async () => {
      // The update as it is now: still pending, undelivered, and not paused.
      const state = await run(read);
      const item = state.items.find((entry) => entry.id === id);

      if (state.paused || !item) return;
      if (await options.select?.(item)) return;
      if (!options.notify) return;
      if (item.notifiedAt !== undefined || !item.delivery) return;
      if (options.enabled && !options.enabled(item)) return;

      const outcome = await options.notify(item);

      await change((current) => ({
        ...current,
        items: current.items.map((entry) =>
          entry.id === id
            ? {
                ...entry,
                notifiedAt: (options.now ?? Date.now)(),
                ...(outcome === 'passive' ? { passiveContext: true as const } : {}),
              }
            : entry,
        ),
      }));
    })().finally(() => delivering.delete(id));

    delivering.set(id, task);
    return task;
  };

  // Each update is delivered on its own, so one that keeps failing doesn't
  // hold back the others. Rejects with the first failure, after trying all.
  const notify = async (items: readonly FeedbackItem[]) => {
    let failure: { error: unknown } | undefined;

    for (const item of items) {
      await deliver(item.id).catch((error) => (failure ??= { error }));
    }

    if (failure) throw failure.error;
    return run(read);
  };

  // Stores an update, unless one with its ID exists, and starts delivering
  // it. Resolves once it's stored, with its delivery, which the inbox retries
  // on its own if it fails. `supersedes` names the updates it replaces, such
  // as an earlier one about the same pipeline.
  const record = async (
    item: FeedbackItem,
    supersedes: (entry: FeedbackItem) => boolean = () => false,
    accept?: () => boolean,
  ) => {
    let added: FeedbackItem | undefined;
    let recorded = false;

    await run(async () => {
      const previous = await read();

      if (previous.paused) throw new Error('Feedback monitoring is paused');
      if (item.kind === 'approval' && previous.delivered?.includes(item.id)) return;
      if (accept && !accept()) return;

      const existing = previous.items.find((entry) => entry.id === item.id);

      added = existing ?? item;
      recorded = !existing;
      const delivered =
        item.kind === 'approval'
          ? [...new Set([...(previous.delivered ?? []), item.id])]
          : previous.delivered;
      const state: InboxState = {
        ...previous,
        ...(delivered ? { delivered } : {}),
        items: [
          added,
          ...previous.items.filter(
            (entry) => entry.id !== item.id && (existing !== undefined || !supersedes(entry)),
          ),
        ].slice(0, 500),
      };

      await options.write(state);
      options.changed(state);
    });
    return { recorded, delivery: added ? notify([added]) : Promise.resolve() };
  };

  return {
    list: () => run(read),
    record,
    notifyPending: async () => notify((await run(read)).items),
    markRead: (ids: readonly string[]) => {
      const shown = new Set(ids);

      return change((state) => ({
        ...state,
        items: state.items.map((item) => (shown.has(item.id) ? { ...item, read: true } : item)),
      }));
    },
    acknowledge: (id: string) =>
      change((state) => ({ ...state, items: state.items.filter((item) => item.id !== id) })),
    acknowledgeMany: (ids: readonly string[]) =>
      run(async () => {
        const state = await read();

        if (!ids.length) return state;

        const remove = new Set(ids);
        const items = state.items.filter((item) => !remove.has(item.id));

        if (items.length === state.items.length) return state;

        const next = { ...state, items };

        await options.write(next);
        options.changed(next);
        return next;
      }),
    automation: (id: string, automation: AutomationStatus) =>
      change((state) => ({
        ...state,
        items: state.items.map((item) => (item.id === id ? { ...item, automation } : item)),
      })),
    // Removes the updates that no longer need attention, such as ones whose
    // comments were resolved. Writes, and reports a change, only when one goes.
    prune: (stale: (item: FeedbackItem) => boolean) =>
      run(async () => {
        const state = await read();
        const items = state.items.filter((item) => !stale(item));

        if (items.length === state.items.length) return state;

        const next = { ...state, items };

        await options.write(next);
        options.changed(next);
        return next;
      }),
    pause: (paused: boolean) => change((state) => ({ ...state, paused })),
    // Releases delivery receipts once the watcher has durably retired their outbox entries.
    releaseReceipts: (ids: readonly string[]) =>
      run(async () => {
        if (!ids.length) return;

        const state = await read();

        if (!state.delivered?.length) return;

        const drop = new Set(ids);
        const delivered = state.delivered.filter((id) => !drop.has(id));

        if (delivered.length === state.delivered.length) return;

        const next: InboxState = {
          items: state.items,
          paused: state.paused,
          ...(delivered.length ? { delivered } : {}),
        };

        await options.write(next);
      }),
    receipts: () => run(async () => [...((await read()).delivered ?? [])]),
    // Keeps only receipts that either were recorded after `known` was snapshotted
    // or whose outbox entries are still pending, reclaiming orphaned receipts
    // without racing concurrent deliveries.
    retainReceipts: (known: ReadonlySet<string>, pending: ReadonlySet<string>) =>
      run(async () => {
        if (!known.size) return;

        const state = await read();

        if (!state.delivered?.length) return;

        const delivered = state.delivered.filter((id) => !known.has(id) || pending.has(id));

        if (delivered.length === state.delivered.length) return;

        const next: InboxState = {
          items: state.items,
          paused: state.paused,
          ...(delivered.length ? { delivered } : {}),
        };

        await options.write(next);
      }),
  };
}
