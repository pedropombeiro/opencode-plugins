import {
  classifyGitHubError,
  createGitHubSource,
  parseGitHubUrl,
  query,
  typed,
  type GraphQLTransport,
  type MergeReadinessSource,
  type TypedTransport,
} from '../../../../_merge-readiness/src/index.ts';
import type { Exec } from '../../exec';
import {
  type AutomatedReviewStatus,
  type CopilotReview,
  ForgeError,
  humanize,
  ownedBy,
  parseWebUrl,
  prefixReferences,
  type Forge,
  type ForgeTraits,
  type GitHubIssueSnapshot,
  type GitHubPullRequest,
  type IssueStateSnapshot,
  type RequestStateSnapshot,
  type ReviewRef,
  type UnresolvedDiscussion,
} from '../../forge';
import type { RemoteProject, Repository } from '../../git';
import { fetchComments, fetchDetails } from './feedback';
import { gitlabTraits } from '../gitlab/adapter';

interface Connection<T> {
  nodes: T[];
  pageInfo?: { hasNextPage: boolean; endCursor?: string };
}

type Variables = Record<string, string | number>;
export type GraphQL = GraphQLTransport<Variables>;

// Every query selects fields of one repository. A repository that doesn't
// exist, or that the viewer can't see, is null.
type RepositoryData<T> = { repository?: T | null };

export function ghGraphQL(run: Exec, cwd: string): GraphQL {
  return async (host, query, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${query}`];

    for (const [name, value] of Object.entries(variables))
      args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`);
    const result = await run('gh', args, cwd);
    let body: {
      data?: object;
      errors?: { type?: string; message: string }[];
    };

    try {
      body = JSON.parse(result.stdout) as {
        data?: object;
        errors?: { type?: string; message: string }[];
      };
    } catch {
      throw classifyGitHubError(result.stderr, result.code);
    }

    // A missing object, such as a number that names an issue rather than a PR,
    // is a NOT_FOUND error next to a null field. gh exits 1 for it.
    const errors = (body.errors ?? []).filter((error) => error.type !== 'NOT_FOUND');

    if (!body.data || errors.length || (result.code !== 0 && !body.errors?.length)) {
      throw classifyGitHubError(errors[0]?.message ?? result.stderr, result.code);
    }

    return body.data;
  };
}

const unsupportedAutoMergeHosts = new Set<string>();

// GitHub URLs are accepted on any host, for GitHub Enterprise, except GitLab
// hosts, which also answer legacy paths such as `/group/project/issues/1`.
function parseGitHubIssueUrl(url: string) {
  const ref = parseWebUrl('github', url, /^\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)\/?$/);

  return ref && !gitlabTraits.recognizes(ref.host) ? ref : undefined;
}

export const githubTraits: ForgeTraits<GitHubPullRequest, GitHubForge> = {
  kind: 'github',
  name: 'GitHub',
  noun: 'PR',
  fullNoun: 'pull request',
  ci: 'checks',
  // GitHub hosts come only from the `githubHosts` option.
  recognizes: () => false,
  open: (run, directory) => new GitHubForge(ghGraphQL(run, directory), unsupportedAutoMergeHosts),
  owns: ownedBy('github'),
  parseUrl: parseGitHubUrl,
  parseIssueUrl: parseGitHubIssueUrl,
  reference: (iid) => `#${iid}`,
  issueReference: (iid) => `#${iid}`,
  // `#N` also names issues, such as in `[#42, #108]`.
  titleReferences: (title) => prefixReferences(title, '#'),
  hasRequestedChanges: (request) =>
    request.changesRequested === true || request.reviewDecision === 'CHANGES_REQUESTED'
      ? true
      : request.changesRequested,
  indicators: (request) =>
    githubTraits.hasRequestedChanges(request) === true
      ? [{ text: 'changes requested', tone: 'warning', essential: true }]
      : [],
  details: (request) => [
    `Review decision: ${request.reviewDecision ? humanize(request.reviewDecision) : 'not reported'}`,
  ],
  automatedReview: {
    name: 'GitHub Copilot',
    status: (request) => copilotStatus(request.copilotReview),
  },
  feedback: {
    async viewerID(run, directory, host) {
      const data = await typed(ghGraphQL(run, directory))(
        host,
        query<{ viewer: { id: string } | null }>('query { viewer { id } }'),
        {},
      );

      return data.viewer?.id;
    },
    async reviewerID(run, directory, host, username) {
      const result = await run(
        'gh',
        ['api', '--hostname', host, `users/${encodeURIComponent(username)}`],
        directory,
      );

      if (result.code !== 0) throw new Error('Could not resolve the GitHub reviewer account');
      const user = JSON.parse(result.stdout) as { login?: string; node_id?: string };

      return user.login?.toLowerCase() === username.toLowerCase() ? user.node_id : undefined;
    },
    async fetch(run, directory, request) {
      const ref = githubTraits.parseUrl(request.url);

      return ref
        ? fetchComments(ghGraphQL(run, directory), ref.host, ref.project, ref.iid)
        : undefined;
    },
    async details(run, directory, request, ids) {
      const ref = githubTraits.parseUrl(request.url);

      return ref ? fetchDetails(ghGraphQL(run, directory), ref.host, ids) : [];
    },
  },
};

function copilotLabel(dismissed: boolean | undefined, feedback: boolean): string {
  if (dismissed) return 'dismissed';

  return feedback ? 'commented' : 'no comments';
}

function copilotStatus(review: CopilotReview | undefined): AutomatedReviewStatus | undefined {
  if (!review) return undefined;

  const feedback = review.comments > 0 && !review.dismissed;
  const label = copilotLabel(review.dismissed, feedback);
  const completed = review.reviewID ? { id: review.reviewID, feedback, label } : undefined;

  if (review.requested) return { state: 'running', label: 'reviewing', completed };
  if (!completed) return undefined;

  return { state: feedback ? 'feedback' : 'settled', label, completed };
}

// Reads GitHub pull requests through `gh api graphql`, using gh's login.
export class GitHubForge implements Forge {
  readonly traits = githubTraits;

  private readonly graphql: TypedTransport<Variables>;
  private readonly source: MergeReadinessSource<GitHubPullRequest>;

  constructor(graphql: GraphQL, unsupportedAutoMerge = new Set<string>()) {
    this.graphql = typed(graphql);
    this.source = createGitHubSource(graphql, { unsupportedAutoMerge });
  }

  findByNumber(
    projects: readonly RemoteProject[],
    number: string,
  ): Promise<GitHubPullRequest | undefined> {
    return this.source.fetchByProjects(projects, number);
  }

  async findNumberByBranch(repository: Repository): Promise<string | undefined> {
    let newest: { number: number; updatedAt: string } | undefined;

    for (const target of repository.targets) {
      const [owner, repo] = target.path.split('/');
      const data = await this.graphql(
        target.host,
        query<
          RepositoryData<{
            pullRequests?: Connection<{
              number: number;
              updatedAt: string;
              headRepository?: { nameWithOwner: string } | null;
            }> | null;
          }>
        >(`query($owner:String!,$repo:String!,$branch:String!) {
        repository(owner:$owner,name:$repo) { pullRequests(first:100,states:OPEN,headRefName:$branch,orderBy:{field:UPDATED_AT,direction:DESC}) {
          nodes { number updatedAt headRepository { nameWithOwner } }
        } } }`),
        { owner, repo, branch: repository.sourceBranch },
      );
      const nodes = data.repository?.pullRequests?.nodes ?? [];

      for (const node of nodes) {
        // A fork's branch with the same name must not name this branch's PR.
        if (
          node.headRepository?.nameWithOwner.toLowerCase() !== repository.source.path.toLowerCase()
        )
          continue;
        if (!newest || node.updatedAt > newest.updatedAt) newest = node;
      }
    }

    return newest ? String(newest.number) : undefined;
  }

  async sourceBranch(ref: ReviewRef): Promise<string | undefined> {
    const [owner, repo] = ref.project.split('/');
    const data = await this.graphql(
      ref.host,
      query<RepositoryData<{ pullRequest?: { headRefName?: string | null } | null }>>(
        `query($owner:String!,$repo:String!,$number:Int!) {
      repository(owner:$owner,name:$repo) { pullRequest(number:$number) { headRefName } }
    }`,
      ),
      { owner, repo, number: Number(ref.iid) },
    );

    return data.repository?.pullRequest?.headRefName || undefined;
  }

  async issue(ref: ReviewRef): Promise<GitHubIssueSnapshot | undefined> {
    const [owner, repo] = ref.project.split('/');
    const number = Number(ref.iid);

    if (!owner || !repo || !Number.isInteger(number) || number < 1) return undefined;

    const data = await this.graphql(
      ref.host,
      query<RepositoryData<{ issue?: { state?: string; url?: string } | null }>>(
        `query($owner:String!,$repo:String!,$number:Int!) {
      repository(owner:$owner,name:$repo) { issue(number:$number) { state url } }
    }`,
      ),
      { owner, repo, number },
    );
    const node = data.repository?.issue;

    if (!node || !node.url || (node.state !== 'OPEN' && node.state !== 'CLOSED')) return undefined;

    return { forge: 'github', open: node.state === 'OPEN', url: node.url };
  }

  async requestStates(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, RequestStateSnapshot>> {
    const [owner, repo] = project.path.split('/');
    const valid = [
      ...new Set(
        numbers.filter((num) => {
          const parsed = Number(num);

          return Number.isInteger(parsed) && parsed >= 1;
        }),
      ),
    ];

    if (!owner || !repo || valid.length === 0) return new Map();

    const found = new Map<string, RequestStateSnapshot>();
    const fetchChunk = async (chunk: readonly string[]): Promise<void> => {
      if (chunk.length === 0) return;

      const vars = chunk.map((_, index) => `$n${index}:Int!`).join(',');
      const selections = chunk
        .map(
          (_, index) =>
            `pr${index}:pullRequest(number:$n${index}){number title url state baseRepository{nameWithOwner}}`,
        )
        .join(' ');
      const variables: Variables = { owner, repo };

      chunk.forEach((num, index) => (variables[`n${index}`] = Number(num)));
      type PullStateNode = {
        number: number;
        title: string;
        url: string;
        state: string;
        baseRepository?: { nameWithOwner: string } | null;
      };
      try {
        const data = await this.graphql(
          project.host,
          query<RepositoryData<Record<`pr${number}`, PullStateNode | null | undefined>>>(
            `query($owner:String!,$repo:String!,${vars}){repository(owner:$owner,name:$repo){${selections}}}`,
          ),
          variables,
        );
        const repository = data.repository;

        if (!repository) return;

        chunk.forEach((iid, index) => {
          const node = repository[`pr${index}`];

          if (!node || !node.url || !node.state || String(node.number ?? iid) !== iid) return;

          found.set(iid, {
            iid,
            title: node.title ?? '',
            url: node.url,
            state: node.state === 'OPEN' ? 'opened' : node.state.toLowerCase(),
            targetProject: node.baseRepository?.nameWithOwner ?? project.path,
          });
        });
      } catch (error) {
        if (!(error instanceof ForgeError) || error.kind !== 'request') throw error;
        if (chunk.length === 1) return;

        const mid = Math.ceil(chunk.length / 2);

        await fetchChunk(chunk.slice(0, mid));
        await fetchChunk(chunk.slice(mid));
      }
    };

    await fetchChunk(valid);
    return found;
  }

  async issueStates(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, IssueStateSnapshot>> {
    const [owner, repo] = project.path.split('/');
    const valid = [
      ...new Set(
        numbers.filter((num) => {
          const parsed = Number(num);

          return Number.isInteger(parsed) && parsed >= 1;
        }),
      ),
    ];

    if (!owner || !repo || valid.length === 0) return new Map();

    const found = new Map<string, IssueStateSnapshot>();
    const fetchChunk = async (chunk: readonly string[]): Promise<void> => {
      if (chunk.length === 0) return;

      const vars = chunk.map((_, index) => `$n${index}:Int!`).join(',');
      const selections = chunk
        .map((_, index) => `i${index}:issue(number:$n${index}){number state url}`)
        .join(' ');
      const variables: Variables = { owner, repo };

      chunk.forEach((num, index) => (variables[`n${index}`] = Number(num)));
      type IssueNode = { number: number; state?: string; url?: string };
      try {
        const data = await this.graphql(
          project.host,
          query<RepositoryData<Record<`i${number}`, IssueNode | null | undefined>>>(
            `query($owner:String!,$repo:String!,${vars}){repository(owner:$owner,name:$repo){${selections}}}`,
          ),
          variables,
        );
        const repository = data.repository;

        if (!repository) return;

        chunk.forEach((iid, index) => {
          const node = repository[`i${index}`];

          if (!node || !node.url || (node.state !== 'OPEN' && node.state !== 'CLOSED')) return;
          if (String(node.number ?? iid) !== iid) return;

          found.set(iid, {
            iid,
            open: node.state === 'OPEN',
          });
        });
      } catch (error) {
        if (!(error instanceof ForgeError) || error.kind !== 'request') throw error;
        if (chunk.length === 1) return;

        const mid = Math.ceil(chunk.length / 2);

        await fetchChunk(chunk.slice(0, mid));
        await fetchChunk(chunk.slice(mid));
      }
    };

    await fetchChunk(valid);
    return found;
  }

  async markReady(
    ref: ReviewRef,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void> {
    const [owner, repo] = ref.project.split('/');
    const lookup = await this.graphql(
      ref.host,
      query<
        RepositoryData<{
          pullRequest?: { id?: string | null; isDraft?: boolean; state?: string } | null;
        }>
      >(
        `query($owner:String!,$repo:String!,$number:Int!) {
      repository(owner:$owner,name:$repo) { pullRequest(number:$number) { id isDraft state } }
    }`,
      ),
      { owner, repo, number: Number(ref.iid) },
    );
    const pr = lookup.repository?.pullRequest;

    if (!pr?.id) throw new ForgeError('request', 'GitHub pull request not found');
    if (pr.state !== 'OPEN')
      throw new ForgeError('request', 'The GitHub pull request is no longer open');
    if (!pr.isDraft) return;

    await options?.beforeMutate?.();
    const data = await this.graphql(
      ref.host,
      query<{
        markPullRequestReadyForReview?: {
          pullRequest?: { id?: string; isDraft?: boolean } | null;
        } | null;
      }>(
        `mutation($id:ID!) {
      markPullRequestReadyForReview(input:{pullRequestId:$id}) { pullRequest { id isDraft } }
    }`,
      ),
      { id: pr.id },
    );
    const updated = data.markPullRequestReadyForReview?.pullRequest;

    if (!updated || updated.isDraft)
      throw new ForgeError('request', 'Could not mark the GitHub pull request as ready');
  }

  unresolvedDiscussions(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined> {
    return this.source.unresolvedDiscussions(ref);
  }

  discussion(ref: ReviewRef, thread: Pick<UnresolvedDiscussion, 'id'>) {
    return this.source.discussion(ref, thread);
  }

  async resolveDiscussion(
    ref: ReviewRef,
    discussionID: string,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void> {
    await options?.beforeMutate?.();
    const data = await this.graphql(
      ref.host,
      query<{
        resolveReviewThread?: {
          thread?: { id?: string; isResolved?: boolean } | null;
        } | null;
      }>(
        `mutation($id:ID!) {
      resolveReviewThread(input:{threadId:$id}) { thread { id isResolved } }
    }`,
      ),
      { id: discussionID },
    );
    const thread = data.resolveReviewThread?.thread;

    if (!thread || !thread.isResolved)
      throw new ForgeError('request', 'Could not resolve the GitHub review thread');
  }

  findByBranch(repository: Repository): Promise<GitHubPullRequest[]> {
    return this.source.fetchByBranch(
      repository.source,
      repository.targets,
      repository.sourceBranch,
    );
  }
}
