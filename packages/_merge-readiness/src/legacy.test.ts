import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import {
  approvalCount,
  approvalDetails,
  approvalsSatisfied,
  approvalStatusData,
  autoMergeCandidate,
  autoMergeDetail,
  discussionBlocker,
  mergeBlockedReason,
  mergeBlockedState,
  mergeBlocker,
  mergeNextStep,
  newestRequestsFirst,
  readyToMerge,
  readyToMergeState,
  requestReadyToMerge,
  requestReadyToMergeState,
  reviewIndicators,
  waitingOn,
} from './legacy.ts';
import type {
  GitHubPullRequest,
  GitLabMergeRequest,
  ReviewerApproval,
  UnresolvedDiscussion,
} from './types.ts';

const gitlabMr = (overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({
  forge: 'gitlab',
  iid: '42',
  title: 'Add readiness engine',
  url: 'https://gitlab.com/group/project/-/merge_requests/42',
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: true,
  hasApprovals: true,
  approvalRequirementsSatisfied: true,
  awaitingReviewers: [],
  reviewersComplete: true,
  approvalsComplete: true,
  targetProject: 'group/project',
  targetBranch: 'main',
  headSha: 'abc123',
  autoMergeEnabled: false,
  autoMergeAvailable: true,
  mergeStatus: 'MERGEABLE',
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

const githubPr = (overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest => ({
  forge: 'github',
  iid: '7',
  title: 'Add readiness engine',
  url: 'https://github.com/owner/repo/pull/7',
  state: 'opened',
  draft: false,
  conflicts: false,
  conflictsKnown: true,
  approved: true,
  reviewDecision: 'APPROVED',
  awaitingReviewers: [],
  reviewersComplete: true,
  approvalsComplete: true,
  targetProject: 'owner/repo',
  targetBranch: 'main',
  headSha: 'def456',
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

const digestOf = (
  request: GitLabMergeRequest | GitHubPullRequest,
  approvers: readonly ReviewerApproval[],
) =>
  createHash('sha256')
    .update(JSON.stringify(approvalStatusData(request, approvers)))
    .digest('hex');

describe('legacy GitLab approval status & readiness projections', () => {
  test('approvalsSatisfied respects missingRules, approvalsLeft, NOT_APPROVED, and approvalRequirementsSatisfied', () => {
    expect(approvalsSatisfied(gitlabMr())).toBe(true);
    expect(
      approvalsSatisfied(
        gitlabMr({
          missingRules: [{ name: 'Code Owners', required: 1, eligibleReviewers: [], eligible: [] }],
        }),
      ),
    ).toBe(false);
    expect(approvalsSatisfied(gitlabMr({ approvalsLeft: 1 }))).toBe(false);
    expect(approvalsSatisfied(gitlabMr({ mergeStatus: 'NOT_APPROVED' }))).toBe(false);
    expect(
      approvalsSatisfied(
        gitlabMr({
          approvalRequirementsSatisfied: true,
          approved: false,
          awaitingReviewers: ['bob'],
        }),
      ),
    ).toBe(true);
    expect(
      approvalsSatisfied(
        gitlabMr({
          approvalRequirementsSatisfied: null,
          approved: true,
          awaitingReviewers: [],
        }),
      ),
    ).toBe(true);
    expect(
      approvalsSatisfied(
        gitlabMr({
          approvalRequirementsSatisfied: null,
          approved: true,
          awaitingReviewers: ['bob'],
        }),
      ),
    ).toBe(false);
  });

  test('mergeBlocker maps GitLab discussion and detailed merge statuses', () => {
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'DISCUSSIONS_NOT_RESOLVED' }))).toBe('threads');
    expect(
      mergeBlocker(gitlabMr({ discussionResolutionRequired: true, unresolvedThreads: 1 })),
    ).toBe('threads');
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'NEED_REBASE' }))).toBe('rebase');
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'JIRA_ASSOCIATION_MISSING' }))).toBe('jira');
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'EXTERNAL_STATUS_CHECKS' }))).toBe('status-checks');
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'BLOCKED_STATUS' }))).toBe('blocked');
    expect(mergeBlocker(gitlabMr({ mergeStatus: 'MERGEABLE' }))).toBeUndefined();
  });

  test('autoMergeCandidate and readyToMerge preserve tri-state transitions across polls (true -> undefined -> true)', () => {
    const ready = gitlabMr({
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
      autoMergeEnabled: false,
      autoMergeAvailable: true,
    });
    const transientUnknown = gitlabMr({
      ...ready,
      conflictsKnown: false,
    });
    const unknownThreads = gitlabMr({
      ...ready,
      threadsComplete: false,
    });
    const unknownAutoMergeAvailability = gitlabMr({
      ...ready,
      autoMergeAvailable: undefined,
    });
    const unavailable = gitlabMr({
      ...ready,
      autoMergeAvailable: false,
    });

    expect(autoMergeCandidate(ready)).toBe(true);
    expect(readyToMerge(ready)).toBe(true);
    expect(readyToMerge(transientUnknown)).toBeUndefined();
    expect(readyToMerge(unknownThreads)).toBeUndefined();
    expect(readyToMerge(unknownAutoMergeAvailability)).toBeUndefined();
    expect(readyToMerge(unavailable)).toBe(false);

    // Simulating lifecycle-watch's `previous?.readyToMerge` retention across true -> undefined -> true:
    const polls = [ready, transientUnknown, ready];
    let remembered: boolean | undefined;
    const emissions: number[] = [];

    for (const [index, poll] of polls.entries()) {
      const observed = readyToMerge(poll);

      if (observed === true && remembered !== true) emissions.push(index);
      remembered = observed ?? remembered;
    }

    expect(emissions).toEqual([0]);
  });

  test('readyToMergeState distinguishes auto-merge, immediate merge, and maintainer-merge for MERGEABLE MRs', () => {
    const base = gitlabMr({
      mergeStatus: 'MERGEABLE',
      pipeline: { status: 'SUCCESS', label: 'passed' },
      autoMergeEnabled: false,
      autoMergeAvailable: undefined,
      canMerge: undefined,
    });

    expect(readyToMergeState({ ...base, autoMergeAvailable: true, canMerge: true })).toBe(
      'auto-merge',
    );
    expect(readyToMergeState({ ...base, autoMergeAvailable: false, canMerge: true })).toBe('merge');
    expect(readyToMerge({ ...base, autoMergeAvailable: false, canMerge: true })).toBe(true);
    expect(readyToMergeState({ ...base, autoMergeAvailable: undefined, canMerge: true })).toBe(
      'merge',
    );
    expect(readyToMergeState({ ...base, autoMergeAvailable: false, canMerge: false })).toBe(
      'maintainer-merge',
    );
    expect(readyToMerge({ ...base, autoMergeAvailable: false, canMerge: false })).toBe(true);
    expect(readyToMergeState({ ...base, autoMergeAvailable: undefined, canMerge: false })).toBe(
      'maintainer-merge',
    );
    expect(readyToMergeState(base)).toBeUndefined();
    expect(readyToMergeState({ ...base, conflictsKnown: false, canMerge: true })).toBeUndefined();

    // CI_STILL_RUNNING still requires an auto-merge strategy.
    const running = gitlabMr({
      ...base,
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
    });

    expect(readyToMergeState({ ...running, autoMergeAvailable: false, canMerge: true })).toBe(
      'none',
    );
    expect(readyToMergeState({ ...running, autoMergeAvailable: false, canMerge: false })).toBe(
      'none',
    );
    expect(readyToMergeState({ ...running, autoMergeAvailable: true, canMerge: true })).toBe(
      'auto-merge',
    );
    expect(requestReadyToMerge({ ...base, autoMergeAvailable: false, canMerge: true })).toBe(true);
    expect(requestReadyToMerge(githubPr())).toBeUndefined();
    expect(requestReadyToMergeState(githubPr())).toBeUndefined();
  });

  test('autoMergeDetail, approvalCount, waitingOn, and reviewIndicators', () => {
    expect(autoMergeDetail(gitlabMr({ autoMergeEnabled: true }))).toBe('Auto-merge: set');
    expect(
      autoMergeDetail(
        gitlabMr({ autoMergeEnabled: true, mergeStatus: 'DISCUSSIONS_NOT_RESOLVED' }),
      ),
    ).toBe('Auto-merge: set (blocked by unresolved threads)');
    expect(autoMergeDetail(gitlabMr({ autoMergeEnabled: true, mergeStatus: 'NEED_REBASE' }))).toBe(
      'Auto-merge: set (blocked: need rebase)',
    );

    expect(
      approvalCount(
        gitlabMr({
          approvalRequirementsSatisfied: false,
          approvalsLeft: 1,
          approvers: [{ username: 'alice' }, { username: 'GitLabDuo', bot: true, automated: true }],
        }),
      ),
    ).toEqual({
      text: '1 approval · 1 more needed',
      compact: '1 ✓ +1',
      tone: 'muted',
      optional: true,
    });
    expect(
      approvalCount(gitlabMr({ approvalRequirementsSatisfied: true, approvalsLeft: 1 })),
    ).toBeUndefined();

    expect(waitingOn(gitlabMr({ mergeTrainIndex: 0 }))).toEqual({
      text: 'merge train #1',
      tone: 'muted',
      optional: true,
    });
    expect(waitingOn(gitlabMr({ autoMergeEnabled: true }))).toEqual({
      text: 'auto-merge set',
      tone: 'success',
      optional: true,
    });
    expect(
      waitingOn(gitlabMr({ autoMergeEnabled: true, mergeStatus: 'DISCUSSIONS_NOT_RESOLVED' })),
    ).toEqual({
      text: 'auto-merge blocked',
      compact: 'auto-merge ⛔',
      tone: 'warning',
      optional: true,
    });
    expect(
      reviewIndicators(
        gitlabMr({ approved: true, awaitingReviewers: [], mergeStatus: 'NEED_REBASE' }),
      ),
    ).toEqual([
      { text: 'approved', tone: 'success' },
      { text: 'needs rebase', tone: 'warning', optional: true },
    ]);
  });
});

describe('legacy mergeBlockedState, mergeBlockedReason, mergeNextStep, and newestRequestsFirst', () => {
  test('discussionBlocker and mergeBlockedState distinguish undefined, none, and blocker reasons', () => {
    expect(
      discussionBlocker(githubPr({ unresolvedThreads: 1, discussionResolutionRequired: true })),
    ).toBe('threads');
    expect(
      discussionBlocker(githubPr({ unresolvedThreads: 1, discussionResolutionRequired: false })),
    ).toBe('none');
    expect(
      discussionBlocker(
        githubPr({ unresolvedThreads: 1, discussionResolutionRequired: undefined }),
      ),
    ).toBeUndefined();
    expect(discussionBlocker(githubPr({ unresolvedThreads: 0, threadsComplete: false }))).toBe(
      undefined,
    );

    expect(mergeBlockedState(gitlabMr({ draft: true }))).toBe('none');
    expect(mergeBlockedState(gitlabMr({ conflictsKnown: false }))).toBeUndefined();
    expect(mergeBlockedState(gitlabMr({ duoReviewState: 'REVIEW_STARTED' }))).toBeUndefined();
    expect(
      mergeBlockedState(githubPr({ copilotReview: { requested: true, comments: 0 } })),
    ).toBeUndefined();
    expect(
      mergeBlockedState(
        gitlabMr({ mergeStatus: 'DISCUSSIONS_NOT_RESOLVED', unresolvedThreads: 1 }),
      ),
    ).toBe('threads');
    expect(
      mergeBlockedReason(gitlabMr({ mergeStatus: 'MERGEABLE', unresolvedThreads: 0 })),
    ).toBeUndefined();

    // Poll sequence threads -> undefined -> threads must not re-emit in lifecycle-watch:
    const blocked = gitlabMr({
      mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
      unresolvedThreads: 1,
      discussionResolutionRequired: true,
    });
    const transient = gitlabMr({ ...blocked, conflictsKnown: false });
    const polls = [blocked, transient, blocked];
    let remembered: ReturnType<typeof mergeBlockedState>;
    const emissions: number[] = [];

    for (const [index, poll] of polls.entries()) {
      const observed = mergeBlockedState(poll);

      if (observed && observed !== 'none' && remembered !== observed) emissions.push(index);
      remembered = observed ?? remembered;
    }

    expect(emissions).toEqual([0]);
  });

  test('mergeNextStep respects canReviewThreads and GitLab auto-merge availability', () => {
    const blockedMr = gitlabMr({
      mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
      unresolvedThreads: 2,
      discussionResolutionRequired: true,
      autoMergeEnabled: false,
    });

    expect(mergeNextStep(blockedMr)).toEqual({
      text: 'resolve threads → Set to auto-merge',
      compact: 'threads → auto-merge',
      tone: 'warning',
      essential: true,
      detail:
        'Resolve the blocking threads, then select Set to auto-merge in GitLab when available.',
    });
    expect(mergeNextStep(blockedMr, { canReviewThreads: true })?.detail).toBe(
      'Resolve the blocking threads, then select Set to auto-merge in GitLab when available. In /forge-feedback, select the merge-blocked item and choose Review blocking threads.',
    );

    const blockedPr = githubPr({
      unresolvedThreads: 1,
      discussionResolutionRequired: true,
    });

    expect(mergeNextStep(blockedPr, { canReviewThreads: false })).toEqual({
      text: 'resolve threads',
      compact: 'resolve threads',
      tone: 'warning',
      essential: true,
      detail: 'Resolve the blocking threads.',
    });

    const readyMr = gitlabMr({ autoMergeEnabled: false, autoMergeAvailable: true });

    expect(mergeNextStep(readyMr)).toEqual({
      text: 'Set to auto-merge',
      tone: 'warning',
      essential: true,
      url: readyMr.url,
      detail: 'Open the merge request in GitLab and select Set to auto-merge.',
    });

    const mergeNowMr = gitlabMr({
      autoMergeEnabled: false,
      autoMergeAvailable: false,
      canMerge: true,
      mergeStatus: 'MERGEABLE',
    });

    expect(mergeNextStep(mergeNowMr)).toEqual({
      text: 'ready to merge',
      tone: 'warning',
      essential: true,
      url: mergeNowMr.url,
      detail: 'Open the merge request in GitLab and select Merge.',
    });

    const maintainerMr = gitlabMr({
      autoMergeEnabled: false,
      autoMergeAvailable: false,
      canMerge: false,
      mergeStatus: 'MERGEABLE',
    });

    expect(mergeNextStep(maintainerMr)).toEqual({
      text: 'ready for maintainer merge',
      compact: 'needs maintainer merge',
      tone: 'warning',
      essential: true,
      url: maintainerMr.url,
      detail:
        'All merge requirements are met, but your account does not have permission to merge. Ask a maintainer to merge it.',
    });

    expect(mergeNextStep(githubPr())).toBeUndefined();
  });

  test('newestRequestsFirst sorts descending by updatedAt with missing timestamps last', () => {
    const older = gitlabMr({ iid: '1', updatedAt: '2026-01-01T00:00:00Z' });
    const newer = gitlabMr({ iid: '2', updatedAt: '2026-02-01T00:00:00Z' });
    const missing = gitlabMr({ iid: '3', updatedAt: undefined });

    expect(newestRequestsFirst([missing, older, newer]).map((item) => item.iid)).toEqual([
      '2',
      '1',
      '3',
    ]);
  });
});

describe('legacy approvalDetails and approvalStatusData serialization', () => {
  test('approvalDetails formats every status line consistently', () => {
    expect(
      approvalDetails(
        gitlabMr({
          draft: true,
          conflicts: true,
          conflictsKnown: true,
          unresolvedThreads: 1,
          threadsComplete: false,
          awaitingReviewers: ['alice', 'bob'],
          changesRequested: true,
          reviewersComplete: false,
          approvalsComplete: false,
          pipeline: { status: 'RUNNING', label: 'running' },
        }),
      ),
    ).toEqual([
      'The MR is still a draft.',
      'The MR has merge conflicts.',
      '1+ unresolved threads remain.',
      'Still awaiting review from @alice, @bob.',
      'A reviewer requested changes.',
      'Reviewer list is incomplete.',
      'Approval list is incomplete.',
      'The pipeline is still running.',
    ]);

    expect(
      approvalDetails(
        githubPr({
          conflictsKnown: false,
          unresolvedThreads: 1,
          threadsComplete: true,
          reviewDecision: 'CHANGES_REQUESTED',
          pipeline: {
            status: 'FAILED',
            label: '1 check failed',
            failedJobs: [{ name: 'test' }],
          },
        }),
      ),
    ).toEqual([
      'The PR mergeability is still being checked.',
      '1 unresolved thread remains.',
      'A reviewer requested changes.',
      'The checks has failed jobs.',
    ]);
  });

  test('approvalStatusData preserves exact key order, unknown sentinels, skipped discussions, and stable digest', () => {
    const request = gitlabMr({
      conflictsKnown: false,
      reviewersComplete: false,
      approvalsComplete: true,
      approvalRequirementsSatisfied: null,
      changesRequested: undefined,
      pipeline: {
        id: 'gid://gitlab/Ci::Pipeline/1',
        status: 'FAILED',
        label: 'failed',
        running: false,
        failedJobs: [{ name: 'rspec' }],
        failedJobsComplete: true,
      },
    });
    const approvers: ReviewerApproval[] = [
      { id: 'gid://gitlab/User/2', username: 'Bob' },
      { username: 'GitLabDuo', bot: true, automated: true },
    ];
    const discussions: UnresolvedDiscussion[] = [
      {
        id: 'd1',
        url: 'https://gitlab.com/group/project/-/merge_requests/42#note_1',
        notes: [
          {
            id: '1',
            url: 'https://gitlab.com/group/project/-/merge_requests/42#note_1',
            username: 'alice',
            bot: false,
            body: 'Please rename this',
            createdAt: '2026-01-01T00:00:00Z',
            path: 'src/index.ts',
            line: 12,
          },
        ],
      },
      {
        id: 'd2',
        incomplete: true,
        notes: [
          {
            id: '2',
            username: 'bob',
            bot: false,
            body: 'Hidden when incomplete',
          },
        ],
      },
    ];

    const data = approvalStatusData(request, approvers, discussions) as Record<string, unknown>;

    expect(Object.keys(data)).toEqual([
      'url',
      'title',
      'state',
      'draft',
      'headSha',
      'conflicts',
      'unresolvedThreads',
      'threadsComplete',
      'awaitingReviewers',
      'awaitingReviewersScope',
      'reviewersComplete',
      'approvalsComplete',
      'approved',
      'changesRequested',
      'approvalRequirementsSatisfied',
      'hasHumanApprovals',
      'mergeStatus',
      'autoMergeEnabled',
      'pipeline',
      'approvers',
      'unresolvedDiscussions',
      'details',
    ]);
    expect(data.conflicts).toBe('unknown');
    expect(data.awaitingReviewers).toBe('unknown');
    expect(data.approved).toBe('unknown');
    expect(data.changesRequested).toBe('unknown');
    expect(data.approvalRequirementsSatisfied).toBe('unknown');
    expect(data.hasHumanApprovals).toBe('unknown');
    expect(data.unresolvedDiscussions).toEqual([
      {
        id: 'd1',
        url: 'https://gitlab.com/group/project/-/merge_requests/42#note_1',
        notes: [
          {
            id: '1',
            url: 'https://gitlab.com/group/project/-/merge_requests/42#note_1',
            username: 'alice',
            bot: false,
            body: 'Please rename this',
            createdAt: '2026-01-01T00:00:00Z',
            path: 'src/index.ts',
            line: 12,
          },
        ],
      },
      {
        id: 'd2',
        skipped: 'Complete replies could not be verified',
        notes: [],
      },
    ]);

    // Adding optional readiness-only fields (like `canMerge`, `authorUsername`, or `pendingHumanReviewers`)
    // must keep the serialized digest byte-identical.
    const baselineDigest = digestOf(request, approvers);
    const enrichedDigest = digestOf(
      {
        ...request,
        canMerge: true,
        authorUsername: 'pedro',
        pendingHumanReviewers: [{ id: 'gid://gitlab/User/3', username: 'carol' }],
      },
      approvers,
    );

    expect(enrichedDigest).toBe(baselineDigest);
  });
});

describe('approvalCount', () => {
  const approver = (username: string) => ({ username });
  const baseMr = (overrides: Partial<GitLabMergeRequest> = {}) =>
    gitlabMr({
      approved: false,
      hasApprovals: false,
      approvalRequirementsSatisfied: false,
      unresolvedThreads: 2,
      approvers: [],
      ...overrides,
    });

  test('counts what is missing', () => {
    expect(approvalCount(baseMr({ approvalsLeft: 2 }))?.text).toBe('2 approvals needed');
    expect(approvalCount(baseMr({ approvalsLeft: 1, approvers: [approver('a')] }))?.text).toBe(
      '1 approval · 1 more needed',
    );
    expect(
      approvalCount(baseMr({ approvalsLeft: 1, approvers: [approver('a'), approver('b')] }))?.text,
    ).toBe('2 approvals · 1 more needed');
  });

  test('ignores bot approvals and says nothing when nothing is missing', () => {
    const bot = { username: 'GitLabDuo', bot: true };

    expect(approvalCount(baseMr({ approvalsLeft: 1, approvers: [bot] }))?.text).toBe(
      '1 approval needed',
    );
    expect(approvalCount(baseMr({ approvalsLeft: 0, approvers: [approver('a')] }))).toBeUndefined();
    expect(approvalCount(baseMr())).toBeUndefined();
  });
});

describe('waitingOn', () => {
  const baseMr = (overrides: Partial<GitLabMergeRequest> = {}) =>
    gitlabMr({
      approved: false,
      hasApprovals: false,
      approvalRequirementsSatisfied: false,
      autoMergeEnabled: undefined,
      autoMergeAvailable: undefined,
      mergeStatus: undefined,
      unresolvedThreads: 2,
      approvers: [],
      ...overrides,
    });
  const rule = (type: string) => ({
    name: 'Maintainers',
    type,
    required: 1,
    eligibleReviewers: [],
    eligible: ['owner'],
  });
  const ready = {
    approved: true,
    approvalRequirementsSatisfied: true,
    unresolvedThreads: 0,
    pipeline: { status: 'SUCCESS', label: 'passed' },
  };
  const noRequiredApprovals = { ...ready, approved: false, approvalsRequired: 0, approvalsLeft: 0 };

  test.each([
    ['needs a reviewer', { approvalsLeft: 1 }],
    ['needs a reviewer', { mergeStatus: 'NOT_APPROVED' }],
    ['awaiting @alice', { awaitingReviewers: ['alice'] }],
    ['needs a code owner', { missingRules: [rule('CODE_OWNER')] }],
    ['needs an approver', { missingRules: [rule('REGULAR')] }],
    ['needs a reviewer', { missingRules: [rule('ANY_APPROVER')] }],
    ['awaiting @alice', { awaitingReviewers: ['alice'], missingRules: [rule('CODE_OWNER')] }],
    ['merge train #1', { ...noRequiredApprovals, mergeTrainIndex: 0 }],
    ['auto-merge set', { ...noRequiredApprovals, autoMergeEnabled: true }],
    [
      'auto-merge set',
      { ...ready, autoMergeEnabled: true, pipeline: { status: 'RUNNING', label: 'running' } },
    ],
    [
      'auto-merge set',
      {
        ...ready,
        autoMergeEnabled: true,
        pipeline: { status: 'SUCCESS', label: 'passed with warnings' },
      },
    ],
    [
      'auto-merge blocked',
      {
        ...ready,
        autoMergeEnabled: true,
        unresolvedThreads: 1,
        discussionResolutionRequired: true,
        awaitingReviewers: ['optional'],
      },
    ],
    ['auto-merge set', { ...ready, autoMergeEnabled: true, unresolvedThreads: 1 }],
    [
      'auto-merge blocked',
      { ...ready, autoMergeEnabled: true, mergeStatus: 'DISCUSSIONS_NOT_RESOLVED' },
    ],
    ['auto-merge blocked', { ...ready, autoMergeEnabled: true, mergeStatus: 'NEED_REBASE' }],
    ['needs rebase', { ...ready, mergeStatus: 'NEED_REBASE' }],
    ['missing Jira issue', { ...ready, mergeStatus: 'JIRA_ASSOCIATION_MISSING' }],
    ['status checks pending', { ...ready, mergeStatus: 'EXTERNAL_STATUS_CHECKS' }],
    ['merge blocked', { ...ready, mergeStatus: 'BLOCKED_STATUS' }],
  ] as [string, Partial<GitLabMergeRequest>][])('says %s', (expected, overrides) => {
    const indicator = waitingOn(baseMr(overrides));

    expect(indicator?.text).toBe(expected);
    if (expected === 'auto-merge blocked') {
      expect(indicator?.compact).toBe('auto-merge ⛔');
    }
  });

  test.each([
    ['approved with nothing pending', ready],
    ['approval requirements already met', noRequiredApprovals],
    ['approval requirements unknown', { approvalRequirementsSatisfied: null }],
    ['no evidence of a required approval', { approvalRequirementsSatisfied: false }],
    ['a partial reviewer list', { reviewersComplete: false, approvalsLeft: 1 }],
    ['approved with CI running', { ...ready, pipeline: { status: 'RUNNING', label: 'running' } }],
    ['a draft nobody is awaited on', { draft: true }],
    [
      'changes requested even when approval rules and auto-merge are set',
      {
        ...noRequiredApprovals,
        autoMergeEnabled: true,
        changesRequested: true,
        approvalsLeft: 1,
      },
    ],
    ['approved but failing', { ...ready, pipeline: { status: 'FAILED', label: 'failed' } }],
    ['approved but conflicting', { ...ready, conflicts: true }],
  ] as [string, Partial<GitLabMergeRequest>][])('says nothing for %s', (_name, overrides) => {
    expect(waitingOn(baseMr(overrides))).toBeUndefined();
  });
});
