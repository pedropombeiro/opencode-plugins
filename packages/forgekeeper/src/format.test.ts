import { describe, expect, test } from 'bun:test';
import { approvalCount, waitingOn } from '../../_merge-readiness/src/index.ts';
import {
  detailsMessage,
  footerSegments,
  newestRequestsFirst,
  responsiveFooterSegments,
  segmentsWidth,
} from './format';
import type { Repository } from './git';
import type { GitLabMergeRequest } from './forge';
import type { Snapshot } from './store';

const repository: Repository = {
  head: 'local',
  branch: 'feature',
  sourceBranch: 'feature',
  source: { host: 'gitlab.com', path: 'group/project' },
  targets: [],
};

const mr = (overrides: Partial<GitLabMergeRequest> = {}): GitLabMergeRequest => ({
  forge: 'gitlab',
  conflictsKnown: true,
  awaitingReviewers: [],
  reviewersComplete: true,
  iid: '4281',
  title: 'Add things',
  url: 'https://gitlab.com/group/project/-/merge_requests/4281',
  state: 'opened',
  draft: false,
  conflicts: false,
  approved: false,
  hasApprovals: false,
  approvalRequirementsSatisfied: false,
  targetProject: 'group/project',
  targetBranch: 'main',
  headSha: 'local',
  pipeline: { status: 'FAILED', label: 'failed' },
  unresolvedThreads: 2,
  threadsComplete: true,
  ...overrides,
});

const snapshot = (requests: GitLabMergeRequest[], extra: Partial<Snapshot> = {}): Snapshot => ({
  lookup: { kind: 'found', repository, requests },
  fetchedAt: 0,
  loading: false,
  ...extra,
});

const text = (value: Snapshot) =>
  footerSegments(value)
    .map((segment) => segment.text)
    .join(' · ');

describe('footerSegments', () => {
  test('shows an active Duo review', () => {
    expect(text(snapshot([mr({ duoReviewState: 'REVIEW_STARTED' })]))).toBe(
      '!4281 · CI failed · 2 unresolved threads · 🤖 reviewing',
    );
  });

  test.each(['REVIEWED', 'UNREVIEWED', 'APPROVED', undefined])(
    'omits inactive Duo reviews: %s',
    (duoReviewState) => {
      expect(text(snapshot([mr({ duoReviewState })]))).not.toContain('🤖');
    },
  );

  test('omits the Duo indicator on merged MRs', () => {
    expect(text(snapshot([mr({ state: 'merged', duoReviewState: 'REVIEW_STARTED' })]))).toBe(
      '!4281 · merged',
    );
  });
  test('shows the MR, pipeline, and threads', () => {
    expect(text(snapshot([mr()]))).toBe('!4281 · CI failed · 2 unresolved threads');
  });

  test('adds conflicts and approval, and omits resolved threads', () => {
    const value = snapshot([
      mr({ unresolvedThreads: 0, conflicts: true, approved: true, pipeline: undefined }),
    ]);
    expect(text(value)).toBe('!4281 · no pipeline · conflicts · approved');
  });

  test('shows pending reviewers instead of approval', () => {
    const base = { unresolvedThreads: 0, pipeline: undefined, approved: true };
    expect(text(snapshot([mr({ ...base, awaitingReviewers: ['david'] })]))).toBe(
      '!4281 · no pipeline · awaiting @david',
    );
    expect(text(snapshot([mr({ ...base, awaitingReviewers: ['a', 'b'] })]))).toBe(
      '!4281 · no pipeline · awaiting @a, @b',
    );
    expect(text(snapshot([mr({ ...base, awaitingReviewers: ['a', 'b', 'c'] })]))).toBe(
      '!4281 · no pipeline · awaiting 3 reviewers',
    );
    expect(text(snapshot([mr({ ...base, awaitingReviewers: [] })]))).toBe(
      '!4281 · no pipeline · approved',
    );
  });

  test('omits a stale approval count when GitLab says the requirements are satisfied', () => {
    const value = snapshot([
      mr({
        approved: true,
        approvalRequirementsSatisfied: true,
        approvalsLeft: 1,
        approvers: [{ username: 'alice' }],
        unresolvedThreads: 0,
        pipeline: undefined,
      }),
    ]);
    expect(text(value)).toBe('!4281 · no pipeline · approved');
  });

  test('marks incomplete thread counts', () => {
    expect(text(snapshot([mr({ unresolvedThreads: 1, threadsComplete: false })]))).toContain(
      '1+ unresolved threads',
    );
  });

  test('is empty without an MR or repository', () => {
    expect(footerSegments(snapshot([]))).toEqual([]);
    expect(
      footerSegments({ lookup: { kind: 'none', reason: 'Detached HEAD' }, loading: false }),
    ).toEqual([]);
    expect(footerSegments({ loading: true })).toEqual([]);
  });

  test('warns about missing status only for explicit targets', () => {
    const error = { kind: 'auth' as const, message: 'GitLab authentication failed', at: 0 };
    expect(footerSegments({ loading: false, error })).toEqual([]);
    expect(
      footerSegments({ lookup: { kind: 'none', reason: 'Detached HEAD' }, loading: false, error }),
    ).toEqual([]);
    expect(text({ loading: false, error, targeted: true })).toBe('PR/MR status unavailable');
    expect(text({ loading: true, error, targeted: true })).toBe('PR/MR status unavailable');
    expect(text({ loading: false, error, targeted: true, forge: 'github' })).toBe(
      'PR status unavailable',
    );
    expect(
      footerSegments({ loading: false, error, targeted: true }, 'gitlab').map((s) => s.text),
    ).toEqual(['MR status unavailable']);
    expect(
      footerSegments({ loading: false, error, targeted: true, forge: 'mixed' }, 'gitlab').map(
        (s) => s.text,
      ),
    ).toEqual(['PR/MR status unavailable']);
    const unresolved = { kind: 'none' as const, reason: 'Not found', explicitTarget: true };
    expect(text({ lookup: unresolved, loading: false, targeted: true })).toBe(
      'PR/MR status unavailable',
    );
    expect(text({ lookup: unresolved, loading: true, targeted: true })).toBe(
      'PR/MR status unavailable',
    );
    expect(
      text({ lookup: { ...unresolved, forge: 'gitlab' }, loading: false, targeted: true }),
    ).toBe('MR status unavailable');
    expect(text(snapshot([mr()], { error }))).toBe(
      '!4281 · CI failed · 2 unresolved threads · stale',
    );
  });

  test('keeps an explicit target quiet until its first lookup finishes', () => {
    for (const loading of [false, true]) {
      expect(footerSegments({ loading, targeted: true })).toEqual([]);
      expect(footerSegments(snapshot([], { loading, targeted: true }))).toEqual([]);
      expect(
        footerSegments({
          lookup: { kind: 'none', reason: 'Detached HEAD' },
          loading,
          targeted: true,
        }),
      ).toEqual([]);
    }
  });

  test('does not pick one of several MRs', () => {
    expect(text(snapshot([mr(), mr({ iid: '9' })]))).toBe(
      '!4281 · !9 · 2 open MRs, run /mr-status',
    );
  });

  test('summarizes several session targets', () => {
    const targets = (
      requests: GitLabMergeRequest[],
      failed?: { url: string; reason: string }[],
    ): Snapshot => ({
      lookup: {
        kind: 'found',
        explicitTarget: true,
        sessionTarget: '4 PRs/MRs set with set_session_target',
        requests,
        ...(failed ? { failed } : {}),
      },
      loading: false,
    });
    const requests = [
      mr({ iid: '1', duoReviewState: 'REVIEW_STARTED' }),
      mr({
        iid: '2',
        duoReviewState: 'REVIEW_STARTED',
        conflicts: true,
        pipeline: { status: 'SUCCESS', label: 'passed' },
      }),
      mr({ iid: '3', approved: true, pipeline: undefined }),
      mr({ iid: '4', state: 'merged' }),
      mr({ iid: '5', state: 'closed' }),
    ];
    expect(text(targets(requests))).toBe(
      '5 MRs · 🤖 2 reviewing · 1 CI failed · 1 conflict · 1 approved · 1 merged · 1 closed',
    );
    expect(footerSegments(targets(requests)).every((segment) => !segment.url)).toBe(true);

    const failed = [
      {
        url: 'https://gitlab.com/group/project/-/merge_requests/6',
        reason: 'GitLab request failed',
      },
    ];
    const partial = targets(requests.slice(2, 4), failed);
    expect(text(partial)).toBe('2 MRs · 1 approved · 1 merged · 1 unavailable');
    expect(detailsMessage(partial)).toContain(
      'Unavailable: https://gitlab.com/group/project/-/merge_requests/6 (GitLab request failed)',
    );
    // One remaining target shows its full status, and still reports the others.
    expect(text(targets([mr()], failed))).toBe(
      '!4281 · CI failed · 2 unresolved threads · 1 unavailable',
    );
    expect(
      text(
        targets([
          mr({
            iid: '10',
            approved: true,
            approvalRequirementsSatisfied: true,
            pipeline: { status: 'SUCCESS', label: 'passed' },
            unresolvedThreads: 1,
            mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
          }),
          mr({
            iid: '11',
            approved: true,
            approvalRequirementsSatisfied: true,
            pipeline: { status: 'SUCCESS', label: 'passed' },
            unresolvedThreads: 0,
          }),
        ]),
      ),
    ).toBe('2 MRs · 1 needs threads resolved · 2 approved');
  });

  test('guides an approved MR from blocking threads to GitLab auto-merge', () => {
    const blocked = mr({
      approvalRequirementsSatisfied: true,
      awaitingReviewers: ['optional-reviewer'],
      autoMergeEnabled: false,
      autoMergeAvailable: false,
      mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
      pipeline: { status: 'RUNNING', label: 'running' },
      unresolvedThreads: 1,
    });
    const before = snapshot([blocked]);
    expect(text(before)).toContain('resolve threads → Set to auto-merge');
    expect(detailsMessage(before)).toContain('select Set to auto-merge in GitLab when available');
    expect(detailsMessage(before)).not.toContain('choose Review blocking threads');
    expect(
      detailsMessage(before, undefined, [
        { url: blocked.url, kind: 'merge-blocked', mergeBlocker: 'threads', canAct: true },
      ]),
    ).toContain('choose Review blocking threads');
    expect(
      detailsMessage(before, undefined, [
        { url: blocked.url, kind: 'merge-blocked', mergeBlocker: 'threads', canAct: false },
      ]),
    ).not.toContain('choose Review blocking threads');
    expect(responsiveFooterSegments(before, 30).map((segment) => segment.text)).toContain(
      'threads → auto-merge',
    );

    const ready = { ...blocked, unresolvedThreads: 0, mergeStatus: 'CI_STILL_RUNNING' };
    expect(text(snapshot([ready]))).not.toContain('Set to auto-merge');
    const available = snapshot([{ ...ready, autoMergeAvailable: true }]);
    expect(footerSegments(available)).toContainEqual(
      expect.objectContaining({ text: 'Set to auto-merge', url: ready.url }),
    );
    expect(detailsMessage(available)).not.toContain('Resolve the blocking threads');
  });

  test('keeps the auto-merge blocker visible without suggesting it be set again', () => {
    const blocked = snapshot([
      mr({
        approvalRequirementsSatisfied: true,
        autoMergeEnabled: true,
        mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
        pipeline: { status: 'SUCCESS', label: 'passed' },
      }),
    ]);
    expect(text(blocked)).toContain('resolve threads');
    expect(text(blocked)).toContain('auto-merge blocked');
    expect(detailsMessage(blocked)).not.toContain('Set to auto-merge');
  });

  test('shows only the state of a merged or closed session target', () => {
    const merged = {
      lookup: {
        kind: 'found' as const,
        sessionTarget: '!4281 (from the session title)',
        requests: [mr({ state: 'merged' })],
      },
      loading: false,
    };
    expect(text(merged)).toBe('!4281 · merged');
    expect(detailsMessage(merged)).toContain('Session target: !4281');
  });

  test('links the MR and pipeline', () => {
    const [iid, pipeline, threads] = footerSegments(
      snapshot([
        mr({
          pipeline: {
            status: 'SUCCESS',
            label: 'passed',
            url: 'https://gitlab.com/p/-/pipelines/1',
          },
        }),
      ]),
    );
    expect(iid.url).toBe('https://gitlab.com/group/project/-/merge_requests/4281');
    expect(pipeline.url).toBe('https://gitlab.com/p/-/pipelines/1');
    expect(threads.url).toBeUndefined();
  });
});

describe('detailsMessage', () => {
  test('lists requests by most recent update and leaves undated requests in their original order', () => {
    const unknown = mr({ iid: '1' });
    const older = mr({ iid: '2', updatedAt: '2026-11-30T11:00:00+02:00' });
    const newest = mr({ iid: '3', updatedAt: '2026-11-30T10:00:00Z' });
    const invalid = mr({ iid: '4', updatedAt: 'unknown' });
    const requests = [unknown, older, newest, invalid];
    expect(newestRequestsFirst(requests)).toEqual([newest, older, unknown, invalid]);
    expect(requests).toEqual([unknown, older, newest, invalid]);
    const message = detailsMessage(snapshot(requests));
    expect(message.indexOf('!3')).toBeLessThan(message.indexOf('!2'));
  });
  test("includes Duo's review state when available", () => {
    expect(detailsMessage(snapshot([mr({ duoReviewState: 'REVIEW_STARTED' })]))).toContain(
      'Duo review: review started',
    );
    expect(detailsMessage(snapshot([mr({ duoReviewState: 'REVIEWED' })]))).toContain(
      'Duo review: reviewed',
    );
    expect(detailsMessage(snapshot([mr()]))).not.toContain('Duo review:');
  });
  test('distinguishes actual approvals from satisfied requirements', () => {
    const message = detailsMessage(snapshot([mr({ approvalRequirementsSatisfied: true })]));
    expect(message).toContain('Human approvals: no · Approval requirements satisfied: yes');
  });

  test('lists pending reviewers', () => {
    expect(detailsMessage(snapshot([mr({ awaitingReviewers: ['david', 'erin'] })]))).toContain(
      'Awaiting review: @david, @erin',
    );
    expect(detailsMessage(snapshot([mr()]))).not.toContain('Awaiting review:');
  });

  test('reports unavailable approval requirements as unknown', () => {
    const message = detailsMessage(snapshot([mr({ approvalRequirementsSatisfied: null })]));
    expect(message).toContain('Approval requirements satisfied: unknown');
  });

  test('includes the URL and head mismatch', () => {
    const message = detailsMessage(snapshot([mr({ headSha: 'remote' })]));
    expect(message).toContain('https://gitlab.com/group/project/-/merge_requests/4281');
    expect(message).toContain('Local HEAD differs');
  });

  test('explains why no lookup happened', () => {
    expect(
      detailsMessage({ lookup: { kind: 'none', reason: 'Detached HEAD' }, loading: false }),
    ).toContain('Detached HEAD');
  });
});

describe('responsiveFooterSegments', () => {
  const value = snapshot([
    mr({
      iid: '259389',
      duoReviewState: 'REVIEW_STARTED',
      pipeline: { status: 'SUCCESS', label: 'passed', url: 'https://gitlab.com/p/-/pipelines/1' },
    }),
  ]);
  const responsiveText = (width: number) =>
    responsiveFooterSegments(value, width)
      .map((segment) => segment.text)
      .join(' · ');

  test('selects full, compact, and minimal formats', () => {
    expect(responsiveText(100)).toBe('!259389 · CI passed · 2 unresolved threads · 🤖 reviewing');
    expect(responsiveText(35)).toBe('!259389 · CI ✓ · 2 threads · 🤖');
    expect(responsiveText(20)).toBe('!259389 · 🤖');
    expect(responsiveText(7)).toBe('!259389');
    expect(responsiveText(2)).toBe('');
    expect(responsiveText(0)).toBe('');
  });

  test('measures emoji in terminal cells', () => {
    expect(segmentsWidth([{ text: '🤖', tone: 'warning' }])).toBe(2);
    expect(responsiveText(12)).toBe('!259389 · 🤖');
    expect(responsiveText(11)).toBe('!259389');
  });

  test('preserves links and tones in compact mode', () => {
    const segments = responsiveFooterSegments(value, 35);
    expect(segments[0].url).toBe(mr().url);
    expect(segments[1]).toMatchObject({
      text: 'CI ✓',
      tone: 'success',
      url: 'https://gitlab.com/p/-/pipelines/1',
    });
    expect(segments[3]).toMatchObject({ text: '🤖', tone: 'warning' });
  });

  test('keeps conflict and stale warnings in minimal mode', () => {
    const sample = snapshot([mr({ conflicts: true })], {
      error: { kind: 'request', message: 'timeout', at: 0 },
    });
    expect(
      responsiveFooterSegments(sample, 28)
        .map((segment) => segment.text)
        .join(' · '),
    ).toBe('!4281 · conflicts · stale');
  });

  test('never exceeds the allocated width', () => {
    const samples = [
      value,
      snapshot([mr({ conflicts: true, approved: true })]),
      snapshot([mr({ awaitingReviewers: ['david', 'erin'] })]),
      snapshot([mr({ threadsComplete: false })]),
      snapshot([mr(), mr({ iid: '9' })]),
    ];
    for (const sample of samples) {
      for (let width = 0; width < 100; width++) {
        expect(segmentsWidth(responsiveFooterSegments(sample, width))).toBeLessThanOrEqual(width);
      }
    }
  });

  test('restores the full format when space increases', () => {
    responsiveFooterSegments(value, 12);
    expect(responsiveFooterSegments(value, 100)).toEqual(footerSegments(value));
  });

  test('adapts detailsMessage to session and default forge', () => {
    const error = { kind: 'request' as const, message: 'boom', at: 0 };
    expect(detailsMessage({ loading: false, error }, 'github')).toContain(
      'Could not look up the PR.',
    );
    expect(detailsMessage({ loading: false, error, forge: 'gitlab' }, 'github')).toContain(
      'Could not look up the MR.',
    );
    expect(detailsMessage({ loading: false, error, forge: 'mixed' }, 'github')).toContain(
      'Could not look up the PR/MR.',
    );
    expect(
      detailsMessage(
        { loading: false, lookup: { kind: 'none', reason: 'No session target is set' } },
        'gitlab',
      ),
    ).toContain('No MR lookup: No session target is set.');
    expect(detailsMessage(snapshot([]), 'github')).toContain('No open PR for this branch.');
  });
});

describe('approvalCount', () => {
  const approver = (username: string) => ({ username });

  test('counts what is missing', () => {
    expect(approvalCount(mr({ approvalsLeft: 2 }))?.text).toBe('2 approvals needed');
    expect(approvalCount(mr({ approvalsLeft: 1, approvers: [approver('a')] }))?.text).toBe(
      '1 approval · 1 more needed',
    );
    expect(
      approvalCount(mr({ approvalsLeft: 1, approvers: [approver('a'), approver('b')] }))?.text,
    ).toBe('2 approvals · 1 more needed');
  });

  test('ignores bot approvals and says nothing when nothing is missing', () => {
    const bot = { username: 'GitLabDuo', bot: true };
    expect(approvalCount(mr({ approvalsLeft: 1, approvers: [bot] }))?.text).toBe(
      '1 approval needed',
    );
    expect(approvalCount(mr({ approvalsLeft: 0, approvers: [approver('a')] }))).toBeUndefined();
    expect(approvalCount(mr())).toBeUndefined();
  });
});

describe('waitingOn', () => {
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
  ] as Array<[string, Partial<GitLabMergeRequest>]>)('says %s', (expected, overrides) => {
    const indicator = waitingOn(mr(overrides));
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
  ] as Array<[string, Partial<GitLabMergeRequest>]>)('says nothing for %s', (_name, overrides) => {
    expect(waitingOn(mr(overrides))).toBeUndefined();
  });

  test('is dropped before the CI and thread segments in a narrow footer', () => {
    const value = snapshot([
      mr({ approvalsLeft: 1, pipeline: { status: 'SUCCESS', label: 'passed' } }),
    ]);
    const fit = (width: number) =>
      responsiveFooterSegments(value, width).map((segment) => segment.text);
    expect(fit(80)).toEqual([
      '!4281',
      'CI passed',
      '2 unresolved threads',
      '1 approval needed',
      'needs a reviewer',
    ]);
    expect(fit(35)).toEqual(['!4281', 'CI ✓', '2 threads']);
  });
});
