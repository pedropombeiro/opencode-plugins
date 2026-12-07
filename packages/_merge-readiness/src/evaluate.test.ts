import { describe, expect, test } from 'bun:test';
import { evaluateMergeReadiness, resolveViewerContext } from './evaluate.ts';
import type { GitHubPullRequest, GitLabMergeRequest, UnresolvedDiscussion } from './types.ts';

const gitlabMr = (overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({
  forge: 'gitlab',
  iid: '42',
  title: 'Extract merge readiness',
  url: 'https://gitlab.com/group/project/-/merge_requests/42',
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: true,
  hasApprovals: true,
  approvalRequirementsSatisfied: true,
  awaitingReviewers: [],
  pendingHumanReviewers: [],
  reviewersComplete: true,
  approvalsComplete: true,
  authorID: 'gid://gitlab/User/1',
  reviewerIDs: ['gid://gitlab/User/2'],
  approvers: [{ id: 'gid://gitlab/User/2', username: 'alice' }],
  targetProject: 'group/project',
  targetBranch: 'main',
  sourceProject: 'group/project',
  sourceBranch: 'feat/readiness',
  headSha: 'abc123',
  autoMergeEnabled: false,
  autoMergeAvailable: true,
  canMerge: true,
  mergeStatus: 'MERGEABLE',
  pipeline: { status: 'SUCCESS', label: 'passed' },
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

const githubPr = (overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest => ({
  forge: 'github',
  iid: '99',
  title: 'Extract merge readiness',
  url: 'https://github.com/owner/repo/pull/99',
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: true,
  reviewDecision: 'APPROVED',
  awaitingReviewers: [],
  pendingHumanReviewers: [],
  reviewersComplete: true,
  approvalsComplete: true,
  authorID: 'U_AUTHOR',
  reviewerIDs: ['U_REVIEWER'],
  approvers: [{ id: 'U_REVIEWER', username: 'alice' }],
  targetProject: 'owner/repo',
  targetBranch: 'main',
  sourceProject: 'owner/repo',
  sourceBranch: 'feat/readiness',
  headSha: 'def456',
  pipeline: { status: 'SUCCESS', label: '2 checks passed' },
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

describe('canMergeNow vs canEnableAutoMerge and indeterminate stage', () => {
  test('GitLab MERGEABLE with canMerge=true sets both canMergeNow and canEnableAutoMerge', () => {
    const result = evaluateMergeReadiness(gitlabMr(), {
      viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
    });

    expect(result.stage).toBe('ready');
    expect(result.canMergeNow).toBe(true);
    expect(result.canEnableAutoMerge).toBe(true);
    expect(result.todos.map((todo) => todo.code)).toEqual(['ready-to-merge']);
  });

  test('GitLab CI_STILL_RUNNING with autoMergeAvailable=true sets canEnableAutoMerge=true and canMergeNow=false', () => {
    const result = evaluateMergeReadiness(
      gitlabMr({
        mergeStatus: 'CI_STILL_RUNNING',
        pipeline: { status: 'RUNNING', label: 'running' },
        autoMergeAvailable: true,
        canMerge: true,
      }),
      { viewer: { id: 'gid://gitlab/User/1', username: 'pedro' } },
    );

    expect(result.stage).toBe('ready');
    expect(result.canMergeNow).toBe(false);
    expect(result.canEnableAutoMerge).toBe(true);
    expect(result.todos.find((todo) => todo.code === 'ready-to-auto-merge')).toBeDefined();
    expect(result.todos.find((todo) => todo.code === 'ci-running')?.blocking).toBe(false);
  });

  test('GitLab MERGEABLE with unread canMerge or different viewer reports canMergeNow=unknown', () => {
    const unread = evaluateMergeReadiness(gitlabMr({ canMerge: undefined }), {
      viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
    });

    expect(unread.stage).toBe('ready');
    expect(unread.canMergeNow).toBe('unknown');
    expect(unread.canEnableAutoMerge).toBe(true);

    const otherViewer = evaluateMergeReadiness(gitlabMr({ canMerge: true }), {
      viewer: { id: 'gid://gitlab/User/2', username: 'alice' },
      viewerMatchesAuthenticated: false,
    });

    expect(otherViewer.canMergeNow).toBe('unknown');
    expect(otherViewer.canEnableAutoMerge).toBe('unknown');
  });

  test('GitHub open and green reports canMergeNow=unknown and canEnableAutoMerge=unknown', () => {
    const green = evaluateMergeReadiness(githubPr(), {
      viewer: { id: 'U_AUTHOR', username: 'pedro' },
    });

    expect(green.stage).toBe('ready');
    expect(green.canMergeNow).toBe('unknown');
    expect(green.canEnableAutoMerge).toBe('unknown');

    const pending = evaluateMergeReadiness(
      githubPr({ pipeline: { status: 'PENDING', label: '1 check pending' } }),
      { viewer: { id: 'U_AUTHOR', username: 'pedro' } },
    );

    expect(pending.stage).toBe('waiting-on-ci');
    expect(pending.canMergeNow).toBe(false);
    expect(pending.canEnableAutoMerge).toBe('unknown');
  });

  test('reports stage=indeterminate when data is partial and no hard blocker is observed', () => {
    const partialThreads = evaluateMergeReadiness(gitlabMr({ threadsComplete: false }));

    expect(partialThreads.stage).toBe('indeterminate');
    expect(partialThreads.completeness.complete).toBe(false);
    expect(partialThreads.completeness.threadsComplete).toBe(false);
    expect(partialThreads.canMergeNow).toBe('unknown');
    expect(partialThreads.canEnableAutoMerge).toBe('unknown');

    const unknownConflicts = evaluateMergeReadiness(githubPr({ conflictsKnown: false }));

    expect(unknownConflicts.stage).toBe('indeterminate');
    expect(unknownConflicts.completeness.conflictsKnown).toBe(false);

    const unknownThreadPolicy = evaluateMergeReadiness(
      githubPr({ unresolvedThreads: 1, discussionResolutionRequired: undefined }),
    );

    expect(unknownThreadPolicy.stage).toBe('indeterminate');
    expect(unknownThreadPolicy.completeness.discussionResolutionKnown).toBe(false);
  });
});

describe('verified viewer facts vs presentation perspective', () => {
  test('reserves "Your review is requested" for verified pending human reviewers only', () => {
    // GitHub team name matches viewer username, but pendingHumanReviewers has no human entry
    const teamOnly = evaluateMergeReadiness(
      githubPr({
        approved: false,
        reviewDecision: 'REVIEW_REQUIRED',
        awaitingReviewers: ['platform-team'],
        pendingHumanReviewers: [],
        reviewerIDs: ['U_PAST'],
      }),
      { viewer: { id: 'U_PAST', username: 'platform-team' } },
    );

    expect(teamOnly.viewer.isRequestedReviewer).toBe(false);
    expect(teamOnly.perspective).toBe('reviewer');
    expect(teamOnly.todos.find((todo) => todo.code === 'awaiting-review')?.summary).not.toBe(
      'Your review is requested',
    );
    expect(teamOnly.todos.find((todo) => todo.code === 'awaiting-review')?.actionableByViewer).toBe(
      false,
    );

    // Verified pending human reviewer DOES receive "Your review is requested"
    const pendingHuman = evaluateMergeReadiness(
      githubPr({
        approved: false,
        reviewDecision: 'REVIEW_REQUIRED',
        awaitingReviewers: ['bob', 'carol'],
        pendingHumanReviewers: [
          { id: 'U_BOB', username: 'bob' },
          { id: 'U_CAROL', username: 'carol' },
        ],
      }),
      { viewer: { id: 'U_BOB', username: 'bob' } },
    );

    expect(pendingHuman.viewer.isRequestedReviewer).toBe(true);
    expect(pendingHuman.perspective).toBe('reviewer');
    const reviewTodo = pendingHuman.todos.find((todo) => todo.code === 'awaiting-review');

    expect(reviewTodo?.summary).toBe('Your review is requested');
    expect(reviewTodo?.actionableByViewer).toBe(true);
    expect(reviewTodo?.detail).toBe('Also awaiting @carol');
  });

  test('GitLab missingRules uses conservative contribution wording unless remaining is known to be 1', () => {
    const multiRequired = evaluateMergeReadiness(
      gitlabMr({
        approved: false,
        approvalRequirementsSatisfied: false,
        approvalsLeft: 2,
        missingRules: [
          {
            name: 'Backend Maintainers',
            required: 2,
            type: 'REGULAR',
            eligibleReviewers: ['carol'],
            eligible: ['carol', 'dave'],
            eligibleCount: 5,
          },
        ],
      }),
      { viewer: { id: 'gid://gitlab/User/3', username: 'carol' } },
    );

    expect(multiRequired.viewer.eligibleForMissingRules).toEqual(['Backend Maintainers']);
    const multiTodo = multiRequired.todos.find((todo) => todo.code === 'missing-approval-rule');

    expect(multiTodo?.summary).toBe('You can contribute an approval for rule: Backend Maintainers');
    expect(multiTodo?.actionableByViewer).toBe(true);

    const singleRequired = evaluateMergeReadiness(
      gitlabMr({
        approved: false,
        approvalRequirementsSatisfied: false,
        approvalsLeft: 1,
        missingRules: [
          {
            name: 'Code Owners',
            required: 1,
            type: 'CODE_OWNER',
            eligibleReviewers: ['carol'],
            eligible: ['carol'],
            eligibleCount: 1,
          },
        ],
      }),
      { viewer: { id: 'gid://gitlab/User/3', username: 'carol' } },
    );

    expect(
      singleRequired.todos.find((todo) => todo.code === 'missing-approval-rule')?.summary,
    ).toBe('Your approval can satisfy rule: Code Owners');
  });

  test('passing role without a verified viewer tailors wording but sets actionableByViewer=unknown', () => {
    const asAuthor = evaluateMergeReadiness(
      gitlabMr({
        draft: true,
        conflicts: true,
        pipeline: { status: 'FAILED', label: 'failed', failedJobs: [{ name: 'rspec' }] },
      }),
      { role: 'author' },
    );

    expect(asAuthor.perspective).toBe('author');
    expect(asAuthor.viewer.verified).toBe(false);
    expect(asAuthor.todos.find((todo) => todo.code === 'draft')?.summary).toBe(
      'Mark MR as ready for review',
    );
    expect(asAuthor.todos.find((todo) => todo.code === 'draft')?.actionableByViewer).toBe(
      'unknown',
    );
    expect(asAuthor.todos.find((todo) => todo.code === 'conflicts')?.actionableByViewer).toBe(
      'unknown',
    );
    expect(asAuthor.todos.find((todo) => todo.code === 'ci-failed')?.actionableByViewer).toBe(
      'unknown',
    );

    const asReviewer = evaluateMergeReadiness(
      gitlabMr({
        approved: false,
        approvalRequirementsSatisfied: false,
        awaitingReviewers: ['alice'],
      }),
      { role: 'reviewer' },
    );

    expect(asReviewer.perspective).toBe('reviewer');
    expect(asReviewer.viewer.verified).toBe(false);
    expect(
      asReviewer.todos.find((todo) => todo.code === 'awaiting-review')?.actionableByViewer,
    ).toBe('unknown');
    expect(asReviewer.todos.find((todo) => todo.code === 'awaiting-review')?.summary).not.toBe(
      'Your review is requested',
    );
  });

  test('resolveViewerContext identifies author, approver, and observer cleanly', () => {
    const author = resolveViewerContext(gitlabMr(), {
      viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
    });

    expect(author.perspective).toBe('author');
    expect(author.viewer.isAuthor).toBe(true);

    const observer = resolveViewerContext(gitlabMr(), {
      viewer: { id: 'gid://gitlab/User/999', username: 'stranger' },
    });

    expect(observer.perspective).toBe('observer');
    expect(observer.viewer.isAuthor).toBe(false);
    expect(observer.viewer.isRequestedReviewer).toBe(false);
    expect(observer.viewer.hasApproved).toBe(false);
  });
});

describe('deep inspection thread completeness and navigation hints', () => {
  test('tracks list completeness separately from per-thread completeness and emits navigation hints only', () => {
    const discussions: UnresolvedDiscussion[] = [
      {
        id: 'd-author-replied',
        url: 'https://gitlab.com/group/project/-/merge_requests/42#note_2',
        notes: [
          {
            id: '1',
            authorID: 'gid://gitlab/User/2',
            username: 'alice',
            bot: false,
            body: 'Could you add a test?',
            path: 'src/evaluate.ts',
            line: 42,
          },
          {
            id: '2',
            authorID: 'gid://gitlab/User/1',
            username: 'pedro',
            bot: false,
            body: 'Done in the latest push!',
          },
        ],
      },
      {
        id: 'd-bot-only',
        url: 'https://gitlab.com/group/project/-/merge_requests/42#note_3',
        notes: [
          {
            id: '3',
            authorID: 'gid://gitlab/User/99',
            username: 'gitlab-bot',
            bot: true,
            body: 'Danger warning',
          },
        ],
      },
      {
        id: 'd-incomplete',
        incomplete: true,
        notes: [],
      },
    ];

    const result = evaluateMergeReadiness(
      gitlabMr({
        mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
        unresolvedThreads: 3,
        discussionResolutionRequired: true,
        threadsComplete: true,
      }),
      {
        tier: 'deep',
        viewer: { id: 'gid://gitlab/User/2', username: 'alice' },
        discussions: { complete: true, items: discussions },
      },
    );

    expect(result.tier).toBe('deep');
    expect(result.stage).toBe('blocked');
    expect(result.completeness.threadsComplete).toBe(true);
    expect(result.completeness.discussionsComplete).toBe(true);
    expect(result.completeness.incompleteThreadCount).toBe(1);
    expect(result.completeness.complete).toBe(true);

    expect(result.threads).toHaveLength(3);
    expect(result.threads?.[0]).toMatchObject({
      id: 'd-author-replied',
      path: 'src/evaluate.ts',
      line: 42,
      incomplete: false,
      allBotNotes: false,
      lastSpeakerRole: 'author',
      lastSpeakerUsername: 'pedro',
      viewerParticipated: true,
      hint: "Inspect the author's reply before resolving or following up.",
    });
    expect(result.threads?.[1]).toMatchObject({
      id: 'd-bot-only',
      incomplete: false,
      allBotNotes: true,
      lastSpeakerRole: 'bot',
      hint: 'Bot-only thread; inspect to see whether it is informational or requires action.',
    });
    expect(result.threads?.[2]).toMatchObject({
      id: 'd-incomplete',
      incomplete: true,
      lastSpeakerRole: 'unknown',
    });
    expect(result.todos.some((todo) => todo.code === 'thread-incomplete')).toBe(true);
  });
});

describe('advisory local checkout drift', () => {
  test('reports local-head-mismatch as non-blocking info without affecting canMergeNow or canEnableAutoMerge', () => {
    const result = evaluateMergeReadiness(gitlabMr({ headSha: 'remote-sha' }), {
      viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
      localHeadSha: 'local-sha',
    });

    expect(result.stage).toBe('ready');
    expect(result.canMergeNow).toBe(true);
    expect(result.canEnableAutoMerge).toBe(true);
    const drift = result.todos.find((todo) => todo.code === 'local-head-mismatch');

    expect(drift).toEqual({
      code: 'local-head-mismatch',
      blocking: false,
      severity: 'info',
      owner: 'author',
      actionableByViewer: true,
      summary: 'Local HEAD differs from the MR head commit (unpushed or not fetched)',
      meta: { localHeadSha: 'local-sha', remoteHeadSha: 'remote-sha' },
    });
  });

  test('omits local-head-mismatch when SHAs match', () => {
    const result = evaluateMergeReadiness(gitlabMr({ headSha: 'same-sha' }), {
      localHeadSha: 'same-sha',
    });

    expect(result.todos.some((todo) => todo.code === 'local-head-mismatch')).toBe(false);
  });
});

describe('non-open and active auto-merge stages', () => {
  test('handles merged, closed, and merge-train / auto-merge-active states', () => {
    expect(evaluateMergeReadiness(gitlabMr({ state: 'merged' })).stage).toBe('merged');
    expect(evaluateMergeReadiness(gitlabMr({ state: 'closed' })).stage).toBe('closed');

    const autoMerge = evaluateMergeReadiness(
      gitlabMr({
        autoMergeEnabled: true,
        mergeStatus: 'CI_STILL_RUNNING',
        pipeline: { status: 'RUNNING', label: 'running' },
      }),
    );

    expect(autoMerge.stage).toBe('auto-merge-active');
    expect(autoMerge.autoMergeActive).toBe(true);
    expect(autoMerge.canMergeNow).toBe(false);
    expect(autoMerge.canEnableAutoMerge).toBe(false);

    const train = evaluateMergeReadiness(gitlabMr({ autoMergeEnabled: true, mergeTrainIndex: 1 }));

    expect(train.stage).toBe('auto-merge-active');
    expect(train.summary).toBe('MR is in the merge train at position 2.');

    const githubAutoMerge = evaluateMergeReadiness(
      githubPr({
        autoMergeEnabled: true,
        pipeline: { status: 'PENDING', label: '1 check pending' },
      }),
    );

    expect(githubAutoMerge.stage).toBe('auto-merge-active');
    expect(githubAutoMerge.autoMergeActive).toBe(true);
    expect(githubAutoMerge.canMergeNow).toBe(false);
    expect(githubAutoMerge.canEnableAutoMerge).toBe(false);
    expect(githubAutoMerge.summary).toBe('Auto-merge is enabled on this PR.');
    expect(githubAutoMerge.facts.autoMergeEnabled).toBe(true);
    expect(githubAutoMerge.todos.find((todo) => todo.code === 'ci-running')?.blocking).toBe(false);
  });
});

describe('evaluator edge cases', () => {
  test('reports cancelled or stale GitHub checks as indeterminate instead of passing', () => {
    const cancelled = evaluateMergeReadiness(
      githubPr({
        pipeline: {
          status: 'CANCELLED',
          label: '1 check cancelled',
          url: 'https://github.com/owner/repo/pull/99/checks',
        },
      }),
      { viewer: { id: 'U_AUTHOR', username: 'pedro' } },
    );

    expect(cancelled.stage).toBe('indeterminate');
    expect(cancelled.canMergeNow).toBe('unknown');
    expect(cancelled.canEnableAutoMerge).toBe('unknown');
    expect(cancelled.summary).toContain('cancelled');
    expect(cancelled.summary).not.toContain('passing checks');
    const todo = cancelled.todos.find((item) => item.code === 'ci-cancelled');

    expect(todo).toMatchObject({
      code: 'ci-cancelled',
      blocking: false,
      severity: 'warning',
      actionableByViewer: true,
      url: 'https://github.com/owner/repo/pull/99/checks',
    });

    const stale = evaluateMergeReadiness(
      githubPr({
        pipeline: { status: 'CANCELLED', label: '1 check stale' },
      }),
    );

    expect(stale.stage).toBe('indeterminate');
    expect(stale.summary).toContain('stale');
    expect(stale.todos.find((item) => item.code === 'ci-cancelled')?.summary).toContain('stale');
  });

  test('keeps optional pending GitLab reviewer non-blocking when approval requirements are satisfied', () => {
    const asAuthor = evaluateMergeReadiness(
      gitlabMr({
        approved: false,
        approvalRequirementsSatisfied: true,
        approvalsLeft: 0,
        missingRules: [],
        mergeStatus: 'MERGEABLE',
        canMerge: true,
        awaitingReviewers: ['bob'],
        pendingHumanReviewers: [{ id: 'gid://gitlab/User/3', username: 'bob' }],
      }),
      { viewer: { id: 'gid://gitlab/User/1', username: 'pedro' } },
    );

    expect(asAuthor.stage).toBe('ready');
    expect(asAuthor.canMergeNow).toBe(true);
    expect(asAuthor.canEnableAutoMerge).toBe(true);
    expect(asAuthor.facts.approvalsSatisfied).toBe(true);
    const authorReviewTodo = asAuthor.todos.find((todo) => todo.code === 'awaiting-review');

    expect(authorReviewTodo).toMatchObject({
      code: 'awaiting-review',
      blocking: false,
      severity: 'info',
      summary: 'Waiting for review from @bob',
      detail: 'Approval requirements are already satisfied',
    });

    const asOptionalReviewer = evaluateMergeReadiness(
      gitlabMr({
        approved: false,
        approvalRequirementsSatisfied: true,
        approvalsLeft: 0,
        missingRules: [],
        mergeStatus: 'MERGEABLE',
        canMerge: true,
        awaitingReviewers: ['bob'],
        pendingHumanReviewers: [{ id: 'gid://gitlab/User/3', username: 'bob' }],
      }),
      { viewer: { id: 'gid://gitlab/User/3', username: 'bob' } },
    );

    expect(asOptionalReviewer.stage).toBe('ready');
    expect(asOptionalReviewer.canMergeNow).toBe(true);
    expect(asOptionalReviewer.perspective).toBe('reviewer');
    expect(asOptionalReviewer.viewer.isRequestedReviewer).toBe(true);
    expect(asOptionalReviewer.todos.find((todo) => todo.code === 'awaiting-review')).toMatchObject({
      blocking: false,
      actionableByViewer: true,
      summary: 'Your review is requested',
      detail: 'Approval requirements are already satisfied',
    });
  });

  test('does not emit needs-reviewer on GitHub PRs when reviewDecision is absent', () => {
    const unprotected = evaluateMergeReadiness(
      githubPr({
        approved: false,
        reviewDecision: undefined,
        awaitingReviewers: [],
        pendingHumanReviewers: [],
        approvers: [],
      }),
      { viewer: { id: 'U_AUTHOR', username: 'pedro' } },
    );

    expect(unprotected.stage).toBe('ready');
    expect(unprotected.facts.approvalsSatisfied).toBe('unknown');
    expect(unprotected.todos.some((todo) => todo.code === 'needs-reviewer')).toBe(false);
    expect(unprotected.summary).not.toContain('approved');

    const reviewRequired = evaluateMergeReadiness(
      githubPr({
        approved: false,
        reviewDecision: 'REVIEW_REQUIRED',
        awaitingReviewers: [],
        pendingHumanReviewers: [],
        approvers: [],
      }),
      { viewer: { id: 'U_AUTHOR', username: 'pedro' } },
    );

    expect(reviewRequired.stage).toBe('needs-review');
    expect(reviewRequired.facts.approvalsSatisfied).toBe(false);
    expect(reviewRequired.todos.find((todo) => todo.code === 'needs-reviewer')).toMatchObject({
      blocking: true,
      summary: 'Request a reviewer to approve this PR',
    });
  });

  test('keeps deep-mode thread completeness hint-only without downgrading mergeable requests', () => {
    const result = evaluateMergeReadiness(
      gitlabMr({
        discussionResolutionRequired: false,
        unresolvedThreads: 35,
        threadsComplete: true,
        mergeStatus: 'MERGEABLE',
        canMerge: true,
        autoMergeAvailable: true,
      }),
      {
        tier: 'deep',
        viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
        discussions: {
          complete: false,
          items: [
            {
              id: 'thread-1',
              incomplete: true,
              notes: [{ id: 'n1', username: 'alice', bot: false, body: 'Nit' }],
            },
          ],
        },
      },
    );

    expect(result.completeness.complete).toBe(true);
    expect(result.completeness.discussionsComplete).toBe(false);
    expect(result.completeness.incompleteThreadCount).toBe(1);
    expect(result.stage).toBe('ready');
    expect(result.canMergeNow).toBe(true);
    expect(
      result.todos.find((todo) => todo.code === 'unresolved-threads-incomplete'),
    ).toMatchObject({ blocking: false });
    expect(result.todos.find((todo) => todo.code === 'thread-incomplete')).toMatchObject({
      blocking: false,
    });
  });

  test('matches author by username when viewer ID is omitted', () => {
    const result = evaluateMergeReadiness(
      gitlabMr({
        authorID: 'gid://gitlab/User/1',
        authorUsername: 'pedro',
        draft: true,
      }),
      { viewer: { username: 'Pedro' } },
    );

    expect(result.viewer.isAuthor).toBe(true);
    expect(result.perspective).toBe('author');
    expect(result.summary).toBe('MR is a draft; mark it ready for review when done.');
  });

  test('explains missing GitLab merge permission when canMerge is false for the authenticated viewer', () => {
    const result = evaluateMergeReadiness(
      gitlabMr({
        mergeStatus: 'MERGEABLE',
        canMerge: false,
        autoMergeAvailable: false,
      }),
      {
        viewer: { id: 'gid://gitlab/User/1', username: 'pedro' },
        viewerMatchesAuthenticated: true,
      },
    );

    expect(result.stage).toBe('ready');
    expect(result.canMergeNow).toBe(false);
    expect(result.canEnableAutoMerge).toBe(false);
    expect(result.summary).toBe(
      'MR meets merge requirements, but the current account does not have permission to merge.',
    );
  });

  test('surfaces unmapped GitLab mergeStatus explicitly instead of claiming incomplete forge data', () => {
    const result = evaluateMergeReadiness(
      gitlabMr({
        mergeStatus: 'LOCKED_PATHS',
        canMerge: false,
      }),
      { viewer: { id: 'gid://gitlab/User/1', username: 'pedro' } },
    );

    expect(result.stage).toBe('indeterminate');
    expect(result.summary).toBe('MR merge status is locked paths.');
  });
});
