import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { ventToFile } from './destinations/file.ts';
import { ventToGitHub } from './destinations/github.ts';
import { ventToGitLab } from './destinations/gitlab.ts';
import { repoScopeLabel } from './destinations/labels.ts';
import {
  VENT_CATEGORIES,
  type VentCategory,
  type VentInput,
  type VentMetadata,
  type VentResult,
} from './destinations/types.ts';
import type { Exec } from './exec.ts';
import {
  sanitizeRemote,
  selectDestination,
  type DestinationConfig,
  type ResolvedVentOptions,
} from './options.ts';

export const VENT_TOOL_NAME = 'vent';

export const VENT_DESCRIPTION = [
  'Record a tooling, documentation, skill, permission, or workflow friction encountered during work.',
  'Routes to a configured destination (such as a GitLab issue under an epic, a GitHub issue, or a',
  'local Markdown log). Automatically checks open items at the destination and appends a comment or',
  'occurrence entry when a matching friction already exists instead of creating a duplicate.',
  'When only a closed GitHub or GitLab item matches, nothing is written: the result names it, and you',
  'ask the user whether to call `vent` again with `onClosedMatch` to reopen it or to file a new item',
  'that links it.',
  '',
  'Pick a `category` that names the broad area of the friction. The tool rejects a vent',
  'without one.',
  '',
  'Friction also includes a surprising, unexpected fact that showed an assumption was very wrong,',
  'such as a tool, flag, or documented workflow behaving materially differently from what the docs',
  'or prior experience suggested. Record it so future sessions do not repeat the wrong assumption.',
  '',
  'Friction also includes an instruction or repository standard that agents do not reliably follow,',
  'such as commit message conventions, when tooling such as a git hook, linter, or CI check could',
  'enforce it mechanically. Record it so the enforcement can be set up once instead of relying on',
  'every session to remember the rule.',
  '',
  'Include concrete details: what failed or slowed you down, what you were doing, evidence (commands,',
  'paths, error text), and a suggested improvement when clear. Never include secret values, tokens,',
  'or sensitive production data.',
].join('\n');

export const VENT_GUIDANCE = [
  'When you encounter genuine, actionable friction in tools, skills, documentation, permissions, or',
  'repository workflows (such as misleading docs, broken helper scripts, missing read-only permission',
  'rules, or repeated workarounds), call the `vent` tool to record it. Also record a surprising,',
  'unexpected fact that showed an assumption was very wrong, such as a tool, flag, or documented',
  'workflow behaving materially differently from what the docs or prior experience suggested; that',
  'wrong assumption would mislead future sessions until it is recorded.',
  'Also record when an operation you expect to repeat required finding information that belongs in',
  'repository documentation. The search cost recurs for every future session until the information',
  'is documented.',
  'Also record when an instruction or repository standard, such as commit message conventions, is',
  'not reliably followed by agents and tooling such as a git hook, linter, or CI check could',
  'enforce it mechanically; a mechanical check holds where repeated reminders do not.',
  'Do not call `vent` for normal bugs in the feature or fix you are actively implementing, or for',
  'transient user typos, or for mere surprises that cost no effort and would not mislead anyone.',
  'Never include secrets, credentials, or sensitive production data in vents.',
  'Omit destination for project friction. For friction unrelated to the project, set destination',
  'and explain why in unrelatedReason. Never use another destination when issue filing fails.',
].join(' ');

export const SESSION_TITLE_TOOL_NAME = 'set_session_title';

export const SESSION_TITLE_DESCRIPTION = [
  "Set the current session's title. Use only when the user explicitly asks to rename the session,",
  "or when the `resolve-vent` skill's workflow directs the rename as one of its steps. Pass a short,",
  'specific title without a bracketed reference prefix. The `forgekeeper` plugin, when installed,',
  're-adds its prefix after the rename.',
].join(' ');

export const CLOSE_GITLAB_VENT_TOOL_NAME = 'close_gitlab_vent';

export const CLOSE_GITLAB_VENT_DESCRIPTION =
  'Close an approved GitLab vent. Use only after the user approves closure in the resolve-vent workflow and after posting the approved closing comment.';

export const CLOSE_GITHUB_VENT_TOOL_NAME = 'close_github_vent';

export const CLOSE_GITHUB_VENT_DESCRIPTION =
  'Close an approved GitHub vent. Use only after the user approves closure in the resolve-vent workflow and after posting the approved closing comment.';

function summarizeDestinationOption(name: string, config: DestinationConfig): string {
  switch (config.type) {
    case 'gitlab':
      return `\`${name}\` (\`${config.project}\` on GitLab)`;
    case 'github':
      return `\`${name}\` (\`${config.repo}\` on GitHub)`;
    case 'file':
      return `\`${name}\` (\`${config.path}\`)`;
  }
}

function buildDestinationSchema(destinations?: Record<string, DestinationConfig>) {
  const entries = Object.entries(destinations ?? {});

  if (entries.length === 0) {
    return {
      type: 'string',
      minLength: 1,
      description: 'Optional configured destination name. An enforced route restricts overrides.',
    } as const;
  }

  const names = entries.map(([name]) => name);
  const summary = entries
    .map(([name, config]) => summarizeDestinationOption(name, config))
    .join(', ');

  return {
    type: 'string',
    enum: names,
    minLength: 1,
    description: `Optional configured destination name (${summary}). An enforced route restricts overrides.`,
  } as const;
}

export function buildVentInputSchema(options?: ResolvedVentOptions) {
  return {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        minLength: 3,
        description: 'Concise summary of the friction, used as the issue title or section heading.',
      },
      friction: {
        type: 'string',
        minLength: 10,
        description:
          'Clear description of what failed, was slow, was undocumented, contradicted an assumption, was not reliably followed by agents, required a search for information the documentation should contain, or caused wasted effort.',
      },
      context: {
        type: 'string',
        minLength: 5,
        description: 'What task or investigation you were performing when the friction occurred.',
      },
      evidence: {
        type: 'string',
        description:
          'Relevant error messages, command invocations, file paths, or reproduction details.',
      },
      suggestion: {
        type: 'string',
        description:
          'Concrete proposal to fix or improve the tool, documentation, skill, or workflow, including tooling that enforces a rule mechanically.',
      },
      category: {
        type: 'string',
        enum: [...VENT_CATEGORIES],
        description:
          'Broad area where the friction occurred. Use `instruction` when agents do not reliably follow an instruction or standard that tooling could enforce.',
      },
      labels: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description:
          'Optional extra labels to apply when creating an issue on GitLab or GitHub. A destination with a label scheme rejects labels outside its allowed prefixes.',
      },
      destination: buildDestinationSchema(options?.destinations),
      unrelatedReason: {
        type: 'string',
        minLength: 1,
        description:
          'With an explicit destination, explain why this friction is unrelated to the current checkout. Only destinations with `acceptsUnrelated` accept it, and it is required to override an enforced route. Never use this to bypass failed issue filing.',
      },
      localReason: {
        type: 'string',
        minLength: 1,
        description: 'Deprecated alias for unrelatedReason.',
      },
      onClosedMatch: {
        type: 'string',
        enum: ['reopen', 'create'],
        description:
          'Only after a result reported a similar closed item, and after asking the user: `reopen` reopens it and adds this occurrence, `create` files a new item that links it.',
      },
      closedMatchUrl: {
        type: 'string',
        minLength: 1,
        description:
          'Optional URL of the closed item approved by the user when calling `vent` again with `onClosedMatch`.',
      },
    },
    required: ['title', 'friction', 'context', 'category'],
    additionalProperties: false,
  } as const;
}

export const ventInputSchema = buildVentInputSchema();

export function buildSessionTitleInputSchema() {
  return {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description:
          'The new title, short and specific. Omit any bracketed reference prefix, such as `[#83]`. The `forgekeeper` plugin, when installed, re-adds one.',
      },
    },
    required: ['title'],
    additionalProperties: false,
  } as const;
}

export function buildCloseGitLabVentInputSchema() {
  return {
    type: 'object',
    properties: {
      issueUrl: {
        type: 'string',
        description: 'Full GitLab project issue or work item URL.',
      },
      resolutionLabel: {
        type: 'string',
        description: 'Exact resolution label to add. Omit for duplicates.',
      },
    },
    required: ['issueUrl'],
    additionalProperties: false,
  } as const;
}

export function buildCloseGitHubVentInputSchema() {
  return {
    type: 'object',
    properties: {
      issueUrl: {
        type: 'string',
        description: 'Full GitHub issue URL.',
      },
      resolutionLabel: {
        type: 'string',
        description: 'Exact resolution label to add. Omit for duplicates.',
      },
    },
    required: ['issueUrl'],
    additionalProperties: false,
  } as const;
}

export function parseCloseVentInput(raw: unknown): {
  issueUrl: string;
  resolutionLabel?: string;
} {
  const { issueUrl, resolutionLabel } = (raw ?? {}) as Record<string, unknown>;

  if (
    typeof issueUrl !== 'string' ||
    (resolutionLabel !== undefined && typeof resolutionLabel !== 'string')
  ) {
    throw new Error('Pass an issue URL and, if applicable, a resolution label.');
  }

  return resolutionLabel === undefined ? { issueUrl } : { issueUrl, resolutionLabel };
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`\`${field}\` must be a non-empty string.`);
  }

  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  const trimmed = value.trim();

  return trimmed ? trimmed : undefined;
}

function requiredCategory(value: unknown): VentCategory {
  if (value === undefined) {
    throw new Error(`\`category\` is required. Expected one of: ${VENT_CATEGORIES.join(', ')}.`);
  }

  if (typeof value === 'string' && (VENT_CATEGORIES as readonly string[]).includes(value)) {
    return value as VentCategory;
  }

  throw new Error(`Invalid \`category\`. Expected one of: ${VENT_CATEGORIES.join(', ')}.`);
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;

  if (!Array.isArray(value)) throw new Error('`labels` must be an array of strings.');
  const items = value
    .map((item) => optionalString(item))
    .filter((item): item is string => item !== undefined);

  return items.length > 0 ? items : undefined;
}

function optionalClosedMatchAction(value: unknown): VentInput['onClosedMatch'] | undefined {
  if (value === undefined) return undefined;
  if (value === 'reopen' || value === 'create') return value;

  throw new Error('Invalid `onClosedMatch`. Expected `reopen` or `create`.');
}

export function parseVentInput(raw: unknown): VentInput {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Vent input must be an object.');
  }

  const record = raw as Record<string, unknown>;
  const evidence = optionalString(record.evidence);
  const suggestion = optionalString(record.suggestion);
  const labels = optionalStringArray(record.labels);
  const destination = optionalString(record.destination);
  const unrelatedReason =
    optionalString(record.unrelatedReason) ?? optionalString(record.localReason);
  const onClosedMatch = optionalClosedMatchAction(record.onClosedMatch);
  const closedMatchUrl = optionalString(record.closedMatchUrl);

  if (closedMatchUrl && !onClosedMatch) {
    throw new Error('`closedMatchUrl` requires `onClosedMatch`.');
  }

  const title = requiredString(record.title, 'title')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const friction = requiredString(record.friction, 'friction');
  const context = requiredString(record.context, 'context');
  const category = requiredCategory(record.category);

  return {
    title,
    friction,
    context,
    category,
    ...(evidence ? { evidence } : {}),
    ...(suggestion ? { suggestion } : {}),
    ...(labels ? { labels } : {}),
    ...(destination ? { destination } : {}),
    ...(unrelatedReason ? { unrelatedReason } : {}),
    ...(onClosedMatch ? { onClosedMatch } : {}),
    ...(closedMatchUrl ? { closedMatchUrl } : {}),
  };
}

/**
 * Bun's spawn fails the whole child when `cwd` no longer exists, and reports it
 * as a misleading `ENOENT: no such file or directory, posix_spawn '<program>'`
 * even though the PATH search found the program. Session directories can be
 * deleted mid-session, so guard every spawn cwd: fall back to the home
 * directory, and let callers note the substitution.
 */
export function resolveSpawnDirectory(
  directory: string,
  home?: string,
): { cwd: string; fellBack: boolean } {
  if (existsSync(directory)) {
    return { cwd: directory, fellBack: false };
  }

  return { cwd: home ?? homedir(), fellBack: true };
}

export function cwdFallbackNote(directory: string, cwd: string): string {
  return `The session directory ${directory} no longer exists; spawns ran from ${cwd} instead.`;
}

export function formatCloseResultContent(
  forge: 'GitHub' | 'GitLab',
  url: string,
  directory: string,
  spawn: { cwd: string; fellBack: boolean },
): string {
  if (!spawn.fellBack) {
    return `${forge} confirmed closure of ${url}.`;
  }

  return `${forge} confirmed closure of ${url}. ${cwdFallbackNote(directory, spawn.cwd)}`;
}

/**
 * Maps `git rev-parse --git-common-dir` output to the main checkout directory
 * name: the common dir is `<repo>/.git` for a regular checkout and the main
 * checkout's `.git` for a linked worktree; a bare checkout reports its own dir.
 */
function checkoutDirectoryName(
  commonDirOutput: string | undefined,
  directory: string,
): string | undefined {
  const trimmed = commonDirOutput?.trim();

  if (!trimmed) return undefined;

  const commonDir = resolve(directory, trimmed);
  const root = basename(commonDir) === '.git' ? dirname(commonDir) : commonDir;
  const name = basename(root);

  // Bare checkout names commonly carry the .git suffix; sanitizeRemote strips it
  // from remote names, so keep derived label names consistent.
  return (name.endsWith('.git') ? name.slice(0, -4) : name) || undefined;
}

export async function collectGitContext(
  run: Exec,
  directory: string,
  signal?: AbortSignal,
  options?: { needBranch?: boolean },
): Promise<{
  remote?: string;
  fetchRemotes: string[];
  remoteLookupFailed?: boolean;
  remoteLookupError?: string;
  branch?: string;
  directoryName?: string;
}> {
  const gitEnv = { LC_ALL: 'C' };
  const execOptions = { cwd: directory, env: gitEnv, timeout: 5_000, signal };
  const [remoteResult, branchResult, commonDirResult] = await Promise.all([
    run('git', ['remote', '-v'], execOptions),
    options?.needBranch === false
      ? Promise.resolve({ stdout: '', stderr: '', code: 1 })
      : run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], execOptions),
    // The common dir resolves worktrees back to the main checkout, so the
    // directory name is the repository name even inside a linked worktree.
    run('git', ['rev-parse', '--git-common-dir'], execOptions),
  ]);

  // yadm manages the home directory with a bare repository elsewhere, so plain
  // git lookups fail there. Fall back to yadm so home-directory sessions still
  // record their repository and branch. Guarded to the home directory so other
  // non-git directories are not mislabeled with the dotfiles repository.
  const inHomeDirectory = directory === homedir();
  const [yadmRemoteResult, yadmBranchResult] = await Promise.all([
    remoteResult.code !== 0 && inHomeDirectory
      ? run('yadm', ['remote', '-v'], execOptions)
      : Promise.resolve(undefined),
    branchResult.code !== 0 && inHomeDirectory && options?.needBranch !== false
      ? run('yadm', ['rev-parse', '--abbrev-ref', 'HEAD'], execOptions)
      : Promise.resolve(undefined),
  ]);
  const remoteSource =
    yadmRemoteResult && yadmRemoteResult.code === 0 ? yadmRemoteResult : remoteResult;
  const branchSource =
    yadmBranchResult && yadmBranchResult.code === 0 ? yadmBranchResult : branchResult;

  const fetchEntries =
    remoteSource.code === 0
      ? [
          ...remoteSource.stdout
            .replace(/\r\n?/g, '\n')
            .matchAll(/^(\S+)\s+(.+?) \(fetch\)(?:\s+\[.*\])?$/gm),
        ]
      : [];
  const rawRemote = fetchEntries.find((entry) => entry[1] === 'origin')?.[2];
  const remote = rawRemote ? sanitizeRemote(rawRemote) : undefined;
  const rawBranch = branchSource.code === 0 ? optionalString(branchSource.stdout) : undefined;
  const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined;
  const directoryName = checkoutDirectoryName(
    commonDirResult.code === 0 ? commonDirResult.stdout : undefined,
    directory,
  );
  // Detect "not a git repository" from the git result itself, so a missing
  // yadm does not turn a plain non-repository directory into a lookup failure.
  const notGitRepo = /not a git repository/i.test(`${remoteResult.stderr}\n${remoteResult.stdout}`);
  const remoteLookupFailed = remoteSource.code !== 0 && !notGitRepo;
  const remoteLookupError = remoteLookupFailed
    ? (remoteResult.stderr || remoteResult.stdout).trim() || `exit code ${remoteResult.code}`
    : undefined;

  return {
    ...(remote ? { remote } : {}),
    fetchRemotes: fetchEntries.map((entry) => entry[2].trim()).filter(Boolean),
    ...(remoteLookupFailed ? { remoteLookupFailed: true } : {}),
    ...(remoteLookupError ? { remoteLookupError } : {}),
    ...(branch ? { branch } : {}),
    ...(directoryName ? { directoryName } : {}),
  };
}

export function formatVentResult(result: VentResult): string {
  const target = result.url ?? result.path ?? result.destination;
  const lines: string[] = [];

  switch (result.action) {
    case 'commented': {
      const score = result.matchScore === undefined ? '' : ` (similarity ${result.matchScore})`;

      lines.push(
        `Recorded new occurrence on existing ${result.destinationType} entry "${result.matchedTitle ?? result.title}"${score}: ${target}`,
      );
      break;
    }

    case 'reopened':
      lines.push(
        `Reopened closed ${result.destinationType} issue "${result.matchedTitle}" and recorded a new occurrence: ${target}`,
      );
      break;
    case 'closed-match': {
      const score = result.matchScore === undefined ? '' : ` (similarity ${result.matchScore})`;

      lines.push(
        `Found a similar closed ${result.destinationType} issue "${result.matchedTitle}"${score}: ${target}`,
      );
      break;
    }

    default:
      lines.push(
        `Created new ${result.destinationType} vent "${result.title}" in destination "${result.destination}": ${target}`,
      );
      break;
  }

  if (result.note) {
    lines.push(`Note: ${result.note}`);
  }

  return lines.join('\n');
}

export async function executeVent(
  rawInput: unknown,
  options: ResolvedVentOptions,
  runtime: {
    sessionID: string;
    directory: string;
    branch?: string;
    remote?: string;
    exec: Exec;
    now?: () => Date;
    home?: string;
    signal?: AbortSignal;
    /** Resolved opencode-vent package version, such as `opencode-vent@0.7.0`. */
    pluginVersion?: string;
    /** Running OpenCode version, from the plugin context's app info. */
    appVersion?: string;
    /** Hostname plus platform release, such as `nas (linux 6.12.1)`. */
    host?: string;
  },
): Promise<VentResult> {
  let input = parseVentInput(rawInput);
  const spawn = resolveSpawnDirectory(runtime.directory, runtime.home);
  // When the checkout directory is gone, git lookups cannot describe it, and
  // running them from the fallback directory would mislabel that fallback's
  // repository (such as the dotfiles) as the session's checkout.
  const git: {
    remote?: string;
    fetchRemotes?: string[];
    remoteLookupFailed?: boolean;
    remoteLookupError?: string;
    branch?: string;
    directoryName?: string;
  } =
    (runtime.remote === undefined || runtime.branch === undefined) && !spawn.fellBack
      ? await collectGitContext(runtime.exec, runtime.directory, runtime.signal, {
          needBranch: runtime.branch === undefined,
        })
      : {};

  runtime.signal?.throwIfAborted();

  const rawRemote = runtime.remote ?? git.remote;
  const remote = rawRemote ? sanitizeRemote(rawRemote) : undefined;
  const branch = runtime.branch ?? git.branch;

  const selected = selectDestination(options, {
    requested: input.destination,
    directory: runtime.directory,
    fetchRemotes: [...(runtime.remote ? [runtime.remote] : []), ...(git.fetchRemotes ?? [])],
    remoteLookupFailed: git.remoteLookupFailed,
    remoteLookupError: git.remoteLookupError,
    unrelatedReason: input.unrelatedReason,
    home: runtime.home,
  });

  const now = (runtime.now ?? (() => new Date()))();
  const timestamp = now.toISOString();
  const date = timestamp.slice(0, 10);
  const omitCheckoutMetadata =
    Boolean(selected.unrelatedOverride) &&
    selected.config.includeCheckoutMetadataOnUnrelated !== true;

  // An unrelated override describes friction elsewhere, so the checkout's repo
  // label would mislead; skip the derived scope label there.
  let derivedRepoLabel: string | undefined;

  if (
    !omitCheckoutMetadata &&
    (selected.config.type === 'github' || selected.config.type === 'gitlab') &&
    !(input.labels ?? []).some((label) => label.startsWith('repo::'))
  ) {
    const scope = repoScopeLabel(selected.config, remote, git.directoryName);

    if (scope) {
      derivedRepoLabel = scope;
      input = { ...input, labels: [...(input.labels ?? []), scope] };
    }
  }

  const metadata: VentMetadata = {
    date,
    timestamp,
    pluginVersion: runtime.pluginVersion,
    appVersion: runtime.appVersion,
    host: runtime.host,
    ...(omitCheckoutMetadata
      ? // Explain why the checkout rows are absent, so a reader cannot confuse
        // an unrelated filing with a context-collection failure.
        {
          unrelatedReason: input.unrelatedReason?.replace(/[\r\n]+/g, ' ').trim() || undefined,
        }
      : {
          directory: runtime.directory,
          ...(remote ? { remote } : {}),
          ...(branch ? { branch } : {}),
        }),
    // Keep the session ID even on unrelated overrides: the resolve-vent flow
    // needs it to find the original session, and it does not identify the
    // checkout itself.
    sessionID: runtime.sessionID,
    ...(input.category ? { category: input.category } : {}),
  };

  const deps = {
    exec: runtime.exec,
    threshold: options.similarityThreshold,
    cwd: spawn.cwd,
    signal: runtime.signal,
    home: runtime.home,
    derivedRepoLabel,
  };

  let result: VentResult;

  if (selected.config.type === 'gitlab') {
    result = await ventToGitLab(selected.name, selected.config, input, metadata, deps);
  } else if (selected.config.type === 'github') {
    result = await ventToGitHub(selected.name, selected.config, input, metadata, deps);
  } else {
    result = await ventToFile(selected.name, selected.config, input, metadata, deps);
  }

  // The scheme allows repo:: but no name was derivable: surface the gap so the
  // session can pass the label explicitly instead of filing without one.
  if (
    result.action === 'created' &&
    (selected.config.type === 'github' || selected.config.type === 'gitlab') &&
    selected.config.allowedLabelPrefixes?.['repo::'] !== undefined &&
    !omitCheckoutMetadata &&
    derivedRepoLabel === undefined &&
    !input.labels?.some((label) => label.startsWith('repo::')) &&
    remote === undefined &&
    git.directoryName === undefined
  ) {
    const note =
      'No repo:: label derived from the checkout (no git remote, no repository directory name).';

    result = { ...result, note: result.note ? `${result.note} ${note}` : note };
  }

  return spawn.fellBack
    ? {
        ...result,
        note: [result.note, cwdFallbackNote(runtime.directory, spawn.cwd)]
          .filter(Boolean)
          .join(' '),
      }
    : result;
}
