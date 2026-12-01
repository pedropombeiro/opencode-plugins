import { matchesApproval } from './approval-watch';
import { isReviewRequest, type FeedbackItem } from './feedback-inbox';
import {
  approvalsComplete,
  approversOf,
  changeRequestersComplete,
  changeRequestersOf,
  changesRequestedState,
  pipelineFails,
  type ChangeRequester,
  type FeedbackSnapshot,
} from './forge';
import { mergeBlockedState, traitsOf } from './forges';
import type { Lookup } from './store';
import { commentIDsOf } from './summary-delivery';

const SETTLEABLE_KINDS = new Set<FeedbackItem['kind']>([
  'conflict',
  'ci-failed',
  'changes-requested',
  'merge-blocked',
  'ready-to-merge',
  'approval',
]);

function matchesChangeRequest(
  item: Pick<FeedbackItem, 'reviewers' | 'requesterID' | 'changeReviewID'>,
  requester: ChangeRequester,
): boolean {
  const accountMatch =
    item.requesterID && requester.id
      ? requester.id === item.requesterID
      : !!item.reviewers?.some((name) => name.toLowerCase() === requester.username.toLowerCase());
  if (!accountMatch) return false;
  if (item.changeReviewID && requester.reviewID !== item.changeReviewID) return false;
  return true;
}

export function settledFeedback(
  item: Pick<
    FeedbackItem,
    | 'url'
    | 'kind'
    | 'mergeBlocker'
    | 'readyMode'
    | 'pipeline'
    | 'reviewers'
    | 'requesterID'
    | 'changeReviewID'
    | 'approverID'
    | 'approvalToken'
    | 'approverKind'
  >,
  lookup: Lookup | undefined,
): boolean {
  if (!SETTLEABLE_KINDS.has(item.kind)) return false;
  const request =
    lookup?.kind === 'found' ? lookup.requests.find((entry) => entry.url === item.url) : undefined;
  if (!request) return false;
  if (request.state !== 'opened') return true;
  if (item.kind === 'ready-to-merge') {
    const state = traitsOf(request).readyToMergeState?.(request);
    if (state !== undefined) return state !== (item.readyMode ?? 'auto-merge');
    return traitsOf(request).readyToMerge?.(request) === false;
  }
  if (item.kind === 'conflict') return request.conflictsKnown && !request.conflicts;
  if (item.kind === 'changes-requested') {
    if (changesRequestedState(request) === false) return true;
    if (!item.reviewers?.length) return false;
    if (!changeRequestersComplete(request)) return false;
    return !(changeRequestersOf(request) ?? []).some((requester) =>
      matchesChangeRequest(item, requester),
    );
  }
  if (item.kind === 'merge-blocked') {
    const state = mergeBlockedState(request);
    return state !== undefined && state !== (item.mergeBlocker ?? 'threads');
  }
  if (item.kind === 'approval') {
    if (!approvalsComplete(request) || !item.reviewers?.length) return false;
    return !approversOf(request).some((approver) => matchesApproval(item, approver));
  }
  const pipeline = request.pipeline;
  return !!pipeline?.id && (pipeline.id !== item.pipeline || !pipelineFails(pipeline));
}

export function resolvedFeedback(url: string, snapshot: FeedbackSnapshot) {
  const resolved = new Set(
    snapshot.comments.filter((comment) => comment.resolved).map((comment) => comment.id),
  );
  return (item: FeedbackItem): boolean => {
    // A review request's comments are context, which stays useful once the
    // author resolves their threads.
    if (!snapshot.complete || item.url !== url || isReviewRequest(item)) return false;
    const ids = commentIDsOf(item);
    return ids.length > 0 && ids.every((id) => resolved.has(id));
  };
}

export function closedFeedback(lookup: Lookup) {
  const closed = new Set(
    lookup.kind === 'found'
      ? lookup.requests
          .filter((request) => request.state !== 'opened')
          .map((request) => request.url)
      : [],
  );
  const merged = new Set(
    lookup.kind === 'found'
      ? lookup.requests
          .filter((request) => request.state === 'merged')
          .map((request) => request.url)
      : [],
  );
  return (item: FeedbackItem) =>
    item.kind !== 'merged' &&
    closed.has(item.url) &&
    !(item.kind === 'issue-outdated' && merged.has(item.url));
}
