import { describe, expect, test } from 'bun:test';
import type { GitLabMergeRequest } from './forge';
import { statusPill } from './gui-pill';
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
  awaitingReviewers: ['david'],
  reviewersComplete: true,
  targetProject: 'group/project',
  targetBranch: 'main',
  headSha: 'local',
  pipeline: { status: 'SUCCESS', label: 'passed' },
  unresolvedThreads: 2,
  threadsComplete: true,
  ...overrides,
});

const snapshot = (requests: GitLabMergeRequest[]): Snapshot => ({
  lookup: { kind: 'found', explicitTarget: true, requests },
  loading: false,
});

function harness() {
  const calls: string[] = [];

  return {
    calls,
    actions: {
      external: (url: string) => {
        calls.push(url);
      },
    },
  };
}

describe('Desktop status pill', () => {
  test('shows approval progress without raising the pill tone', () => {
    const { actions } = harness();
    const pill = statusPill(
      snapshot([
        mr({ approvalsLeft: 1, unresolvedThreads: 0, approvers: [{ username: 'alice' }] }),
      ]),
      actions,
    );

    expect(pill?.label).toBe('!4281 · ✓ CI · 1 ✓ +1 · ◷ @david');
    expect(pill?.tone).toBe('success');
    expect(pill?.rows?.map((row) => row.label)).toContain('1 approval · 1 more needed');
  });

  test('keeps unknown mergeability after pending reviewers', () => {
    const { actions } = harness();
    const pill = statusPill(snapshot([mr({ conflictsKnown: false })]), actions);

    expect(pill?.label).toBe('!4281 · 💬 2 · ✓ CI · ◷ @david · mergeability unknown');
    expect(pill?.rows?.map((row) => row.label)).toContain('mergeability unknown');
  });
  test('shows compact symbols and counts with unresolved threads before successful CI', () => {
    const { actions } = harness();
    const pill = statusPill(snapshot([mr({ duoReviewState: 'REVIEW_STARTED' })]), actions);

    expect(pill?.label).toBe('!4281 · 💬 2 · 🤖 · ✓ CI · ◷ @david');
    expect(pill?.tone).toBe('warning');
  });

  test('preserves status links in the menu', () => {
    const { actions, calls } = harness();
    const pill = statusPill(snapshot([mr()]), actions)!;

    expect(pill.label).toBe('!4281 · 💬 2 · ✓ CI · ◷ @david');
    expect(pill.title).toBe('MR status');
    expect(pill.rows?.map((row) => row.label)).toEqual([
      '!4281 · Add things',
      'CI passed',
      '2 unresolved threads',
      'awaiting @david',
    ]);
    pill.rows?.[0].run?.();
    expect(calls).toEqual([mr().url]);
  });

  test('keeps the most urgent tone', () => {
    const { actions } = harness();

    expect(statusPill(snapshot([mr({ conflicts: true })]), actions)?.tone).toBe('danger');
    expect(statusPill(snapshot([mr({ state: 'merged' })]), actions)?.tone).toBe('success');
    expect(statusPill(snapshot([mr({ state: 'closed' })]), actions)?.tone).toBeUndefined();
  });

  test('keeps all branch-discovered MR references before the warning', () => {
    const { actions, calls } = harness();
    const requests = [
      mr(),
      mr({ iid: '4282', url: 'https://gitlab.com/group/project/-/merge_requests/4282' }),
    ];
    const pill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: false, requests } },
      actions,
    );

    expect(pill?.label).toBe('!4281 · !4282 · 2 open MRs, run /mr-status');
    expect(pill?.rows?.map((row) => row.label)).toEqual([
      '!4281 · Add things',
      '!4282 · Add things',
      '2 open MRs, run /mr-status',
    ]);
    pill?.rows?.[0].run?.();
    pill?.rows?.[1].run?.();
    expect(calls).toEqual(requests.map((request) => request.url));
  });

  test('prioritizes failed CI and conflicts in multi-target summaries', () => {
    const { actions } = harness();

    expect(
      statusPill(
        snapshot([
          mr({ pipeline: { status: 'FAILED', label: 'failed' } }),
          mr({ iid: '4282', duoReviewState: 'REVIEW_STARTED', conflicts: true }),
        ]),
        actions,
      )?.label,
    ).toBe('2 MRs · ✗ CI 1 · 1 conflict · 🤖 1');
  });

  test('puts failures and conflicts before threads and secondary status', () => {
    const { actions } = harness();
    const pill = statusPill(
      snapshot([
        mr({
          iid: '266177',
          conflicts: true,
          pipeline: { status: 'FAILED', label: 'failed' },
          awaitingReviewers: ['a', 'b'],
        }),
      ]),
      actions,
    );

    expect(pill?.label).toBe('!266177 · ✗ CI · conflicts · 💬 2 · ◷ @a +1');
    expect(pill?.rows?.find((row) => row.label === 'CI failed')?.tone).toBe('danger');
  });

  test('retains incomplete thread counts and reviewer totals', () => {
    const { actions } = harness();
    const pill = statusPill(
      snapshot([
        mr({
          unresolvedThreads: 1,
          threadsComplete: false,
          awaitingReviewers: ['a', 'b', 'c'],
        }),
      ]),
      actions,
    );

    expect(pill?.label).toBe('!4281 · 💬 1+ · ✓ CI · ◷ @a +2');
    expect(pill?.rows?.map((row) => row.label)).toContain('1+ unresolved threads');
    expect(pill?.rows?.map((row) => row.label)).toContain('awaiting @a, @b, @c');
  });

  test.each([
    ['RUNNING', 'running', '… CI'],
    ['CANCELED', 'canceled', 'CI canceled'],
  ])('preserves CI state for %s', (status, label, expected) => {
    const { actions } = harness();

    expect(
      statusPill(
        snapshot([
          mr({
            pipeline: { status, label },
            unresolvedThreads: 0,
            awaitingReviewers: [],
          }),
        ]),
        actions,
      )?.label,
    ).toBe(`!4281 · ${expected}`);
  });

  test('hides an empty pill', () => {
    const { actions } = harness();

    expect(statusPill({ loading: false }, actions)).toBeUndefined();
  });

  test('marks the cleanup state in the label when all PRs/MRs are merged or tracked issues are closed', () => {
    const { actions } = harness();
    const mergedPill = statusPill(snapshot([mr({ state: 'merged' })]), actions);

    expect(mergedPill?.label).toBe('!4281 · merged');
    expect(mergedPill?.tone).toBe('success');

    const issuePill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not a PR/MR',
          cleanupReady: { kind: 'closed-issues', reason: 'Tracked issue closed' },
        },
      },
      actions,
    );

    expect(issuePill?.label).toBe('✓ Tracked issue closed');
    expect(issuePill?.tone).toBe('success');
    // The cleanup-ready pill has no segments; the menu falls back to a
    // display-only row so it never opens blank.
    expect(issuePill?.rows).toEqual([{ id: 'ready', label: 'Tracked issue closed' }]);

    // Production snapshots carry the retired issue in lookup.issues; the
    // pill must still reach the cleanup state instead of rendering the
    // retired issue as active.
    const retiredIssuesPill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'All session targets are retired',
          cleanupReady: { kind: 'closed-issues', reason: 'Tracked issue closed' },
          issues: [{ url: 'https://github.com/acme/app/issues/42', open: false, retired: true }],
        },
      },
      actions,
    );

    expect(retiredIssuesPill?.label).toBe('✓ Tracked issue closed');
    expect(retiredIssuesPill?.tone).toBe('success');

    const activeWithRetiredPill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'not a PR/MR',
          issues: [
            { url: 'https://github.com/acme/app/issues/42', open: true },
            { url: 'https://github.com/acme/app/issues/43', open: false, retired: true },
          ],
        },
      },
      actions,
    );

    expect(activeWithRetiredPill?.title).toBe('Issue status');
    expect(activeWithRetiredPill?.label).toContain('#42');
    expect(activeWithRetiredPill?.label).not.toContain('#43');

    const retiredMrPill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is retired',
          forge: 'gitlab',
          cleanupReady: { kind: 'merged-requests', reason: 'MR merged' },
        },
      },
      actions,
    );

    expect(retiredMrPill?.label).toBe('✓ MR merged');
    expect(retiredMrPill?.tone).toBe('success');
  });

  test('lists the merged requests from the readiness as clickable rows', () => {
    const { actions, calls } = harness();
    const pill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is retired',
          cleanupReady: {
            kind: 'merged-requests',
            reason: 'All PRs merged',
            targets: [
              { url: 'https://github.com/o/r/pull/439', title: 'Add things' },
              { url: 'https://github.com/o/r/pull/447' },
            ],
          },
        },
      },
      actions,
    )!;

    expect(pill.rows.map((row) => row.label)).toEqual(['#439 · Add things', '#447']);

    pill.rows[0]?.run?.();

    expect(calls).toEqual(['https://github.com/o/r/pull/439']);
  });

  test('lists multiple explicit targets with their titles', () => {
    const { actions, calls } = harness();
    const pill = statusPill(
      snapshot([
        mr(),
        mr({
          iid: '4282',
          title: 'Fix other things',
          url: 'https://gitlab.com/group/project/-/merge_requests/4282',
        }),
      ]),
      actions,
    )!;

    expect(pill?.rows.map((row) => row.label)).toEqual([
      '!4281 · Add things',
      '!4282 · Fix other things',
    ]);

    pill.rows[0]?.run?.();
    pill.rows[1]?.run?.();

    expect(calls).toEqual([
      'https://gitlab.com/group/project/-/merge_requests/4281',
      'https://gitlab.com/group/project/-/merge_requests/4282',
    ]);
  });

  test('adapts the pill title to GitHub, GitLab, and mixed forges', () => {
    const { actions } = harness();
    const pr = {
      ...mr(),
      forge: 'github' as const,
      iid: '7',
      url: 'https://github.com/o/r/pull/7',
    };
    const ghPill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: true, requests: [pr] } },
      actions,
    )!;

    expect(ghPill.title).toBe('PR status');

    const mixedPill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: true, requests: [mr(), pr] } },
      actions,
      'github',
    )!;

    expect(mixedPill.title).toBe('PR/MR status');

    const fallbackPill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'not a PR/MR',
          cleanupReady: { kind: 'merged-requests', reason: 'MR merged' },
        },
      },
      actions,
      'github',
    )!;

    expect(fallbackPill.title).toBe('PR status');
  });

  test('renders issue-only pills with workflow status and clickable links', () => {
    const { actions, calls } = harness();
    const glUrl = 'https://gitlab.com/group/project/-/issues/42';
    const ghUrl = 'https://github.com/owner/repo/issues/7';

    const openGl = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not an MR',
          forge: 'gitlab',
          issues: [{ url: glUrl, open: true, status: 'In dev' }],
        },
      },
      actions,
    )!;

    expect(openGl.label).toBe('#42 · In dev');
    expect(openGl.tone).toBeUndefined();
    expect(openGl.title).toBe('Issue status');
    expect(openGl.rows?.map((row) => row.label)).toEqual(['#42', 'In dev']);
    openGl.rows?.[0].run?.();
    expect(calls).toEqual([glUrl]);

    const openGh = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not a PR',
          forge: 'github',
          issues: [{ url: ghUrl, open: true }],
        },
      },
      actions,
    )!;

    expect(openGh.label).toBe('#7 · open');
    expect(openGh.tone).toBeUndefined();
    expect(openGh.title).toBe('Issue status');

    const closed = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not an MR',
          forge: 'gitlab',
          issues: [{ url: glUrl, open: false }],
          cleanupReady: { kind: 'closed-issues', reason: 'Tracked issue closed' },
        },
      },
      actions,
    )!;

    expect(closed.label).toBe('#42 · closed');
    expect(closed.tone).toBe('success');
    expect(closed.title).toBe('Issue status');
    expect(closed.rows?.map((row) => row.label)).toEqual(['#42', 'closed']);
    expect(closed.rows?.[1].tone).toBe('success');

    const unavailable = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not a PR',
          forge: 'github',
          issues: [{ url: ghUrl }],
        },
      },
      actions,
    )!;

    expect(unavailable.label).toBe('#7 · unavailable');
    expect(unavailable.tone).toBe('warning');
    expect(unavailable.rows?.[1].tone).toBe('warning');
  });

  test('summarizes multiple tracked issues in the pill label and lists clickable rows in the menu', () => {
    const { actions, calls } = harness();
    const glUrl = 'https://gitlab.com/group/project/-/issues/10';
    const ghUrl = 'https://github.com/owner/repo/issues/11';

    const mixed = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'No session target is a PR/MR',
          issues: [
            { url: glUrl, open: true, status: 'In dev' },
            { url: ghUrl, open: false },
          ],
        },
      },
      actions,
    )!;

    expect(mixed.label).toBe('2 issues · 1 open · 1 closed');
    expect(mixed.tone).toBeUndefined();
    expect(mixed.title).toBe('Issue status');
    expect(mixed.rows?.map((row) => row.label)).toEqual(['#10 · In dev', '#11 · closed']);
    expect(mixed.rows?.[1].tone).toBe('success');
    mixed.rows?.[0].run?.();
    mixed.rows?.[1].run?.();
    expect(calls).toEqual([glUrl, ghUrl]);

    const staleAndUnavailable = statusPill(
      {
        loading: false,
        error: { kind: 'request', message: 'timeout', at: 0 },
        lookup: {
          kind: 'none',
          reason: 'No session target is a PR/MR',
          issues: [{ url: 'https://example.com/custom', open: true }, { url: ghUrl }],
        },
      },
      actions,
    )!;

    expect(staleAndUnavailable.label).toBe('2 issues · 1 unavailable · stale · 1 open');
    expect(staleAndUnavailable.tone).toBe('warning');
    expect(staleAndUnavailable.rows?.map((row) => row.label)).toEqual([
      'issue · open',
      '#11 · unavailable',
      'stale',
    ]);
    expect(staleAndUnavailable.rows?.[1].tone).toBe('warning');
    expect(staleAndUnavailable.rows?.[2].tone).toBe('warning');

    const partialFailed = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'No session target is a PR/MR',
          issues: [
            { url: glUrl, open: true, status: 'In dev' },
            { url: ghUrl, open: false },
          ],
          failed: [{ url: glUrl, reason: 'timeout' }],
        },
      },
      actions,
    )!;

    expect(partialFailed.label).toBe('2 issues · stale · 1 open · 1 closed');
    expect(partialFailed.tone).toBe('warning');
    expect(partialFailed.rows?.map((row) => row.label)).toEqual([
      '#10 · In dev',
      '#11 · closed',
      'stale',
    ]);

    const unresolvedMixedMr = statusPill(
      {
        loading: false,
        targeted: true,
        forge: 'gitlab',
        lookup: {
          kind: 'none',
          explicitTarget: true,
          reason: 'Could not find MR',
          forge: 'gitlab',
          issues: [{ url: glUrl, open: true, status: 'In dev' }],
        },
      },
      actions,
    )!;

    expect(unresolvedMixedMr.label).toBe('MR status unavailable');
    expect(unresolvedMixedMr.title).toBe('MR status');
    expect(unresolvedMixedMr.tone).toBe('warning');

    const allClosed = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'No session target is a PR/MR',
          issues: [
            { url: glUrl, open: false },
            { url: ghUrl, open: false },
          ],
          cleanupReady: { kind: 'closed-issues', reason: 'All tracked issues closed' },
        },
      },
      actions,
    )!;

    expect(allClosed.label).toBe('2 issues · 2 closed');
    expect(allClosed.tone).toBe('success');
    expect(allClosed.rows?.map((row) => row.label)).toEqual(['#10 · closed', '#11 · closed']);
  });
});
