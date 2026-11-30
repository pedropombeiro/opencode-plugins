import { describe, expect, test } from 'bun:test';
import type { ExecOptions, ExecResult } from '../../_shared/src/exec.ts';
import { createCliSource, normalizeEnvHost, parseCliArgs, runCli } from './cli.ts';

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('parseCliArgs', () => {
  test('parses URL, --deep, --role, --local-head, --viewer, and --viewer-id', () => {
    expect(
      parseCliArgs([
        'https://gitlab.com/g/p/-/merge_requests/1',
        '--deep',
        '--role',
        'reviewer',
        '--local-head',
        'abc123',
        '--viewer',
        'alice',
        '--viewer-id',
        'gid://gitlab/User/2',
      ]),
    ).toEqual({
      url: 'https://gitlab.com/g/p/-/merge_requests/1',
      tier: 'deep',
      role: 'reviewer',
      localHeadSha: 'abc123',
      viewer: { id: 'gid://gitlab/User/2', username: 'alice' },
      help: false,
    });
  });

  test('rejects invalid roles, unknown flags, extra args, and option-like values', () => {
    expect(() =>
      parseCliArgs(['https://gitlab.com/g/p/-/merge_requests/1', '--role', 'invalid']),
    ).toThrow('Invalid --role value');
    expect(() => parseCliArgs(['--unknown'])).toThrow('Unknown option: --unknown');
    expect(() =>
      parseCliArgs([
        'https://gitlab.com/g/p/-/merge_requests/1',
        'https://gitlab.com/g/p/-/merge_requests/2',
      ]),
    ).toThrow('Unexpected extra argument');

    for (const flag of ['--role', '--local-head', '--viewer', '--viewer-id']) {
      expect(() => parseCliArgs([flag, '--deep'])).toThrow(`Missing value for ${flag}`);
      expect(() => parseCliArgs([flag])).toThrow(`Missing value for ${flag}`);
    }
  });
});

describe('normalizeEnvHost', () => {
  test('normalizes bare hostnames, trailing slashes, and full URLs with ports', () => {
    expect(normalizeEnvHost(undefined, 'gitlab.com')).toBe('gitlab.com');
    expect(normalizeEnvHost('   ', 'gitlab.com')).toBe('gitlab.com');
    expect(normalizeEnvHost('GITLAB.EXAMPLE.COM/', 'gitlab.com')).toBe('gitlab.example.com');
    expect(normalizeEnvHost('https://gitlab.example.com:8443/api/v4', 'gitlab.com')).toBe(
      'gitlab.example.com:8443',
    );
    expect(normalizeEnvHost('https://ghe.example.com/', 'github.com')).toBe('ghe.example.com');
  });
});

describe('createCliSource & runCli', () => {
  test('uses HTTP transport when env host matches and falls back past empty token strings', async () => {
    const calls: Array<{ url: string; auth?: string }> = [];
    const fetchMock = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      calls.push({ url: String(input), auth: headers.Authorization });
      const { query } = JSON.parse(String(init?.body ?? '{}')) as { query: string };
      if (query.includes('currentUser')) {
        return jsonResponse({ currentUser: { id: 'gid://gitlab/User/1', username: 'pedro' } });
      }
      return jsonResponse({ p0: { mergeRequest: null } });
    }) as unknown as typeof fetch;

    const source = createCliSource(
      { forge: 'gitlab', host: 'gitlab.example.com:8443', project: 'g/p', iid: '1' },
      {
        env: {
          GITLAB_TOKEN: '',
          GL_TOKEN: 'fallback-gl-credential',
          GITLAB_HOST: 'https://gitlab.example.com:8443',
        },
        fetch: fetchMock,
      },
    );

    expect(
      await source.fetchByProjects([{ host: 'gitlab.example.com:8443', path: 'g/p' }], '1'),
    ).toBeUndefined();
    expect(calls[0]).toEqual({
      url: 'https://gitlab.example.com:8443/api/graphql',
      auth: 'Bearer fallback-gl-credential',
    });
  });

  test('strips env tokens when falling back to glab/gh for a foreign host', async () => {
    const gitlabExecCalls: Array<{ file: string; options?: ExecOptions }> = [];
    const gitlabSource = createCliSource(
      { forge: 'gitlab', host: 'other.gitlab.internal', project: 'g/p', iid: '1' },
      {
        env: {
          GITLAB_TOKEN: 'foreign-gl-credential',
          GITLAB_HOST: 'gitlab.com',
        },
        exec: async (file, _args, options): Promise<ExecResult> => {
          gitlabExecCalls.push({ file, options });
          return {
            stdout: JSON.stringify({ data: { p0: { mergeRequest: null } } }),
            stderr: '',
            code: 0,
          };
        },
      },
    );
    await gitlabSource.fetchByProjects([{ host: 'other.gitlab.internal', path: 'g/p' }], '1');
    expect(gitlabExecCalls[0]?.file).toBe('glab');
    expect(gitlabExecCalls[0]?.options?.env).toEqual({
      GITLAB_TOKEN: undefined,
      GL_TOKEN: undefined,
    });

    const githubExecCalls: Array<{ file: string; options?: ExecOptions }> = [];
    const githubSource = createCliSource(
      { forge: 'github', host: 'ghe.internal', project: 'o/r', iid: '1' },
      {
        env: {
          GITHUB_TOKEN: '',
          GH_TOKEN: 'foreign-gh-credential',
          GH_HOST: 'github.com',
        },
        exec: async (file, _args, options): Promise<ExecResult> => {
          githubExecCalls.push({ file, options });
          return {
            stdout: JSON.stringify({ data: { repository: { pullRequest: null } } }),
            stderr: '',
            code: 0,
          };
        },
      },
    );
    await githubSource.fetchByProjects([{ host: 'ghe.internal', path: 'o/r' }], '1');
    expect(githubExecCalls[0]?.file).toBe('gh');
    expect(githubExecCalls[0]?.options?.env).toEqual({
      GITHUB_TOKEN: undefined,
      GH_TOKEN: undefined,
    });
  });

  test('writes help to stdout, usage errors to stderr, and JSON readiness to stdout', async () => {
    const run = async (
      argv: string[],
      runtime: Parameters<typeof runCli>[1] = {},
    ): Promise<{ code: number; stdout: string; stderr: string }> => {
      let stdout = '';
      let stderr = '';
      const code = await runCli(argv, {
        ...runtime,
        stdout: (chunk) => {
          stdout += chunk;
        },
        stderr: (chunk) => {
          stderr += chunk;
        },
      });
      return { code, stdout, stderr };
    };

    const help = await run(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage:');
    expect(help.stderr).toBe('');

    const missing = await run([]);
    expect(missing.code).toBe(2);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('Usage:');

    const invalidFlag = await run(['--viewer', '--deep']);
    expect(invalidFlag.code).toBe(2);
    expect(invalidFlag.stderr).toContain('Missing value for --viewer');
    expect(invalidFlag.stderr).toContain('Usage:');

    const unsupported = await run(['https://example.com/not-a-review']);
    expect(unsupported.code).toBe(2);
    expect(unsupported.stderr).toContain('Unsupported MR/PR URL');

    const notFound = await run(['https://github.com/o/r/pull/99'], {
      env: { GH_TOKEN: 'gh-cred', GH_HOST: 'github.com' },
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body ?? '{}')) as { query: string };
        if (query.includes('viewer { id login }')) {
          return jsonResponse({ viewer: { id: 'U1', login: 'pedro' } });
        }
        return jsonResponse({ repository: { pullRequest: null } });
      }) as unknown as typeof fetch,
    });
    expect(notFound.code).toBe(1);
    expect(notFound.stderr).toContain('Not found:');

    const ok = await run(['https://github.com/o/r/pull/7'], {
      env: { GH_TOKEN: 'gh-cred', GH_HOST: 'github.com' },
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const { query } = JSON.parse(String(init?.body ?? '{}')) as { query: string };
        if (query.includes('viewer { id login }')) {
          return jsonResponse({ viewer: { id: 'U1', login: 'pedro' } });
        }
        return jsonResponse({
          repository: {
            pullRequest: {
              number: 7,
              title: 'Ready PR',
              url: 'https://github.com/o/r/pull/7',
              state: 'OPEN',
              isDraft: false,
              mergeable: 'MERGEABLE',
              reviewDecision: 'APPROVED',
              autoMergeRequest: null,
              headRefOid: 'sha7',
              headRefName: 'feat/cli',
              headRepository: { nameWithOwner: 'o/r' },
              baseRepository: { nameWithOwner: 'o/r' },
              baseRefName: 'main',
              updatedAt: '2026-01-01T00:00:00Z',
              author: { id: 'U1', login: 'pedro' },
              reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
              reviewRequests: { nodes: [], pageInfo: { hasNextPage: false } },
              latestReviews: { nodes: [] },
              latestOpinionatedReviews: { nodes: [], pageInfo: { hasNextPage: false } },
              copilotReviews: { nodes: [] },
              commits: { nodes: [] },
            },
          },
        });
      }) as unknown as typeof fetch,
    });
    expect(ok.code).toBe(0);
    expect(ok.stderr).toBe('');
    expect(JSON.parse(ok.stdout)).toMatchObject({
      forge: 'github',
      iid: '7',
      stage: 'ready',
      perspective: 'author',
    });
  });
});
