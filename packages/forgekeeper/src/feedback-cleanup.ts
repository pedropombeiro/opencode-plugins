import { matchesApproval } from './approval-watch';
import { isReviewRequest, type FeedbackItem, type FeedbackProgress } from './feedback-inbox';
import {
  approvalsComplete,
  approversOf,
  changeRequestersComplete,
  changeRequestersOf,
  changesRequestedState,
  pipelineFails,
  type ChangeRequester,
  type FeedbackSnapshot,
  type OutgoingReviewRequest,
  type ReviewComment,
  type ReviewRequest,
  type ReviewRequestHistory,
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
    | 'copilotReviewID'
  >,
  lookup: Lookup | undefined,
): boolean {
  if (!item.kind && item.copilotReviewID) {
    const request =
      lookup?.kind === 'found'
        ? lookup.requests.find((entry) => entry.url === item.url)
        : undefined;

    if (!request) return false;
    if (request.state !== 'opened') return true;

    return (
      request.forge === 'github' &&
      request.copilotReview?.reviewID === item.copilotReviewID &&
      request.copilotReview.dismissed === true
    );
  }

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

export function feedbackProgress(
  item: FeedbackItem,
  snapshot: FeedbackSnapshot,
): FeedbackProgress | undefined {
  if (item.kind) return undefined;

  const ids = commentIDsOf(item);

  if (!ids.length) return undefined;

  const byId = new Map(snapshot.comments.map((comment) => [comment.id, comment]));
  const threads = new Map<string, ReviewComment[]>();
  let standaloneComments = 0;

  for (const id of ids) {
    const comment = byId.get(id);

    // The fetch window may not include every comment in this batch.
    if (!comment) return undefined;

    if (
      comment.resolvable !== false &&
      (comment.resolvable === true || comment.discussionID !== undefined || comment.resolved)
    ) {
      const key = comment.discussionID ?? comment.id;
      const group = threads.get(key) ?? [];

      group.push(comment);
      threads.set(key, group);
    } else if (comment.resolvable === false) {
      standaloneComments++;
    }
  }

  const totalThreads = threads.size;

  if (totalThreads === 0) return undefined;

  let resolvedThreads = 0;

  for (const group of threads.values()) {
    if (group.every((comment) => comment.resolved)) resolvedThreads++;
  }

  return {
    resolvedThreads,
    totalThreads,
    ...(standaloneComments > 0 ? { standaloneComments } : {}),
  };
}

export function isWaitingForReviewer(
  item: FeedbackItem,
  snapshot: FeedbackSnapshot | undefined,
  history: ReviewRequestHistory | undefined,
  request: ReviewRequest | undefined,
): boolean {
  if (item.kind) return false;
  if (request && request.state !== 'opened') return false;
  if (!snapshot?.complete || !history?.complete) return false;

  const ids = commentIDsOf(item);

  if (!ids.length) return false;

  const byId = new Map(snapshot.comments.map((comment) => [comment.id, comment]));
  const matched: ReviewComment[] = [];

  for (const id of ids) {
    const comment = byId.get(id);

    if (!comment) return false;

    matched.push(comment);
  }

  const remaining = matched.filter((comment) => !comment.resolved);

  if (!remaining.length) return false;
  if (remaining.some((comment) => comment.bot)) return false;

  const outgoing = history.outgoing ?? [];

  if (!outgoing.length) return false;

  const viewerID = snapshot.viewerID ?? history.viewerID;
  const byDiscussion = new Map<string, ReviewComment[]>();

  for (const comment of snapshot.comments) {
    if (!comment.discussionID) continue;
    const group = byDiscussion.get(comment.discussionID) ?? [];

    group.push(comment);
    byDiscussion.set(comment.discussionID, group);
  }

  for (const comment of remaining) {
    const reviewer = comment.username.toLowerCase();
    let latestRequest: OutgoingReviewRequest | undefined;

    for (const candidate of outgoing) {
      if (
        candidate.reviewers.some((name) => name.toLowerCase() === reviewer) &&
        (!latestRequest || candidate.order > latestRequest.order)
      ) {
        latestRequest = candidate;
      }
    }

    if (!latestRequest) return false;
    if (latestRequest.order <= comment.order || latestRequest.at < comment.editedAt) return false;

    if (comment.discussionID) {
      const thread = byDiscussion.get(comment.discussionID) ?? [];

      for (const reply of thread) {
        if (viewerID !== undefined && reply.authorID === viewerID) continue;
        if (reply.order > latestRequest.order || reply.editedAt > latestRequest.at) return false;
      }
    }

    if (
      request?.reviewersComplete &&
      !request.awaitingReviewers.some((name) => name.toLowerCase() === reviewer)
    ) {
      return false;
    }
  }

  return true;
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
