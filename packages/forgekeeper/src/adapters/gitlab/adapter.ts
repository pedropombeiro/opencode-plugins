import {
  approvalsSatisfied,
  autoMergeDetail,
  classifyGitLabError,
  createGitLabSource,
  gitlabApprovalStatusFields,
  isGitLabHost,
  mergeBlocker,
  parseGitLabUrl,
  query,
  readyToMerge,
  reviewIndicators,
  typed,
  type GraphQLTransport,
  type MergeReadinessSource,
  type Query,
  type TypedTransport,
} from '../../../../_merge-readiness/src/index.ts';
import type { Exec } from '../../exec';
import {
  ForgeError,
  humanize,
  ownedBy,
  parseWebUrl,
  prefixReferences,
  yesNo,
  type AutomatedReviewState,
  type Forge,
  type ForgeTraits,
  type GitLabIssueSnapshot,
  type GitLabMergeRequest,
  type IssueStateSnapshot,
  type RequestStateSnapshot,
  type ReviewRef,
  type UnresolvedDiscussion,
} from '../../forge';
import type { RemoteProject, Repository } from '../../git';
import { ISSUE_LABEL_PREFIXES } from '../../issue-watch';
import { fetchComments, fetchDetails } from './feedback';
import { fetchReviewRequests } from './review-requests';
import { fetchLinkedNote, linkedNotes } from './linked-notes';
import { duoFindings, duoReady } from './review-feedback';
import { subscribeToNotes } from './subscription';

interface ConnectionPage<T> {
  pageInfo?: { hasNextPage: boolean; endCursor?: string | null } | null;
  nodes: T[];
}

// What `mergeRequestNumbersQuery` selects.
interface MergeRequestNumber {
  iid: string;
  updatedAt: string | null;
  sourceProject: { fullPath: string } | null;
}

// Queries that look up several projects give each an alias, `p0`, `p1`, and
// so on. A project that doesn't exist, or that the viewer can't see, is null.
type Projects<T> = { [alias: `p${number}`]: T | null | undefined };

// Only the fields that pick the newest MR from the source project.
export function mergeRequestNumbersQuery(
  projectCount: number,
): Query<Projects<{ mergeRequests?: { nodes: MergeRequestNumber[] } | null }>> {
  const variables = Array.from({ length: projectCount }, (_, index) => `$p${index}: ID!`).join(
    ', ',
  );
  const projects = Array.from(
    { length: projectCount },
    (_, index) =>
      `p${index}: project(fullPath: $p${index}) {
        mergeRequests(sourceBranches: [$branch], state: opened, first: 20) { nodes { iid updatedAt sourceProject { fullPath } } }
      }`,
  ).join('\n');
  return query(`query($branch: String!, ${variables}) {\n${projects}\n}`);
}

export const SOURCE_BRANCH_QUERY = query<{
  project?: { mergeRequest?: { sourceBranch?: string | null } | null } | null;
}>(`query($project: ID!, $iid: String!) {
  project(fullPath: $project) { mergeRequest(iid: $iid) { sourceBranch } }
}`);

type IssueLabelPage = ConnectionPage<{ title: string }>;
const issueLabelArguments = 'searchIn: [TITLE], includeAncestorGroups: true, first: 100';
const ISSUE_LABEL_PAGE_QUERY = query<{ project?: { labels?: IssueLabelPage | null } | null }>(
  `query($project: ID!, $prefix: String!, $after: String!) {
    project(fullPath: $project) {
      labels(searchTerm: $prefix, ${issueLabelArguments}, after: $after) {
        nodes { title }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`,
);

export const ISSUE_QUERY = query<{
  project?: {
    activeMilestones?: { nodes: Array<{ title: string }> } | null;
    [key: `labelPrefix${number}`]: IssueLabelPage | null | undefined;
    workItems?: {
      nodes: Array<{
        state: string;
        workItemType?: {
          widgetDefinitions: Array<{ allowedStatuses?: Array<{ name: string }> | null }>;
        };
        widgets: Array<{
          __typename?: string;
          status?: { name: string } | null;
          assignees?: { nodes: Array<{ username: string }> };
          labels?: { nodes: Array<{ title: string }> };
          milestone?: { title: string } | null;
        }>;
      }>;
    } | null;
  } | null;
}>(`query($project: ID!, $iid: String!) {
  project(fullPath: $project) {
    activeMilestones: milestones(state: active, includeAncestors: true, first: 1) {
      nodes { title }
    }
    ${ISSUE_LABEL_PREFIXES.map((prefix, index) => `labelPrefix${index}: labels(searchTerm: "${prefix}", ${issueLabelArguments}) { nodes { title } pageInfo { hasNextPage endCursor } }`).join('\n    ')}
    workItems(iid: $iid, first: 1) {
      nodes {
        state
        workItemType {
          widgetDefinitions { ... on WorkItemWidgetDefinitionStatus { allowedStatuses { name } } }
        }
        widgets {
          __typename
          ... on WorkItemWidgetStatus { status { name } }
          ... on WorkItemWidgetAssignees { assignees { nodes { username } } }
          ... on WorkItemWidgetLabels { labels { nodes { title } } }
          ... on WorkItemWidgetMilestone { milestone { title } }
        }
      }
    }
  }
}`);

interface MergeRequestStateNode {
  iid: string;
  title: string;
  webUrl: string;
  state: string;
  targetProject: { fullPath: string };
}

interface WorkItemStateNode {
  iid: string;
  state: string;
}

export function mergeRequestStatesQuery(count: number): Query<{
  project?: { mergeRequests?: { nodes: MergeRequestStateNode[] } | null } | null;
}> {
  const vars = Array.from({ length: count }, (_, index) => `$i${index}: String!`).join(', ');
  const iids = Array.from({ length: count }, (_, index) => `$i${index}`).join(', ');
  return query(
    `query($project: ID!, ${vars}) {
      project(fullPath: $project) {
        mergeRequests(iids: [${iids}], first: ${count}) {
          nodes { iid title webUrl state targetProject { fullPath } }
        }
      }
    }`,
  );
}

export function workItemStatesQuery(count: number): Query<{
  project?: { workItems?: { nodes: WorkItemStateNode[] } | null } | null;
}> {
  const vars = Array.from({ length: count }, (_, index) => `$i${index}: String!`).join(', ');
  const iids = Array.from({ length: count }, (_, index) => `$i${index}`).join(', ');
  return query(
    `query($project: ID!, ${vars}) {
      project(fullPath: $project) {
        workItems(iids: [${iids}], first: ${count}) {
          nodes { iid state }
        }
      }
    }`,
  );
}

const MARK_READY_MUTATION = query<{
  mergeRequestSetDraft?: {
    mergeRequest?: { draft?: boolean | null } | null;
    errors?: string[] | null;
  } | null;
}>(`mutation($project: ID!, $iid: String!) {
  mergeRequestSetDraft(input: { projectPath: $project, iid: $iid, draft: false }) {
    mergeRequest { draft }
    errors
  }
}`);

export const RESOLVE_DISCUSSION_MUTATION = query<{
  discussionToggleResolve?: {
    discussion?: { id?: string | null; resolved?: boolean | null } | null;
    errors?: string[] | null;
  } | null;
}>(`mutation($id: DiscussionID!) {
  discussionToggleResolve(input: { id: $id, resolve: true }) {
    discussion { id resolved }
    errors
  }
}`);

const unsupportedApprovedAtHosts = new Set<string>();
const unsupportedExtendedStatusHosts = new Set<string>();

type Variables = Record<string, string>;
export type GraphQL = GraphQLTransport<Variables>;

interface GraphQLResponse {
  data?: object | null;
  errors?: { message?: unknown }[];
}

const isResponse = (body: unknown): body is GraphQLResponse =>
  typeof body === 'object' &&
  body !== null &&
  (!('errors' in body) || Array.isArray((body as GraphQLResponse).errors)) &&
  (!('data' in body) || typeof (body as GraphQLResponse).data === 'object');

export function glabGraphQL(run: Exec, cwd: string): GraphQL {
  return async (host, query, variables) => {
    const args = ['api', 'graphql', '--hostname', host, '-f', `query=${query}`];
    for (const [name, value] of Object.entries(variables)) args.push('-f', `${name}=${value}`);
    const result = await run('glab', args, cwd);
    let body: unknown;
    try {
      body = JSON.parse(result.stdout);
    } catch {
      throw classifyGitLabError(result.stderr, result.code);
    }
    if (!isResponse(body))
      throw classifyGitLabError(result.stderr || 'Unexpected GitLab response', result.code);
    // GitLab returns `null` for a field that failed, next to the error, and
    // for a project or MR that doesn't exist, without one. Only the second is
    // a missing PR/MR. Any error, or a failed command, fails the whole lookup,
    // so a timeout is retried instead of reported as no MR.
    if (body.errors?.length)
      throw classifyGitLabError(String(body.errors[0]?.message ?? ''), result.code);
    if (result.code !== 0) throw classifyGitLabError(result.stderr, result.code);
    if (!body.data) throw classifyGitLabError('GitLab returned no data', result.code);
    return body.data;
  };
}

export const gitlabTraits: ForgeTraits<GitLabMergeRequest, GitLabForge> = {
  kind: 'gitlab',
  noun: 'MR',
  fullNoun: 'merge request',
  ci: 'pipeline',
  // Self-managed instances are usually named gitlab.<domain>.
  recognizes: isGitLabHost,
  open: (run, directory) =>
    new GitLabForge(
      glabGraphQL(run, directory),
      unsupportedApprovedAtHosts,
      unsupportedExtendedStatusHosts,
    ),
  owns: ownedBy('gitlab'),
  parseUrl: parseGitLabUrl,
  // Issues can also be opened as work items.
  parseIssueUrl: (url) =>
    parseWebUrl('gitlab', url, /^\/(.+)\/-\/(?:issues|work_items)\/([1-9]\d*)\/?$/),
  reference: (iid) => `!${iid}`,
  issueReference: (iid) => `#${iid}`,
  titleReferences: (title) => prefixReferences(title, '!'),
  indicators: () => [],
  reviewIndicators,
  approvalsSatisfied,
  mergeBlocker,
  readyToMerge,
  hasRequestedChanges: (request) => request.changesRequested,
  approvalStatus: gitlabApprovalStatusFields,
  details(request) {
    const requirements =
      request.approvalRequirementsSatisfied === null
        ? 'unknown'
        : yesNo(request.approvalRequirementsSatisfied);
    const lines = [
      `Human approvals: ${yesNo(request.hasApprovals)} · Approval requirements satisfied: ${requirements}`,
    ];
    const missing =
      request.approvalRequirementsSatisfied === true ? [] : (request.missingRules ?? []);
    for (const rule of missing.slice(0, 2)) {
      const others = (rule.eligibleCount ?? rule.eligible.length) - rule.eligible.length;
      let who = '';
      if (rule.eligibleReviewers.length) {
        who = `, @${rule.eligibleReviewers[0]} can approve`;
      } else if (rule.eligible.length) {
        const prefix = request.awaitingReviewers.length ? 'ask an eligible approver: ' : 'ask ';
        const suffix = others > 0 ? ` or ${others} ${others === 1 ? 'other' : 'others'}` : '';
        who = `, ${prefix}@${rule.eligible.join(', @')}${suffix}`;
      }
      lines.push(`Still needed: ${rule.name} (${rule.required} required in total${who})`);
    }
    if (missing.length > 2) lines.push(`+${missing.length - 2} more rules`);
    if (request.autoMergeEnabled) lines.push(autoMergeDetail(request));
    if (request.mergeTrainIndex != null)
      lines.push(`Merge train: position ${request.mergeTrainIndex + 1}`);
    if (request.mergeStatus) lines.push(`Merge status: ${humanize(request.mergeStatus)}`);
    return lines;
  },
  automatedReview: {
    publishedFeedback: { storageKey: 'duo', select: duoFindings, ready: duoReady },
    name: 'GitLab Duo',
    status(request) {
      const state = request.duoReviewState;
      if (!state) return undefined;
      return { state: duoState(state), label: humanize(state) };
    },
  },
  feedback: {
    async viewerID(run, directory, host) {
      const data = await typed(glabGraphQL(run, directory))(
        host,
        query<{ currentUser: { id: string } | null }>('query { currentUser { id } }'),
        {},
      );
      return data.currentUser?.id;
    },
    async reviewerID(run, directory, host, username) {
      const data = await typed(glabGraphQL(run, directory))(
        host,
        query<{ user: { id: string; username: string } | null }>(
          'query($username: String!) { user(username: $username) { id username } }',
        ),
        { username },
      );
      return data.user?.username.toLowerCase() === username.toLowerCase()
        ? data.user.id
        : undefined;
    },
    subscribe: subscribeToNotes,
    async fetch(run, directory, request) {
      const ref = gitlabTraits.parseUrl(request.url);
      return ref
        ? fetchComments(glabGraphQL(run, directory), ref.host, ref.project, ref.iid)
        : undefined;
    },
    async reviewRequests(run, directory, request) {
      const ref = gitlabTraits.parseUrl(request.url);
      return ref
        ? fetchReviewRequests(
            glabGraphQL(run, directory),
            ref.host,
            ref.project,
            ref.iid,
            request.url,
          )
        : undefined;
    },
    async details(run, directory, request, ids) {
      const ref = gitlabTraits.parseUrl(request.url);
      return ref ? fetchDetails(glabGraphQL(run, directory), ref.host, ref.project, ids) : [];
    },
    commentID: (url) => url.match(/#note_(\d+)$/)?.[1],
    linkedNotes(request, details) {
      const ref = gitlabTraits.parseUrl(request.url);
      return ref ? linkedNotes(ref.host, details) : [];
    },
    async linkedNote(run, directory, request, url) {
      const ref = gitlabTraits.parseUrl(request.url);
      return ref ? fetchLinkedNote(glabGraphQL(run, directory), ref.host, url) : undefined;
    },
  },
};

// Final Duo states that can leave feedback to act on. An approval, or a review
// that was reset to unreviewed, needs nothing from the agent. New GitLab
// states stay silent until they are added here.
const DUO_FEEDBACK = new Set(['REVIEWED', 'REQUESTED_CHANGES']);

function duoState(state: string): AutomatedReviewState {
  if (state === 'REVIEW_STARTED') return 'running';
  return DUO_FEEDBACK.has(state) ? 'feedback' : 'settled';
}

// Reads GitLab merge requests through `glab api graphql`, using glab's login.
export class GitLabForge implements Forge {
  readonly traits = gitlabTraits;

  private readonly graphql: TypedTransport<Variables>;
  private readonly source: MergeReadinessSource<GitLabMergeRequest>;

  constructor(
    graphql: GraphQL,
    unsupportedApprovedAt: Set<string> = new Set(),
    unsupportedExtendedStatus: Set<string> = new Set(),
  ) {
    this.graphql = typed(graphql);
    this.source = createGitLabSource(graphql, {
      unsupportedApprovedAt,
      unsupportedExtendedStatus,
    });
  }

  findByBranch(repository: Repository): Promise<GitLabMergeRequest[]> {
    return this.source.fetchByBranch(
      repository.source,
      repository.targets,
      repository.sourceBranch,
    );
  }

  async findNumberByBranch(repository: Repository): Promise<string | undefined> {
    const { source, targets, sourceBranch } = repository;
    const variables: Record<string, string> = { branch: sourceBranch };
    targets.forEach((target, index) => (variables[`p${index}`] = target.path));
    const data = await this.graphql(
      source.host,
      mergeRequestNumbersQuery(targets.length),
      variables,
    );

    const sourcePath = source.path.toLowerCase();
    const nodes = targets.flatMap((_, index) => data[`p${index}`]?.mergeRequests?.nodes ?? []);
    return (
      nodes
        // Another project's branch with the same name must not name this branch's MR.
        .filter((node) => node.sourceProject?.fullPath.toLowerCase() === sourcePath)
        .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0]?.iid
    );
  }

  async sourceBranch(ref: ReviewRef): Promise<string | undefined> {
    const data = await this.graphql(ref.host, SOURCE_BRANCH_QUERY, {
      project: ref.project,
      iid: ref.iid,
    });
    const branch = data.project?.mergeRequest?.sourceBranch;
    return typeof branch === 'string' && branch ? branch : undefined;
  }

  async issue(ref: ReviewRef): Promise<GitLabIssueSnapshot | undefined> {
    const data = await this.graphql(ref.host, ISSUE_QUERY, {
      project: ref.project,
      iid: ref.iid,
    });
    const node = data.project?.workItems?.nodes[0];
    if (!node) return undefined;
    const widgets = node.widgets;
    const milestone = widgets.find((widget) => widget.milestone)?.milestone?.title;
    const status = widgets.find((widget) => widget.status)?.status?.name;
    const availableStatuses = widgets.some((widget) => widget.__typename === 'WorkItemWidgetStatus')
      ? (node.workItemType?.widgetDefinitions.flatMap(({ allowedStatuses }) =>
          (allowedStatuses ?? []).map(({ name }) => name),
        ) ?? [])
      : [];
    const availableLabelPrefixes = (
      await Promise.all(
        ISSUE_LABEL_PREFIXES.map(async (prefix, index) => {
          let page = data.project?.[`labelPrefix${index}`];
          while (page) {
            if (page.nodes.some(({ title }) => title.startsWith(prefix))) return prefix;
            const after = page.pageInfo?.endCursor;
            if (!page.pageInfo?.hasNextPage || !after) break;
            const next = await this.graphql(ref.host, ISSUE_LABEL_PAGE_QUERY, {
              project: ref.project,
              prefix,
              after,
            });
            page = next.project?.labels;
          }
          return undefined;
        }),
      )
    ).filter((prefix) => prefix !== undefined);
    return {
      forge: 'gitlab',
      open: node.state === 'OPEN',
      ...(status ? { status } : {}),
      assignees: widgets.flatMap((widget) => widget.assignees?.nodes ?? []).map((u) => u.username),
      labels: widgets.flatMap((widget) => widget.labels?.nodes ?? []).map((l) => l.title),
      ...(milestone ? { milestone } : {}),
      availableStatuses,
      availableLabelPrefixes,
      hasActiveMilestones:
        widgets.some((widget) => widget.__typename === 'WorkItemWidgetMilestone') &&
        Boolean(data.project?.activeMilestones?.nodes.length),
    };
  }

  async requestStates(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, RequestStateSnapshot>> {
    const unique = [...new Set(numbers.filter(Boolean))];
    const found = new Map<string, RequestStateSnapshot>();
    const fetchChunk = async (chunk: readonly string[]): Promise<void> => {
      if (chunk.length === 0) return;
      const variables: Record<string, string> = { project: project.path };
      chunk.forEach((iid, index) => (variables[`i${index}`] = iid));
      try {
        const data = await this.graphql(
          project.host,
          mergeRequestStatesQuery(chunk.length),
          variables,
        );
        for (const node of data.project?.mergeRequests?.nodes ?? []) {
          if (!node || !node.iid || !node.state || !node.webUrl || !node.targetProject?.fullPath)
            continue;
          found.set(node.iid, {
            iid: node.iid,
            title: node.title ?? '',
            url: node.webUrl,
            state: node.state.toLowerCase(),
            targetProject: node.targetProject.fullPath,
          });
        }
      } catch (error) {
        if (!(error instanceof ForgeError) || error.kind !== 'request') throw error;
        if (chunk.length === 1) return;
        const mid = Math.ceil(chunk.length / 2);
        await fetchChunk(chunk.slice(0, mid));
        await fetchChunk(chunk.slice(mid));
      }
    };
    await fetchChunk(unique);
    return found;
  }

  async issueStates(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, IssueStateSnapshot>> {
    const unique = [...new Set(numbers.filter(Boolean))];
    const found = new Map<string, IssueStateSnapshot>();
    const fetchChunk = async (chunk: readonly string[]): Promise<void> => {
      if (chunk.length === 0) return;
      const variables: Record<string, string> = { project: project.path };
      chunk.forEach((iid, index) => (variables[`i${index}`] = iid));
      try {
        const data = await this.graphql(project.host, workItemStatesQuery(chunk.length), variables);
        for (const node of data.project?.workItems?.nodes ?? []) {
          if (!node || !node.iid || (node.state !== 'OPEN' && node.state !== 'CLOSED')) continue;
          found.set(node.iid, {
            iid: node.iid,
            open: node.state === 'OPEN',
          });
        }
      } catch (error) {
        if (!(error instanceof ForgeError) || error.kind !== 'request') throw error;
        if (chunk.length === 1) return;
        const mid = Math.ceil(chunk.length / 2);
        await fetchChunk(chunk.slice(0, mid));
        await fetchChunk(chunk.slice(mid));
      }
    };
    await fetchChunk(unique);
    return found;
  }

  async markReady(
    ref: ReviewRef,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void> {
    await options?.beforeMutate?.();
    const data = await this.graphql(ref.host, MARK_READY_MUTATION, {
      project: ref.project,
      iid: ref.iid,
    });
    const result = data.mergeRequestSetDraft;
    if (result?.errors?.length) throw new ForgeError('request', result.errors[0]);
    if (!result?.mergeRequest || result.mergeRequest.draft !== false)
      throw new ForgeError('request', 'Could not mark the GitLab merge request as ready');
  }

  unresolvedDiscussions(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined> {
    return this.source.unresolvedDiscussions(ref);
  }

  discussion(ref: ReviewRef, thread: Pick<UnresolvedDiscussion, 'id' | 'anchor'>) {
    return this.source.discussion(ref, thread);
  }

  async resolveDiscussion(
    ref: ReviewRef,
    discussionID: string,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void> {
    await options?.beforeMutate?.();
    const data = await this.graphql(ref.host, RESOLVE_DISCUSSION_MUTATION, {
      id: discussionID,
    });
    const result = data.discussionToggleResolve;
    if (result?.errors?.length) throw new ForgeError('request', result.errors[0]);
    if (!result?.discussion || result.discussion.resolved !== true)
      throw new ForgeError('request', 'Could not resolve the GitLab discussion');
  }

  findByNumber(
    projects: readonly RemoteProject[],
    iid: string,
  ): Promise<GitLabMergeRequest | undefined> {
    return this.source.fetchByProjects(projects, iid);
  }
}
