#!/usr/bin/env bun
// Standalone JSON CLI for inspecting GitLab MR / GitHub PR merge readiness:
//   bun packages/_merge-readiness/src/cli.ts <mr-or-pr-url> [--deep] [--role author|reviewer|observer]
import { exec } from '../../_shared/src/index.ts';
import { inspectMergeReadiness } from './inspect.ts';
import {
  classifyGitHubError,
  classifyGitLabError,
  createGitHubSource,
  createGitLabSource,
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
        const value = argv[++index] as ViewerPerspective | undefined;
        if (!value || !VALID_ROLES.has(value)) {
          throw new Error('Invalid --role value (expected author, reviewer, or observer)');
        }
        role = value;
        break;
      }
      case '--local-head': {
        const value = argv[++index];
        if (!value) throw new Error('Missing value for --local-head');
        localHeadSha = value;
        break;
      }
      case '--viewer': {
        const value = argv[++index];
        if (!value) throw new Error('Missing value for --viewer');
        viewerUsername = value;
        break;
      }
      case '--viewer-id': {
        const value = argv[++index];
        if (!value) throw new Error('Missing value for --viewer-id');
        viewerId = value;
        break;
      }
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

function createGlabCliTransport(cwd: string): GraphQLTransport<GitLabVariables> {
  return async (host, queryText, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${queryText}`];
    for (const [name, value] of Object.entries(variables)) args.push('-f', `${name}=${value}`);
    const result = await exec('glab', args, { cwd });
    let body: { data?: object | null; errors?: Array<{ message?: unknown }> };
    try {
      body = JSON.parse(result.stdout);
    } catch {
      throw classifyGitLabError(result.stderr, result.code);
    }
    if (body.errors?.length) {
      throw classifyGitLabError(String(body.errors[0]?.message ?? ''), result.code);
    }
    if (result.code !== 0) throw classifyGitLabError(result.stderr, result.code);
    if (!body.data) throw classifyGitLabError('GitLab returned no data', result.code);
    return body.data;
  };
}

function createGhCliTransport(cwd: string): GraphQLTransport<GitHubVariables> {
  return async (host, queryText, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${queryText}`];
    for (const [name, value] of Object.entries(variables)) {
      args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
    }
    const result = await exec('gh', args, { cwd });
    let body: { data?: object | null; errors?: Array<{ type?: string; message?: unknown }> };
    try {
      body = JSON.parse(result.stdout);
    } catch {
      throw classifyGitHubError(result.stderr, result.code);
    }
    const errors = (body.errors ?? []).filter((error) => error.type !== 'NOT_FOUND');
    if (!body.data || errors.length || (result.code !== 0 && !body.errors?.length)) {
      throw classifyGitHubError(String(errors[0]?.message ?? result.stderr), result.code);
    }
    return body.data;
  };
}

async function main(argv: readonly string[]): Promise<number> {
  let parsed: CliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
    return 2;
  }

  if (parsed.help || !parsed.url) {
    process.stdout.write(USAGE);
    return parsed.help ? 0 : 2;
  }

  const ref = parseReviewUrl(parsed.url);
  if (!ref) {
    process.stderr.write(`Unsupported MR/PR URL: ${parsed.url}\n`);
    return 2;
  }

  const cwd = process.cwd();
  const source = (() => {
    if (ref.forge === 'gitlab') {
      const token = process.env.GITLAB_TOKEN ?? process.env.GL_TOKEN;
      const tokenHost = (process.env.GITLAB_HOST ?? 'gitlab.com').toLowerCase();
      const transport =
        token && tokenHost === ref.host
          ? createGitLabHttpTransport({ origin: `https://${ref.host}`, token })
          : createGlabCliTransport(cwd);
      return createGitLabSource(transport);
    }
    const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
    const tokenHost = (process.env.GH_HOST ?? 'github.com').toLowerCase();
    const transport =
      token && tokenHost === ref.host
        ? createGitHubHttpTransport({
            origin: ref.host === 'github.com' ? 'https://api.github.com' : `https://${ref.host}`,
            host: ref.host,
            token,
          })
        : createGhCliTransport(cwd);
    return createGitHubSource(transport);
  })();

  try {
    const readiness = await inspectMergeReadiness(source, ref, {
      tier: parsed.tier,
      role: parsed.role,
      localHeadSha: parsed.localHeadSha,
      viewer: parsed.viewer,
    });
    if (!readiness) {
      process.stderr.write(`Not found: ${parsed.url}\n`);
      return 1;
    }
    process.stdout.write(`${JSON.stringify(readiness, null, 2)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const kind = error instanceof ForgeError ? error.kind : 'error';
    process.stderr.write(`[${kind}] ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await main(Bun.argv.slice(2)));
}
