import type { Plugin } from '@opencode/plugin';
import type { FeedbackItem } from './feedback-inbox';
import {
  jobKey,
  type ChangeRequester,
  type FailedJob,
  type FeedbackTarget,
  type IssueSnapshot,
  type ReviewRef,
  type ReviewRequest,
} from './forge';
import {
  parseReference,
  parseUrl,
  reference,
  requestFullNoun,
  traitsOf,
  type ForgeCatalog,
} from './forges';
import { createIssueNotifications } from './issue-notifications';
import { proposeRetargets, stricter } from './lifecycle-execution';
import {
  changeRequesterKey,
  createLifecycleWatcher,
  failureKeys,
  UNLISTED_FAILURE,
  type LifecycleEvent,
  type LifecycleRecord,
  type PipelineState,
} from './lifecycle-watch';
import type { StatusOptions } from './options';
import type { Notice } from './rpc';
import { feedbackTarget } from './summary-delivery';
import { includesRequest, type Target } from './target';

const MAX_LISTED_JOBS = 10;
const LIFECYCLE_STORE = 'status/lifecycle/';
const LIFECYCLE_RETENTION = 30 * 24 * 60 * 60_000;
const lifecyclePrefix = (sessionID: string) =>
  `${LIFECYCLE_STORE}${encodeURIComponent(sessionID)}/`;
const lifecycleKey = (sessionID: string, url: string) =>
  `${lifecyclePrefix(sessionID)}${encodeURIComponent(url)}`;

function splitFailures(ci: PipelineState, keys: readonly string[]) {
  const wanted = new Set(keys);

  return {
    fresh: ci.jobs.filter((job) => wanted.has(jobKey(job))),
    earlier: ci.jobs.filter((job) => !wanted.has(jobKey(job))),
    unlisted: ci.unlisted && wanted.has(UNLISTED_FAILURE),
  };
}

function failureTitle(
  reference: string,
  ci: PipelineState,
  failures: ReturnType<typeof splitFailures>,
  word: string,
) {
  const { fresh } = failures;

  if (!fresh.length) return `${reference}: its ${word} failed`;

  const what = fresh.length === 1 ? `job ${fresh[0].name} failed` : `${fresh.length} jobs failed`;

  return `${reference}: ${what} in its ${word}${ci.running ? ', which is still running' : ''}`;
}

function failureDetails(ci: PipelineState, failures: ReturnType<typeof splitFailures>): string[] {
  const line = (job: FailedJob, when = '') =>
    `${job.name} failed${when}${job.stage ? ` in stage ${job.stage}` : ''}.`;
  const listed = [
    ...failures.fresh.map((job) => line(job)),
    ...failures.earlier.map((job) => line(job, ' earlier')),
  ];
  const more = listed.length - MAX_LISTED_JOBS;
  let unlistedNotice: string[] = [];

  if (failures.unlisted) {
    unlistedNotice = [
      'A job that is not allowed to fail failed the pipeline, but it is not among the failed jobs Forgekeeper reads.',
    ];
  } else if (!ci.complete) {
    unlistedNotice = ['More jobs failed than Forgekeeper reads.'];
  }

  return [
    ...listed.slice(0, MAX_LISTED_JOBS),
    ...(more > 0 ? [`${more} more jobs failed.`] : []),
    ...unlistedNotice,
    ...(ci.running ? ['Other jobs are still running.'] : []),
  ];
}

function mergeBlockedTitle(reference: string, event: LifecycleEvent): string {
  const blocker = event.blocker ?? 'threads';

  switch (blocker) {
    case 'threads':
      return event.autoMergeEnabled
        ? `${reference} has auto-merge set but is blocked by unresolved threads`
        : `${reference} is approved but blocked from merging by unresolved threads`;
    case 'rebase':
      return `${reference} is approved but needs a rebase before merging`;
    case 'jira':
      return `${reference} is approved but is missing a Jira issue association`;
    case 'status-checks':
      return `${reference} is approved but is waiting on external status checks`;
    case 'blocked':
      return `${reference} is approved but blocked from merging`;
  }
}

function mergeBlockedDetails(event: LifecycleEvent): string[] {
  const details: string[] = [];
  const blocker = event.blocker ?? 'threads';

  if (event.autoMergeEnabled) details.push('Auto-merge is enabled.');
  switch (blocker) {
    case 'threads': {
      const count = event.unresolvedThreads ?? 1;
      const singular = count === 1 && event.threadsComplete !== false;

      details.push(
        `${count}${event.threadsComplete === false ? '+' : ''} unresolved thread${singular ? ' prevents' : 's prevent'} merging.`,
        'In /forge-feedback, select this merge-blocked item and choose Review blocking threads. Forgekeeper can resolve threads that need no further action.',
      );
      break;
    }

    case 'rebase':
      details.push('The branch must be rebased onto the target branch before merging.');
      break;
    case 'jira':
      details.push('A Jira issue association is required before merging.');
      break;
    case 'status-checks':
      details.push('External status checks must pass before merging.');
      break;
    case 'blocked':
      details.push('Another merge request or blocker prevents merging.');
      break;
  }

  return details;
}

function readyToMergeTitle(
  reference: string,
  event: LifecycleEvent,
  forge: FeedbackTarget | undefined,
): string {
  const scope = forge ? ` in ${traitsOf(forge).name}` : '';

  switch (event.readyMode ?? 'auto-merge') {
    case 'merge':
      return `${reference} is ready to merge${scope}`;
    case 'maintainer-merge':
      return `${reference} is ready to merge${scope} (maintainer required)`;
    case 'auto-merge':
      return `${reference} is ready to set to auto-merge${scope}`;
  }
}

const gitlabReleaseCaveat = [
  'Forgekeeper checks GitLab merge status only. It does not check release automation or its checklists.',
  'For a coordinated release, follow the release workflow before merging or enabling auto-merge.',
];

const readyToMergeInstructions = {
  merge: 'Open the merge request and select Merge.',
  'maintainer-merge':
    'All merge requirements are met, but your account does not have permission to merge. Ask a maintainer to merge it.',
  'auto-merge': 'Open the merge request and select Set to auto-merge.',
};

function readyToMergeDetails(event: LifecycleEvent, forge: FeedbackTarget | undefined): string[] {
  const mode = event.readyMode ?? 'auto-merge';

  if (forge?.forge === 'gitlab') {
    return mode === 'maintainer-merge'
      ? [...gitlabReleaseCaveat, 'Your account does not have permission to merge this request.']
      : gitlabReleaseCaveat;
  }

  return [readyToMergeInstructions[mode]];
}

function changeRequestedTitle(
  reference: string,
  requester: ChangeRequester | undefined,
  forge: FeedbackTarget | undefined,
): string {
  if (!requester) return `${reference}: a reviewer requested changes`;

  if (requester.automated) {
    const label = (forge ? traitsOf(forge).automatedReview?.name : undefined) ?? requester.username;

    return `${label} requested changes on ${reference}`;
  }

  return `@${requester.username} requested changes on ${reference}`;
}

function supersedesLifecycleItem(item: FeedbackItem, entry: FeedbackItem): boolean {
  if (entry.sessionID !== item.sessionID || entry.url !== item.url || entry.kind !== item.kind) {
    return false;
  }

  switch (item.kind) {
    case 'ci-failed':
      return entry.pipeline === item.pipeline;
    case 'changes-requested':
      if (item.requesterID && entry.requesterID) return entry.requesterID === item.requesterID;

      if (item.reviewers?.length && entry.reviewers?.length) {
        const names = new Set(item.reviewers.map((name) => name.toLowerCase()));

        return entry.reviewers.some((name) => names.has(name.toLowerCase()));
      }

      return false;
    case 'merge-blocked':
    case 'ready-to-merge':
      return true;
    default:
      return false;
  }
}

interface LifecycleHost {
  targets: (sessionID: string, url: string) => Promise<Target[] | undefined>;
  storedTargets: (sessionID: string) => Promise<Target[]>;
  closing: () => boolean;
  viewerID?: (url: string) => Promise<string | undefined>;
  scan: (prefix: string) => Promise<{ key: string; value: unknown }[]>;
  record: (item: FeedbackItem, supersedes?: (entry: FeedbackItem) => boolean) => Promise<void>;
  loadIssue?: (ref: ReviewRef) => Promise<IssueSnapshot | undefined>;
  issueItems?: (sessionID: string, issueKey: string) => Promise<FeedbackItem[]>;
  prune?: (ids: ReadonlySet<string>) => Promise<void>;
  onClosed?: (sessionID: string, urls: readonly string[]) => void;
  notice: (notice: Notice) => void;
  error: (error: unknown) => void;
}

export function createLifecycleNotifications(
  ctx: Plugin.Context,
  settings: StatusOptions,
  deps: { forges: ForgeCatalog; now?: () => number },
  host: LifecycleHost,
) {
  const directory = ctx.location.directory;
  const read = async (prefix: string) =>
    (await host.scan(prefix)).map(({ value }) => value as LifecycleRecord);

  async function fresh(url: string): Promise<ReviewRequest | undefined> {
    const ref = parseUrl(url);
    const forge = ref && deps.forges.forHost(ref.host, directory);

    if (!ref || !forge) return undefined;

    return forge.findByNumber([{ host: ref.host, path: ref.project }], ref.iid);
  }

  async function publish(item: FeedbackItem, supersedes?: (entry: FeedbackItem) => boolean) {
    await host.record(item, supersedes);
    const forge = parseReference(item.url)?.ref.forge;

    host.notice({
      sessionID: item.sessionID,
      title: item.title,
      message: `New ${requestFullNoun(forge)} update in /forge-feedback.`,
      variant: 'info',
    });
  }

  const issues =
    settings.watch.lifecycle && settings.watch.issues
      ? createIssueNotifications(
          ctx,
          deps.forges,
          { ...host, record: publish },
          () => settings.delivery.lifecycle,
          deps.now ?? Date.now,
        )
      : undefined;

  function isMergeBlockedCurrent(record: LifecycleRecord, event: LifecycleEvent): boolean {
    if (record.state !== 'opened' || record.mergeBlocked === 'none') return false;
    if (event.blocker && record.mergeBlocked && record.mergeBlocked !== event.blocker) return false;

    return true;
  }

  function isReadyToMergeCurrent(record: LifecycleRecord, event: LifecycleEvent): boolean {
    if (record.state !== 'opened' || record.readyToMerge !== true) return false;

    if (event.readyMode && record.readyToMergeMode && record.readyToMergeMode !== event.readyMode) {
      return false;
    }

    return true;
  }

  async function record(
    record: LifecycleRecord,
    event: LifecycleEvent,
    records: readonly LifecycleRecord[],
  ): Promise<void> {
    const targets = await host.targets(record.sessionID, record.url);

    if (!targets) return;

    if (event.kind === 'conflict' && (record.state !== 'opened' || record.conflicts === false))
      return;

    if (event.kind === 'changes-requested') {
      if (record.state !== 'opened' || record.changesRequested === false) return;

      if (event.requester) {
        const key = changeRequesterKey(event.requester);

        if (record.changeRequesters !== undefined && !record.changeRequesters.includes(key)) {
          return;
        }

        const currentCycle = record.changeRequesterCycles?.[key];

        if (
          event.cycle !== undefined &&
          currentCycle !== undefined &&
          event.cycle !== currentCycle
        ) {
          return;
        }
      }

      if (
        event.requester &&
        !event.requester.bot &&
        !event.requester.automated &&
        event.requester.id &&
        host.viewerID
      ) {
        const viewer = await host.viewerID(record.url);

        if (viewer && event.requester.id === viewer) return;

        const latest = await host.targets(record.sessionID, record.url);

        if (!latest) return;
      }
    }

    if (event.kind === 'merge-blocked' && !isMergeBlockedCurrent(record, event)) return;
    if (event.kind === 'ready-to-merge' && !isReadyToMergeCurrent(record, event)) return;

    const still = new Set(record.ci ? failureKeys(record.ci) : []);

    if (
      event.kind === 'ci-failed' &&
      (record.state !== 'opened' ||
        record.ci?.id !== event.pipeline ||
        !(event.jobs ?? []).some((key) => still.has(key)))
    )
      return;

    const children = records.filter(
      (entry) =>
        entry.parent === record.url &&
        entry.url !== record.url &&
        includesRequest(targets, entry.url),
    );
    let proposals: string[] = [];

    if (event.kind === 'merged' && children.length) {
      const lines = await proposeRetargets({
        parent: record,
        children,
        policy: stricter(event.policy, settings.lifecycleExecution.parentMerged),
        fetch: fresh,
      });
      const latest = await host.targets(record.sessionID, record.url);

      if (!latest) return;

      proposals = lines
        .filter((line) => includesRequest(latest, line.url))
        .map((line) => line.text);
    }

    const ci = event.kind === 'ci-failed' ? record.ci : undefined;
    const failures = ci && splitFailures(ci, event.jobs ?? []);
    const forge = feedbackTarget(record.url);
    let details: string[] = proposals;

    if (ci && failures) {
      details = failureDetails(ci, failures);
    } else if (event.kind === 'merge-blocked') {
      details = mergeBlockedDetails(event);
    } else if (event.kind === 'ready-to-merge') {
      details = readyToMergeDetails(event, forge);
    }

    const resolveTitle = (): string => {
      if (ci && failures) {
        return failureTitle(
          record.reference,
          ci,
          failures,
          forge ? traitsOf(forge).ci : 'pipeline',
        );
      }

      switch (event.kind) {
        case 'conflict':
          return `${record.reference} can no longer merge: it conflicts with ${record.targetBranch}`;
        case 'changes-requested':
          return changeRequestedTitle(record.reference, event.requester, forge);
        case 'merge-blocked':
          return mergeBlockedTitle(record.reference, event);
        case 'ready-to-merge':
          return readyToMergeTitle(record.reference, event, forge);
        default:
          return `${record.reference} merged into ${record.targetBranch}`;
      }
    };

    const title = resolveTitle();
    const item: FeedbackItem = {
      id: event.id,
      kind: event.kind,
      ...(event.blocker ? { mergeBlocker: event.blocker } : {}),
      ...(event.readyMode ? { readyMode: event.readyMode } : {}),
      ...(event.requester ? { reviewers: [event.requester.username] } : {}),
      ...(event.requester?.id ? { requesterID: event.requester.id } : {}),
      ...(event.requester?.reviewID ? { changeReviewID: event.requester.reviewID } : {}),
      sessionID: record.sessionID,
      url: record.url,
      title,
      links: [
        ...(failures
          ? [...failures.fresh, ...failures.earlier]
              .slice(0, MAX_LISTED_JOBS)
              .flatMap((job) => job.url ?? [])
          : []),
        record.url,
      ],
      ...(details.length ? { details } : {}),
      ...(event.pipeline ? { pipeline: event.pipeline } : {}),
      ...(event.delivery ? { delivery: event.delivery } : {}),
      at: event.detectedAt,
    };

    await publish(item, (entry) => supersedesLifecycleItem(item, entry));
  }

  const watcher = settings.watch.lifecycle
    ? createLifecycleWatcher({
        records: (sessionID) => read(lifecyclePrefix(sessionID)),
        write: async (record) => {
          if (host.closing()) throw new Error('The plugin stopped');
          await ctx.storage.set(lifecycleKey(record.sessionID, record.url), record as never);
        },
        waiting: async () => {
          const waiting = (await read(LIFECYCLE_STORE)).filter((record) => record.pending.length);
          const here = await Promise.all(
            [...new Set(waiting.map((record) => record.sessionID))].map(async (sessionID) => {
              const session = await ctx.session.get({ sessionID }).catch(() => undefined);

              return session?.location.directory === directory ? sessionID : undefined;
            }),
          );

          return waiting.filter((record) => here.includes(record.sessionID));
        },
        deliver: record,
        onClosed: host.onClosed,
        reference,
        policy: (kind) =>
          kind === 'merged' ? settings.lifecycleExecution.parentMerged : undefined,
        delivery: () => settings.delivery.lifecycle,
        ...(issues
          ? {
              prepareIssues: issues.prepare,
              waitingIssues: issues.waiting,
              retryIssues: issues.retry,
            }
          : {}),
        onError: host.error,
        now: deps.now,
      })
    : undefined;

  return {
    watcher,
    reconcileIssues: issues?.reconcile,
    async prune() {
      const at = (deps.now ?? Date.now)();

      await issues?.prune(at - LIFECYCLE_RETENTION);
      for (const { key, value } of await host.scan(LIFECYCLE_STORE)) {
        const record = value as LifecycleRecord;

        if (record.pending.length || at - record.at < LIFECYCLE_RETENTION) continue;
        const targets = await host.storedTargets(record.sessionID).catch(() => undefined);

        if (targets && !includesRequest(targets, record.url)) await ctx.storage.remove(key);
      }
    },
  };
}
