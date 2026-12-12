import {
  mergeNextStep,
  newestRequestsFirst,
  type MergeNextStep,
} from '../../_merge-readiness/src/index.ts';
import { automatedReview } from './automated-review-watch';
import { canReviewBlockingThreads, type FeedbackItem } from './feedback-inbox';
import {
  awaitingText,
  yesNo,
  type ForgeKind,
  type Indicator,
  type Pipeline,
  type ReadyToMergeMode,
  type ReviewRequest,
  type Tone,
} from './forge';
import {
  mergeBlockedReason,
  reference,
  requestNoun,
  requestPlural,
  sharedForge,
  shortReference,
  traitsOf,
} from './forges';
import { snapshotForge, type IssueTargetStatus, type Snapshot } from './store';

export type { MergeNextStep, Tone };
export type Segment = Indicator;
export { mergeNextStep, newestRequestsFirst };

export function hasThreadReviewItem(
  items: readonly Pick<
    FeedbackItem,
    | 'url'
    | 'kind'
    | 'mergeBlocker'
    | 'approverKind'
    | 'automationAllowed'
    | 'humanApprovalOnly'
    | 'canAct'
  >[],
  url: string,
): boolean {
  return items.some((item) => item.url === url && canReviewBlockingThreads(item));
}

const RUNNING = new Set([
  'CREATED',
  'WAITING_FOR_RESOURCE',
  'PREPARING',
  'PENDING',
  'RUNNING',
  'SCHEDULED',
  'WAITING_FOR_CALLBACK',
  'CANCELING',
]);

export function pipelineTone(pipeline: Pipeline | undefined): Tone {
  if (!pipeline) return 'muted';
  if (pipeline.status === 'FAILED') return 'error';

  if (pipeline.status === 'SUCCESS')
    return pipeline.label.includes('warning') ? 'warning' : 'success';

  if (RUNNING.has(pipeline.status)) return 'warning';

  return 'muted';
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const COMPACT_CI: Partial<Record<Tone, string>> = {
  success: 'CI ✓',
  error: 'CI ✗',
  warning: 'CI …',
};

function threadsText(request: ReviewRequest) {
  return `${request.unresolvedThreads}${request.threadsComplete ? '' : '+'} unresolved thread${request.unresolvedThreads === 1 && request.threadsComplete ? '' : 's'}`;
}

const link = (request: ReviewRequest): Segment => ({
  text: reference(request),
  tone: 'muted',
  url: request.url,
  essential: true,
});

function ci(request: ReviewRequest): Segment {
  const tone = pipelineTone(request.pipeline);

  if (!request.pipeline) return { text: `no ${traitsOf(request).ci}`, compact: 'no CI', tone };

  return {
    text: `CI ${request.pipeline.label}`,
    compact: COMPACT_CI[tone],
    tone,
    url: request.pipeline.url,
  };
}

// Counts the PRs/MRs in each state, for a session with several targets.
// Clicking a segment without a link opens the status dialog with the details.
function targetsSummary(requests: ReviewRequest[]): Segment[] {
  const forge = sharedForge(requests.map((request) => request.forge));
  const count =
    requests.length === 1
      ? `1 ${requestNoun(forge)}`
      : `${requests.length} ${requestPlural(forge)}`;
  const open = requests.filter((request) => request.state === 'opened');
  const segments: Segment[] = [{ text: count, tone: 'muted', essential: true }];
  const reviewing = open.filter((request) => automatedReview(request)?.state === 'running').length;

  if (reviewing)
    segments.push({
      text: `🤖 ${reviewing} reviewing`,
      compact: `🤖 ${reviewing}`,
      tone: 'warning',
      essential: true,
    });
  const failing = open.filter((request) => pipelineTone(request.pipeline) === 'error').length;

  if (failing)
    segments.push({ text: `${failing} CI failed`, compact: `CI ✗ ${failing}`, tone: 'error' });
  const conflicts = open.filter((request) => request.conflicts).length;

  if (conflicts)
    segments.push({ text: plural(conflicts, 'conflict'), tone: 'error', essential: true });
  const blockers = open.map(mergeBlockedReason);
  const threadBlocked = blockers.filter((reason) => reason === 'threads').length;
  const blocked = blockers.filter((reason) => reason && reason !== 'threads').length;
  const readyStates = open
    .map((request) => traitsOf(request).readyToMergeState?.(request))
    .filter((state): state is ReadyToMergeMode => state !== undefined && state !== 'none');
  const mergeReady = readyStates.filter((state) => state === 'merge').length;
  const maintainerReady = readyStates.filter((state) => state === 'maintainer-merge').length;
  const autoMergeReady = readyStates.filter((state) => state === 'auto-merge').length;

  if (threadBlocked)
    segments.push({
      text: `${threadBlocked} ${threadBlocked === 1 ? 'needs' : 'need'} threads resolved`,
      compact: `${threadBlocked} resolve threads`,
      tone: 'warning',
      essential: true,
    });
  if (mergeReady)
    segments.push({
      text: `${mergeReady} ready to merge`,
      tone: 'warning',
      essential: true,
    });
  if (maintainerReady)
    segments.push({
      text: `${maintainerReady} ${maintainerReady === 1 ? 'needs' : 'need'} maintainer merge`,
      tone: 'warning',
      essential: true,
    });
  if (autoMergeReady)
    segments.push({
      text: `${autoMergeReady} ${autoMergeReady === 1 ? 'needs' : 'need'} auto-merge`,
      tone: 'warning',
      essential: true,
    });
  if (blocked)
    segments.push({
      text: `${blocked} merge blocked`,
      compact: `${blocked} blocked`,
      tone: 'warning',
    });
  const approved = open.filter(
    (request) => request.approved && request.awaitingReviewers.length === 0,
  ).length;

  if (approved) segments.push({ text: `${approved} approved`, tone: 'success' });
  const merged = requests.filter((request) => request.state === 'merged').length;

  if (merged) segments.push({ text: `${merged} merged`, tone: 'success' });
  const closed = requests.length - open.length - merged;

  if (closed) segments.push({ text: `${closed} closed`, tone: 'muted' });
  return segments;
}

export function issueState(issue: IssueTargetStatus): { text: string; tone: Tone } {
  if (issue.open === false) return { text: 'closed', tone: 'success' };
  if (issue.open === true) return { text: issue.status?.trim() || 'open', tone: 'muted' };

  return { text: 'unavailable', tone: 'warning' };
}

const issueLink = (issue: IssueTargetStatus): Segment => ({
  text: shortReference(issue.url) ?? 'issue',
  tone: 'muted',
  url: issue.url,
  essential: true,
});

function issueSegments(issues: readonly IssueTargetStatus[]): Segment[] {
  if (issues.length === 1) {
    const [issue] = issues;
    const state = issueState(issue);

    return [issueLink(issue), { text: state.text, tone: state.tone, essential: true }];
  }

  const segments: Segment[] = [{ text: `${issues.length} issues`, tone: 'muted', essential: true }];
  const open = issues.filter((issue) => issue.open === true).length;
  const closed = issues.filter((issue) => issue.open === false).length;
  const unavailable = issues.length - open - closed;

  if (open) segments.push({ text: `${open} open`, tone: 'muted' });
  if (closed) {
    segments.push({
      text: `${closed} closed`,
      tone: open === 0 && unavailable === 0 ? 'success' : 'muted',
    });
  }

  if (unavailable) {
    segments.push({ text: `${unavailable} unavailable`, tone: 'warning', essential: true });
  }

  return segments;
}

export function hasStaleIssues(snapshot: Snapshot): boolean {
  if (snapshot.error) return true;

  const lookup = snapshot.lookup;

  if (lookup?.kind !== 'none' || !lookup.failed?.length || !lookup.issues?.length) return false;

  const failed = new Set(lookup.failed.map(({ url }) => url));

  return lookup.issues.some(
    (issue) => !issue.retired && issue.open !== undefined && failed.has(issue.url),
  );
}

export function footerSegments(snapshot: Snapshot, defaultForge?: ForgeKind): Segment[] {
  const { lookup, error } = snapshot;
  const stale: Segment[] = error ? [{ text: 'stale', tone: 'warning', essential: true }] : [];

  // Without a PR/MR to show, issue-only sessions show their tracked issues, and
  // only explicit PR/MR targets warn on failure. A failed branch lookup, such
  // as in a new session, may concern no PR/MR at all; /forge-status still
  // explains it.
  if (!lookup || lookup.kind === 'none' || lookup.requests.length === 0) {
    // Retired issues left the session's targets; only active ones render, so
    // an all-retired snapshot keeps the closed-issues cleanup pill reachable.
    const activeIssues =
      lookup?.kind === 'none' && !lookup.explicitTarget
        ? lookup.issues?.filter((issue) => !issue.retired)
        : undefined;

    if (activeIssues?.length) {
      const issueStale: Segment[] = hasStaleIssues(snapshot)
        ? [{ text: 'stale', tone: 'warning', essential: true }]
        : [];

      return [...issueSegments(activeIssues), ...issueStale];
    }

    const noun = requestNoun(snapshotForge(snapshot, defaultForge));

    return snapshot.targeted && (error || lookup?.explicitTarget)
      ? [{ text: `${noun} status unavailable`, tone: 'warning' }]
      : [];
  }

  if (lookup.failed?.length) {
    stale.unshift({
      text: `${lookup.failed.length} unavailable`,
      tone: 'warning',
      essential: true,
    });
  }

  const requests = lookup.requests;

  if (lookup.explicitTarget && requests.length > 1) return [...targetsSummary(requests), ...stale];

  if (requests.length > 1) {
    const noun = traitsOf(requests[0]).noun;

    return [
      ...requests.map(link),
      {
        text: `${plural(requests.length, `open ${noun}`)}, run /${noun.toLowerCase()}-status`,
        tone: 'warning',
      },
      ...stale,
    ];
  }

  const [request] = requests;

  if (request.state !== 'opened') {
    return [
      link(request),
      {
        text: request.state,
        tone: request.state === 'merged' ? 'success' : 'muted',
        essential: true,
      },
      ...stale,
    ];
  }

  const segments = [link(request), ci(request)];
  const nextStep = mergeNextStep(request);

  if (nextStep) segments.push(nextStep);
  if (request.unresolvedThreads > 0 || !request.threadsComplete) {
    const text = threadsText(request);

    segments.push({ text, compact: text.replace('unresolved ', ''), tone: 'warning' });
  }

  if (automatedReview(request)?.state === 'running') {
    segments.push({ text: '🤖 reviewing', compact: '🤖', tone: 'warning', essential: true });
  }

  segments.push(...traitsOf(request).indicators(request));
  if (request.conflicts) segments.push({ text: 'conflicts', tone: 'error', essential: true });
  if (!request.conflictsKnown) segments.push({ text: 'mergeability unknown', tone: 'muted' });
  const reviewIndicators = traitsOf(request).reviewIndicators;

  if (reviewIndicators) segments.push(...reviewIndicators(request));
  else if (request.awaitingReviewers.length)
    segments.push({ text: awaitingText(request.awaitingReviewers), tone: 'muted' });
  else if (request.approved) segments.push({ text: 'approved', tone: 'success' });
  return [...segments, ...stale];
}

export const segmentsWidth = (segments: Segment[]) =>
  Bun.stringWidth(segments.map((segment) => segment.text).join(' · '));

export function responsiveFooterSegments(
  snapshot: Snapshot,
  width: number,
  defaultForge?: ForgeKind,
): Segment[] {
  const full = footerSegments(snapshot, defaultForge);

  if (segmentsWidth(full) <= width) return full;

  const compact = full.map((segment): Segment => ({
    ...segment,
    text: segment.compact ?? segment.text,
  }));

  if (segmentsWidth(compact) <= width) return compact;

  const trimmed = compact.filter((segment) => !segment.optional);

  if (segmentsWidth(trimmed) <= width) return trimmed;

  const minimal = compact.filter((segment) => segment.essential);

  if (segmentsWidth(minimal) <= width) return minimal;

  // Keep the PR/MR link first, then add only complete indicators that fit.
  if (minimal[0] && segmentsWidth([minimal[0]]) > width) return [];

  const fitted: Segment[] = [];

  for (const segment of minimal) {
    if (segmentsWidth([...fitted, segment]) <= width) fitted.push(segment);
  }

  return fitted;
}

const time = (value: number) => new Date(value).toLocaleTimeString();

function describe(
  request: ReviewRequest,
  head: string,
  items?: readonly Pick<
    FeedbackItem,
    | 'url'
    | 'kind'
    | 'mergeBlocker'
    | 'approverKind'
    | 'automationAllowed'
    | 'humanApprovalOnly'
    | 'canAct'
  >[],
): string[] {
  const traits = traitsOf(request);
  const nextStep = mergeNextStep(request, {
    canReviewThreads: items ? hasThreadReviewItem(items, request.url) : false,
  });
  const lines = [
    `${reference(request)} ${request.title}${request.state === 'opened' ? '' : ` (${request.state})`}`,
    ...(nextStep ? [`Next step: ${nextStep.detail}`] : []),
    `Target: ${request.targetProject} → ${request.targetBranch}`,
    `${capitalize(traits.ci)}: ${request.pipeline ? request.pipeline.label : 'none'}${request.pipeline?.url ? ` (${request.pipeline.url})` : ''}`,
    `Unresolved threads: ${request.unresolvedThreads}${request.threadsComplete ? '' : '+'}`,
    `Draft: ${yesNo(request.draft)} · Conflicts: ${request.conflictsKnown ? yesNo(request.conflicts) : 'unknown'}`,
    ...traits.details(request),
  ];
  const review = automatedReview(request);

  if (review) lines.push(`${review.name} review: ${review.label}`);
  if (request.awaitingReviewers.length) {
    lines.push(
      `Awaiting review: ${request.awaitingReviewers.map((username) => `@${username}`).join(', ')}`,
    );
  }

  if (!request.reviewersComplete) lines.push('Reviewer list is partial');
  if (head && request.headSha && head !== request.headSha) {
    lines.push(`Local HEAD differs from the ${traits.noun} head commit (unpushed or not fetched)`);
  }

  lines.push(request.url);
  return lines;
}

export function detailsMessage(
  snapshot: Snapshot,
  defaultForge?: ForgeKind,
  items?: readonly Pick<
    FeedbackItem,
    | 'url'
    | 'kind'
    | 'mergeBlocker'
    | 'approverKind'
    | 'automationAllowed'
    | 'humanApprovalOnly'
    | 'canAct'
  >[],
): string {
  const { lookup, error, fetchedAt } = snapshot;
  const noun = requestNoun(snapshotForge(snapshot, defaultForge));
  const lines: string[] = [];

  if (!lookup) {
    lines.push(error ? `Could not look up the ${noun}.` : 'No data yet.');
  } else if (lookup.kind === 'none') {
    if (!lookup.explicitTarget && lookup.issues?.length) {
      for (const { url, open, status, retired } of lookup.issues) {
        let state = 'unavailable';

        if (open === true) {
          const detail = status?.trim();

          state = detail ? `open (${detail})` : 'open';
        } else if (open === false) {
          state = 'closed';
        }

        lines.push(`Issue ${state}${retired ? ' (retired target)' : ''}: ${url}`);
      }

      if (!error) {
        for (const { url, reason } of lookup.failed ?? [])
          lines.push(`Unavailable: ${url} (${reason})`);
      }
    } else {
      lines.push(`No ${noun} lookup: ${lookup.reason}.`);
    }
  } else {
    const { repository, sessionTarget, requests } = lookup;

    if (repository) {
      const branch =
        repository.branch === repository.sourceBranch
          ? repository.branch
          : `${repository.branch} (pushes to ${repository.sourceBranch})`;

      lines.push(`Branch: ${branch} in ${repository.source.path}`);
      if (requests.length === 0) lines.push('', `No open ${noun} for this branch.`);
    } else if (sessionTarget) {
      lines.push(`Session target: ${sessionTarget}`);
    }

    for (const { url, reason } of lookup.failed ?? [])
      lines.push(`Unavailable: ${url} (${reason})`);
    for (const request of newestRequestsFirst(requests))
      lines.push('', ...describe(request, repository?.head ?? '', items));
  }

  if (error) lines.push('', `Last refresh failed at ${time(error.at)}: ${error.message}`);
  if (fetchedAt !== undefined) lines.push('', `Last fetched: ${time(fetchedAt)}`);
  return lines.join('\n');
}
