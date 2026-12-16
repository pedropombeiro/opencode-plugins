// Read-only GitLab and GitHub source factories: GraphQL queries, pagination,
// normalization, unresolved discussions, and authenticated viewer lookup.
// Zero OpenCode dependencies; works over any GraphQL transport (HTTP or CLI).
import { autoMergeCandidate } from './legacy.ts';
import type { GitHubVariables, GitLabVariables, GraphQLTransport } from './transports/http.ts';
import {
  ForgeError,
  parseGitHubUrl,
  parseGitLabUrl,
  type ChangeRequester,
  type CopilotReview,
  type DiscussionNoteItem,
  type FailedJob,
  type ForgeKind,
  type GitHubPullRequest,
  type GitLabMergeRequest,
  type Pipeline,
  type ReviewerApproval,
  type ReviewRef,
  type ReviewRequest,
  type UnresolvedDiscussion,
  type ViewerIdentity,
} from './types.ts';

// --- Typed GraphQL helpers ---

declare const shape: unique symbol;

export type Query<Data> = string & { readonly [shape]?: Data };

export const query = <Data>(text: string): Query<Data> => text;

export type TypedTransport<Variables> = <Data>(
  host: string,
  query: Query<Data>,
  variables: Variables,
) => Promise<Data>;

export const typed =
  <Variables>(transport: GraphQLTransport<Variables>): TypedTransport<Variables> =>
  async <Data>(host: string, doc: Query<Data>, variables: Variables) =>
    (await transport(host, doc, variables)) as Data;

// --- Shared pagination helpers ---

export interface ProjectRef {
  host: string;
  path: string;
}

// Bound pagination and deep thread reads to avoid runaway API loops on huge MRs/PRs.
export const MAX_DISCUSSION_PAGES = 50;
export const MAX_REVIEW_THREADS = 30;

interface CursorPage<T> {
  nodes: T[];
  pageInfo?: { hasNextPage: boolean; endCursor?: string | null } | null;
}

export async function discussionPages<T>(
  limit: number,
  read: (after?: string) => Promise<CursorPage<T> | null | undefined>,
): Promise<{ nodes: T[]; complete: boolean }> {
  const nodes: T[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;

  for (let page = 0; page < limit; page++) {
    const result = await read(after);

    if (!result) break;
    nodes.push(...result.nodes);
    const info = result.pageInfo;

    if (!info) break;
    if (!info.hasNextPage) return { nodes, complete: true };

    const cursor = info.endCursor;

    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
    after = cursor;
  }

  return { nodes, complete: false };
}

export interface MergeReadinessSource<Request extends ReviewRequest = ReviewRequest> {
  readonly forge: Request['forge'];
  fetchRequest(ref: ReviewRef): Promise<Request | undefined>;
  fetchByProjects(projects: readonly ProjectRef[], number: string): Promise<Request | undefined>;
  fetchByBranch(
    source: ProjectRef,
    targets: readonly ProjectRef[],
    sourceBranch: string,
  ): Promise<Request[]>;
  unresolvedDiscussions(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined>;
  discussion(
    ref: ReviewRef,
    thread: Pick<UnresolvedDiscussion, 'id' | 'anchor'>,
  ): Promise<UnresolvedDiscussion | 'resolved' | undefined>;
  viewer(host: string): Promise<ViewerIdentity | undefined>;
}

// ============================================================================
// GitLab read-only source
// ============================================================================

interface GitLabDiscussionPage {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: { resolvable: boolean; resolved: boolean }[];
}

interface GitLabConnectionPage<T> {
  pageInfo?: { hasNextPage: boolean; endCursor?: string | null } | null;
  nodes: T[];
}

interface ApprovedByNode {
  id: string;
  username?: string | null;
  bot?: boolean;
  type?: string | null;
}

interface ApprovalRuleNode {
  name: string | null;
  type: string | null;
  approvalsRequired: number | null;
  approved: boolean | null;
  eligibleApprovers: { username: string; type: string; bot: boolean }[] | null;
}

interface GitLabReviewerNode {
  id?: string | null;
  type: string;
  username?: string;
  bot?: boolean;
  mergeRequestInteraction: {
    reviewState: string | null;
    approved?: boolean | null;
    approvedAt?: string | null;
  } | null;
}

interface MergeRequestNode {
  iid: string;
  title: string;
  webUrl: string;
  state: string;
  draft: boolean;
  conflicts: boolean;
  approved: boolean | null;
  approvedBy: GitLabConnectionPage<ApprovedByNode> | null;
  approvalsRequired?: number | null;
  approvalsLeft?: number | null;
  autoMergeEnabled: boolean;
  mergeTrainCar?: { index: number | null } | null;
  approvalState?: { rules: ApprovalRuleNode[] | null } | null;
  mergeStatusEnum?: string | null;
  detailedMergeStatus: string | null;
  diffHeadSha: string | null;
  updatedAt: string | null;
  targetBranch: string;
  sourceBranch: string;
  sourceProject: { fullPath: string } | null;
  targetProject: { fullPath: string };
  author?: { id: string; username?: string | null } | null;
  headPipeline: {
    id?: string | null;
    status: string;
    path: string | null;
    detailedStatus: { label: string | null } | null;
    jobs?: {
      pageInfo?: { hasNextPage: boolean } | null;
      nodes: {
        id?: string | null;
        name: string | null;
        allowFailure: boolean;
        webPath: string | null;
        stage: { name: string | null } | null;
      }[];
    } | null;
  } | null;
  discussions: GitLabDiscussionPage;
  reviewers?: GitLabConnectionPage<GitLabReviewerNode> | null;
}

interface GitLabDiscussionNoteNode {
  id: string;
  url: string | null;
  body: string;
  createdAt?: string | null;
  system: boolean;
  position?: {
    newPath: string | null;
    newLine: number | null;
    oldPath: string | null;
    oldLine: number | null;
  } | null;
  author: { id: string; username: string; bot: boolean } | null;
}

interface GitLabUnresolvedDiscussionNode {
  id: string;
  resolvable: boolean;
  resolved: boolean;
  noteable?: { webUrl?: string } | null;
  notes?: {
    nodes: GitLabDiscussionNoteNode[];
    pageInfo?: GitLabDiscussionPage['pageInfo'];
  } | null;
}

const GITLAB_DISCUSSIONS = 'pageInfo { hasNextPage endCursor } nodes { resolvable resolved }';
const GITLAB_PAGE_SIZE = 100;
// Read enough failed jobs to catch a required failure alongside allowed-to-fail jobs
// without blowing through GitLab's GraphQL complexity budget.
const FIRST_FAILED_JOBS = 10;
const FAILED_JOBS =
  'pageInfo { hasNextPage } nodes { id name allowFailure webPath stage { name } }';

type FailedJobPage = NonNullable<NonNullable<MergeRequestNode['headPipeline']>['jobs']>;

// GitLab's `detailedMergeStatus` values that mean mergeability is still being
// recomputed and `conflicts` cannot be trusted yet.
const RECHECKING = new Set(['CHECKING', 'UNCHECKED', 'PREPARING']);
// `mergeStatusEnum` reports `CANNOT_BE_MERGED_RECHECK` while GitLab rechecks a
// previously conflicting MR; treat it as conflicting with unknown finality.
const CONFLICT_RECHECK = 'CANNOT_BE_MERGED_RECHECK';

const REVIEWER_FIELDS = (includeApprovedAt: boolean) =>
  `pageInfo { hasNextPage endCursor } nodes { id type username bot mergeRequestInteraction { reviewState approved${includeApprovedAt ? ' approvedAt' : ''} } }`;
const APPROVED_BY_FIELDS = 'pageInfo { hasNextPage endCursor } nodes { id username bot type }';

const mergeRequestFields = (includeApprovedAt: boolean, includeExtendedStatus: boolean) => `
  iid title webUrl state draft conflicts approved mergeStatusEnum detailedMergeStatus diffHeadSha updatedAt targetBranch sourceBranch
  autoMergeEnabled
  ${
    includeExtendedStatus
      ? `
    approvalsRequired approvalsLeft mergeTrainCar { index }
    approvalState { rules { name type approvalsRequired approved eligibleApprovers { username type bot } } }
  `
      : ''
  }
  approvedBy(first: ${GITLAB_PAGE_SIZE}) { ${APPROVED_BY_FIELDS} }
  sourceProject { fullPath }
  targetProject { fullPath }
  author { id username }
  headPipeline {
    id status path detailedStatus { label }
    jobs(statuses: [FAILED], retried: false, first: ${FIRST_FAILED_JOBS}) { ${FAILED_JOBS} }
  }
  reviewers(first: ${GITLAB_PAGE_SIZE}) { ${REVIEWER_FIELDS(includeApprovedAt)} }
  discussions(first: ${GITLAB_PAGE_SIZE}) { ${GITLAB_DISCUSSIONS} }
`;

type Projects<T> = Record<`p${number}`, T | null | undefined>;

export function mergeRequestsQuery(
  projectCount: number,
  includeApprovedAt = true,
  includeExtendedStatus = true,
): Query<Projects<{ mergeRequests?: { nodes: MergeRequestNode[] } | null }>> {
  const fields = mergeRequestFields(includeApprovedAt, includeExtendedStatus);
  const variables = Array.from({ length: projectCount }, (_, index) => `$p${index}: ID!`).join(
    ', ',
  );
  const projects = Array.from(
    { length: projectCount },
    (_, index) =>
      `p${index}: project(fullPath: $p${index}) {
        mergeRequests(sourceBranches: [$branch], state: opened, first: 20) { nodes { ${fields} } }
      }`,
  ).join('\n');

  return query(`query($branch: String!, ${variables}) {\n${projects}\n}`);
}

export function mergeRequestQuery(
  projectCount: number,
  includeApprovedAt = true,
  includeExtendedStatus = true,
): Query<Projects<{ mergeRequest?: MergeRequestNode | null }>> {
  const fields = mergeRequestFields(includeApprovedAt, includeExtendedStatus);
  const variables = Array.from({ length: projectCount }, (_, index) => `$p${index}: ID!`).join(
    ', ',
  );
  const projects = Array.from(
    { length: projectCount },
    (_, index) =>
      `p${index}: project(fullPath: $p${index}) { mergeRequest(iid: $iid) { ${fields} } }`,
  ).join('\n');

  return query(`query($iid: String!, ${variables}) {\n${projects}\n}`);
}

export const DISCUSSIONS_QUERY = query<{
  project?: { mergeRequest?: { discussions?: GitLabDiscussionPage | null } | null } | null;
}>(`query($project: ID!, $iid: String!, $after: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) { discussions(first: ${GITLAB_PAGE_SIZE}, after: $after) { ${GITLAB_DISCUSSIONS} } }
  }
}`);

const reviewersQuery = (includeApprovedAt: boolean) =>
  query<{
    project?: {
      mergeRequest?: { reviewers?: GitLabConnectionPage<GitLabReviewerNode> | null } | null;
    } | null;
  }>(`query($project: ID!, $iid: String!, $after: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) { reviewers(first: ${GITLAB_PAGE_SIZE}, after: $after) { ${REVIEWER_FIELDS(includeApprovedAt)} } }
  }
}`);

const APPROVED_BY_QUERY = query<{
  project?: {
    mergeRequest?: { approvedBy?: GitLabConnectionPage<ApprovedByNode> | null } | null;
  } | null;
}>(`query($project: ID!, $iid: String!, $after: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) { approvedBy(first: ${GITLAB_PAGE_SIZE}, after: $after) { ${APPROVED_BY_FIELDS} } }
  }
}`);

export const UNRESOLVED_DISCUSSIONS_QUERY = query<{
  project?: {
    mergeRequest?: {
      state?: string;
      discussions?: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: GitLabUnresolvedDiscussionNode[];
      } | null;
    } | null;
  } | null;
}>(`query($project: ID!, $iid: String!, $after: String) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) {
      state
      discussions(first: ${GITLAB_PAGE_SIZE}, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id resolvable resolved
          notes(first: 1) { nodes { id } }
        }
      }
    }
  }
}`);

const DISCUSSION_BY_NOTE = query<{
  note?: { discussion?: GitLabUnresolvedDiscussionNode | null } | null;
}>(`
  query($note: NoteID!, $after: String) {
    note(id: $note) {
      discussion {
        id resolvable resolved
        noteable { ... on MergeRequest { webUrl } }
        notes(first: 20, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { id url body createdAt system position { newPath newLine oldPath oldLine } author { id username bot } }
        }
      }
    }
  }
`);

const GITLAB_VIEWER_QUERY = query<{
  currentUser?: { id?: string | null; username?: string | null } | null;
}>('query { currentUser { id username } }');

const isMissingExtendedStatus = (error: unknown) =>
  /(?:approvalsRequired|approvalsLeft|mergeTrainCar|approvalState).*?(?:doesn't exist|not defined|unknown)|(?:undefinedField|unknown field).*?(?:approvalsRequired|approvalsLeft|mergeTrainCar|approvalState)|Field ['"]index['"] doesn't exist on type ['"]MergeTrainCar['"]/i.test(
    error instanceof Error ? error.message : String(error),
  );

const isMissingApprovedAt = (error: unknown) =>
  /approvedAt.*(?:doesn't exist|not defined|unknown)|(?:undefinedField|unknown field).*approvedAt/i.test(
    error instanceof Error ? error.message : String(error),
  );

export function classifyGitLabError(message: string, code: number): ForgeError {
  const text = message.trim().replace(/^glab:\s*/, '') || `glab exited with code ${code}`;

  if (/ENOENT|command not found/i.test(text))
    return new ForgeError('missing-glab', 'glab is not installed');

  if (
    /\b401\b|unauthori[sz]ed|not logged in|authenticate|invalid token|token.*expired/i.test(text)
  ) {
    return new ForgeError('auth', 'GitLab authentication failed. Run `glab auth status`.');
  }

  if (/\b429\b|rate limit|too many requests/i.test(text))
    return new ForgeError('rate-limit', 'GitLab rate limit reached');

  return new ForgeError('request', text.split('\n')[0]);
}

const countUnresolved = (page: GitLabDiscussionPage) =>
  page.nodes.filter((discussion) => discussion.resolvable && !discussion.resolved).length;

function requiredFailures(host: string, nodes: FailedJobPage['nodes']): FailedJob[] {
  return nodes.flatMap((job) =>
    !job.allowFailure && job.name
      ? [
          {
            ...(job.id ? { id: job.id } : {}),
            name: job.name,
            ...(job.webPath ? { url: `https://${host}${job.webPath}` } : {}),
            ...(job.stage?.name ? { stage: job.stage.name } : {}),
          },
        ]
      : [],
  );
}

function gitlabFailedJobs(host: string, pipeline: NonNullable<MergeRequestNode['headPipeline']>) {
  if (!pipeline.id || !pipeline.jobs) return {};

  return {
    id: pipeline.id,
    failedJobs: requiredFailures(host, pipeline.jobs.nodes),
    failedJobsComplete: !pipeline.jobs.pageInfo?.hasNextPage,
  };
}

const isGitLabDuo = (reviewer?: GitLabReviewerNode, username?: string, bot?: boolean) =>
  reviewer?.type === 'DUO_CODE_REVIEW_BOT' ||
  (bot === true && username?.toLowerCase() === 'gitlabduo');

// GitLab can return bot: false for an automation account.
const isGitLabAutomation = (user?: { type?: string | null }) =>
  user?.type === 'SERVICE_USER' || user?.type === 'DUO_CODE_REVIEW_BOT';

function mergeReviewerEntry(found: ReviewerApproval[], entry: ReviewerApproval) {
  const lower = entry.username.toLowerCase();
  const index = found.findIndex((existing) =>
    entry.id && existing.id
      ? existing.id === entry.id
      : existing.username.toLowerCase() === lower && (!entry.id || !existing.id),
  );

  if (index < 0) {
    found.push(entry);
    return;
  }

  const existing = found[index];

  found[index] = {
    ...existing,
    ...entry,
    ...(existing.id || entry.id ? { id: entry.id ?? existing.id } : {}),
    ...(existing.bot || entry.bot ? { bot: true } : {}),
    ...(existing.automated || entry.automated ? { automated: true } : {}),
    ...(existing.reviewID || entry.reviewID
      ? { reviewID: entry.reviewID ?? existing.reviewID }
      : {}),
  };
}

function normalizeGitLabApprovers(
  reviewers: readonly GitLabReviewerNode[],
  approvedBy: readonly ApprovedByNode[],
): ReviewerApproval[] {
  const byId = new Map<string, GitLabReviewerNode>();
  const byUsername = new Map<string, GitLabReviewerNode>();

  for (const reviewer of reviewers) {
    if (reviewer.id) byId.set(reviewer.id, reviewer);
    if (reviewer.username) byUsername.set(reviewer.username.toLowerCase(), reviewer);
  }

  const inactiveReview = (reviewer?: GitLabReviewerNode) => {
    const state = reviewer?.mergeRequestInteraction?.reviewState;

    return !!state && state !== 'APPROVED';
  };

  const found: ReviewerApproval[] = [];

  for (const reviewer of reviewers) {
    const interaction = reviewer.mergeRequestInteraction;
    const approving =
      interaction?.reviewState === 'APPROVED' ||
      (!interaction?.reviewState && interaction?.approved === true);

    if (!approving) continue;
    const duo = isGitLabDuo(reviewer, reviewer.username, reviewer.bot);
    const username = reviewer.username ?? (duo ? 'GitLabDuo' : undefined);

    if (!username) continue;
    const automated = duo || isGitLabAutomation(reviewer);
    const bot = reviewer.bot === true || automated;

    mergeReviewerEntry(found, {
      ...(reviewer.id ? { id: reviewer.id } : {}),
      username,
      ...(bot ? { bot: true } : {}),
      ...(automated ? { automated: true } : {}),
      ...(interaction?.approvedAt ? { reviewID: interaction.approvedAt } : {}),
    });
  }

  for (const approver of approvedBy) {
    const matched =
      (approver.id ? byId.get(approver.id) : undefined) ??
      (approver.username ? byUsername.get(approver.username.toLowerCase()) : undefined);

    if (inactiveReview(matched)) continue;
    const duo = isGitLabDuo(
      matched,
      approver.username ?? matched?.username,
      approver.bot ?? matched?.bot,
    );
    const username = approver.username ?? matched?.username ?? (duo ? 'GitLabDuo' : undefined);

    if (!username) continue;
    const automated = duo || isGitLabAutomation(approver) || isGitLabAutomation(matched);
    const bot = approver.bot === true || matched?.bot === true || automated;

    mergeReviewerEntry(found, {
      ...(approver.id || matched?.id ? { id: approver.id ?? matched?.id ?? undefined } : {}),
      username,
      ...(bot ? { bot: true } : {}),
      ...(automated ? { automated: true } : {}),
    });
  }

  return found;
}

function normalizeGitLabChangeRequesters(
  reviewers: readonly GitLabReviewerNode[],
  complete: boolean,
): Pick<GitLabMergeRequest, 'changesRequested' | 'changeRequesters' | 'changeRequestersComplete'> {
  let anyRequested = false;
  let allStatesKnown = true;
  let allRequestersIdentified = true;
  const found: ChangeRequester[] = [];

  for (const reviewer of reviewers) {
    const state = reviewer.mergeRequestInteraction?.reviewState;

    if (!state) {
      allStatesKnown = false;
      continue;
    }

    if (state !== 'REQUESTED_CHANGES') continue;
    anyRequested = true;
    const duo = isGitLabDuo(reviewer, reviewer.username, reviewer.bot);
    const username = reviewer.username ?? (duo ? 'GitLabDuo' : undefined);

    if (!username) {
      allRequestersIdentified = false;
      continue;
    }

    const bot = reviewer.bot === true || duo;

    mergeReviewerEntry(found, {
      ...(reviewer.id ? { id: reviewer.id } : {}),
      username,
      ...(bot ? { bot: true } : {}),
      ...(duo ? { automated: true } : {}),
    });
  }

  const allComplete = complete && allStatesKnown && allRequestersIdentified;
  let changesRequested: boolean | undefined;

  if (anyRequested) changesRequested = true;
  else if (complete && allStatesKnown) changesRequested = false;

  return {
    ...(changesRequested === undefined ? {} : { changesRequested }),
    ...(found.length > 0 || allComplete ? { changeRequesters: found } : {}),
    changeRequestersComplete: allComplete,
  };
}

export interface GitLabSourceOptions {
  unsupportedApprovedAt?: Set<string>;
  unsupportedExtendedStatus?: Set<string>;
}

export function createGitLabSource(
  transport: GraphQLTransport<GitLabVariables>,
  options: GitLabSourceOptions = {},
): MergeReadinessSource<GitLabMergeRequest> {
  const graphql = typed(transport);
  const unsupportedApprovedAt = options.unsupportedApprovedAt ?? new Set<string>();
  const unsupportedExtendedStatus = options.unsupportedExtendedStatus ?? new Set<string>();

  async function queryWithApprovedAt<T>(
    host: string,
    build: (includeApprovedAt: boolean) => Query<T>,
    variables: GitLabVariables,
  ): Promise<T> {
    if (unsupportedApprovedAt.has(host)) {
      return graphql(host, build(false), variables);
    }

    try {
      return await graphql(host, build(true), variables);
    } catch (error) {
      if (!isMissingApprovedAt(error)) throw error;
      unsupportedApprovedAt.add(host);
      return graphql(host, build(false), variables);
    }
  }

  async function queryStatus<T>(
    host: string,
    build: (includeApprovedAt: boolean, includeExtendedStatus: boolean) => Query<T>,
    variables: GitLabVariables,
  ): Promise<T> {
    const run = (extended: boolean) =>
      queryWithApprovedAt(host, (approvedAt) => build(approvedAt, extended), variables);

    if (unsupportedExtendedStatus.has(host)) return run(false);

    try {
      return await run(true);
    } catch (error) {
      if (!isMissingExtendedStatus(error)) throw error;
      unsupportedExtendedStatus.add(host);
      return run(false);
    }
  }

  async function discussionRequirement(host: string, node: MergeRequestNode) {
    if (node.detailedMergeStatus === 'DISCUSSIONS_NOT_RESOLVED') return true;

    const data = await graphql(
      host,
      query<{ project?: { onlyAllowMergeIfAllDiscussionsAreResolved?: boolean } }>(
        `query($project: ID!) { project(fullPath: $project) { onlyAllowMergeIfAllDiscussionsAreResolved } }`,
      ),
      { project: node.targetProject.fullPath },
    ).catch(() => undefined);

    return data?.project?.onlyAllowMergeIfAllDiscussionsAreResolved ?? undefined;
  }

  async function unresolvedThreads(host: string, node: MergeRequestNode) {
    let count = countUnresolved(node.discussions);
    let page = node.discussions.pageInfo;
    let pages = 1;

    while (page.hasNextPage && page.endCursor && pages < MAX_DISCUSSION_PAGES) {
      const data = await graphql(host, DISCUSSIONS_QUERY, {
        project: node.targetProject.fullPath,
        iid: node.iid,
        after: page.endCursor,
      });
      const next = data.project?.mergeRequest?.discussions;

      if (!next) break;
      count += countUnresolved(next);
      page = next.pageInfo;
      pages++;
    }

    return { count, complete: !page.hasNextPage };
  }

  async function allReviewers(host: string, node: MergeRequestNode) {
    if (!node.reviewers?.pageInfo)
      return { nodes: [...(node.reviewers?.nodes ?? [])], complete: false };

    const nodes = [...node.reviewers.nodes];
    let page: { hasNextPage: boolean; endCursor?: string | null } = node.reviewers.pageInfo;
    let pages = 1;

    while (page.hasNextPage && page.endCursor && pages < MAX_DISCUSSION_PAGES) {
      const data = await queryWithApprovedAt(
        host,
        (includeApprovedAt) => reviewersQuery(includeApprovedAt),
        {
          project: node.targetProject.fullPath,
          iid: node.iid,
          after: page.endCursor,
        },
      );
      const next = data.project?.mergeRequest?.reviewers;

      if (!next?.pageInfo) return { nodes, complete: false };

      nodes.push(...next.nodes);
      page = next.pageInfo;
      pages++;
    }

    return { nodes, complete: !page.hasNextPage };
  }

  async function allApprovedBy(host: string, node: MergeRequestNode) {
    if (!node.approvedBy?.pageInfo)
      return { nodes: [...(node.approvedBy?.nodes ?? [])], complete: false };

    const nodes = [...node.approvedBy.nodes];
    let page: { hasNextPage: boolean; endCursor?: string | null } = node.approvedBy.pageInfo;
    let pages = 1;

    while (page.hasNextPage && page.endCursor && pages < MAX_DISCUSSION_PAGES) {
      const data = await graphql(host, APPROVED_BY_QUERY, {
        project: node.targetProject.fullPath,
        iid: node.iid,
        after: page.endCursor,
      });
      const next = data.project?.mergeRequest?.approvedBy;

      if (!next?.pageInfo) return { nodes, complete: false };

      nodes.push(...next.nodes);
      page = next.pageInfo;
      pages++;
    }

    return { nodes, complete: !page.hasNextPage };
  }

  async function normalize(host: string, node: MergeRequestNode): Promise<GitLabMergeRequest> {
    const [threads, reviewersPage, approvedByPage] = await Promise.all([
      unresolvedThreads(host, node),
      allReviewers(host, node),
      allApprovedBy(host, node),
    ]);
    const pipeline = node.headPipeline;
    const discussionResolutionRequired =
      threads.count > 0 ? await discussionRequirement(host, node) : undefined;
    // Only approvals from people count as human approvals; bot approvals (e.g. Duo) don't.
    const hasApprovals = approvedByPage.nodes.some(
      (approver) => approver.bot !== true && !isGitLabAutomation(approver),
    );
    const unapproved = reviewersPage.nodes.filter(
      (reviewer) =>
        reviewer.bot !== true &&
        !isGitLabAutomation(reviewer) &&
        reviewer.username &&
        reviewer.mergeRequestInteraction?.approved !== true,
    );
    const pendingHumans = unapproved.filter(
      (reviewer) => reviewer.mergeRequestInteraction?.reviewState !== 'REQUESTED_CHANGES',
    );
    const awaitingReviewers = pendingHumans.map((reviewer) => reviewer.username!);
    const pendingHumanReviewers = pendingHumans.map((reviewer) => ({
      ...(reviewer.id ? { id: reviewer.id } : {}),
      username: reviewer.username!,
    }));
    const approvers = normalizeGitLabApprovers(reviewersPage.nodes, approvedByPage.nodes);
    const approvedNames = new Set(
      [...approvedByPage.nodes, ...approvers].flatMap(({ username }) =>
        username ? [username.toLowerCase()] : [],
      ),
    );
    const missingRules = (node.approvalState?.rules ?? []).flatMap((rule) => {
      if (rule.approvalsRequired == null || rule.approvalsRequired <= 0 || rule.approved !== false)
        return [];

      const eligible = (rule.eligibleApprovers ?? []).filter(
        ({ username, bot }) => !bot && !approvedNames.has(username.toLowerCase()),
      );
      const eligibleNames = new Set(eligible.map(({ username }) => username.toLowerCase()));
      const humans = eligible.filter(({ type }) => type === 'HUMAN');
      const humanNames = new Set(humans.map(({ username }) => username.toLowerCase()));
      const eligibleReviewers = unapproved
        .map((reviewer) => reviewer.username!)
        .filter((username) => eligibleNames.has(username.toLowerCase()))
        .sort(
          (a, b) =>
            Number(humanNames.has(b.toLowerCase())) - Number(humanNames.has(a.toLowerCase())),
        );
      const candidates = humans.length ? humans : eligible;

      return [
        {
          name: rule.name ?? 'Unnamed approval rule',
          type: rule.type ?? undefined,
          required: rule.approvalsRequired,
          eligibleReviewers,
          eligible: candidates.slice(0, 2).map(({ username }) => username),
          eligibleCount: candidates.length,
        },
      ];
    });
    const request: GitLabMergeRequest = {
      forge: 'gitlab',
      iid: node.iid,
      title: node.title,
      url: node.webUrl,
      state: node.state.toLowerCase(),
      draft: node.draft,
      conflicts: node.conflicts || node.mergeStatusEnum === CONFLICT_RECHECK,
      conflictsKnown:
        node.mergeStatusEnum !== CONFLICT_RECHECK &&
        !RECHECKING.has(node.detailedMergeStatus ?? ''),
      approved: node.approved === true && hasApprovals && unapproved.length === 0,
      hasApprovals,
      approvalRequirementsSatisfied: node.approved,
      discussionResolutionRequired,
      approvalsRequired: node.approvalsRequired ?? undefined,
      approvalsLeft: node.approvalsLeft ?? undefined,
      missingRules,
      autoMergeEnabled: node.autoMergeEnabled,
      mergeTrainIndex: node.mergeTrainCar?.index,
      awaitingReviewers,
      pendingHumanReviewers,
      reviewersComplete: reviewersPage.complete,
      ...normalizeGitLabChangeRequesters(reviewersPage.nodes, reviewersPage.complete),
      approvalsComplete: reviewersPage.complete && approvedByPage.complete,
      reviewerIDs: reviewersPage.nodes.flatMap((reviewer) => reviewer.id ?? []),
      approvers,
      mergeStatus: node.detailedMergeStatus ?? undefined,
      targetProject: node.targetProject.fullPath,
      targetBranch: node.targetBranch,
      ...(node.sourceProject ? { sourceProject: node.sourceProject.fullPath } : {}),
      sourceBranch: node.sourceBranch,
      headSha: node.diffHeadSha ?? undefined,
      ...(node.author?.id ? { authorID: node.author.id } : {}),
      ...(node.author?.username ? { authorUsername: node.author.username } : {}),
      updatedAt: node.updatedAt ?? undefined,
      pipeline: pipeline
        ? {
            status: pipeline.status,
            label:
              pipeline.detailedStatus?.label ?? pipeline.status.toLowerCase().replace(/_/g, ' '),
            url: pipeline.path ? `https://${host}${pipeline.path}` : undefined,
            ...gitlabFailedJobs(host, pipeline),
          }
        : undefined,
      unresolvedThreads: threads.count,
      threadsComplete: threads.complete,
      duoReviewState:
        reviewersPage.nodes.find((reviewer) => reviewer.type === 'DUO_CODE_REVIEW_BOT')
          ?.mergeRequestInteraction?.reviewState ?? undefined,
    };

    if (autoMergeCandidate(request) === true && request.headSha) {
      const data = await graphql(
        host,
        query<{
          project?: {
            mergeRequest?: {
              diffHeadSha?: string;
              autoMergeEnabled?: boolean;
              detailedMergeStatus?: string;
              userPermissions?: { canMerge?: boolean };
              availableAutoMergeStrategies?: string[] | null;
            };
          };
        }>(`query($project: ID!, $iid: String!) {
          project(fullPath: $project) { mergeRequest(iid: $iid) {
            diffHeadSha autoMergeEnabled detailedMergeStatus userPermissions { canMerge }
            availableAutoMergeStrategies
          } }
        }`),
        { project: request.targetProject, iid: request.iid },
      ).catch(() => undefined);
      const live = data?.project?.mergeRequest;

      if (
        live?.diffHeadSha === request.headSha &&
        live.autoMergeEnabled === false &&
        live.detailedMergeStatus === request.mergeStatus
      ) {
        if (typeof live.userPermissions?.canMerge === 'boolean') {
          request.canMerge = live.userPermissions.canMerge;
        }

        if (live.userPermissions?.canMerge === false) request.autoMergeAvailable = false;
        else if (
          live.userPermissions?.canMerge === true &&
          Array.isArray(live.availableAutoMergeStrategies)
        )
          request.autoMergeAvailable = live.availableAutoMergeStrategies.length > 0;
      }
    }

    return request;
  }

  async function discussion(
    ref: ReviewRef,
    { id, anchor }: Pick<UnresolvedDiscussion, 'id' | 'anchor'>,
  ): Promise<UnresolvedDiscussion | 'resolved' | undefined> {
    if (!anchor) return undefined;

    let resolved = false;
    let owned = false;
    const replies = await discussionPages(10, async (after) => {
      const data = await graphql(ref.host, DISCUSSION_BY_NOTE, {
        note: anchor,
        ...(after ? { after } : {}),
      });
      const thread = data.note?.discussion;
      const owner = thread?.noteable?.webUrl && parseGitLabUrl(thread.noteable.webUrl);

      owned = Boolean(
        thread?.id === id &&
        owner &&
        owner.host === ref.host &&
        owner.project === ref.project &&
        owner.iid === ref.iid,
      );
      if (!owned || !thread) return undefined;

      resolved = thread.resolved;
      return resolved || !thread.resolvable ? undefined : thread.notes;
    });

    if (!owned) return undefined;
    if (resolved) return 'resolved' as const;

    const notes: DiscussionNoteItem[] = [];
    let incomplete = !replies.complete;

    for (const note of replies.nodes) {
      if (note.system) continue;
      if (!note.id || !note.author?.username || typeof note.body !== 'string') {
        incomplete = true;
        continue;
      }

      notes.push({
        id: note.id.slice(note.id.lastIndexOf('/') + 1),
        url: note.url ?? undefined,
        authorID: note.author.id,
        username: note.author.username,
        bot: note.author.bot === true,
        body: note.body,
        createdAt: note.createdAt ?? undefined,
        path: note.position?.newPath ?? note.position?.oldPath ?? undefined,
        line: note.position?.newLine ?? note.position?.oldLine ?? undefined,
      });
    }

    return {
      id,
      anchor,
      notes,
      url: notes.find((note) => note.url)?.url,
      incomplete: incomplete || notes.length === 0,
    };
  }

  async function unresolvedDiscussions(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined> {
    const list = await discussionPages(MAX_DISCUSSION_PAGES, async (after) => {
      const data = await graphql(ref.host, UNRESOLVED_DISCUSSIONS_QUERY, {
        project: ref.project,
        iid: ref.iid,
        ...(after ? { after } : {}),
      });

      return data.project?.mergeRequest?.discussions;
    });
    const discussions: UnresolvedDiscussion[] = [];
    const candidates = list.nodes.filter(
      ({ id, resolvable, resolved }) => id && resolvable && !resolved,
    );

    for (const node of candidates.slice(0, MAX_REVIEW_THREADS)) {
      const noteID = node.notes?.nodes[0]?.id?.match(/^gid:\/\/gitlab\/\w+\/(\d+)$/)?.[1];
      const anchor = noteID ? `gid://gitlab/Note/${noteID}` : undefined;
      const thread = await discussion(ref, { id: node.id, anchor }).catch(() => undefined);

      if (thread !== 'resolved')
        discussions.push(thread ?? { id: node.id, notes: [], incomplete: true });
    }

    return { complete: list.complete && candidates.length <= MAX_REVIEW_THREADS, discussions };
  }

  async function fetchByProjects(
    projects: readonly ProjectRef[],
    iid: string,
  ): Promise<GitLabMergeRequest | undefined> {
    if (projects.length === 0) return undefined;

    const host = projects[0].host;
    const variables: GitLabVariables = { iid };

    projects.forEach((project, index) => (variables[`p${index}`] = project.path));
    const data = await queryStatus(
      host,
      (approvedAt, extended) => mergeRequestQuery(projects.length, approvedAt, extended),
      variables,
    );

    for (let index = 0; index < projects.length; index++) {
      const node = data[`p${index}`]?.mergeRequest;

      if (node) return normalize(host, node);
    }

    return undefined;
  }

  async function fetchByBranch(
    source: ProjectRef,
    targets: readonly ProjectRef[],
    sourceBranch: string,
  ): Promise<GitLabMergeRequest[]> {
    if (targets.length === 0) return [];

    const variables: GitLabVariables = { branch: sourceBranch };

    targets.forEach((target, index) => (variables[`p${index}`] = target.path));
    const data = await queryStatus(
      source.host,
      (approvedAt, extended) => mergeRequestsQuery(targets.length, approvedAt, extended),
      variables,
    );

    const sourcePath = source.path.toLowerCase();
    const seen = new Set<string>();
    const nodes: MergeRequestNode[] = [];

    targets.forEach((_, index) => {
      for (const node of data[`p${index}`]?.mergeRequests?.nodes ?? []) {
        // Another project's branch with the same name must not match this repo's MR.
        if (node.sourceProject?.fullPath.toLowerCase() !== sourcePath) continue;
        const key = `${node.targetProject.fullPath}!${node.iid}`;

        if (seen.has(key)) continue;
        seen.add(key);
        nodes.push(node);
      }
    });

    const requests = await Promise.all(nodes.map((node) => normalize(source.host, node)));

    return requests.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  async function viewer(host: string): Promise<ViewerIdentity | undefined> {
    const data = await graphql(host, GITLAB_VIEWER_QUERY, {});
    const user = data.currentUser;

    if (!user?.id && !user?.username) return undefined;

    return {
      ...(user.id ? { id: user.id } : {}),
      ...(user.username ? { username: user.username } : {}),
    };
  }

  return {
    forge: 'gitlab',
    fetchRequest: (ref) => fetchByProjects([{ host: ref.host, path: ref.project }], ref.iid),
    fetchByProjects,
    fetchByBranch,
    unresolvedDiscussions,
    discussion,
    viewer,
  };
}

// ============================================================================
// GitHub read-only source
// ============================================================================

interface GitHubConnection<T> {
  nodes: T[];
  pageInfo?: { hasNextPage: boolean; endCursor?: string };
}

export interface GitHubCheck {
  __typename: string;
  id?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
  startedAt?: string | null;
  checkSuite?: {
    createdAt?: string;
    app?: { id: string } | null;
    workflowRun?: { workflow: { id: string } | null } | null;
  } | null;
}

interface ReviewSummaryNode {
  id?: string | null;
  state?: string | null;
  author?: { __typename?: string; id?: string; login?: string } | null;
}

interface PullNode {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft: boolean;
  mergeable: string;
  reviewDecision?: string | null;
  autoMergeRequest?: { enabledAt?: string | null } | null;
  headRefOid: string;
  headRefName: string;
  headRepository?: { nameWithOwner: string } | null;
  baseRepository: { nameWithOwner: string };
  baseRefName: string;
  updatedAt: string;
  author?: { id?: string; login?: string | null } | null;
  reviewThreads: GitHubConnection<{ isResolved: boolean }>;
  reviewRequests: GitHubConnection<{
    requestedReviewer?: { __typename?: string; login?: string; name?: string; id?: string } | null;
  }>;
  latestReviews?: {
    nodes?: (ReviewSummaryNode | null)[] | null;
  } | null;
  latestOpinionatedReviews?: GitHubConnection<ReviewSummaryNode | null> | null;
  copilotReviews?: {
    nodes?:
      | ({
          id: string;
          state: string;
          comments: { totalCount: number };
          author?: { __typename?: string; id?: string; login?: string } | null;
        } | null)[]
      | null;
  } | null;
  commits: {
    nodes: {
      commit: { statusCheckRollup?: { contexts: GitHubConnection<GitHubCheck> } | null };
    }[];
  };
}

type RepositoryData<T> = { repository?: T | null };

const COPILOT_AUTHOR = 'copilot-pull-request-reviewer[bot]';
// Bound per-connection pagination to prevent runaway GraphQL loops on large PRs.
const GITHUB_MAX_PAGES = 50;

const githubPullFields = (
  includeAutoMerge: boolean,
) => `number title url state isDraft mergeable reviewDecision headRefOid headRefName
  ${includeAutoMerge ? 'autoMergeRequest { enabledAt }' : ''}
  headRepository { nameWithOwner } baseRepository { nameWithOwner } baseRefName updatedAt
  author { login ... on User { id } ... on Bot { id } }
  reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage endCursor } }
  reviewRequests(first:100) { nodes { requestedReviewer { __typename ... on User { id login } ... on Bot { id login } ... on Team { name } } } pageInfo { hasNextPage endCursor } }
  latestReviews(first:100) { nodes { id state author { __typename login ... on User { id } ... on Bot { id } ... on Mannequin { id } } } }
  latestOpinionatedReviews(first:100) { nodes { id state author { __typename login ... on User { id } ... on Bot { id } ... on Mannequin { id } } } pageInfo { hasNextPage endCursor } }
  copilotReviews: reviews(last:1, author:"${COPILOT_AUTHOR}", states:[COMMENTED,CHANGES_REQUESTED,APPROVED,DISMISSED]) { nodes { id state comments { totalCount } author { __typename login ... on Bot { id } ... on User { id } } } }
  commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:100) {
    nodes { __typename ... on CheckRun { id name status conclusion detailsUrl startedAt checkSuite { createdAt app { id } workflowRun { workflow { id } } } } ... on StatusContext { id context state targetUrl } }
    pageInfo { hasNextPage endCursor }
  } } } } }`;

const isMissingAutoMerge = (error: unknown) =>
  /autoMergeRequest.*(?:doesn't exist|not defined|unknown)|(?:undefinedField|unknown field).*autoMergeRequest/i.test(
    error instanceof Error ? error.message : String(error),
  );

const GITHUB_VIEWER_QUERY = query<{
  viewer?: { id?: string | null; login?: string | null } | null;
}>('query { viewer { id login } }');

export function classifyGitHubError(message: string, code: number): ForgeError {
  const text = message.trim() || `gh exited with code ${code}`;

  if (/ENOENT|command not found/i.test(text))
    return new ForgeError('missing-gh', 'gh is not installed');

  if (/401|unauthori[sz]ed|authenticate|not logged|token.*expired/i.test(text))
    return new ForgeError('auth', 'GitHub authentication failed. Run `gh auth status`.');

  if (/429|rate limit|too many requests/i.test(text))
    return new ForgeError('rate-limit', 'GitHub rate limit reached');

  return new ForgeError('request', text.split('\n')[0]);
}

const FAILED_CHECKS = ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const CHECK_CONCLUSIONS = [
  'SUCCESS',
  'NEUTRAL',
  'SKIPPED',
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
];
const CHECK_STATES = ['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED'];

const checkKey = (node: GitHubCheck) =>
  node.__typename === 'CheckRun' &&
  node.name &&
  node.checkSuite?.app?.id &&
  node.checkSuite.workflowRun?.workflow?.id &&
  JSON.stringify([node.checkSuite.app.id, node.checkSuite.workflowRun?.workflow?.id, node.name]);
const checkTime = (node: GitHubCheck) => Date.parse(node.checkSuite?.createdAt ?? '');
const newerCheck = (node: GitHubCheck, previous: GitHubCheck) =>
  checkTime(node) > checkTime(previous);

// Summarizes GitHub CheckRuns and StatusContexts into a single Pipeline status.
// Deduplicates rerun check suites by (app, workflow, name) keeping the newest suite,
// then prioritizes: FAILED > PENDING (or incomplete/unknown) > CANCELLED/STALE > SUCCESS.
export function checks(
  nodes: GitHubCheck[],
  complete: boolean,
  url: string,
  id?: string,
): Pipeline {
  const latest = new Map<string, GitHubCheck>();

  for (const node of nodes) {
    const time = checkTime(node);
    const key = checkKey(node);

    if (!key || !Number.isFinite(time)) continue;
    const previous = latest.get(key);

    if (!previous || newerCheck(node, previous)) latest.set(key, node);
  }

  nodes = nodes.filter((node) => {
    const key = checkKey(node);
    const replacement = key && latest.get(key);

    return !replacement || !newerCheck(replacement, node);
  });
  const count = (value: number) => `${value} check${value === 1 ? '' : 's'}`;
  const cancelled = nodes.filter((node) => node.conclusion === 'CANCELLED').length;
  const stale = nodes.filter((node) => node.conclusion === 'STALE').length;
  const stopped = [
    ...(cancelled ? [`${count(cancelled)} cancelled`] : []),
    ...(stale ? [`${count(stale)} stale`] : []),
  ];
  const failing = nodes.filter((node) =>
    FAILED_CHECKS.includes(node.conclusion ?? node.state ?? ''),
  );
  const failed = failing.length;
  const run = id
    ? {
        id,
        failedJobs: failing.flatMap((node) => {
          const name = node.name ?? node.context;
          const link = node.detailsUrl ?? node.targetUrl;

          return name
            ? [{ ...(node.id ? { id: node.id } : {}), name, ...(link ? { url: link } : {}) }]
            : [];
        }),
        failedJobsComplete: complete,
      }
    : {};
  const pending = nodes.filter((node) =>
    node.status ? node.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(node.state ?? ''),
  ).length;
  const unknown = nodes.some((node) =>
    node.status === 'COMPLETED'
      ? !CHECK_CONCLUSIONS.includes(node.conclusion ?? '')
      : !node.status && !CHECK_STATES.includes(node.state ?? ''),
  );

  if (failed)
    return {
      status: 'FAILED',
      label:
        [
          `${count(failed)} failed`,
          ...stopped,
          ...(pending ? [`${count(pending)} pending`] : []),
        ].join(', ') + (complete ? '' : ' (partial)'),
      url,
      ...run,
      running: pending > 0,
    };

  if (pending || !complete || unknown)
    return {
      status: 'PENDING',
      label:
        [...stopped, pending ? `${count(pending)} pending` : 'unknown'].join(', ') +
        (complete ? '' : ' (partial)'),
      url,
      ...run,
    };

  if (cancelled || stale) return { status: 'CANCELLED', label: stopped.join(', '), url, ...run };

  const label = [
    ['SUCCESS', 'passed'],
    ['SKIPPED', 'skipped'],
    ['NEUTRAL', 'neutral'],
  ]
    .flatMap(([result, text]) => {
      const total = nodes.filter((node) => (node.conclusion ?? node.state) === result).length;

      return total ? [`${count(total)} ${text}`] : [];
    })
    .join(', ');

  return { status: 'SUCCESS', label: label || '0 checks', url, ...run };
}

const isCopilotReviewer = (login: string | undefined) =>
  /^copilot-pull-request-reviewer(\[bot\])?$/i.test(login ?? '');

const isCopilotBot = (reviewer?: { __typename?: string; login?: string } | null) =>
  reviewer?.__typename === 'Bot' && isCopilotReviewer(reviewer.login);

export function botUsername(login: string, typename?: string): string {
  return typename === 'Bot' && !login.endsWith('[bot]') ? `${login}[bot]` : login;
}

function copilotReview(node: PullNode): CopilotReview | undefined {
  const requested = node.reviewRequests.nodes.some((request) =>
    isCopilotBot(request.requestedReviewer),
  );
  const latest = node.copilotReviews?.nodes?.find((review) => review);

  if (!requested && !latest) return undefined;

  return {
    requested,
    reviewID: latest?.id,
    comments: latest?.comments.totalCount ?? 0,
    ...(latest?.state === 'DISMISSED' ? { dismissed: true } : {}),
  };
}

function pendingReviewer(reviewers: PullNode['reviewRequests']) {
  const pendingIDs = new Set<string>();
  const pendingWithoutID = new Set<string>();
  const pendingTypedLogins = new Set<string>();
  const typedLoginKey = (typename: string | undefined, login: string) =>
    `${typename ?? 'Unknown'}:${botUsername(login, typename).toLowerCase()}`;

  for (const request of reviewers.nodes) {
    const reviewer = request.requestedReviewer;

    if (reviewer?.id) pendingIDs.add(reviewer.id);
    if (reviewer?.login) {
      const key = typedLoginKey(reviewer.__typename, reviewer.login);

      pendingTypedLogins.add(key);
      if (!reviewer.id) pendingWithoutID.add(key);
    }
  }

  return (id: string | undefined, typename: string | undefined, login: string) => {
    const key = typedLoginKey(typename, login);

    if (id) return pendingIDs.has(id) || pendingWithoutID.has(key);

    return pendingTypedLogins.has(key);
  };
}

function normalizeGitHubApprovers(
  node: PullNode,
  reviewers: PullNode['reviewRequests'],
  opinionated: readonly (ReviewSummaryNode | null)[],
): ReviewerApproval[] {
  const isPending = pendingReviewer(reviewers);
  const found = new Map<string, ReviewerApproval>();
  const add = (entry: ReviewerApproval) => {
    const key = `${entry.bot ? 'bot' : 'user'}:${entry.username.toLowerCase()}`;
    const existing = found.get(key);

    if (!existing) {
      found.set(key, entry);
      return;
    }

    found.set(key, {
      ...existing,
      ...entry,
      ...(existing.id || entry.id ? { id: entry.id ?? existing.id } : {}),
      ...(existing.bot || entry.bot ? { bot: true } : {}),
      ...(existing.automated || entry.automated ? { automated: true } : {}),
      ...(existing.reviewID || entry.reviewID
        ? { reviewID: entry.reviewID ?? existing.reviewID }
        : {}),
    });
  };

  for (const review of opinionated) {
    if (review?.state !== 'APPROVED' || !review.author?.login) continue;
    const { id, login, __typename } = review.author;

    if (isPending(id, __typename, login)) continue;
    const bot = __typename === 'Bot';
    const automated = bot && isCopilotReviewer(login);
    const username = automated ? COPILOT_AUTHOR : botUsername(login, __typename);

    add({
      ...(id ? { id } : {}),
      username,
      ...(bot ? { bot: true } : {}),
      ...(automated ? { automated: true } : {}),
      ...(review.id ? { reviewID: review.id } : {}),
    });
  }

  const latestCopilot = node.copilotReviews?.nodes?.find((review) => review);
  const copilotPending = reviewers.nodes.some((request) => isCopilotBot(request.requestedReviewer));

  if (
    latestCopilot?.state === 'APPROVED' &&
    isCopilotBot(latestCopilot.author) &&
    !copilotPending
  ) {
    add({
      ...(latestCopilot.author?.id ? { id: latestCopilot.author.id } : {}),
      username: COPILOT_AUTHOR,
      bot: true,
      automated: true,
      ...(latestCopilot.id ? { reviewID: latestCopilot.id } : {}),
    });
  }

  return [...found.values()];
}

function changeRequests(
  reviewers: PullNode['reviewRequests'],
  opinionated: { nodes: (ReviewSummaryNode | null)[]; complete: boolean },
): Pick<
  GitHubPullRequest,
  'changesRequested' | 'changeReviewIDs' | 'changeRequesters' | 'changeRequestersComplete'
> {
  if (!reviewers.pageInfo || reviewers.pageInfo.hasNextPage) {
    return { changeRequestersComplete: false };
  }

  const pending = pendingReviewer(reviewers);
  const ids: string[] = [];
  const found = new Map<string, ChangeRequester>();
  let complete = opinionated.complete;

  for (const review of opinionated.nodes) {
    if (review?.state !== 'CHANGES_REQUESTED') continue;
    const author = review.author;

    if (!author?.login || !review.id) {
      complete = false;
      continue;
    }

    if (pending(author.id, author.__typename, author.login)) continue;
    ids.push(review.id);
    const bot = author.__typename === 'Bot';
    const automated = bot && isCopilotReviewer(author.login);
    const username = automated ? COPILOT_AUTHOR : botUsername(author.login, author.__typename);
    const key = author.id ? `id:${author.id}` : `${bot ? 'bot' : 'user'}:${username.toLowerCase()}`;

    found.set(key, {
      ...(author.id ? { id: author.id } : {}),
      username,
      ...(bot ? { bot: true } : {}),
      ...(automated ? { automated: true } : {}),
      reviewID: review.id,
    });
  }

  if (ids.length) {
    return {
      changesRequested: true,
      changeReviewIDs: ids,
      changeRequesters: [...found.values()],
      changeRequestersComplete: complete,
    };
  }

  return complete
    ? { changesRequested: false, changeRequesters: [], changeRequestersComplete: true }
    : { changeRequestersComplete: false };
}

export interface GitHubSourceOptions {
  unsupportedAutoMerge?: Set<string>;
}

export function createGitHubSource(
  transport: GraphQLTransport<GitHubVariables>,
  options: GitHubSourceOptions = {},
): MergeReadinessSource<GitHubPullRequest> {
  const graphql = typed(transport);
  const unsupportedAutoMerge = options.unsupportedAutoMerge ?? new Set<string>();

  async function queryPull<T>(
    host: string,
    build: (includeAutoMerge: boolean) => Query<T>,
    variables: GitHubVariables,
  ): Promise<T> {
    if (unsupportedAutoMerge.has(host)) {
      return graphql(host, build(false), variables);
    }

    try {
      return await graphql(host, build(true), variables);
    } catch (error) {
      if (!isMissingAutoMerge(error)) throw error;
      unsupportedAutoMerge.add(host);
      return graphql(host, build(false), variables);
    }
  }

  async function discussionRequirement(host: string, node: PullNode) {
    const [owner, repo] = node.baseRepository.nameWithOwner.split('/');

    type Rule = {
      type: string;
      repositoryRuleset?: { enforcement: string } | null;
      parameters?: { requiredReviewThreadResolution?: boolean } | null;
    };
    let after: string | undefined;
    let unknown = false;

    for (let page = 0; page < GITHUB_MAX_PAGES; page++) {
      const response = await graphql(
        host,
        query<
          RepositoryData<{
            ref?: {
              branchProtectionRule?: { requiresConversationResolution: boolean } | null;
              rules?: GitHubConnection<Rule>;
            } | null;
          }>
        >(`query($owner:String!,$repo:String!,$branch:String!,$after:String) {
        repository(owner:$owner,name:$repo) {
          ref(qualifiedName:$branch) {
            branchProtectionRule { requiresConversationResolution }
            rules(first:50,after:$after) {
              nodes { type repositoryRuleset { enforcement } parameters { ... on PullRequestParameters { requiredReviewThreadResolution } } }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }`),
        { owner, repo, branch: `refs/heads/${node.baseRefName}`, ...(after ? { after } : {}) },
      ).catch(() => undefined);
      const ref = response?.repository?.ref;

      if (ref?.branchProtectionRule?.requiresConversationResolution) return true;

      const rules = ref?.rules;

      if (!rules?.pageInfo) return undefined;

      for (const rule of rules.nodes) {
        if (rule.type !== 'PULL_REQUEST') continue;
        const required = rule.parameters?.requiredReviewThreadResolution;
        const enforcement = rule.repositoryRuleset?.enforcement;

        if (enforcement === 'ACTIVE' && required === true) return true;

        if (!enforcement || required === undefined) unknown = true;
      }

      if (!rules.pageInfo.hasNextPage) return unknown ? undefined : false;

      const cursor = rules.pageInfo.endCursor;

      if (!cursor || cursor === after) return undefined;

      after = cursor;
    }

    return undefined;
  }

  async function threads(host: string, node: PullNode) {
    const [owner, repo] = node.baseRepository.nameWithOwner.split('/');
    const items = [...node.reviewThreads.nodes];
    let page = node.reviewThreads.pageInfo;

    for (let count = 1; page?.hasNextPage && page.endCursor && count < GITHUB_MAX_PAGES; count++) {
      const data = await graphql(
        host,
        query<
          RepositoryData<{
            pullRequest?: { reviewThreads?: PullNode['reviewThreads'] | null } | null;
          }>
        >(
          `query($owner:String!,$repo:String!,$number:Int!,$after:String!) {
        repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
          reviewThreads(first:100,after:$after) { nodes { isResolved } pageInfo { hasNextPage endCursor } }
        } } }`,
        ),
        { owner, repo, number: node.number, after: page.endCursor },
      );
      const next = data.repository?.pullRequest?.reviewThreads;

      if (!next) break;
      items.push(...next.nodes);
      page = next.pageInfo;
    }

    return {
      unresolved: items.filter((thread) => !thread.isResolved).length,
      complete: !page?.hasNextPage,
    };
  }

  async function contexts(host: string, node: PullNode) {
    const [owner, repo] = node.baseRepository.nameWithOwner.split('/');
    const rollup = node.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
    const items = [...(rollup?.nodes ?? [])];
    let cursor = rollup?.pageInfo;

    for (
      let count = 1;
      cursor?.hasNextPage && cursor.endCursor && count < GITHUB_MAX_PAGES;
      count++
    ) {
      const data = await graphql(
        host,
        query<
          RepositoryData<{
            object?: {
              statusCheckRollup?: { contexts?: GitHubConnection<GitHubCheck> | null } | null;
            } | null;
          }>
        >(`query($owner:String!,$repo:String!,$oid:GitObjectID!,$after:String!) {
        repository(owner:$owner,name:$repo) { object(oid:$oid) { ... on Commit { statusCheckRollup {
          contexts(first:100,after:$after) { nodes { __typename ... on CheckRun { id name status conclusion detailsUrl startedAt checkSuite { createdAt app { id } workflowRun { workflow { id } } } } ... on StatusContext { id context state targetUrl } } pageInfo { hasNextPage endCursor } }
        } } } } }`),
        { owner, repo, oid: node.headRefOid, after: cursor.endCursor },
      );
      const next = data.repository?.object?.statusCheckRollup?.contexts;

      if (!next) break;
      items.push(...next.nodes);
      cursor = next.pageInfo;
    }

    return { nodes: items, complete: !cursor?.hasNextPage };
  }

  async function reviewers(host: string, node: PullNode): Promise<PullNode['reviewRequests']> {
    const nodes = [...node.reviewRequests.nodes];
    let reviewerPage = node.reviewRequests.pageInfo;

    for (let count = 1; reviewerPage?.hasNextPage && count < GITHUB_MAX_PAGES; count++) {
      if (!reviewerPage.endCursor) {
        return { nodes, pageInfo: { hasNextPage: true } };
      }

      const [owner, repo] = node.baseRepository.nameWithOwner.split('/');
      const data = await graphql(
        host,
        query<
          RepositoryData<{ pullRequest?: { reviewRequests: PullNode['reviewRequests'] } | null }>
        >(
          `query($owner:String!,$repo:String!,$number:Int!,$after:String!) {
            repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
              reviewRequests(first:100,after:$after) {
                nodes { requestedReviewer { __typename ... on User { id login } ... on Bot { id login } ... on Team { name } } }
                pageInfo { hasNextPage endCursor }
              }
            } }
          }`,
        ),
        { owner, repo, number: node.number, after: reviewerPage.endCursor },
      );
      const next = data.repository?.pullRequest?.reviewRequests;

      if (!next) return { nodes, pageInfo: { hasNextPage: true } };

      nodes.push(...next.nodes);
      reviewerPage = next.pageInfo;
    }

    return { nodes, pageInfo: reviewerPage };
  }

  async function opinionatedReviews(host: string, node: PullNode) {
    if (!node.latestOpinionatedReviews?.pageInfo)
      return { nodes: [...(node.latestOpinionatedReviews?.nodes ?? [])], complete: false };

    const nodes = [...node.latestOpinionatedReviews.nodes];
    let page: { hasNextPage: boolean; endCursor?: string } = node.latestOpinionatedReviews.pageInfo;

    for (let count = 1; page.hasNextPage && page.endCursor && count < GITHUB_MAX_PAGES; count++) {
      const [owner, repo] = node.baseRepository.nameWithOwner.split('/');
      const data = await graphql(
        host,
        query<
          RepositoryData<{
            pullRequest?: {
              latestOpinionatedReviews?: GitHubConnection<ReviewSummaryNode | null> | null;
            } | null;
          }>
        >(
          `query($owner:String!,$repo:String!,$number:Int!,$after:String!) {
            repository(owner:$owner,name:$repo) { pullRequest(number:$number) {
              latestOpinionatedReviews(first:100,after:$after) {
                nodes { id state author { __typename login ... on User { id } ... on Bot { id } ... on Mannequin { id } } }
                pageInfo { hasNextPage endCursor }
              }
            } }
          }`,
        ),
        { owner, repo, number: node.number, after: page.endCursor },
      );
      const next = data.repository?.pullRequest?.latestOpinionatedReviews;

      if (!next?.pageInfo) return { nodes, complete: false };

      nodes.push(...next.nodes);
      page = next.pageInfo;
    }

    return { nodes, complete: !page.hasNextPage };
  }

  async function normalize(host: string, node: PullNode): Promise<GitHubPullRequest> {
    const reviewerList = await reviewers(host, node);
    const [threadData, contextData, opinionated] = await Promise.all([
      threads(host, node),
      contexts(host, node),
      opinionatedReviews(host, node),
    ]);
    const changes = changeRequests(reviewerList, opinionated);
    const awaitingReviewers = reviewerList.nodes.flatMap((request) => {
      const reviewer = request.requestedReviewer;

      if (reviewer?.__typename === 'Bot') return [];

      const name = reviewer?.login || reviewer?.name;

      return name ? [name] : [];
    });
    const pendingHumanReviewers = reviewerList.nodes.flatMap((request) => {
      const reviewer = request.requestedReviewer;

      if (reviewer?.__typename !== 'User' || !reviewer.login) return [];

      return [{ ...(reviewer.id ? { id: reviewer.id } : {}), username: reviewer.login }];
    });

    return {
      forge: 'github',
      iid: String(node.number),
      title: node.title,
      url: node.url,
      state: node.state === 'OPEN' ? 'opened' : node.state.toLowerCase(),
      draft: node.isDraft,
      conflicts: node.mergeable === 'CONFLICTING',
      conflictsKnown: node.mergeable !== 'UNKNOWN',
      approved:
        node.reviewDecision === 'APPROVED' &&
        awaitingReviewers.length === 0 &&
        changes.changesRequested !== true,
      reviewDecision: node.reviewDecision ?? undefined,
      ...(node.autoMergeRequest === undefined
        ? {}
        : { autoMergeEnabled: node.autoMergeRequest !== null }),
      ...changes,
      copilotReview: copilotReview({ ...node, reviewRequests: reviewerList }),
      awaitingReviewers,
      pendingHumanReviewers,
      reviewersComplete: !!reviewerList.pageInfo && !reviewerList.pageInfo.hasNextPage,
      approvalsComplete:
        !!reviewerList.pageInfo && !reviewerList.pageInfo.hasNextPage && opinionated.complete,
      reviewerIDs: [
        ...new Set([
          ...reviewerList.nodes.flatMap((request) =>
            request.requestedReviewer?.__typename === 'User'
              ? (request.requestedReviewer.id ?? [])
              : [],
          ),
          ...[...(node.latestReviews?.nodes ?? []), ...opinionated.nodes].flatMap((review) =>
            !review?.author?.__typename || review.author.__typename === 'User'
              ? (review?.author?.id ?? [])
              : [],
          ),
        ]),
      ],
      approvers: normalizeGitHubApprovers(node, reviewerList, opinionated.nodes),
      targetProject: node.baseRepository.nameWithOwner,
      targetBranch: node.baseRefName,
      ...(node.headRepository ? { sourceProject: node.headRepository.nameWithOwner } : {}),
      sourceBranch: node.headRefName,
      headSha: node.headRefOid,
      ...(node.author?.id ? { authorID: node.author.id } : {}),
      ...(node.author?.login ? { authorUsername: node.author.login } : {}),
      updatedAt: node.updatedAt,
      pipeline:
        contextData.nodes.length || !contextData.complete
          ? checks(contextData.nodes, contextData.complete, `${node.url}/checks`, node.headRefOid)
          : undefined,
      unresolvedThreads: threadData.unresolved,
      discussionResolutionRequired:
        threadData.unresolved > 0 ? await discussionRequirement(host, node) : undefined,
      threadsComplete: threadData.complete,
    };
  }

  async function discussion(
    ref: ReviewRef,
    { id }: Pick<UnresolvedDiscussion, 'id'>,
  ): Promise<UnresolvedDiscussion | 'resolved' | undefined> {
    type Comment = {
      id: string;
      url?: string;
      body: string;
      createdAt?: string;
      isMinimized: boolean;
      author?: { __typename?: string; id?: string; login?: string } | null;
    };
    type Thread = {
      id: string;
      isResolved: boolean;
      path?: string | null;
      line?: number | null;
      pullRequest?: { url: string };
      comments?: GitHubConnection<Comment>;
    };
    let thread: Thread | undefined;
    const replies = await discussionPages(10, async (after) => {
      const data = await graphql(
        ref.host,
        query<{ node?: Thread | null }>(`
        query($id:ID!,$after:String) {
          node(id:$id) { ... on PullRequestReviewThread {
            id isResolved path line pullRequest { url }
            comments(first:20,after:$after) {
              pageInfo { hasNextPage endCursor }
              nodes { id url body createdAt isMinimized author { __typename login ... on User { id } ... on Bot { id } ... on Mannequin { id } } }
            }
          } }
        }`),
        { id, ...(after ? { after } : {}) },
      );
      const candidate = data.node;
      const owner = candidate?.pullRequest && parseGitHubUrl(candidate.pullRequest.url);

      if (
        !candidate ||
        candidate.id !== id ||
        !owner ||
        owner.host !== ref.host ||
        owner.project.toLowerCase() !== ref.project.toLowerCase() ||
        owner.iid !== ref.iid
      ) {
        thread = undefined;
        return undefined;
      }

      thread = candidate;
      return thread.isResolved ? undefined : thread.comments;
    });

    if (!thread) return undefined;
    if (thread.isResolved) return 'resolved' as const;

    const notes: DiscussionNoteItem[] = [];
    let incomplete = !replies.complete;

    for (const comment of replies.nodes) {
      const author = comment.author;

      if (
        !comment.id ||
        comment.isMinimized ||
        !author?.login ||
        typeof comment.body !== 'string'
      ) {
        incomplete = true;
        continue;
      }

      notes.push({
        id: comment.id,
        url: comment.url,
        authorID: author.id,
        username: botUsername(author.login, author.__typename),
        bot: author.__typename === 'Bot' || author.login.endsWith('[bot]'),
        body: comment.body,
        createdAt: comment.createdAt,
        path: thread.path ?? undefined,
        line: thread.line ?? undefined,
      });
    }

    return {
      id,
      notes,
      url: notes.find((note) => note.url)?.url,
      incomplete: incomplete || notes.length === 0,
    };
  }

  async function unresolvedDiscussions(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined> {
    const [owner, repo] = ref.project.split('/');
    const number = Number(ref.iid);

    if (!owner || !repo || !Number.isInteger(number) || number < 1) return undefined;

    const list = await discussionPages(GITHUB_MAX_PAGES, async (after) => {
      const data = await graphql(
        ref.host,
        query<
          RepositoryData<{
            pullRequest?: {
              reviewThreads?: GitHubConnection<{ id: string; isResolved: boolean }> | null;
            } | null;
          }>
        >(
          `query($owner:String!,$repo:String!,$number:Int!${after ? ',$after:String!' : ''}) {
        repository(owner:$owner,name:$repo) {
          pullRequest(number:$number) {
            reviewThreads(first:100${after ? ',after:$after' : ''}) {
              nodes { id isResolved }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }`,
        ),
        { owner, repo, number, ...(after ? { after } : {}) },
      );

      return data.repository?.pullRequest?.reviewThreads;
    });
    const discussions: UnresolvedDiscussion[] = [];
    const candidates = list.nodes.filter(({ id, isResolved }) => id && !isResolved);

    for (const { id } of candidates.slice(0, MAX_REVIEW_THREADS)) {
      const thread = await discussion(ref, { id }).catch(() => undefined);

      if (thread !== 'resolved') discussions.push(thread ?? { id, notes: [], incomplete: true });
    }

    return { complete: list.complete && candidates.length <= MAX_REVIEW_THREADS, discussions };
  }

  async function fetchByProjects(
    projects: readonly ProjectRef[],
    number: string,
  ): Promise<GitHubPullRequest | undefined> {
    for (const project of projects) {
      const [owner, repo] = project.path.split('/');
      const data = await queryPull(
        project.host,
        (includeAutoMerge) =>
          query<RepositoryData<{ pullRequest?: PullNode | null }>>(
            `query($owner:String!,$repo:String!,$number:Int!) {
        repository(owner:$owner,name:$repo) { pullRequest(number:$number) { ${githubPullFields(includeAutoMerge)} } }
      }`,
          ),
        { owner, repo, number: Number(number) },
      );
      const node = data.repository?.pullRequest;

      if (node) return normalize(project.host, node);
    }

    return undefined;
  }

  async function fetchByBranch(
    source: ProjectRef,
    targets: readonly ProjectRef[],
    sourceBranch: string,
  ): Promise<GitHubPullRequest[]> {
    const found = new Map<string, GitHubPullRequest>();

    for (const target of targets) {
      const [owner, repo] = target.path.split('/');
      let after: string | undefined;
      let complete = false;

      for (let page = 0; page < GITHUB_MAX_PAGES; page++) {
        const data = await queryPull(
          target.host,
          (includeAutoMerge) =>
            query<RepositoryData<{ pullRequests?: GitHubConnection<PullNode> | null }>>(
              `query($owner:String!,$repo:String!,$branch:String!${after ? ',$after:String!' : ''}) {
          repository(owner:$owner,name:$repo) { pullRequests(first:100,states:OPEN,headRefName:$branch${after ? ',after:$after' : ''}) {
            nodes { ${githubPullFields(includeAutoMerge)} } pageInfo { hasNextPage endCursor }
          } } }`,
            ),
          { owner, repo, branch: sourceBranch, ...(after ? { after } : {}) },
        );
        const pulls = data.repository?.pullRequests;

        if (!pulls) throw new ForgeError('request', 'GitHub repository unavailable');
        for (const node of pulls.nodes) {
          // A fork's branch with the same name must not match this repo's PR.
          if (node.headRepository?.nameWithOwner.toLowerCase() !== source.path.toLowerCase())
            continue;
          if (!found.has(node.url)) found.set(node.url, await normalize(target.host, node));
        }

        if (!pulls.pageInfo?.hasNextPage) {
          complete = true;
          break;
        }

        after = pulls.pageInfo.endCursor;
        if (!after) break;
      }

      if (!complete)
        throw new ForgeError('request', 'GitHub PR discovery exceeded its pagination limit');
    }

    return [...found.values()].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  async function viewer(host: string): Promise<ViewerIdentity | undefined> {
    const data = await graphql(host, GITHUB_VIEWER_QUERY, {});
    const user = data.viewer;

    if (!user?.id && !user?.login) return undefined;

    return {
      ...(user.id ? { id: user.id } : {}),
      ...(user.login ? { username: user.login } : {}),
    };
  }

  return {
    forge: 'github',
    fetchRequest: (ref) => fetchByProjects([{ host: ref.host, path: ref.project }], ref.iid),
    fetchByProjects,
    fetchByBranch,
    unresolvedDiscussions,
    discussion,
    viewer,
  };
}

export type SourceMap = Partial<Record<ForgeKind, MergeReadinessSource>>;
