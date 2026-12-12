import { describe, expect, test } from 'bun:test';
import type { GitLabMergeRequest } from './forge';
import { statusPill } from './gui-status';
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
      status: () => {
        calls.push('status');
      },
      feedback: () => {
        calls.push('feedback');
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
      undefined,
      actions,
    );

    expect(pill?.label).toBe('!4281 · ✓ CI · 1 ✓ +1 · ◷ @david');
    expect(pill?.tone).toBe('success');
    expect(pill?.rows?.map((row) => row.label)).toContain('1 approval · 1 more needed');
  });

  test('keeps unknown mergeability after pending reviewers', () => {
    const { actions } = harness();
    const pill = statusPill(snapshot([mr({ conflictsKnown: false })]), undefined, actions);

    expect(pill?.label).toBe('!4281 · 💬 2 · ✓ CI · ◷ @david · mergeability unknown');
    expect(pill?.rows?.map((row) => row.label)).toContain('mergeability unknown');
  });
  test('shows compact symbols and counts with unresolved threads before successful CI', () => {
    const { actions } = harness();
    const pill = statusPill(
      snapshot([mr({ duoReviewState: 'REVIEW_STARTED' })]),
      undefined,
      actions,
    );

    expect(pill?.label).toBe('!4281 · 💬 2 · 🤖 · ✓ CI · ◷ @david');
    expect(pill?.tone).toBe('warning');
  });

  test('preserves dropdown status links, panel actions, and feedback', () => {
    const { actions, calls } = harness();
    const pill = statusPill(snapshot([mr()]), '📥 2', actions)!;

    expect(pill.label).toBe('!4281 · 💬 2 · ✓ CI · ◷ @david · 📥 2');
    expect(pill.title).toBe('MR status');
    expect(pill.rows?.map((row) => row.label)).toEqual([
      '!4281',
      'CI passed',
      '2 unresolved threads',
      'awaiting @david',
      'Show MR status',
      '📥 2',
    ]);
    pill.rows?.[0].run?.();
    pill.rows?.find((row) => row.id === 'details')?.run?.();
    pill.rows?.find((row) => row.id === 'feedback')?.run?.();
    expect(calls).toEqual([mr().url, 'status', 'feedback']);
  });

  test('keeps the most urgent tone', () => {
    const { actions } = harness();

    expect(statusPill(snapshot([mr({ conflicts: true })]), undefined, actions)?.tone).toBe(
      'danger',
    );
    expect(statusPill(snapshot([mr({ state: 'merged' })]), undefined, actions)?.tone).toBe(
      'success',
    );
    expect(
      statusPill(snapshot([mr({ state: 'closed' })]), undefined, actions)?.tone,
    ).toBeUndefined();
  });

  test('keeps all branch-discovered MR references before the warning', () => {
    const { actions, calls } = harness();
    const requests = [
      mr(),
      mr({ iid: '4282', url: 'https://gitlab.com/group/project/-/merge_requests/4282' }),
    ];
    const pill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: false, requests } },
      undefined,
      actions,
    );

    expect(pill?.label).toBe('!4281 · !4282 · 2 open MRs, run /mr-status');
    expect(pill?.rows?.map((row) => row.label)).toEqual([
      '!4281',
      '!4282',
      '2 open MRs, run /mr-status',
      'Show MR status',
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
        undefined,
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
      undefined,
      actions,
    );

    expect(pill?.label).toBe('!266177 · ✗ CI · conflicts · 💬 2 · ◷ @a +1');
    expect(pill?.rows?.find((row) => row.label === 'CI failed')?.tone).toBe('danger');
  });

  test('retains incomplete thread counts, reviewer totals, and paused feedback', () => {
    const { actions } = harness();
    const pill = statusPill(
      snapshot([
        mr({
          unresolvedThreads: 1,
          threadsComplete: false,
          awaitingReviewers: ['a', 'b', 'c'],
        }),
      ]),
      '📥 3 (paused)',
      actions,
    );

    expect(pill?.label).toBe('!4281 · 💬 1+ · ✓ CI · ◷ @a +2 · 📥 3 (paused)');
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
        undefined,
        actions,
      )?.label,
    ).toBe(`!4281 · ${expected}`);
  });

  test('shows feedback on its own and hides an empty pill', () => {
    const { actions } = harness();

    expect(statusPill({ loading: false }, undefined, actions)).toBeUndefined();
    expect(statusPill({ loading: false }, '📥 2', actions)?.label).toBe('📥 2');
  });

  test('includes a cleanup action row when all PRs/MRs are merged or tracked issues are closed', () => {
    const { actions, calls } = harness();
    const withCleanup = { ...actions, cleanup: () => calls.push('cleanup') };
    const mergedPill = statusPill(snapshot([mr({ state: 'merged' })]), undefined, withCleanup);
    const cleanupRow = mergedPill?.rows?.find((row) => row.id === 'cleanup');

    expect(cleanupRow?.label).toBe('MR merged · /forge-cleanup');
    cleanupRow?.run?.();
    expect(calls).toEqual(['cleanup']);

    const issuePill = statusPill(
      {
        loading: false,
        lookup: {
          kind: 'none',
          reason: 'The session target is not a PR/MR',
          cleanupReady: { kind: 'closed-issues', reason: 'Tracked issue closed' },
        },
      },
      undefined,
      withCleanup,
    );

    expect(issuePill?.label).toBe('✓ Tracked issue closed');
    expect(issuePill?.tone).toBe('success');
    expect(issuePill?.rows?.find((row) => row.id === 'cleanup')?.label).toBe(
      'Tracked issue closed · /forge-cleanup',
    );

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
      undefined,
      withCleanup,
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
      undefined,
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
      undefined,
      withCleanup,
    );

    expect(retiredMrPill?.label).toBe('✓ MR merged');
    expect(retiredMrPill?.tone).toBe('success');
    expect(retiredMrPill?.rows?.find((row) => row.id === 'cleanup')?.label).toBe(
      'MR merged · /forge-cleanup',
    );
  });

  test('adapts pill title and details row to GitHub, GitLab, mixed, and defaultForge', () => {
    const { actions } = harness();
    const pr = {
      ...mr(),
      forge: 'github' as const,
      iid: '7',
      url: 'https://github.com/o/r/pull/7',
    };
    const ghPill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: true, requests: [pr] } },
      undefined,
      actions,
    )!;

    expect(ghPill.title).toBe('PR status');
    expect(ghPill.rows?.find((row) => row.id === 'details')?.label).toBe('Show PR status');

    const mixedPill = statusPill(
      { loading: false, lookup: { kind: 'found', explicitTarget: true, requests: [mr(), pr] } },
      undefined,
      actions,
      'github',
    )!;

    expect(mixedPill.title).toBe('PR/MR status');
    expect(mixedPill.rows?.find((row) => row.id === 'details')?.label).toBe('Show PR/MR status');

    const fallbackPill = statusPill({ loading: false }, '📥 1', actions, 'github')!;

    expect(fallbackPill.title).toBe('PR status');
    expect(fallbackPill.rows?.find((row) => row.id === 'details')?.label).toBe('Show PR status');
  });

  test('renders issue-only pills with GitLab workflow status, clickable links, and cleanup', () => {
    const { actions, calls } = harness();
    const withCleanup = { ...actions, cleanup: () => calls.push('cleanup') };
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
      undefined,
      withCleanup,
    )!;

    expect(openGl.label).toBe('#42 · In dev');
    expect(openGl.tone).toBeUndefined();
    expect(openGl.title).toBe('Issue status');
    expect(openGl.rows?.map((row) => row.label)).toEqual(['#42', 'In dev', 'Show issue status']);
    openGl.rows?.[0].run?.();
    openGl.rows?.find((row) => row.id === 'details')?.run?.();
    expect(calls).toEqual([glUrl, 'status']);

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
      undefined,
      withCleanup,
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
      undefined,
      withCleanup,
    )!;

    expect(closed.label).toBe('#42 · closed');
    expect(closed.tone).toBe('success');
    expect(closed.title).toBe('Issue status');
    expect(closed.rows?.map((row) => row.label)).toEqual([
      '#42',
      'closed',
      'Show issue status',
      'Tracked issue closed · /forge-cleanup',
    ]);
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
      undefined,
      withCleanup,
    )!;

    expect(unavailable.label).toBe('#7 · unavailable');
    expect(unavailable.tone).toBe('warning');
    expect(unavailable.rows?.[1].tone).toBe('warning');
  });

  test('summarizes multiple tracked issues in the pill label and lists clickable rows in the menu', () => {
    const { actions, calls } = harness();
    const withCleanup = { ...actions, cleanup: () => calls.push('cleanup') };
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
      undefined,
      withCleanup,
    )!;

    expect(mixed.label).toBe('2 issues · 1 open · 1 closed');
    expect(mixed.tone).toBeUndefined();
    expect(mixed.title).toBe('Issue status');
    expect(mixed.rows?.map((row) => row.label)).toEqual([
      '#10 · In dev',
      '#11 · closed',
      'Show issue status',
    ]);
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
      undefined,
      withCleanup,
    )!;

    expect(staleAndUnavailable.label).toBe('2 issues · 1 unavailable · stale · 1 open');
    expect(staleAndUnavailable.tone).toBe('warning');
    expect(staleAndUnavailable.rows?.map((row) => row.label)).toEqual([
      'issue · open',
      '#11 · unavailable',
      'stale',
      'Show issue status',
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
      undefined,
      withCleanup,
    )!;

    expect(partialFailed.label).toBe('2 issues · stale · 1 open · 1 closed');
    expect(partialFailed.tone).toBe('warning');
    expect(partialFailed.rows?.map((row) => row.label)).toEqual([
      '#10 · In dev',
      '#11 · closed',
      'stale',
      'Show issue status',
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
      undefined,
      withCleanup,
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
      undefined,
      withCleanup,
    )!;

    expect(allClosed.label).toBe('2 issues · 2 closed');
    expect(allClosed.tone).toBe('success');
    expect(allClosed.rows?.find((row) => row.id === 'cleanup')?.label).toBe(
      'All tracked issues closed · /forge-cleanup',
    );
  });
});
