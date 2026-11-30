import type { Exec } from './exec';
import {
  approvalsComplete,
  changesRequestedState,
  pipelineFails,
  type Forge,
  type ForgeKind,
  type ForgeTraits,
  type MergeBlockerReason,
  type ReviewRef,
  type ReviewRequest,
} from './forge';
import {
  resolveProjects,
  resolveRemoteProjects,
  resolveRepository,
  type RemoteProject,
  type RepositoryLookup,
} from './git';
import { githubTraits } from './adapters/github/adapter';
import { gitlabTraits } from './adapters/gitlab/adapter';

const registry = { gitlab: gitlabTraits, github: githubTraits };

export const kinds = Object.keys(registry) as ForgeKind[];

export type ForgeScope = ForgeKind | 'mixed';

// The traits of one forge.
export const traits = <Kind extends ForgeKind>(kind: Kind) => registry[kind];

// The traits of a request's forge. The lookup keys on the request's own
// forge, so the traits' methods always receive a request of their type.
export const traitsOf = (request: Pick<ReviewRequest, 'forge'>): ForgeTraits =>
  registry[request.forge];

// The request's number as its forge writes it, such as `!45` or `#7`.
export const reference = (request: ReviewRequest) => traitsOf(request).reference(request.iid);

export function discussionBlocker(request: ReviewRequest): 'threads' | 'none' | undefined {
  if (request.discussionResolutionRequired === false) return 'none';
  if (request.unresolvedThreads > 0)
    return request.discussionResolutionRequired === true ? 'threads' : undefined;
  return request.threadsComplete ? 'none' : undefined;
}

export function mergeBlockedState(request: ReviewRequest): MergeBlockerReason | 'none' | undefined {
  if (request.state !== 'opened' || request.draft) return 'none';
  if (!approvalsComplete(request) || !request.conflictsKnown) return undefined;
  const forgeTraits = traitsOf(request);
  if (forgeTraits.automatedReview?.status(request)?.state === 'running') return undefined;
  const satisfied = forgeTraits.approvalsSatisfied
    ? forgeTraits.approvalsSatisfied(request)
    : request.approved && request.awaitingReviewers.length === 0;
  if (!satisfied || request.conflicts || changesRequestedState(request) === true) return 'none';
  if (pipelineFails(request.pipeline) || request.pipeline?.status === 'FAILED') return 'none';
  return forgeTraits.mergeBlocker?.(request) ?? discussionBlocker(request);
}

export function mergeBlockedReason(request: ReviewRequest): MergeBlockerReason | undefined {
  const state = mergeBlockedState(request);
  return state === 'none' ? undefined : state;
}

export function sharedForge(forges: Iterable<ForgeKind | undefined>): ForgeKind | undefined {
  const unique = new Set<ForgeKind>();
  for (const forge of forges) {
    if (forge) unique.add(forge);
  }
  return unique.size === 1 ? [...unique][0] : undefined;
}

export function forgeScope(forges: Iterable<ForgeKind | undefined>): ForgeScope | undefined {
  const unique = new Set<ForgeKind>();
  for (const forge of forges) {
    if (forge) unique.add(forge);
  }
  if (unique.size === 0) return undefined;
  if (unique.size === 1) return [...unique][0];
  return 'mixed';
}

export function requestNoun(forge?: ForgeScope): string {
  switch (forge) {
    case 'gitlab':
    case 'github':
      return registry[forge].noun;
    default:
      return 'PR/MR';
  }
}

export function requestPlural(forge?: ForgeScope): string {
  switch (forge) {
    case 'gitlab':
    case 'github':
      return `${registry[forge].noun}s`;
    default:
      return 'PRs/MRs';
  }
}

export function aRequestNoun(forge?: ForgeScope): string {
  switch (forge) {
    case 'gitlab':
      return 'an MR';
    case 'github':
      return 'a PR';
    default:
      return 'a PR/MR';
  }
}

export function requestFullNoun(forge?: ForgeScope): string {
  switch (forge) {
    case 'gitlab':
    case 'github':
      return registry[forge].fullNoun;
    default:
      return 'PR/MR';
  }
}

// The PR/MR a web URL names on any forge.
export function parseUrl(url: string): ReviewRef | undefined {
  for (const kind of kinds) {
    const ref = registry[kind].parseUrl(url);
    if (ref) return ref;
  }
  return undefined;
}

// The PR/MR or issue a web URL names on any forge.
export function parseReference(url: string): { ref: ReviewRef; issue: boolean } | undefined {
  for (const kind of kinds) {
    const request = registry[kind].parseUrl(url);
    if (request) return { ref: request, issue: false };
    const issue = registry[kind].parseIssueUrl(url);
    if (issue) return { ref: issue, issue: true };
  }
  return undefined;
}

// Hosts each forge serves, besides the hosts it recognizes by name.
export type ForgeHosts = Record<ForgeKind, readonly string[]>;

// The `hosts` and `githubHosts` plugin options, which both entry points read.
export function hostsFrom(options: Record<string, unknown>): ForgeHosts {
  const list = (value: unknown, fallback: string) =>
    Array.isArray(value)
      ? value.filter((host): host is string => typeof host === 'string')
      : [fallback];
  return {
    gitlab: list(options.hosts, 'gitlab.com'),
    github: list(options.githubHosts, 'github.com'),
  };
}

// What PR/MR lookup needs from the registry, so tests can supply fakes.
export interface ForgeCatalog {
  readonly kinds: readonly ForgeKind[];
  kind(host: string): ForgeKind | undefined;
  forHost(host: string, directory: string): Forge | undefined;
  projects(directory: string, kind: ForgeKind): Promise<RemoteProject[]>;
  repository(directory: string): Promise<RepositoryLookup>;
  detectForge?(directory: string): Promise<ForgeKind | undefined>;
}

// Selects and creates forge adapters for a checkout. Adapters are created per
// directory, because `gh` and `glab` read repository context from their cwd.
export class Forges implements ForgeCatalog {
  readonly kinds = kinds;

  constructor(
    private readonly run: Exec,
    readonly hosts: ForgeHosts,
  ) {}

  // Configured hosts win over hosts that a forge recognizes by name.
  kind(host: string): ForgeKind | undefined {
    return (
      kinds.find((kind) => this.hosts[kind].includes(host)) ??
      kinds.find((kind) => registry[kind].recognizes(host))
    );
  }

  forHost(host: string, directory: string): Forge | undefined {
    const kind = this.kind(host);
    return kind ? registry[kind].open(this.run, directory) : undefined;
  }

  // The checkout's projects on one forge, `origin` first.
  async projects(directory: string, kind: ForgeKind): Promise<RemoteProject[]> {
    const lookup = await resolveProjects(this.run, directory, (host) => this.kind(host) === kind);
    return lookup.kind === 'projects' ? lookup.projects : [];
  }

  repository(directory: string): Promise<RepositoryLookup> {
    return resolveRepository(this.run, directory, (host) => this.kind(host) !== undefined);
  }

  async detectForge(directory: string): Promise<ForgeKind | undefined> {
    const entries = await resolveRemoteProjects(this.run, directory);
    if (!entries?.length) return undefined;
    const origin = entries.find((entry) => entry.remote === 'origin');
    const originForge = origin ? this.kind(origin.project.host) : undefined;
    if (originForge) return originForge;
    return sharedForge(entries.map((entry) => this.kind(entry.project.host)));
  }
}
