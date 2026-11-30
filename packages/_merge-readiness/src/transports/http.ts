// Origin-bound fetch GraphQL transports for GitLab and GitHub.
// Credentials are strictly bound to a single configured origin and host so a
// ref pointing at another host (or an HTTP redirect) can never exfiltrate tokens.
import { ForgeError } from '../types.ts';

export type GitLabVariables = Record<string, string>;
export type GitHubVariables = Record<string, string | number>;

export type GraphQLTransport<Variables> = (
  host: string,
  query: string,
  variables: Variables,
) => Promise<unknown>;

export interface HttpTransportOptions {
  /**
   * Exact API origin this transport is authorized for (e.g. `https://gitlab.com`
   * or `https://api.github.com`). Requests targeting any other host are rejected
   * before credentials leave the process.
   */
  origin: string;
  /**
   * Forge web host allowed to use this transport when it differs from `origin`'s
   * hostname (e.g. `host: 'github.com'` for `origin: 'https://api.github.com'`).
   */
  host?: string;
  /** Personal access token or OAuth bearer token. Optional for public endpoints. */
  token?: string;
  /** GraphQL endpoint path relative to `origin`. */
  endpointPath?: string;
  /** Additional request headers. */
  headers?: Record<string, string>;
  /** Custom fetch implementation (defaults to global `fetch`). */
  fetch?: typeof fetch;
  /** Optional request timeout in milliseconds. */
  timeoutMs?: number;
}

interface GraphQLPayload {
  data?: object | null;
  errors?: Array<{ type?: string; message?: unknown }>;
}

const isGraphQLPayload = (body: unknown): body is GraphQLPayload =>
  typeof body === 'object' &&
  body !== null &&
  (!('errors' in body) || Array.isArray((body as GraphQLPayload).errors)) &&
  (!('data' in body) || typeof (body as GraphQLPayload).data === 'object');

function resolveEndpoint(
  originInput: string,
  defaultPath: string,
  endpointPath?: string,
  hostOverride?: string,
  defaultHostForOrigin?: (originHost: string) => string,
): { endpoint: string; allowedHost: string } {
  let originUrl: URL;
  try {
    originUrl = new URL(originInput);
  } catch {
    throw new ForgeError('request', `Invalid transport origin: ${originInput}`);
  }
  if (!['https:', 'http:'].includes(originUrl.protocol)) {
    throw new ForgeError('request', `Unsupported transport origin protocol: ${originUrl.protocol}`);
  }
  if (originUrl.username || originUrl.password) {
    throw new ForgeError('request', 'Transport origin must not contain embedded credentials');
  }
  const path = endpointPath ?? defaultPath;
  let endpointUrl: URL;
  try {
    endpointUrl = new URL(path, originUrl.origin);
  } catch {
    throw new ForgeError('request', `Invalid GraphQL endpoint path: ${path}`);
  }
  if (endpointUrl.origin !== originUrl.origin) {
    throw new ForgeError(
      'auth',
      `GraphQL endpoint "${path}" escapes bound origin "${originUrl.origin}"`,
    );
  }
  const originHost = originUrl.hostname.toLowerCase();
  const allowedHost = (hostOverride ?? defaultHostForOrigin?.(originHost) ?? originHost)
    .trim()
    .toLowerCase();
  if (!allowedHost) {
    throw new ForgeError('request', 'Transport allowed host must not be empty');
  }
  return { endpoint: endpointUrl.toString(), allowedHost };
}

function classifyHttpError(
  forge: 'GitLab' | 'GitHub',
  status: number,
  message: string,
  headers?: Headers,
): ForgeError {
  const clean = message.trim() || `${forge} GraphQL request failed with HTTP ${status}`;
  const firstLine = clean.split('\n')[0];
  if (
    status === 429 ||
    headers?.get('x-ratelimit-remaining') === '0' ||
    /\b429\b|rate limit|too many requests/i.test(clean)
  ) {
    return new ForgeError('rate-limit', `${forge} rate limit reached`);
  }
  if (
    status === 401 ||
    /\b401\b|unauthori[sz]ed|bad credentials|invalid token|token.*expired|authenticate/i.test(clean)
  ) {
    return new ForgeError('auth', `${forge} authentication failed: ${firstLine}`);
  }
  if (status === 403) {
    return new ForgeError('auth', `${forge} authorization failed: ${firstLine}`);
  }
  return new ForgeError('request', firstLine);
}

async function readJsonSafely(response: Response): Promise<{ parsed?: unknown; text: string }> {
  const text = await response.text();
  if (!text) return { text: '' };
  try {
    return { parsed: JSON.parse(text), text };
  } catch {
    return { text };
  }
}

function createHttpTransport<Variables extends Record<string, string | number>>(
  forge: 'GitLab' | 'GitHub',
  options: HttpTransportOptions,
  endpoint: string,
  allowedHost: string,
  ignoreNotFound: boolean,
): GraphQLTransport<Variables> {
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return async (host, query, variables) => {
    const normalizedHost = host.trim().toLowerCase();
    if (normalizedHost !== allowedHost) {
      throw new ForgeError(
        'auth',
        `Refused to send ${forge} credentials to host "${host}"; transport is bound to "${allowedHost}"`,
      );
    }

    const headers: Record<string, string> = {
      ...options.headers,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': options.headers?.['User-Agent'] ?? 'opencode-merge-readiness',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    };

    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables }),
      redirect: 'manual',
      ...(options.timeoutMs ? { signal: AbortSignal.timeout(options.timeoutMs) } : {}),
    });

    if (response.status >= 300 && response.status < 400) {
      throw new ForgeError(
        'request',
        `Refused HTTP ${response.status} redirect from ${forge} GraphQL endpoint`,
      );
    }

    const { parsed, text } = await readJsonSafely(response);
    const payload = isGraphQLPayload(parsed) ? parsed : undefined;

    if (!response.ok) {
      const errorMessage =
        String(
          payload?.errors?.[0]?.message ??
            (typeof parsed === 'object' && parsed !== null && 'message' in parsed
              ? (parsed as { message?: unknown }).message
              : '') ??
            '',
        ) || text;
      throw classifyHttpError(forge, response.status, errorMessage, response.headers);
    }

    if (!payload) {
      throw new ForgeError('request', `Unexpected ${forge} GraphQL response`);
    }

    const errors = (payload.errors ?? []).filter((error) =>
      ignoreNotFound ? error.type !== 'NOT_FOUND' : true,
    );
    if (errors.length > 0) {
      const message = String(errors[0]?.message ?? `Unknown ${forge} GraphQL error`);
      throw classifyHttpError(forge, response.status, message, response.headers);
    }

    if (!payload.data) {
      throw new ForgeError('request', `${forge} GraphQL returned no data`);
    }

    return payload.data;
  };
}

export function createGitLabHttpTransport(
  options: HttpTransportOptions,
): GraphQLTransport<GitLabVariables> {
  const { endpoint, allowedHost } = resolveEndpoint(
    options.origin,
    '/api/graphql',
    options.endpointPath,
    options.host,
  );
  return createHttpTransport<GitLabVariables>('GitLab', options, endpoint, allowedHost, false);
}

export function createGitHubHttpTransport(
  options: HttpTransportOptions,
): GraphQLTransport<GitHubVariables> {
  const defaultPath = (() => {
    try {
      return new URL(options.origin).hostname.toLowerCase() === 'api.github.com'
        ? '/graphql'
        : '/api/graphql';
    } catch {
      return '/graphql';
    }
  })();
  const { endpoint, allowedHost } = resolveEndpoint(
    options.origin,
    defaultPath,
    options.endpointPath,
    options.host,
    (originHost) => (originHost === 'api.github.com' ? 'github.com' : originHost),
  );
  return createHttpTransport<GitHubVariables>('GitHub', options, endpoint, allowedHost, true);
}
