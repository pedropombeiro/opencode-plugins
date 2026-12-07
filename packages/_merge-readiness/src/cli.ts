#!/usr/bin/env bun
// Standalone JSON CLI for inspecting GitLab MR / GitHub PR merge readiness:
//   bun packages/_merge-readiness/src/cli.ts <mr-or-pr-url> [--deep] [--role author|reviewer|observer]
import { exec, type ExecOptions, type ExecResult } from '../../_shared/src/exec.ts';
import { inspectMergeReadiness } from './inspect.ts';
import {
  classifyGitHubError,
  classifyGitLabError,
  createGitHubSource,
  createGitLabSource,
  type MergeReadinessSource,
} from './sources.ts';
import {
  createGitHubHttpTransport,
  createGitLabHttpTransport,
  type GitHubVariables,
  type GitLabVariables,
  type GraphQLTransport,
} from './transports/http.ts';
import {
  ForgeError,
  parseReviewUrl,
  type ReadinessTier,
  type ReviewRef,
  type ViewerIdentity,
  type ViewerPerspective,
} from './types.ts';

export interface CliArgs {
  url: string;
  tier: ReadinessTier;
  role?: ViewerPerspective;
  localHeadSha?: string;
  viewer?: ViewerIdentity;
  help: boolean;
}

export interface CliRuntime {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  exec?: (file: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;
  fetch?: typeof fetch;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
}

const VALID_ROLES = new Set<ViewerPerspective>(['author', 'reviewer', 'observer']);

const USAGE = `Usage: bun packages/_merge-readiness/src/cli.ts <mr-or-pr-url> [options]

Options:
  --deep                       Fetch unresolved discussions (Tier 2)
  --role <author|reviewer|observer>  Override presentation perspective
  --local-head <sha>           Compare remote head commit against local HEAD
  --viewer <username>          Evaluate for a specific username
  --viewer-id <id>             Evaluate for a specific forge account ID
  -h, --help                   Show this help message
`;

function requireOptionValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index];

  if (!value || value.startsWith('-')) {
    throw new Error(`Missing value for ${flag}`);
  }

  return value;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  let url = '';
  let tier: ReadinessTier = 'summary';
  let role: ViewerPerspective | undefined;
  let localHeadSha: string | undefined;
  let viewerUsername: string | undefined;
  let viewerId: string | undefined;
  let help = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    switch (arg) {
      case '-h':
      case '--help':
        help = true;
        break;
      case '--deep':
        tier = 'deep';
        break;
      case '--role': {
        const value = requireOptionValue(argv, ++index, '--role') as ViewerPerspective;

        if (!VALID_ROLES.has(value)) {
          throw new Error('Invalid --role value (expected author, reviewer, or observer)');
        }

        role = value;
        break;
      }

      case '--local-head':
        localHeadSha = requireOptionValue(argv, ++index, '--local-head');
        break;
      case '--viewer':
        viewerUsername = requireOptionValue(argv, ++index, '--viewer');
        break;
      case '--viewer-id':
        viewerId = requireOptionValue(argv, ++index, '--viewer-id');
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
        if (url) throw new Error(`Unexpected extra argument: ${arg}`);
        url = arg;
        break;
    }
  }

  const viewer =
    viewerId || viewerUsername
      ? {
          ...(viewerId ? { id: viewerId } : {}),
          ...(viewerUsername ? { username: viewerUsername } : {}),
        }
      : undefined;

  return { url, tier, role, localHeadSha, viewer, help };
}

export function normalizeEnvHost(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();

  if (!trimmed) return fallback.toLowerCase();

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).host.toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  }

  return trimmed.replace(/\/+$/, '').toLowerCase();
}

const STRIPPED_GITLAB_ENV: Record<string, string | undefined> = {
  GITLAB_TOKEN: undefined,
  GL_TOKEN: undefined,
  GITLAB_ACCESS_TOKEN: undefined,
  OAUTH_TOKEN: undefined,
};

const STRIPPED_GITHUB_ENV: Record<string, string | undefined> = {
  GITHUB_TOKEN: undefined,
  GH_TOKEN: undefined,
  GH_ENTERPRISE_TOKEN: undefined,
  GITHUB_ENTERPRISE_TOKEN: undefined,
};

function createGlabCliTransport(
  cwd: string,
  execFn: (file: string, args: string[], options?: ExecOptions) => Promise<ExecResult>,
  stripTokens: boolean,
): GraphQLTransport<GitLabVariables> {
  return async (host, queryText, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${queryText}`];

    for (const [name, value] of Object.entries(variables)) args.push('-f', `${name}=${value}`);
    const result = await execFn('glab', args, {
      cwd,
      ...(stripTokens ? { env: STRIPPED_GITLAB_ENV } : {}),
    });
    let body: { data?: object | null; errors?: { message?: unknown }[] };

    try {
      body = JSON.parse(result.stdout) as {
        data?: object | null;
        errors?: { message?: unknown }[];
      };
    } catch {
      throw classifyGitLabError(result.stderr, result.code);
    }

    if (body.errors?.length) {
      const firstMessage = body.errors[0]?.message;

      throw classifyGitLabError(typeof firstMessage === 'string' ? firstMessage : '', result.code);
    }

    if (result.code !== 0) throw classifyGitLabError(result.stderr, result.code);
    if (!body.data) throw classifyGitLabError('GitLab returned no data', result.code);
    return body.data;
  };
}

function createGhCliTransport(
  cwd: string,
  execFn: (file: string, args: string[], options?: ExecOptions) => Promise<ExecResult>,
  stripTokens: boolean,
): GraphQLTransport<GitHubVariables> {
  return async (host, queryText, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${queryText}`];

    for (const [name, value] of Object.entries(variables)) {
      args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
    }

    const result = await execFn('gh', args, {
      cwd,
      ...(stripTokens ? { env: STRIPPED_GITHUB_ENV } : {}),
    });
    let body: { data?: object | null; errors?: { type?: string; message?: unknown }[] };

    try {
      body = JSON.parse(result.stdout) as {
        data?: object | null;
        errors?: { type?: string; message?: unknown }[];
      };
    } catch {
      throw classifyGitHubError(result.stderr, result.code);
    }

    const errors = (body.errors ?? []).filter((error) => error.type !== 'NOT_FOUND');

    if (!body.data || errors.length || (result.code !== 0 && !body.errors?.length)) {
      const firstMessage = errors[0]?.message;

      throw classifyGitHubError(
        typeof firstMessage === 'string' ? firstMessage : result.stderr,
        result.code,
      );
    }

    return body.data;
  };
}

export function createCliSource(ref: ReviewRef, runtime: CliRuntime = {}): MergeReadinessSource {
  const cwd = runtime.cwd ?? process.cwd();
  const env = runtime.env ?? process.env;
  const execFn = runtime.exec ?? exec;

  if (ref.forge === 'gitlab') {
    const token = env.GITLAB_TOKEN || env.GL_TOKEN;
    const tokenHost = normalizeEnvHost(env.GITLAB_HOST, 'gitlab.com');
    const hostMatches = tokenHost === ref.host;
    const transport =
      token && hostMatches
        ? createGitLabHttpTransport({
            origin: `https://${ref.host}`,
            token,
            fetch: runtime.fetch,
          })
        : createGlabCliTransport(cwd, execFn, !hostMatches);

    return createGitLabSource(transport);
  }

  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  const tokenHost = normalizeEnvHost(env.GH_HOST, 'github.com');
  const hostMatches = tokenHost === ref.host;
  const transport =
    token && hostMatches
      ? createGitHubHttpTransport({
          origin: ref.host === 'github.com' ? 'https://api.github.com' : `https://${ref.host}`,
          host: ref.host,
          token,
          fetch: runtime.fetch,
        })
      : createGhCliTransport(cwd, execFn, !hostMatches);

  return createGitHubSource(transport);
}

export async function runCli(argv: readonly string[], runtime: CliRuntime = {}): Promise<number> {
  const stdout = runtime.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = runtime.stderr ?? ((chunk: string) => process.stderr.write(chunk));

  let parsed: CliArgs;

  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    stderr(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }

  if (parsed.help) {
    stdout(USAGE);
    return 0;
  }

  if (!parsed.url) {
    stderr(USAGE);
    return 2;
  }

  const ref = parseReviewUrl(parsed.url);

  if (!ref) {
    stderr(`Unsupported MR/PR URL: ${parsed.url}\n`);
    return 2;
  }

  const source = createCliSource(ref, runtime);

  try {
    const readiness = await inspectMergeReadiness(source, ref, {
      tier: parsed.tier,
      role: parsed.role,
      localHeadSha: parsed.localHeadSha,
      viewer: parsed.viewer,
    });

    if (!readiness) {
      stderr(`Not found: ${parsed.url}\n`);
      return 1;
    }

    stdout(`${JSON.stringify(readiness, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = error instanceof ForgeError ? error.kind : 'error';

    stderr(`[${kind}] ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(Bun.argv.slice(2));
}
