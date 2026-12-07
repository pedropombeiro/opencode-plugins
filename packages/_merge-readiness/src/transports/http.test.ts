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
        seenUrl = url instanceof Request ? url.url : url.toString();
        seenHeaders = init?.headers as Record<string, string>;
        seenBody = typeof init?.body === 'string' ? init.body : '';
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
        seenUrl = url instanceof Request ? url.url : url.toString();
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

  test('enforces https unless loopback or allowInsecureHttp is set', () => {
    expect(() =>
      createGitLabHttpTransport({
        origin: 'http://gitlab.example.com',
      }),
    ).toThrow(ForgeError);

    expect(() =>
      createGitLabHttpTransport({
        origin: 'http://localhost:8080',
      }),
    ).not.toThrow();

    expect(() =>
      createGitLabHttpTransport({
        origin: 'http://gitlab.example.com',
        allowInsecureHttp: true,
      }),
    ).not.toThrow();
  });

  test('rejects browser opaqueredirect, wraps network errors, deduplicates headers, and avoids [object Object]', async () => {
    const opaqueTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      fetch: (async () =>
        ({
          type: 'opaqueredirect',
          status: 0,
          ok: false,
          headers: new Headers(),
          text: async () => '',
        }) as unknown as Response) as unknown as typeof fetch,
    });

    await expect(opaqueTransport('gitlab.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'request',
      message: 'Refused HTTP opaque redirect from GitLab GraphQL endpoint',
    });

    const networkTransport = createGitHubHttpTransport({
      origin: 'https://api.github.com',
      fetch: (async () => {
        throw new TypeError('connect ECONNREFUSED');
      }) as unknown as typeof fetch,
    });

    await expect(networkTransport('github.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'request',
      message: 'GitHub GraphQL network request failed: connect ECONNREFUSED',
    });

    let seenHeaders: Record<string, string> = {};
    const headerTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      headers: {
        Authorization: 'Basic stale',
        authorization: 'Basic caller-cred',
        'user-agent': 'custom-agent',
        accept: 'text/plain',
        'content-type': 'text/plain',
        'X-Extra': '1',
        'x-extra': '2',
      },
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        seenHeaders = init?.headers as Record<string, string>;
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    await headerTransport('gitlab.com', 'query {}', {});
    expect(seenHeaders['user-agent']).toBeUndefined();
    expect(seenHeaders['User-Agent']).toBe('custom-agent');
    expect(seenHeaders.accept).toBeUndefined();
    expect(seenHeaders.Accept).toBe('application/json');
    expect(seenHeaders['content-type']).toBeUndefined();
    expect(seenHeaders['Content-Type']).toBe('application/json');
    expect(seenHeaders.authorization).toBeUndefined();
    expect(seenHeaders.Authorization).toBe('Basic caller-cred');
    expect(seenHeaders['X-Extra']).toBeUndefined();
    expect(seenHeaders['x-extra']).toBe('2');

    let tokenOverrideHeaders: Record<string, string> = {};
    const tokenOverrideTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      token: 'glpat-override',
      headers: {
        authorization: 'Basic caller-cred',
      },
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        tokenOverrideHeaders = init?.headers as Record<string, string>;
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    await tokenOverrideTransport('gitlab.com', 'query {}', {});
    expect(tokenOverrideHeaders.authorization).toBeUndefined();
    expect(tokenOverrideHeaders.Authorization).toBe('Bearer glpat-override');

    const objectMessageTransport = createGitLabHttpTransport({
      origin: 'https://gitlab.com',
      fetch: (async () =>
        new Response(JSON.stringify({ data: null, errors: [{ message: { detail: 'bad' } }] }), {
          status: 200,
        })) as unknown as typeof fetch,
    });

    await expect(objectMessageTransport('gitlab.com', 'query {}', {})).rejects.toMatchObject({
      kind: 'request',
      message: 'Unknown GitLab GraphQL error',
    });
  });
});
