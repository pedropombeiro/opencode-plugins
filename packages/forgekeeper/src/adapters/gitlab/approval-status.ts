import {
  approversOf,
  awaitingText,
  humanize,
  type GitLabMergeRequest,
  type Indicator,
  type MergeBlockerReason,
} from '../../forge';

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
    request.unresolvedThreads > 0 ||
    request.threadsComplete === false ||
    request.mergeStatus === 'DISCUSSIONS_NOT_RESOLVED'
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
  if (needsApproval(request) || request.approvalRequirementsSatisfied === false) return false;
  if (request.approved) return true;
  return (
    request.approvalRequirementsSatisfied === true &&
    (request.hasApprovals === true || request.autoMergeEnabled === true)
  );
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
  if (request.awaitingReviewers.length)
    return { text: awaitingText(request.awaitingReviewers), tone: 'muted' };
  if (request.draft) return undefined;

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
      return { text: 'auto-merge set', tone: 'success', optional: true };
    }
  }

  if (request.approved || request.approvalRequirementsSatisfied === true) {
    if (canProceedToMerge(request) && !needsApproval(request)) {
      return manualBlockerIndicator(statusBlocker);
    }
    return undefined;
  }
  const missingRules = request.missingRules ?? [];
  const rule = missingRules.find((rule) => rule.type === 'CODE_OWNER' || rule.type === 'REGULAR');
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
    ...(request.approved && !request.awaitingReviewers.length
      ? [{ text: 'approved', tone: 'success' as const }]
      : []),
    ...(next ? [next] : []),
  ];
}
