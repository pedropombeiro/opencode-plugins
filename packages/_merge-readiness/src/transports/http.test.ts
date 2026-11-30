import { describe, expect, test } from 'bun:test';
import { ForgeError } from '../types.ts';
import { createGitHubHttpTransport, createGitLabHttpTransport } from './http.ts';

describe('origin-bound HTTP GraphQL transports', () => {
  test('GitLab transport rejects requests for any host other than its bound origin before calling fetch', async () => {
    let called = false;
    const transport = createGitLabHttpTransport({
      origin: 'https://gitlab.example.com',
      token: 'secret-token',
      fetch: (async () => {
        called = true;
        return new Response('{}');
      }) as unknown as typeof fetch,
    });

    await expect(transport('gitlab.com', 'query { currentUser { id } }', {})).rejects.toMatchObject(
      {
        kind: 'auth',
      },
    );
    expect(called).toBe(false);
  });

  test('rejects endpointPath that escapes the bound origin', () => {
    expect(() =>
      createGitLabHttpTransport({
        origin: 'https://gitlab.com',
        endpointPath: 'https://evil.example.com/api/graphql',
        token: 'secret-token',
      }),
    ).toThrow(ForgeError);

    expect(() =>
      createGitHubHttpTransport({
        origin: 'https://api.github.com',
        endpointPath: '//evil.example.com/graphql',
        token: 'secret-token',
      }),
    ).toThrow(ForgeError);
  });

  test('rejects HTTP redirects to prevent credential exfiltration', async () => {
    const transport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      token: 'secret-token',
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        expect(init?.redirect).toBe('manual');
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil.example.com/steal' },
        });
      }) as unknown as typeof fetch,
    });

    await expect(transport('gitlab.com', 'query { currentUser { id } }', {})).rejects.toMatchObject(
      {
        kind: 'request',
      },
    );
  });

  test('GitLab transport sends Bearer token, JSON query/variables, and returns parsed data', async () => {
    let seenUrl = '';
    let seenHeaders: Record<string, string> = {};
    let seenBody = '';
    const transport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      token: 'glpat-test',
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenHeaders = init?.headers as Record<string, string>;
        seenBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ data: { currentUser: { id: 'u1' } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as unknown as typeof fetch,
    });

    const data = await transport('gitlab.com', 'query($iid: String!) { mr(iid: $iid) { id } }', {
      iid: '42',
    });
    expect(seenUrl).toBe('https://gitlab.com/api/graphql');
    expect(seenHeaders.Authorization).toBe('Bearer glpat-test');
    expect(JSON.parse(seenBody)).toEqual({
      query: 'query($iid: String!) { mr(iid: $iid) { id } }',
      variables: { iid: '42' },
    });
    expect(data).toEqual({ currentUser: { id: 'u1' } });
  });

  test('GitHub transport binds api.github.com to github.com host and ignores NOT_FOUND GraphQL errors', async () => {
    let seenUrl = '';
    const transport = createGitHubHttpTransport({
      origin: 'https://api.github.com',
      token: 'ghp-test',
      fetch: (async (url: string | URL | Request) => {
        seenUrl = String(url);
        return new Response(
          JSON.stringify({
            data: { repository: { pullRequest: null } },
            errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a PullRequest' }],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    await expect(transport('ghe.example.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'auth',
    });

    const data = await transport('github.com', 'query($n: Int!) { pr(n: $n) { id } }', { n: 7 });
    expect(seenUrl).toBe('https://api.github.com/graphql');
    expect(data).toEqual({ repository: { pullRequest: null } });
  });

  test('classifies 401, 429, and GraphQL errors cleanly', async () => {
    const authTransport = createGitHubHttpTransport({
      origin: 'https://api.github.com',
      fetch: (async () =>
        new Response(JSON.stringify({ message: 'Bad credentials' }), {
          status: 401,
        })) as unknown as typeof fetch,
    });
    await expect(authTransport('github.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'auth',
    });

    const rateLimitTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      fetch: (async () =>
        new Response('Too many requests', {
          status: 429,
        })) as unknown as typeof fetch,
    });
    await expect(rateLimitTransport('gitlab.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'rate-limit',
    });

    const graphqlErrorTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      fetch: (async () =>
        new Response(
          JSON.stringify({ data: null, errors: [{ message: 'Field foo does not exist' }] }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    await expect(graphqlErrorTransport('gitlab.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'request',
      message: 'Field foo does not exist',
    });
  });
});
