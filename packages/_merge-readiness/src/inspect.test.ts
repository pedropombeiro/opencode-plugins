import { describe, expect, test } from 'bun:test';
import { inspectMergeReadiness } from './inspect.ts';
import { createGitHubSource, createGitLabSource } from './sources.ts';
import { createGitHubHttpTransport, createGitLabHttpTransport } from './transports/http.ts';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('inspectMergeReadiness external acceptance tests', () => {
  test('inspects a GitLab MR via origin-bound HTTP transport in summary and deep modes', async () => {
    const queries: string[] = [];
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      const { query } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        query: string;
      };

      queries.push(query);

      if (query.includes('currentUser')) {
        return jsonResponse({
          currentUser: { id: 'gid://gitlab/User/2', username: 'alice' },
        });
      }

      if (query.includes('onlyAllowMergeIfAllDiscussionsAreResolved')) {
        return jsonResponse({ project: { onlyAllowMergeIfAllDiscussionsAreResolved: true } });
      }

      if (query.includes('note(id: $note)')) {
        return jsonResponse({
          note: {
            discussion: {
              id: 'gid://gitlab/Discussion/d1',
              resolvable: true,
              resolved: false,
              noteable: { webUrl: 'https://gitlab.example.com/team/app/-/merge_requests/12' },
              notes: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'gid://gitlab/DiffNote/100',
                    url: 'https://gitlab.example.com/team/app/-/merge_requests/12#note_100',
                    body: 'Could we rename this helper?',
                    createdAt: '2026-01-01T10:00:00Z',
                    system: false,
                    position: { newPath: 'src/app.ts', newLine: 15, oldPath: null, oldLine: null },
                    author: { id: 'gid://gitlab/User/2', username: 'alice', bot: false },
                  },
                  {
                    id: 'gid://gitlab/DiffNote/101',
                    url: 'https://gitlab.example.com/team/app/-/merge_requests/12#note_101',
                    body: 'Renamed in the latest commit.',
                    createdAt: '2026-01-01T10:05:00Z',
                    system: false,
                    position: { newPath: 'src/app.ts', newLine: 15, oldPath: null, oldLine: null },
                    author: { id: 'gid://gitlab/User/1', username: 'pedro', bot: false },
                  },
                ],
              },
            },
          },
        });
      }

      if (query.includes('notes(first: 1)')) {
        return jsonResponse({
          project: {
            mergeRequest: {
              state: 'opened',
              discussions: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    id: 'gid://gitlab/Discussion/d1',
                    resolvable: true,
                    resolved: false,
                    notes: { nodes: [{ id: 'gid://gitlab/DiffNote/100' }] },
                  },
                ],
              },
            },
          },
        });
      }

      return jsonResponse({
        p0: {
          mergeRequest: {
            iid: '12',
            title: 'Refactor readiness engine',
            webUrl: 'https://gitlab.example.com/team/app/-/merge_requests/12',
            state: 'opened',
            draft: false,
            conflicts: false,
            approved: false,
            approvedBy: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            approvalsRequired: 2,
            approvalsLeft: 2,
            autoMergeEnabled: false,
            mergeTrainCar: null,
            approvalState: {
              rules: [
                {
                  name: 'Backend',
                  type: 'REGULAR',
                  approvalsRequired: 2,
                  approved: false,
                  eligibleApprovers: [
                    { username: 'alice', type: 'HUMAN', bot: false },
                    { username: 'bob', type: 'HUMAN', bot: false },
                  ],
                },
              ],
            },
            mergeStatusEnum: 'CAN_BE_MERGED',
            detailedMergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
            diffHeadSha: 'sha-remote',
            updatedAt: '2026-01-01T10:05:00Z',
            targetBranch: 'main',
            sourceBranch: 'feat/extract',
            sourceProject: { fullPath: 'team/app' },
            targetProject: { fullPath: 'team/app' },
            author: { id: 'gid://gitlab/User/1' },
            headPipeline: {
              id: 'gid://gitlab/Ci::Pipeline/9',
              status: 'SUCCESS',
              path: '/team/app/-/pipelines/9',
              detailedStatus: { label: 'passed' },
              jobs: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
            reviewers: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: 'gid://gitlab/User/2',
                  type: 'HUMAN',
                  username: 'alice',
                  bot: false,
                  mergeRequestInteraction: {
                    reviewState: 'REVIEW_STARTED',
                    approved: false,
                    approvedAt: null,
                  },
                },
              ],
            },
            discussions: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ resolvable: true, resolved: false }],
            },
          },
        },
      });
    }) as unknown as typeof fetch;

    const source = createGitLabSource(
      createGitLabHttpTransport({
        origin: 'https://gitlab.example.com',
        token: 'fixture-gl-value',
        fetch: fetchMock,
      }),
    );

    const summary = await inspectMergeReadiness(
      source,
      'https://gitlab.example.com/team/app/-/merge_requests/12',
      { localHeadSha: 'sha-local' },
    );

    expect(summary).toBeDefined();
    expect(summary?.tier).toBe('summary');
    expect(summary?.perspective).toBe('reviewer');
    expect(summary?.viewer).toMatchObject({
      id: 'gid://gitlab/User/2',
      username: 'alice',
      verified: true,
      isRequestedReviewer: true,
      eligibleForMissingRules: ['Backend'],
    });
    expect(summary?.todos.find((todo) => todo.code === 'awaiting-review')?.summary).toBe(
      'Your review is requested',
    );
    expect(summary?.todos.find((todo) => todo.code === 'missing-approval-rule')?.summary).toBe(
      'You can contribute an approval for rule: Backend',
    );
    expect(summary?.todos.find((todo) => todo.code === 'local-head-mismatch')?.blocking).toBe(
      false,
    );
    // Summary mode should not fetch full thread bodies
    expect(queries.some((text) => text.includes('note(id: $note)'))).toBe(false);

    // Deep mode fetches full discussion bodies and produces navigation hints
    const deep = await inspectMergeReadiness(
      source,
      'https://gitlab.example.com/team/app/-/merge_requests/12',
      { tier: 'deep' },
    );

    expect(deep?.tier).toBe('deep');
    expect(deep?.completeness.discussionsComplete).toBe(true);
    expect(deep?.completeness.incompleteThreadCount).toBe(0);
    expect(deep?.threads).toHaveLength(1);
    expect(deep?.threads?.[0]).toMatchObject({
      id: 'gid://gitlab/Discussion/d1',
      lastSpeakerRole: 'author',
      viewerParticipated: true,
      hint: "Inspect the author's reply before resolving or following up.",
    });
  });

  test('deep mode fetches unresolvedDiscussions when threadsComplete is false even if unresolvedThreads is 0', async () => {
    let fetchedDeepThreads = false;
    const source = createGitLabSource(async (_host, query) => {
      if (query.includes('currentUser')) {
        return { currentUser: { id: 'gid://gitlab/User/1', username: 'pedro' } };
      }

      if (query.includes('notes(first: 1)')) {
        fetchedDeepThreads = true;
        return {
          project: {
            mergeRequest: {
              state: 'opened',
              discussions: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        };
      }

      return {
        p0: {
          mergeRequest: {
            iid: '5',
            title: 'Many threads',
            webUrl: 'https://gitlab.com/g/p/-/merge_requests/5',
            state: 'opened',
            draft: false,
            conflicts: false,
            approved: true,
            approvedBy: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ id: 'gid://gitlab/User/2', username: 'alice', bot: false }],
            },
            autoMergeEnabled: false,
            detailedMergeStatus: 'MERGEABLE',
            diffHeadSha: 'sha1',
            updatedAt: '2026-01-01T00:00:00Z',
            targetBranch: 'main',
            sourceBranch: 'feat',
            sourceProject: { fullPath: 'g/p' },
            targetProject: { fullPath: 'g/p' },
            author: { id: 'gid://gitlab/User/1' },
            headPipeline: null,
            reviewers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            // hasNextPage=true with endCursor=null -> unresolvedThreads() stops with complete=false and count=0
            discussions: {
              pageInfo: { hasNextPage: true, endCursor: null },
              nodes: [],
            },
          },
        },
      };
    });

    const result = await inspectMergeReadiness(
      source,
      'https://gitlab.com/g/p/-/merge_requests/5',
      {
        tier: 'deep',
      },
    );

    expect(fetchedDeepThreads).toBe(true);
    expect(result?.stage).toBe('indeterminate');
    expect(result?.completeness.threadsComplete).toBe(false);
    expect(result?.completeness.discussionsComplete).toBe(true);
  });

  test('inspects a GitHub PR via origin-bound HTTP transport and rejects mismatched hosts', async () => {
    const fetchMock = (async (_url: string | URL | Request, init?: RequestInit) => {
      const { query } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        query: string;
      };

      if (query.includes('viewer { id login }')) {
        return jsonResponse({ viewer: { id: 'U_AUTHOR', login: 'pedro' } });
      }

      return jsonResponse({
        repository: {
          pullRequest: {
            number: 77,
            title: 'Add readiness package',
            url: 'https://github.com/owner/repo/pull/77',
            state: 'OPEN',
            isDraft: false,
            mergeable: 'MERGEABLE',
            reviewDecision: 'APPROVED',
            autoMergeRequest: null,
            headRefOid: 'abc999',
            headRefName: 'feat/readiness',
            headRepository: { nameWithOwner: 'owner/repo' },
            baseRepository: { nameWithOwner: 'owner/repo' },
            baseRefName: 'main',
            updatedAt: '2026-01-02T00:00:00Z',
            author: { id: 'U_AUTHOR' },
            reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
            reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
            latestReviews: { nodes: [] },
            latestOpinionatedReviews: {
              nodes: [
                {
                  id: 'R_1',
                  state: 'APPROVED',
                  author: { __typename: 'User', id: 'U_REV', login: 'alice' },
                },
              ],
              pageInfo: { hasNextPage: false },
            },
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
          },
        },
      });
    }) as unknown as typeof fetch;

    const github = createGitHubSource(
      createGitHubHttpTransport({
        origin: 'https://api.github.com',
        token: 'fixture-gl-value',
        fetch: fetchMock,
      }),
    );

    const result = await inspectMergeReadiness({ github }, 'https://github.com/owner/repo/pull/77');

    expect(result).toBeDefined();
    expect(result?.forge).toBe('github');
    expect(result?.perspective).toBe('author');
    expect(result?.stage).toBe('ready');
    expect(result?.autoMergeActive).toBe(false);
    expect(result?.facts.autoMergeEnabled).toBe(false);
    expect(result?.canMergeNow).toBe('unknown');
    expect(result?.canEnableAutoMerge).toBe('unknown');

    // Mismatched GHE host must fail before sending credentials
    await expect(
      inspectMergeReadiness({ github }, 'https://ghe.example.com/owner/repo/pull/77'),
    ).rejects.toMatchObject({ kind: 'auth' });
  });

  test('queries GitHub autoMergeRequest and normalizes auto-merge, null reviewDecision, and cancelled checks', async () => {
    const seenQueries: string[] = [];
    const source = createGitHubSource(async (_host, queryText) => {
      seenQueries.push(queryText);
      if (queryText.includes('viewer { id login }')) {
        return { viewer: { id: 'U_AUTHOR', login: 'pedro' } };
      }

      return {
        repository: {
          pullRequest: {
            number: 88,
            title: 'Auto-merge PR',
            url: 'https://github.com/owner/repo/pull/88',
            state: 'OPEN',
            isDraft: false,
            mergeable: 'MERGEABLE',
            reviewDecision: null,
            autoMergeRequest: { enabledAt: '2026-01-03T12:00:00Z' },
            headRefOid: 'sha88',
            headRefName: 'feat/auto',
            headRepository: { nameWithOwner: 'owner/repo' },
            baseRepository: { nameWithOwner: 'owner/repo' },
            baseRefName: 'main',
            updatedAt: '2026-01-03T12:00:00Z',
            author: { id: 'U_AUTHOR' },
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
                            name: 'ci',
                            status: 'COMPLETED',
                            conclusion: 'CANCELLED',
                          },
                        ],
                        pageInfo: { hasNextPage: false },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      };
    });

    const result = await inspectMergeReadiness(source, 'https://github.com/owner/repo/pull/88');

    expect(seenQueries.some((text) => text.includes('autoMergeRequest { enabledAt }'))).toBe(true);
    expect(result?.autoMergeActive).toBe(true);
    expect(result?.facts.autoMergeEnabled).toBe(true);
    expect(result?.stage).toBe('auto-merge-active');
    expect(result?.todos.some((todo) => todo.code === 'needs-reviewer')).toBe(false);
    expect(result?.todos.some((todo) => todo.code === 'ci-cancelled')).toBe(true);
  });

  test('merges options.viewer with authViewer when matching so --viewer <username> preserves auth ID and permissions', async () => {
    const source = createGitLabSource(async (_host, queryText) => {
      if (queryText.includes('currentUser')) {
        return { currentUser: { id: 'gid://gitlab/User/1', username: 'pedro' } };
      }

      if (queryText.includes('onlyAllowMergeIfAllDiscussionsAreResolved')) {
        return { project: { onlyAllowMergeIfAllDiscussionsAreResolved: false } };
      }

      if (queryText.includes('userPermissions { canMerge }')) {
        return {
          project: {
            mergeRequest: {
              diffHeadSha: 'sha9',
              autoMergeEnabled: false,
              detailedMergeStatus: 'MERGEABLE',
              userPermissions: { canMerge: true },
              availableAutoMergeStrategies: ['merge_when_checks_pass'],
            },
          },
        };
      }

      return {
        p0: {
          mergeRequest: {
            iid: '9',
            title: 'Author MR',
            webUrl: 'https://gitlab.com/g/p/-/merge_requests/9',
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
            diffHeadSha: 'sha9',
            updatedAt: '2026-01-01T00:00:00Z',
            targetBranch: 'main',
            sourceBranch: 'feat',
            sourceProject: { fullPath: 'g/p' },
            targetProject: { fullPath: 'g/p' },
            author: { id: 'gid://gitlab/User/1', username: 'pedro' },
            headPipeline: {
              id: 'gid://gitlab/Ci::Pipeline/1',
              status: 'SUCCESS',
              path: '/g/p/-/pipelines/1',
              detailedStatus: { label: 'passed' },
              jobs: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
            reviewers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            discussions: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        },
      };
    });

    const result = await inspectMergeReadiness(
      source,
      'https://gitlab.com/g/p/-/merge_requests/9',
      {
        viewer: { username: 'Pedro' },
      },
    );

    expect(result?.viewer.id).toBe('gid://gitlab/User/1');
    expect(result?.viewer.isAuthenticatedAccount).toBe(true);
    expect(result?.viewer.isAuthor).toBe(true);
    expect(result?.perspective).toBe('author');
    expect(result?.canMergeNow).toBe(true);
  });

  test('deep mode preserves readiness and sets discussionsComplete: false when unresolvedDiscussions rejects', async () => {
    const source = createGitLabSource(async (_host, queryText) => {
      if (queryText.includes('currentUser')) {
        return { currentUser: { id: 'gid://gitlab/User/1', username: 'pedro' } };
      }

      if (queryText.includes('onlyAllowMergeIfAllDiscussionsAreResolved')) {
        return { project: { onlyAllowMergeIfAllDiscussionsAreResolved: false } };
      }

      if (queryText.includes('userPermissions { canMerge }')) {
        return {
          project: {
            mergeRequest: {
              diffHeadSha: 'sha10',
              autoMergeEnabled: false,
              detailedMergeStatus: 'MERGEABLE',
              userPermissions: { canMerge: true },
              availableAutoMergeStrategies: ['merge_when_checks_pass'],
            },
          },
        };
      }

      if (queryText.includes('notes(first: 1)')) {
        throw new Error('discussion request timed out');
      }

      return {
        p0: {
          mergeRequest: {
            iid: '10',
            title: 'Mergeable MR with optional thread',
            webUrl: 'https://gitlab.com/g/p/-/merge_requests/10',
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
            diffHeadSha: 'sha10',
            updatedAt: '2026-01-01T00:00:00Z',
            targetBranch: 'main',
            sourceBranch: 'feat',
            sourceProject: { fullPath: 'g/p' },
            targetProject: { fullPath: 'g/p' },
            author: { id: 'gid://gitlab/User/1', username: 'pedro' },
            headPipeline: {
              id: 'gid://gitlab/Ci::Pipeline/1',
              status: 'SUCCESS',
              path: '/g/p/-/pipelines/1',
              detailedStatus: { label: 'passed' },
              jobs: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
            reviewers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            discussions: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ resolvable: true, resolved: false }],
            },
          },
        },
      };
    });

    const summary = await inspectMergeReadiness(
      source,
      'https://gitlab.com/g/p/-/merge_requests/10',
    );

    expect(summary?.stage).toBe('ready');
    expect(summary?.canMergeNow).toBe(true);

    const deep = await inspectMergeReadiness(source, 'https://gitlab.com/g/p/-/merge_requests/10', {
      tier: 'deep',
    });

    expect(deep?.stage).toBe('ready');
    expect(deep?.canMergeNow).toBe(true);
    expect(deep?.completeness.complete).toBe(true);
    expect(deep?.completeness.discussionsComplete).toBe(false);
    expect(deep?.threads).toEqual([]);
  });
});
