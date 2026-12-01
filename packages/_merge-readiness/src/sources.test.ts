import { describe, expect, test } from 'bun:test';
import { checks, classifyGitLabError, createGitHubSource, createGitLabSource } from './sources.ts';
import { ForgeError, parseGitHubUrl, parseGitLabUrl, parseReviewUrl } from './types.ts';

function gitlabMrNode(overrides: Record<string, unknown> = {}) {
  return {
    iid: '12',
    title: 'Add readiness checks',
    webUrl: 'https://gitlab.example.com/team/app/-/merge_requests/12',
    state: 'opened',
    draft: false,
    conflicts: false,
    approved: true,
    approvedBy: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ id: 'gid://gitlab/User/2', username: 'alice', bot: false }],
    },
    approvalsRequired: 1,
    approvalsLeft: 0,
    autoMergeEnabled: false,
    mergeTrainCar: null,
    approvalState: { rules: [] },
    mergeStatusEnum: 'CAN_BE_MERGED',
    detailedMergeStatus: 'MERGEABLE',
    diffHeadSha: 'sha123',
    updatedAt: '2026-01-02T00:00:00Z',
    targetBranch: 'main',
    sourceBranch: 'feat/readiness',
    sourceProject: { fullPath: 'team/app' },
    targetProject: { fullPath: 'team/app' },
    author: { id: 'gid://gitlab/User/1', username: 'pedro' },
    headPipeline: {
      id: 'gid://gitlab/Ci::Pipeline/1',
      status: 'SUCCESS',
      path: '/team/app/-/pipelines/1',
      detailedStatus: { label: 'passed' },
      jobs: { pageInfo: { hasNextPage: false }, nodes: [] },
    },
    reviewers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    discussions: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    ...overrides,
  };
}

function githubPrNode(overrides: Record<string, unknown> = {}) {
  return {
    number: 42,
    title: 'Add readiness checks',
    url: 'https://ghe.example.com/owner/repo/pull/42',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    reviewDecision: 'APPROVED',
    autoMergeRequest: null,
    headRefOid: 'abc123',
    headRefName: 'feat/readiness',
    headRepository: { nameWithOwner: 'owner/repo' },
    baseRepository: { nameWithOwner: 'owner/repo' },
    baseRefName: 'main',
    updatedAt: '2026-01-02T00:00:00Z',
    author: { id: 'U_AUTHOR', login: 'pedro' },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
    reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
    latestReviews: { nodes: [] },
    latestOpinionatedReviews: { nodes: [], pageInfo: { hasNextPage: false } },
    copilotReviews: { nodes: [] },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                nodes: [
                  {
                    __typename: 'CheckRun',
                    id: 'CR_1',
                    name: 'test',
                    status: 'COMPLETED',
                    conclusion: 'SUCCESS',
                  },
                ],
                pageInfo: { hasNextPage: false },
              },
            },
          },
        },
      ],
    },
    ...overrides,
  };
}

describe('URL parsing', () => {
  test('preserves non-standard ports and rejects malformed percent-encoding', () => {
    expect(
      parseGitLabUrl('https://gitlab.example.com:8443/group/sub%20proj/-/merge_requests/9'),
    ).toEqual({
      forge: 'gitlab',
      host: 'gitlab.example.com:8443',
      project: 'group/sub proj',
      iid: '9',
    });
    expect(parseGitHubUrl('https://ghe.example.com:8443/owner/repo/pull/15')).toEqual({
      forge: 'github',
      host: 'ghe.example.com:8443',
      project: 'owner/repo',
      iid: '15',
    });
    expect(
      parseReviewUrl('https://gitlab.example.com/group/%zz/-/merge_requests/1'),
    ).toBeUndefined();
    expect(parseReviewUrl('https://github.com/owner/%zz/pull/1')).toBeUndefined();
  });
});

describe('classifyGitLabError', () => {
  test('keeps the first line of unknown errors', () => {
    expect(classifyGitLabError('glab: dial tcp: timeout\nmore', 1)).toMatchObject({
      kind: 'request',
      message: 'dial tcp: timeout',
    });
  });
});

describe('GitHub checks rollup', () => {
  test('prioritizes failures and never marks partial checks green', () => {
    expect(
      checks(
        [
          { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' },
          { __typename: 'StatusContext', state: 'PENDING' },
        ],
        true,
        'url',
      ),
    ).toMatchObject({ status: 'FAILED', label: '1 check failed, 1 check pending' });
    expect(
      checks([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' }], true, 'url')
        .status,
    ).toBe('SUCCESS');
    expect(checks([], false, 'url').status).toBe('PENDING');
    expect(
      checks(
        [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'NEW_UNKNOWN_VALUE' }],
        true,
        'url',
      ).status,
    ).toBe('PENDING');
  });

  test('names the failed checks of a commit while others still run', () => {
    const rollup = checks(
      [
        {
          __typename: 'CheckRun',
          id: 'CR_1',
          name: 'test',
          status: 'COMPLETED',
          conclusion: 'FAILURE',
          detailsUrl: 'https://github.com/o/r/actions/runs/1',
        },
        { __typename: 'StatusContext', id: 'SC_1', context: 'ci/legacy', state: 'ERROR' },
        { __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS' },
      ],
      true,
      'url',
      'abc123',
    );
    expect(rollup).toMatchObject({
      status: 'FAILED',
      id: 'abc123',
      running: true,
      failedJobsComplete: true,
      failedJobs: [
        { id: 'CR_1', name: 'test', url: 'https://github.com/o/r/actions/runs/1' },
        { id: 'SC_1', name: 'ci/legacy' },
      ],
    });
    expect(checks([], true, 'url').id).toBeUndefined();
  });

  test('separates cancellations and stale checks from failures', () => {
    for (const conclusion of [
      'FAILURE',
      'ERROR',
      'TIMED_OUT',
      'ACTION_REQUIRED',
      'STARTUP_FAILURE',
    ]) {
      expect(
        checks(
          [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion }],
          true,
          'url',
          'sha',
        ),
      ).toMatchObject({ status: 'FAILED', failedJobs: [{ name: 'test' }] });
    }
    const cancelled = Array.from({ length: 9 }, (_, index) => ({
      __typename: 'CheckRun',
      name: `cancelled-${index}`,
      status: 'COMPLETED',
      conclusion: 'CANCELLED',
    }));
    expect(checks(cancelled, true, 'url', 'sha')).toMatchObject({
      status: 'CANCELLED',
      label: '9 checks cancelled',
      failedJobs: [],
    });
    expect(
      checks(
        [
          ...cancelled,
          { __typename: 'CheckRun', name: 'aggregate', status: 'COMPLETED', conclusion: 'FAILURE' },
        ],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({
      status: 'FAILED',
      label: '1 check failed, 9 checks cancelled',
      failedJobs: [{ name: 'aggregate' }],
    });
    expect(
      checks([...cancelled, { __typename: 'CheckRun', status: 'QUEUED' }], true, 'url', 'sha'),
    ).toMatchObject({
      status: 'PENDING',
      label: '9 checks cancelled, 1 check pending',
      failedJobs: [],
    });
    expect(checks(cancelled, false, 'url').status).toBe('PENDING');
    expect(
      checks([{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'STALE' }], true, 'url'),
    ).toMatchObject({ status: 'CANCELLED', label: '1 check stale' });
  });

  test('selects newer attempts without merging different workflows or apps', () => {
    const attempt = (
      id: string,
      conclusion: string,
      createdAt: string,
      workflow = 'workflow',
      app = 'actions',
    ) => ({
      __typename: 'CheckRun',
      id,
      name: 'test',
      status: 'COMPLETED',
      conclusion,
      startedAt: createdAt,
      checkSuite: { createdAt, app: { id: app }, workflowRun: { workflow: { id: workflow } } },
    });
    const old = attempt('old', 'FAILURE', '2026-11-14T10:00:00Z');
    const passed = attempt('new', 'SUCCESS', '2026-11-14T11:00:00Z');
    for (const nodes of [
      [old, passed],
      [passed, old],
    ]) {
      expect(checks(nodes, true, 'url', 'sha')).toMatchObject({
        status: 'SUCCESS',
        label: '1 check passed',
        failedJobs: [],
      });
      expect(checks(nodes, false, 'url').status).toBe('PENDING');
    }
    expect(
      checks(
        [passed, old, attempt('other', 'FAILURE', old.startedAt, 'other')],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({ status: 'FAILED', failedJobs: [{ id: 'other' }] });
    expect(
      checks(
        [passed, attempt('other', 'FAILURE', old.startedAt, 'workflow', 'other')],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({ status: 'FAILED', failedJobs: [{ id: 'other' }] });
    expect(
      checks(
        [old, { ...passed, status: 'QUEUED', conclusion: '', startedAt: null }],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({ status: 'PENDING', failedJobs: [] });
    expect(
      checks(
        [
          old,
          {
            ...passed,
            startedAt: 'invalid',
            checkSuite: { ...passed.checkSuite, createdAt: 'invalid' },
          },
        ],
        true,
        'url',
        'sha',
      ).status,
    ).toBe('FAILED');
    expect(
      checks(
        [
          { ...old, checkSuite: null },
          { ...passed, checkSuite: null },
        ],
        true,
        'url',
        'sha',
      ).status,
    ).toBe('FAILED');
  });

  test('newer workflows supersede old jobs even when the old job started later', () => {
    const old = {
      __typename: 'CheckRun',
      name: 'aggregate',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      startedAt: '2026-11-14T23:48:00Z',
      checkSuite: {
        createdAt: '2026-11-14T23:45:38Z',
        app: { id: 'actions' },
        workflowRun: { workflow: { id: 'ci' } },
      },
    };
    const replacement = {
      ...old,
      conclusion: 'SUCCESS',
      startedAt: '2026-11-14T23:46:38Z',
      checkSuite: { ...old.checkSuite, createdAt: '2026-11-14T23:45:41Z' },
    };
    expect(checks([replacement, old], true, 'url', 'sha')).toMatchObject({
      status: 'SUCCESS',
      failedJobs: [],
    });
    expect(
      checks([old, { ...replacement, checkSuite: old.checkSuite }], true, 'url', 'sha'),
    ).toMatchObject({ status: 'FAILED' });
  });

  test('keeps distinct same-name jobs and ambiguous retries within one workflow suite', () => {
    const failed = {
      __typename: 'CheckRun',
      id: 'linux',
      name: 'test',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      startedAt: '2026-11-14T10:01:00Z',
      checkSuite: {
        createdAt: '2026-11-14T10:00:00Z',
        app: { id: 'actions' },
        workflowRun: { workflow: { id: 'ci' } },
      },
    };
    const passed = {
      ...failed,
      id: 'macos',
      conclusion: 'SUCCESS',
      startedAt: '2026-11-14T10:02:00Z',
    };
    for (const nodes of [
      [failed, passed],
      [passed, failed],
    ]) {
      expect(checks(nodes, true, 'url', 'sha')).toMatchObject({
        status: 'FAILED',
        failedJobs: [{ id: 'linux' }],
      });
    }
    expect(
      checks(
        [failed, { ...passed, id: 'retry', status: 'QUEUED', conclusion: '', startedAt: null }],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({
      status: 'FAILED',
      running: true,
      failedJobs: [{ id: 'linux' }],
    });
    expect(
      checks(
        [
          { ...failed, checkSuite: { ...failed.checkSuite, workflowRun: null } },
          {
            ...passed,
            checkSuite: {
              ...passed.checkSuite,
              createdAt: '2026-11-14T11:00:00Z',
              workflowRun: null,
            },
          },
        ],
        true,
        'url',
        'sha',
      ),
    ).toMatchObject({
      status: 'FAILED',
      failedJobs: [{ id: 'linux' }],
    });
  });

  test('distinguishes passed, skipped, and neutral checks', () => {
    const passed = [
      { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'StatusContext', state: 'SUCCESS' },
    ];
    expect(checks(passed, true, 'url')).toEqual({
      status: 'SUCCESS',
      label: '2 checks passed',
      url: 'url',
    });
    expect(
      checks(
        [
          ...passed,
          { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' },
          { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'NEUTRAL' },
        ],
        true,
        'url',
      ),
    ).toMatchObject({
      status: 'SUCCESS',
      label: '2 checks passed, 1 check skipped, 1 check neutral',
    });
  });
});

describe('createGitLabSource', () => {
  test('falls back when approvedAt or extended status fields are missing and populates canMerge and authorUsername', async () => {
    const unsupportedApprovedAt = new Set<string>();
    const unsupportedExtendedStatus = new Set<string>();
    const queries: string[] = [];

    const source = createGitLabSource(
      async (_host, queryText) => {
        queries.push(queryText);
        if (queryText.includes('approvedAt')) {
          throw new ForgeError('request', "Field 'approvedAt' doesn't exist on type 'Interaction'");
        }
        if (queryText.includes('approvalState')) {
          throw new ForgeError(
            'request',
            "Field 'approvalState' doesn't exist on type 'MergeRequest'",
          );
        }
        if (queryText.includes('onlyAllowMergeIfAllDiscussionsAreResolved')) {
          return { project: { onlyAllowMergeIfAllDiscussionsAreResolved: false } };
        }
        if (queryText.includes('userPermissions { canMerge }')) {
          return {
            project: {
              mergeRequest: {
                diffHeadSha: 'sha123',
                autoMergeEnabled: false,
                detailedMergeStatus: 'MERGEABLE',
                userPermissions: { canMerge: true },
                availableAutoMergeStrategies: ['merge_when_checks_pass'],
              },
            },
          };
        }
        return { p0: { mergeRequest: gitlabMrNode() } };
      },
      { unsupportedApprovedAt, unsupportedExtendedStatus },
    );

    const mr = await source.fetchByProjects(
      [{ host: 'gitlab.example.com', path: 'team/app' }],
      '12',
    );
    expect(mr).toMatchObject({
      iid: '12',
      authorID: 'gid://gitlab/User/1',
      authorUsername: 'pedro',
      canMerge: true,
      autoMergeAvailable: true,
    });
    expect(unsupportedApprovedAt.has('gitlab.example.com')).toBe(true);
    expect(unsupportedExtendedStatus.has('gitlab.example.com')).toBe(true);
    expect(queries.some((queryText) => queryText.includes('userPermissions { canMerge }'))).toBe(
      true,
    );
  });

  test('fetchByBranch returns [] for empty targets and filters other source projects', async () => {
    let calls = 0;
    const source = createGitLabSource(async (_host, queryText) => {
      calls++;
      if (queryText.includes('onlyAllowMergeIfAllDiscussionsAreResolved')) {
        return { project: { onlyAllowMergeIfAllDiscussionsAreResolved: false } };
      }
      if (queryText.includes('userPermissions { canMerge }')) {
        return { project: { mergeRequest: { userPermissions: { canMerge: true } } } };
      }
      return {
        p0: {
          mergeRequests: {
            nodes: [
              gitlabMrNode({ iid: '1', sourceProject: { fullPath: 'other/fork' } }),
              gitlabMrNode({ iid: '2', sourceProject: { fullPath: 'team/app' } }),
            ],
          },
        },
      };
    });

    expect(
      await source.fetchByBranch({ host: 'gitlab.example.com', path: 'team/app' }, [], 'feat'),
    ).toEqual([]);
    expect(calls).toBe(0);

    const results = await source.fetchByBranch(
      { host: 'gitlab.example.com', path: 'team/app' },
      [{ host: 'gitlab.example.com', path: 'team/app' }],
      'feat',
    );
    expect(results.map((item) => item.iid)).toEqual(['2']);
  });
});

describe('createGitHubSource', () => {
  test('falls back on older GHE schemas missing autoMergeRequest and caches the host', async () => {
    const unsupportedAutoMerge = new Set<string>();
    const queries: string[] = [];

    const source = createGitHubSource(
      async (_host, queryText) => {
        queries.push(queryText);
        if (queryText.includes('autoMergeRequest')) {
          throw new ForgeError(
            'request',
            "Field 'autoMergeRequest' doesn't exist on type 'PullRequest'",
          );
        }
        return { repository: { pullRequest: githubPrNode({ autoMergeRequest: undefined }) } };
      },
      { unsupportedAutoMerge },
    );

    const first = await source.fetchByProjects(
      [{ host: 'ghe.example.com', path: 'owner/repo' }],
      '42',
    );
    expect(first).toMatchObject({
      iid: '42',
      authorID: 'U_AUTHOR',
      authorUsername: 'pedro',
    });
    expect(first?.autoMergeEnabled).toBeUndefined();
    expect(unsupportedAutoMerge.has('ghe.example.com')).toBe(true);
    expect(queries.filter((text) => text.includes('autoMergeRequest'))).toHaveLength(1);

    // Second query on the cached host skips autoMergeRequest directly.
    await source.fetchByProjects([{ host: 'ghe.example.com', path: 'owner/repo' }], '42');
    expect(queries.filter((text) => text.includes('autoMergeRequest'))).toHaveLength(1);
  });

  test('marks reviewersComplete false instead of throwing when reviewer pagination stops early', async () => {
    const missingCursor = createGitHubSource(async () => ({
      repository: {
        pullRequest: githubPrNode({
          reviewRequests: {
            nodes: [{ requestedReviewer: { __typename: 'User', id: 'U1', login: 'alice' } }],
            pageInfo: { hasNextPage: true },
          },
        }),
      },
    }));

    const pr1 = await missingCursor.fetchByProjects(
      [{ host: 'github.com', path: 'owner/repo' }],
      '42',
    );
    expect(pr1?.reviewersComplete).toBe(false);
    expect(pr1?.awaitingReviewers).toEqual(['alice']);

    const missingNextPage = createGitHubSource(async (_host, queryText) => {
      if (queryText.includes('$after')) {
        return { repository: { pullRequest: null } };
      }
      return {
        repository: {
          pullRequest: githubPrNode({
            reviewRequests: {
              nodes: [{ requestedReviewer: { __typename: 'User', id: 'U1', login: 'alice' } }],
              pageInfo: { hasNextPage: true, endCursor: 'c1' },
            },
          }),
        },
      };
    });

    const pr2 = await missingNextPage.fetchByProjects(
      [{ host: 'github.com', path: 'owner/repo' }],
      '42',
    );
    expect(pr2?.reviewersComplete).toBe(false);
    expect(pr2?.awaitingReviewers).toEqual(['alice']);
  });

  test('fetchByBranch filters out PRs from other head repositories', async () => {
    const source = createGitHubSource(async () => ({
      repository: {
        pullRequests: {
          nodes: [
            githubPrNode({
              number: 1,
              url: 'https://github.com/owner/repo/pull/1',
              headRepository: { nameWithOwner: 'other/fork' },
            }),
            githubPrNode({
              number: 2,
              url: 'https://github.com/owner/repo/pull/2',
              headRepository: { nameWithOwner: 'owner/repo' },
            }),
          ],
          pageInfo: { hasNextPage: false },
        },
      },
    }));

    const results = await source.fetchByBranch(
      { host: 'github.com', path: 'owner/repo' },
      [{ host: 'github.com', path: 'owner/repo' }],
      'feat/readiness',
    );
    expect(results.map((item) => item.iid)).toEqual(['2']);
  });
});
