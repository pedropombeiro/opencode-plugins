import { expect, test } from 'bun:test';
import type { GitLabMergeRequest } from './forge';
import { cleanupView, feedbackView, statusTitle, statusView } from './gui-views';
import type { FeedbackItem } from './feedback-inbox';
import type { CleanupScanResult } from './session-cleanup';
import type { Snapshot } from './store';

const mr = (overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({
  forge: 'gitlab',
  iid: '4281',
  title: 'Add things',
  url: 'https://gitlab.com/group/project/-/merge_requests/4281',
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
  headSha: 'abc123',
  pipeline: { status: 'SUCCESS', label: 'passed' },
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

const found = (requests: GitLabMergeRequest[]): Snapshot => ({
  lookup: { kind: 'found', explicitTarget: true, requests },
  loading: false,
});

const item = (overrides: Partial<FeedbackItem> = {}): FeedbackItem => ({
  id: 'fb_1',
  sessionID: 'ses_1',
  url: 'https://gitlab.com/group/project/-/merge_requests/4281',
  title: 'New comments',
  links: [],
  at: 1_700_000_000_000,
  ...overrides,
});

test('statusTitle names the request kind', () => {
  expect(statusTitle(found([mr()]), 'gitlab')).toBe('MR status');
  expect(
    statusTitle(
      {
        lookup: {
          kind: 'none',
          reason: 'no-target',
          explicitTarget: false,
          issues: [{ url: 'https://gitlab.com/group/project/-/issues/42', open: true }],
        },
        loading: false,
      },
      'gitlab',
    ),
  ).toBe('Issue status');
});

test('statusView maps a found request into fields', () => {
  const view = statusView(
    found([mr({ unresolvedThreads: 2, threadsComplete: false })]),
    [],
    'gitlab',
  );

  expect(view.title).toBe('MR status');
  expect(view.noun).toBe('MR');
  expect(view.plural).toBe('MRs');
  expect(view.noRequests).toBe(false);

  const request = view.requests[0];

  expect(request.ref).toBe('!4281');
  expect(request.title).toBe('Add things');
  expect(request.url).toBe('https://gitlab.com/group/project/-/merge_requests/4281');
  expect(request.fields).toContainEqual({ label: 'Target', value: 'group/project → main' });
  expect(request.fields).toContainEqual({
    label: 'Unresolved threads',
    value: '2+',
    tone: 'warning',
  });
  expect(request.awaitingReviewers).toEqual([]);
  expect(request.reviewersPartial).toBe(false);
  expect(request.headMismatch).toBe(false);
});

test('statusView flags a head mismatch and an empty lookup', () => {
  const mismatched = statusView(
    {
      lookup: {
        kind: 'found',
        explicitTarget: true,
        repository: {
          source: { host: 'gitlab.com', path: '/repo' },
          branch: 'feature',
          sourceBranch: 'main',
          head: 'other',
          targets: [],
        },
        requests: [mr()],
      },
      loading: false,
    },
    [],
    'gitlab',
  );

  expect(mismatched.requests[0].headMismatch).toBe(true);
  expect(mismatched.repository).toEqual({ path: '/repo', branch: 'feature', pushesTo: 'main' });

  const empty = statusView(
    { lookup: { kind: 'none', reason: 'no-target', explicitTarget: false }, loading: false },
    [],
    'gitlab',
  );

  expect(empty.requests).toEqual([]);
  expect(empty.noRequests).toBe(false);
  expect(empty.fallback).toBeTruthy();
});

test('feedbackView counts unread items and keeps waiting-for-reviewer rows last', () => {
  const view = feedbackView(
    {
      items: [item({ id: 'fb_1' }), item({ id: 'fb_2', read: true, waitingForReviewer: true })],
      paused: true,
    },
    'ses_1',
  );

  expect(view.loaded).toBe(true);
  expect(view.paused).toBe(true);
  expect(view.title).toBe('Review updates (monitoring paused)');
  expect(view.unread).toBe(1);
  expect(view.readCount).toBe(1);
  expect(view.rows.map((row) => row.id)).toEqual(['fb_1', 'fb_2']);
  expect(view.rows[1].facts).toContain('Waiting for reviewer');
  expect(view.confirmAcknowledge?.confirm).toBe('Acknowledge read (1)');
});

test('feedbackView offers actions when the item is actionable', () => {
  const view = feedbackView(
    {
      items: [item({ kind: 'merge-blocked', mergeBlocker: 'threads', canAct: true })],
      paused: false,
    },
    'ses_1',
  );
  const row = view.rows[0];

  expect(row.actions.map((action) => action.id)).toEqual([
    'summarize',
    'act',
    'retry',
    'acknowledge',
  ]);
  expect(row.actions[1].label).toBe('Review blocking threads');
  expect(row.actions[2].confirm?.title).toBe('Retry feedback work?');
});

test('feedbackView reports an unloaded inbox without a confirm', () => {
  const view = feedbackView(undefined, 'ses_1');

  expect(view.loaded).toBe(false);
  expect(view.rows).toEqual([]);
  expect(view.confirmAcknowledge).toBeUndefined();
});

test('cleanupView groups candidates and labels worktrees', () => {
  const view = cleanupView(
    {
      enabled: true,
      skippedErrors: 1,
      candidates: [
        {
          sessionID: 'ses_9',
          title: 'Finished work',
          directory: '/repo',
          reason: 'merged-requests',
          targets: [],
          pendingFeedback: 0,
        },
      ],
      worktrees: [
        {
          directory: '/repo/.forgekeeper/wt-1',
          name: 'wt-1',
          url: 'https://gitlab.com/group/project/-/merge_requests/4281',
          reference: '!4281',
          state: 'merged',
          superseded: false,
          dirtyFiles: 0,
          hasLocalCommits: false,
          extraSessions: [],
          linkedSessionIDs: [],
          reasons: [],
          autoSafe: true,
          removable: true,
        },
      ],
    },
    { loading: false },
    'gitlab',
  );

  expect(view.title).toBe('Clean up finished sessions & worktrees');
  expect(view.canCleanAll).toBe(true);
  expect(view.canRemoveWorktrees).toBe(true);
  expect(view.cleanAllLabel).toBe('Clean up sessions (1)');
  expect(view.groups).toHaveLength(1);
  expect(view.groups[0].rows[0]).toMatchObject({ kind: 'session', key: 'ses_9', removable: true });
  expect(view.worktrees[0]).toMatchObject({ kind: 'worktree', key: '/repo/.forgekeeper/wt-1' });
  // The dialog only shows the fallback when no rows remain, so it stays set.
  expect(view.fallback).toContain('No sessions');
});

test('cleanupView confirms a worktree removal and shows progress', () => {
  const scan: CleanupScanResult = {
    enabled: true,
    skippedErrors: 0,
    candidates: [],
    worktrees: [
      {
        directory: '/repo/.forgekeeper/wt-1',
        name: 'wt-1',
        url: 'https://gitlab.com/group/project/-/merge_requests/4281',
        reference: '!4281',
        state: 'merged',
        superseded: false,
        dirtyFiles: 0,
        hasLocalCommits: false,
        extraSessions: [],
        linkedSessionIDs: [],
        reasons: [],
        autoSafe: true,
        removable: true,
      },
    ],
  };
  const view = cleanupView(
    scan,
    {
      loading: false,
      confirmKey: '/repo/.forgekeeper/wt-1',
      progress: { phase: 'archiving', checked: 1, total: 2 },
      progressPhase: 'cleanup',
      error: 'boom',
    },
    'gitlab',
  );

  expect(view.error).toBe('boom');
  expect(view.confirm?.label).toBe('Remove worktree');
  expect(view.progress).toContain('(1/2)');

  const allConfirm = cleanupView(scan, { loading: false, confirmKey: 'all-worktrees' }, 'gitlab');

  expect(allConfirm.confirm?.label).toBe('Remove 1 worktrees');
});

test('statusView includes nextStep and running automated review when present', () => {
  const view = statusView(
    found([
      mr({
        duoReviewState: 'REVIEW_STARTED',
      }),
      mr({
        iid: '4282',
        url: 'https://gitlab.com/group/project/-/merge_requests/4282',
        approvalRequirementsSatisfied: true,
        autoMergeEnabled: false,
        mergeStatus: 'MERGEABLE',
        canMerge: true,
      }),
    ]),
    [],
    'gitlab',
  );

  expect(view.requests[0].review).toMatchObject({ running: true });
  expect(view.requests[1].nextStep).toMatchObject({
    tone: 'warning',
    url: 'https://gitlab.com/group/project/-/merge_requests/4282',
  });
});

test('cleanupView falls back when nothing is left to clean', () => {
  const enabled = cleanupView(
    { enabled: true, skippedErrors: 0, candidates: [] },
    { loading: false },
    'gitlab',
  );

  expect(enabled.title).toBe('Clean up finished sessions');
  expect(enabled.canCleanAll).toBe(false);
  expect(enabled.cleanAllLabel).toBe('Clean up all (0)');
  expect(enabled.fallback).toContain('No sessions');

  const off = cleanupView(
    { enabled: false, skippedErrors: 0, candidates: [] },
    { loading: false },
    'gitlab',
  );

  expect(off.fallback).toContain('MR status is off');
});
