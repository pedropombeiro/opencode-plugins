// Exact legacy projections preserved for Forgekeeper's lifecycle transitions,
// footer formatting, approval watch details, and serialized readiness digests.
import {
  approvalsComplete,
  approverKind,
  approversOf,
  awaitingText,
  changesRequestedState,
  humanize,
  pipelineFails,
  pipelineRunning,
  type ForgeKind,
  type GitLabMergeRequest,
  type Indicator,
  type MergeBlockerReason,
  type MergeNextStep,
  type ReadyToMergeMode,
  type ReviewerApproval,
  type ReviewRequest,
  type UnresolvedDiscussion,
} from './types.ts';

export const forgeNoun = (forge: ForgeKind): string => (forge === 'gitlab' ? 'MR' : 'PR');

export const forgeCiNoun = (forge: ForgeKind): string =>
  forge === 'gitlab' ? 'pipeline' : 'checks';

export function isAutomatedReviewRunning(request: ReviewRequest): boolean {
  if (request.forge === 'gitlab') return request.duoReviewState === 'REVIEW_STARTED';

  return request.copilotReview?.requested === true;
}

export function hasRequestedChanges(request: ReviewRequest): boolean | undefined {
  if (request.forge === 'gitlab') return request.changesRequested;

  return request.changesRequested === true || request.reviewDecision === 'CHANGES_REQUESTED'
    ? true
    : request.changesRequested;
}

export function gitlabApprovalStatusFields(request: GitLabMergeRequest): Record<string, unknown> {
  return {
    approvalRequirementsSatisfied:
      request.approvalRequirementsSatisfied === null
        ? 'unknown'
        : request.approvalRequirementsSatisfied,
    hasHumanApprovals: approvalsComplete(request) ? request.hasApprovals : 'unknown',
    ...(request.mergeStatus ? { mergeStatus: request.mergeStatus } : {}),
    ...(request.autoMergeEnabled === undefined
      ? {}
      : { autoMergeEnabled: request.autoMergeEnabled }),
  };
}

export function forgeApprovalStatus(request: ReviewRequest): Record<string, unknown> {
  if (request.forge === 'gitlab') return gitlabApprovalStatusFields(request);

  return { reviewDecision: request.reviewDecision ?? 'unknown' };
}

// Undefined means a later read may establish readiness without starting a new cycle.
export function autoMergeCandidate(request: GitLabMergeRequest): boolean | undefined {
  if (
    request.state !== 'opened' ||
    request.draft ||
    request.autoMergeEnabled === true ||
    request.mergeTrainIndex != null
  )
    return false;

  if (!request.conflictsKnown || !approvalsComplete(request) || request.autoMergeEnabled !== false)
    return undefined;

  if (
    !approvalsSatisfied(request) ||
    request.conflicts ||
    request.changesRequested ||
    request.duoReviewState === 'REVIEW_STARTED'
  )
    return false;

  if (
    mergeBlocker(request) ||
    pipelineFails(request.pipeline) ||
    request.pipeline?.status === 'FAILED'
  )
    return false;

  if (
    !request.threadsComplete ||
    (request.unresolvedThreads > 0 && request.discussionResolutionRequired !== false)
  )
    return undefined;

  if (!request.mergeStatus) return undefined;

  return (
    request.mergeStatus === 'MERGEABLE' ||
    (request.mergeStatus === 'CI_STILL_RUNNING' && pipelineRunning(request.pipeline))
  );
}

export function readyToMergeState(
  request: GitLabMergeRequest,
): ReadyToMergeMode | 'none' | undefined {
  const candidate = autoMergeCandidate(request);

  if (candidate === false) return 'none';
  if (candidate === undefined) return undefined;
  if (request.autoMergeAvailable === true) return 'auto-merge';

  if (request.mergeStatus === 'MERGEABLE') {
    if (request.canMerge === true) return 'merge';
    if (request.canMerge === false) return 'maintainer-merge';
  }

  if (request.autoMergeAvailable === false) return 'none';

  return undefined;
}

export function readyToMerge(request: GitLabMergeRequest): boolean | undefined {
  const state = readyToMergeState(request);

  if (state === undefined) return undefined;

  return state !== 'none';
}

export function requestReadyToMergeState(
  request: ReviewRequest,
): ReadyToMergeMode | 'none' | undefined {
  return request.forge === 'gitlab' ? readyToMergeState(request) : undefined;
}

export function requestReadyToMerge(request: ReviewRequest): boolean | undefined {
  return request.forge === 'gitlab' ? readyToMerge(request) : undefined;
}

export function gitlabMergeStatusBlocker(
  mergeStatus: string | undefined,
): Exclude<MergeBlockerReason, 'threads'> | undefined {
  switch (mergeStatus) {
    case 'NEED_REBASE':
      return 'rebase';
    case 'JIRA_ASSOCIATION_MISSING':
      return 'jira';
    case 'EXTERNAL_STATUS_CHECKS':
      return 'status-checks';
    case 'BLOCKED_STATUS':
      return 'blocked';
    default:
      return undefined;
  }
}

export function hasUnresolvedThreads(request: GitLabMergeRequest): boolean {
  return (
    request.mergeStatus === 'DISCUSSIONS_NOT_RESOLVED' ||
    (request.discussionResolutionRequired === true && request.unresolvedThreads > 0)
  );
}

export function autoMergeDetail(request: GitLabMergeRequest): string {
  if (hasUnresolvedThreads(request)) return 'Auto-merge: set (blocked by unresolved threads)';

  if (gitlabMergeStatusBlocker(request.mergeStatus) && request.mergeStatus) {
    return `Auto-merge: set (blocked: ${humanize(request.mergeStatus)})`;
  }

  return 'Auto-merge: set';
}

function manualBlockerIndicator(
  blocker: ReturnType<typeof gitlabMergeStatusBlocker>,
): Indicator | undefined {
  switch (blocker) {
    case 'rebase':
      return { text: 'needs rebase', tone: 'warning', optional: true };
    case 'jira':
      return { text: 'missing Jira issue', tone: 'warning', optional: true };
    case 'status-checks':
      return { text: 'status checks pending', tone: 'warning', optional: true };
    case 'blocked':
      return { text: 'merge blocked', tone: 'warning', optional: true };
    default:
      return undefined;
  }
}

function needsApproval(request: GitLabMergeRequest): boolean {
  return (
    (request.missingRules?.length ?? 0) > 0 ||
    (request.approvalsLeft ?? 0) > 0 ||
    request.mergeStatus === 'NOT_APPROVED'
  );
}

export function approvalsSatisfied(request: GitLabMergeRequest): boolean {
  if (needsApproval(request)) return false;

  // An assigned reviewer can still be pending after GitLab's approval rules are satisfied.
  return (
    request.approvalRequirementsSatisfied ??
    (request.approved && request.awaitingReviewers.length === 0)
  );
}

export function requestApprovalsSatisfied(request: ReviewRequest): boolean {
  if (request.forge === 'gitlab') return approvalsSatisfied(request);

  return request.approved && request.awaitingReviewers.length === 0;
}

export function mergeBlocker(request: GitLabMergeRequest): MergeBlockerReason | undefined {
  if (hasUnresolvedThreads(request)) return 'threads';

  return gitlabMergeStatusBlocker(request.mergeStatus);
}

function canProceedToMerge(request: GitLabMergeRequest): boolean {
  return !request.conflicts && request.pipeline?.status !== 'FAILED';
}

function hasAutoMergeReadyApprovals(request: GitLabMergeRequest): boolean {
  return (
    Boolean(request.autoMergeEnabled) &&
    !needsApproval(request) &&
    (request.approvalRequirementsSatisfied === true || request.mergeStatus === 'MERGEABLE')
  );
}

export function approvalCount(request: GitLabMergeRequest): Indicator | undefined {
  const left = request.approvalsLeft ?? 0;

  if (left <= 0 || request.approvalRequirementsSatisfied === true) return undefined;

  const given = approversOf(request).filter((approver) => !approver.bot).length;

  return {
    text: given
      ? `${given} approval${given === 1 ? '' : 's'} · ${left} more needed`
      : `${left} approval${left === 1 ? '' : 's'} needed`,
    compact: given ? `${given} ✓ +${left}` : `+${left}`,
    tone: 'muted',
    optional: true,
  };
}

export function waitingOn(request: GitLabMergeRequest): Indicator | undefined {
  const awaiting = request.awaitingReviewers.length
    ? { text: awaitingText(request.awaitingReviewers), tone: 'muted' as const }
    : undefined;

  if (awaiting && !approvalsSatisfied(request)) return awaiting;
  if (request.draft || request.changesRequested === true) return awaiting;

  const statusBlocker = gitlabMergeStatusBlocker(request.mergeStatus);

  if (canProceedToMerge(request)) {
    if (request.mergeTrainIndex != null)
      return { text: `merge train #${request.mergeTrainIndex + 1}`, tone: 'muted', optional: true };

    if (hasAutoMergeReadyApprovals(request)) {
      if (hasUnresolvedThreads(request) || statusBlocker)
        return {
          text: 'auto-merge blocked',
          compact: 'auto-merge ⛔',
          tone: 'warning',
          optional: true,
        };

      return awaiting ?? { text: 'auto-merge set', tone: 'success', optional: true };
    }
  }

  if (request.approved || request.approvalRequirementsSatisfied === true) {
    if (canProceedToMerge(request) && !needsApproval(request)) {
      if (hasUnresolvedThreads(request))
        return { text: 'merge blocked', tone: 'warning', optional: true };

      return manualBlockerIndicator(statusBlocker) ?? awaiting;
    }

    return awaiting;
  }

  const missingRules = request.missingRules ?? [];
  const rule = missingRules.find((item) => item.type === 'CODE_OWNER' || item.type === 'REGULAR');

  if (rule)
    return {
      text: rule.type === 'CODE_OWNER' ? 'needs a code owner' : 'needs an approver',
      tone: 'warning',
      optional: true,
    };

  if (request.reviewersComplete && needsApproval(request))
    return { text: 'needs a reviewer', tone: 'muted', optional: true };

  return undefined;
}

export function reviewIndicators(request: GitLabMergeRequest): Indicator[] {
  const count = approvalCount(request);
  const next = waitingOn(request);

  return [
    ...(count ? [count] : []),
    ...(request.changesRequested === true
      ? [{ text: 'changes requested', tone: 'warning' as const, essential: true }]
      : []),
    ...(request.approved && !request.awaitingReviewers.length
      ? [{ text: 'approved', tone: 'success' as const }]
      : []),
    ...(next ? [next] : []),
  ];
}

export function discussionBlocker(request: ReviewRequest): 'threads' | 'none' | undefined {
  if (request.discussionResolutionRequired === false) return 'none';

  if (request.unresolvedThreads > 0)
    return request.discussionResolutionRequired === true ? 'threads' : undefined;

  return request.threadsComplete ? 'none' : undefined;
}

export function mergeBlockedState(request: ReviewRequest): MergeBlockerReason | 'none' | undefined {
  if (request.state !== 'opened' || request.draft) return 'none';
  if (!approvalsComplete(request) || !request.conflictsKnown) return undefined;
  if (isAutomatedReviewRunning(request)) return undefined;

  const satisfied = requestApprovalsSatisfied(request);

  if (!satisfied || request.conflicts || changesRequestedState(request) === true) return 'none';
  if (pipelineFails(request.pipeline) || request.pipeline?.status === 'FAILED') return 'none';

  const forgeBlocker = request.forge === 'gitlab' ? mergeBlocker(request) : undefined;

  return forgeBlocker ?? discussionBlocker(request);
}

export function mergeBlockedReason(request: ReviewRequest): MergeBlockerReason | undefined {
  const state = mergeBlockedState(request);

  return state === 'none' ? undefined : state;
}

export function mergeNextStep(
  request: ReviewRequest,
  options: { canReviewThreads?: boolean } = {},
): MergeNextStep | undefined {
  if (mergeBlockedReason(request) === 'threads') {
    const offerAutoMergeAfterThreads =
      request.forge === 'gitlab' &&
      request.autoMergeEnabled === false &&
      request.mergeTrainIndex == null;
    const base = offerAutoMergeAfterThreads
      ? 'Resolve the blocking threads, then select Set to auto-merge in GitLab when available.'
      : 'Resolve the blocking threads.';
    const shortcut = options.canReviewThreads
      ? ' In /forge-feedback, select the merge-blocked item and choose Review blocking threads.'
      : '';

    return {
      text: offerAutoMergeAfterThreads ? 'resolve threads → Set to auto-merge' : 'resolve threads',
      compact: offerAutoMergeAfterThreads ? 'threads → auto-merge' : 'resolve threads',
      tone: 'warning',
      essential: true,
      detail: `${base}${shortcut}`,
    };
  }

  switch (requestReadyToMergeState(request)) {
    case 'auto-merge':
      return {
        text: 'Set to auto-merge',
        tone: 'warning',
        essential: true,
        url: request.url,
        detail: 'Open the merge request in GitLab and select Set to auto-merge.',
      };
    case 'merge':
      return {
        text: 'ready to merge',
        tone: 'warning',
        essential: true,
        url: request.url,
        detail: 'Open the merge request in GitLab and select Merge.',
      };
    case 'maintainer-merge':
      return {
        text: 'ready for maintainer merge',
        compact: 'needs maintainer merge',
        tone: 'warning',
        essential: true,
        url: request.url,
        detail:
          'All merge requirements are met, but your account does not have permission to merge. Ask a maintainer to merge it.',
      };
    default:
      return undefined;
  }
}

export function newestRequestsFirst(requests: readonly ReviewRequest[]): ReviewRequest[] {
  return requests
    .map((request) => {
      const updatedAt = Date.parse(request.updatedAt ?? '');

      return { request, updatedAt: Number.isNaN(updatedAt) ? Number.MIN_SAFE_INTEGER : updatedAt };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ request }) => request);
}

export function approvalDetails(request: ReviewRequest): string[] {
  const noun = forgeNoun(request.forge);
  const ci = forgeCiNoun(request.forge);
  const details: string[] = [];

  if (request.draft) details.push(`The ${noun} is still a draft.`);
  if (request.conflicts && request.conflictsKnown) details.push(`The ${noun} has merge conflicts.`);
  else if (!request.conflictsKnown)
    details.push(`The ${noun} mergeability is still being checked.`);
  if (request.unresolvedThreads > 0 || request.threadsComplete === false) {
    const singular = request.unresolvedThreads === 1 && request.threadsComplete !== false;

    details.push(
      `${request.unresolvedThreads}${request.threadsComplete === false ? '+' : ''} unresolved thread${singular ? ' remains' : 's remain'}.`,
    );
  }

  if (request.awaitingReviewers?.length) {
    details.push(
      `Still awaiting review from ${request.awaitingReviewers.map((username) => `@${username}`).join(', ')}.`,
    );
  }

  if (hasRequestedChanges(request) === true) {
    details.push('A reviewer requested changes.');
  }

  if (request.reviewersComplete === false) {
    details.push('Reviewer list is incomplete.');
  }

  if (request.approvalsComplete === false) {
    details.push('Approval list is incomplete.');
  }

  if (request.pipeline) {
    if (pipelineFails(request.pipeline)) details.push(`The ${ci} has failed jobs.`);
    else if (pipelineRunning(request.pipeline)) details.push(`The ${ci} is still running.`);
  }

  return details;
}

export function approvalStatusData(
  request: ReviewRequest,
  approvers: readonly ReviewerApproval[],
  unresolvedDiscussions?: readonly UnresolvedDiscussion[],
) {
  const details = approvalDetails(request);
  const completeApprovals = approvalsComplete(request);
  const sortedApprovers = [...approvers]
    .map((entry) => ({
      username: entry.username,
      kind: approverKind(entry),
      ...(entry.id ? { id: entry.id } : {}),
      ...(entry.bot ? { bot: true } : {}),
      ...(entry.automated ? { automated: true } : {}),
      ...(entry.reviewID ? { reviewID: entry.reviewID } : {}),
    }))
    .sort((a, b) =>
      `${a.id ?? ''}\0${a.username.toLowerCase()}`.localeCompare(
        `${b.id ?? ''}\0${b.username.toLowerCase()}`,
      ),
    );

  return {
    url: request.url,
    title: request.title,
    state: request.state,
    draft: request.draft,
    ...(request.headSha ? { headSha: request.headSha } : {}),
    conflicts: request.conflictsKnown ? request.conflicts : 'unknown',
    unresolvedThreads: request.unresolvedThreads,
    threadsComplete: request.threadsComplete,
    awaitingReviewers: request.reviewersComplete ? request.awaitingReviewers : 'unknown',
    awaitingReviewersScope: 'humans',
    reviewersComplete: request.reviewersComplete,
    approvalsComplete: completeApprovals,
    approved: completeApprovals ? request.approved : 'unknown',
    changesRequested: hasRequestedChanges(request) ?? 'unknown',
    ...forgeApprovalStatus(request),
    ...(request.pipeline
      ? {
          pipeline: {
            ...(request.pipeline.id ? { id: request.pipeline.id } : {}),
            status: request.pipeline.status,
            label: request.pipeline.label,
            ...(request.pipeline.running === undefined
              ? {}
              : { running: request.pipeline.running }),
            ...(request.pipeline.failedJobs?.length
              ? { failedJobs: request.pipeline.failedJobs.length }
              : {}),
            ...(request.pipeline.failedJobsComplete === undefined
              ? {}
              : { failedJobsComplete: request.pipeline.failedJobsComplete }),
          },
        }
      : {}),
    approvers: sortedApprovers,
    ...(unresolvedDiscussions === undefined
      ? {}
      : {
          unresolvedDiscussions: unresolvedDiscussions.map((discussion) => ({
            id: discussion.id,
            ...(discussion.incomplete ? { skipped: 'Complete replies could not be verified' } : {}),
            ...(discussion.url ? { url: discussion.url } : {}),
            notes: (discussion.incomplete ? [] : discussion.notes).map((note) => ({
              id: note.id,
              ...(note.url ? { url: note.url } : {}),
              username: note.username,
              bot: note.bot,
              body: note.body,
              ...(note.createdAt ? { createdAt: note.createdAt } : {}),
              ...(note.path ? { path: note.path } : {}),
              ...(note.line === undefined ? {} : { line: note.line }),
            })),
          })),
        }),
    ...(details.length ? { details } : {}),
  };
}
