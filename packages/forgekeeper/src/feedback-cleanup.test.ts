import { describe, expect, test } from 'bun:test';
import {
  feedbackProgress,
  isWaitingForReviewer,
  resolvedFeedback,
  settledFeedback,
} from './feedback-cleanup';
import type { FeedbackItem } from './feedback-inbox';
import type {
  FeedbackSnapshot,
  GitHubPullRequest,
  GitLabMergeRequest,
  ReviewComment,
  ReviewRequestHistory,
} from './forge';

const mrUrl = 'https://gitlab.com/group/project/-/merge_requests/1';
const prUrl = 'https://github.com/acme/app/pull/1';

const itemOf = (commentIDs: string[], overrides: Partial<FeedbackItem> = {}): FeedbackItem => ({
  id: 'batch-1',
  sessionID: 'one',
  url: mrUrl,
  title: 'New review feedback on !1',
  links: commentIDs.map((id) => `${mrUrl}#note_${id}`),
  commentIDs,
  at: 1000,
  ...overrides,
});

const commentOf = (id: string, overrides: Partial<ReviewComment> = {}): ReviewComment => ({
  id,
  order: Number(id) || 1,
  url: `${mrUrl}#note_${id}`,
  editedAt: (Number(id) || 1) * 1000,
  resolved: false,
  resolvable: true,
  bot: false,
  authorID: `user-${id}`,
  username: `reviewer-${id}`,
  discussionID: `d-${id}`,
  ...overrides,
});

const mrRequest = (overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({
  forge: 'gitlab',
  iid: '1',
  title: 'MR 1',
  url: mrUrl,
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: false,
  hasApprovals: false,
  approvalRequirementsSatisfied: false,
  awaitingReviewers: [],
  reviewersComplete: true,
  targetProject: 'group/project',
  targetBranch: 'main',
  unresolvedThreads: 1,
  threadsComplete: true,
  ...overrides,
});

const prRequest = (overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest => ({
  forge: 'github',
  iid: '1',
  title: 'PR 1',
  url: prUrl,
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: false,
  awaitingReviewers: [],
  reviewersComplete: true,
  targetProject: 'acme/app',
  targetBranch: 'main',
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

describe('feedbackProgress and isWaitingForReviewer', () => {
  test('omits progress when any batch comment is outside the fetch window', () => {
    const item = itemOf(['10', '20']);
    const snapshot: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [commentOf('20', { resolved: true })],
    };

    expect(feedbackProgress(item, snapshot)).toBeUndefined();
    expect(resolvedFeedback(mrUrl, snapshot)(item)).toBe(false);
  });

  test('tracks a 3-thread lifecycle through partial resolution, reviewer handoff, reply, and final resolution', () => {
    const item = itemOf(['10', '20', '30']);
    const c1 = commentOf('10', { username: 'alice', resolved: true });
    const c2 = commentOf('20', { username: 'bob', resolved: true });
    const c3 = commentOf('30', { username: 'carol', resolved: false, editedAt: 30_000 });

    const snapshot1: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [c1, c2, c3],
    };
    const historyNone: ReviewRequestHistory = {
      complete: true,
      viewerID: 'viewer',
      newest: 30,
      requests: [],
    };
    const mrAwaitingCarol = mrRequest({ awaitingReviewers: ['carol'] });

    // 2 of 3 threads resolved; carol has not been re-requested yet.
    expect(feedbackProgress(item, snapshot1)).toEqual({
      resolvedThreads: 2,
      totalThreads: 3,
    });
    expect(isWaitingForReviewer(item, snapshot1, historyNone, mrAwaitingCarol)).toBe(false);
    expect(resolvedFeedback(mrUrl, snapshot1)(item)).toBe(false);

    // Viewer explicitly re-requests review from @carol after note 30.
    const historyRequested: ReviewRequestHistory = {
      complete: true,
      viewerID: 'viewer',
      newest: 35,
      requests: [],
      outgoing: [{ order: 35, at: 35_000, reviewers: ['carol'] }],
    };

    expect(isWaitingForReviewer(item, snapshot1, historyRequested, mrAwaitingCarol)).toBe(true);

    // If carol already finished her review (no longer in awaitingReviewers when reviewersComplete), not waiting.
    expect(
      isWaitingForReviewer(item, snapshot1, historyRequested, mrRequest({ awaitingReviewers: [] })),
    ).toBe(false);

    // Carol replies in the same discussion thread after note 35 -> back to Needs attention.
    const replyFromCarol = commentOf('40', {
      username: 'carol',
      authorID: 'user-30',
      discussionID: 'd-30',
      resolved: false,
      editedAt: 40_000,
    });
    const snapshotWithReply: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [c1, c2, c3, replyFromCarol],
    };

    expect(isWaitingForReviewer(item, snapshotWithReply, historyRequested, mrAwaitingCarol)).toBe(
      false,
    );

    // 3rd thread is finally resolved -> resolvedFeedback prunes the item.
    const snapshotAllResolved: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [c1, c2, { ...c3, resolved: true }],
    };

    expect(resolvedFeedback(mrUrl, snapshotAllResolved)(item)).toBe(true);
  });

  test('tracks standalone comments separately in mixed batches and never auto-prunes them when threads resolve', () => {
    const item = itemOf(['10', '20']);
    const inline = commentOf('10', { resolved: true, resolvable: true, discussionID: 'd-10' });
    const standalone = commentOf('20', {
      resolved: false,
      resolvable: false,
      discussionID: undefined,
    });
    const snapshot: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [inline, standalone],
    };

    expect(feedbackProgress(item, snapshot)).toEqual({
      resolvedThreads: 1,
      totalThreads: 1,
      standaloneComments: 1,
    });
    expect(resolvedFeedback(mrUrl, snapshot)(item)).toBe(false);
  });

  test('stays in active attention when only one of two unresolved reviewers was re-requested', () => {
    const item = itemOf(['10', '20']);
    const c1 = commentOf('10', { username: 'alice', resolved: false, editedAt: 10_000 });
    const c2 = commentOf('20', { username: 'bob', resolved: false, editedAt: 20_000 });
    const snapshot: FeedbackSnapshot = {
      complete: true,
      viewerID: 'viewer',
      comments: [c1, c2],
    };
    const history: ReviewRequestHistory = {
      complete: true,
      viewerID: 'viewer',
      newest: 25,
      requests: [],
      outgoing: [{ order: 25, at: 25_000, reviewers: ['alice'] }],
    };

    expect(
      isWaitingForReviewer(
        item,
        snapshot,
        history,
        mrRequest({ awaitingReviewers: ['alice', 'bob'] }),
      ),
    ).toBe(false);
  });
});

describe('settledFeedback for dismissed Copilot reviews', () => {
  test('prunes only when the exact copilotReviewID is dismissed', () => {
    const copilotItem: FeedbackItem = {
      id: 'copilot-1',
      sessionID: 'one',
      url: prUrl,
      title: 'Copilot reviewed #1 and left 2 comments',
      links: [prUrl],
      copilotReviewID: 'PRR_1',
      at: 1000,
    };

    // Matching reviewID and dismissed: true -> settled.
    expect(
      settledFeedback(copilotItem, {
        kind: 'found',
        requests: [
          prRequest({
            copilotReview: { requested: false, reviewID: 'PRR_1', comments: 2, dismissed: true },
          }),
        ],
      }),
    ).toBe(true);

    // Matching reviewID but not dismissed -> not settled.
    expect(
      settledFeedback(copilotItem, {
        kind: 'found',
        requests: [
          prRequest({
            copilotReview: { requested: false, reviewID: 'PRR_1', comments: 2 },
          }),
        ],
      }),
    ).toBe(false);

    // Newer clean Copilot review with a different reviewID -> not settled.
    expect(
      settledFeedback(copilotItem, {
        kind: 'found',
        requests: [
          prRequest({
            copilotReview: { requested: false, reviewID: 'PRR_2', comments: 0, dismissed: true },
          }),
        ],
      }),
    ).toBe(false);
  });
});
