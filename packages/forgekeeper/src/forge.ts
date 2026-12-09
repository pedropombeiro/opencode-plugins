import type { Exec } from './exec';
import type { RemoteProject, Repository } from './git';
import type {
  ForgeKind,
  Indicator,
  ReadyToMergeMode,
  ReviewRef,
  ReviewRequest,
  UnresolvedDiscussion,
} from '../../_merge-readiness/src/index.ts';

export {
  approvalsComplete,
  approversOf,
  awaitingText,
  changeRequestersComplete,
  changeRequestersOf,
  changesRequestedState,
  ForgeError,
  humanize,
  jobKey,
  parseWebUrl,
  pipelineFails,
  pipelineRunning,
  unlistedFailure,
  yesNo,
  type ChangeRequester,
  type CopilotReview,
  type ErrorKind,
  type FailedJob,
  type ForgeKind,
  type GitHubPullRequest,
  type GitLabMergeRequest,
  type Indicator,
  type MergeBlockerReason,
  type Pipeline,
  type ReadyToMergeMode,
  type ReviewerApproval,
  type ReviewRef,
  type ReviewRequest,
  type Tone,
  type UnresolvedDiscussion,
} from '../../_merge-readiness/src/index.ts';

export interface GitLabIssueSnapshot {
  forge: 'gitlab';
  open: boolean;
  status?: string;
  assignees: string[];
  labels: string[];
  milestone?: string;
  availableStatuses?: string[];
  availableLabelPrefixes?: string[];
  hasActiveMilestones?: boolean;
}

export interface GitHubIssueSnapshot {
  forge: 'github';
  open: boolean;
  url: string;
}

export type IssueSnapshot = GitLabIssueSnapshot | GitHubIssueSnapshot;

// Everything that differs between forges, apart from API access: identity,
// host detection, URLs, vocabulary, and how the forge presents its own status
// fields. Traits are stateless, so code can use them with only a host, a URL,
// or a request. `open` creates the adapter that talks to the forge.
export interface ForgeTraits<
  Request extends ReviewRequest = ReviewRequest,
  Adapter extends Forge = Forge,
> {
  readonly kind: Request['forge'];
  // "GitLab" or "GitHub".
  readonly name: string;
  // "MR" or "PR".
  readonly noun: string;
  // "merge request" or "pull request".
  readonly fullNoun: string;
  // What the forge calls CI results, such as "pipeline".
  readonly ci: string;
  // Whether the forge serves a host that isn't configured, judging by its name.
  recognizes(host: string): boolean;
  // An adapter that runs the forge's CLI in `directory`.
  open(run: Exec, directory: string): Adapter;
  // Whether a request came from this forge.
  owns(request: ReviewRequest): request is Request;
  // The PR/MR a web URL names. Undefined for other URLs, such as issues.
  parseUrl(url: string): ReviewRef | undefined;
  // The issue a web URL names. Undefined for other URLs, such as PRs/MRs.
  parseIssueUrl(url: string): ReviewRef | undefined;
  // Writes a request number the way the forge does, such as `!45` or `#7`.
  reference(iid: string): string;
  // Writes an issue number the way the forge does, such as `#12`.
  issueReference(iid: string): string;
  // The request numbers in a session title's managed prefix, such as
  // `[#12, !45]`, in order. Some may name issues rather than PRs/MRs.
  titleReferences(title: string | undefined): string[];
  // Footer segments for forge-specific status, such as a requested change.
  indicators(request: Request): Indicator[];
  reviewIndicators?(request: Request): Indicator[];
  readyToMerge?(request: Request): boolean | undefined;
  readyToMergeState?(request: Request): ReadyToMergeMode | 'none' | undefined;
  // Whether a reviewer has requested changes on this request.
  hasRequestedChanges(request: Request): boolean | undefined;
  // Status dialog lines for forge-specific fields, such as approval rules.
  details(request: Request): string[];
  // Optional capabilities. Shared code checks for these, never for a forge.
  readonly automatedReview?: AutomatedReview<Request>;
  readonly feedback?: ReviewFeedback<Request>;
}

// `running` reviews poll faster, and a review that goes from `running` to
// `feedback` left something for the agent to act on. Other final states, such
// as an approval, are `settled`.
export type AutomatedReviewState = 'running' | 'feedback' | 'settled';

export interface AutomatedReviewStatus {
  state: AutomatedReviewState;
  label: string;
  completed?: CompletedReview;
}

export interface CompletedReview {
  id: string;
  feedback: boolean;
  label: string;
}

// A forge's automated code reviewer, such as GitLab Duo or GitHub Copilot.
export interface AutomatedReview<Request extends ReviewRequest = ReviewRequest> {
  readonly publishedFeedback?: {
    storageKey: string;
    select(snapshot: FeedbackSnapshot): FeedbackSnapshot;
    ready(snapshot: FeedbackSnapshot, now: number): boolean;
  };
  readonly name: string;
  // The reviewer's review of a request, or undefined without one.
  status(request: Request): AutomatedReviewStatus | undefined;
}

// A comment on a PR/MR, as read by a forge's `feedback` capability. The forge
// leaves out entries that aren't comments, such as GitLab's system notes.
export interface ReviewComment {
  automated?: { reviewer: string; finding: boolean; runID?: string; status?: string };
  // Identifies the comment, for remembering which comments were announced.
  id: string;
  // Orders comments by when they were posted, across all comment types.
  order: number;
  url: string;
  // When the comment was last written, in milliseconds.
  editedAt: number;
  // Whether its thread is resolved. Comments outside threads are unresolved.
  resolved: boolean;
  // Whether the comment belongs to a resolvable thread. Absent when the forge doesn't say.
  resolvable?: boolean;
  bot: boolean;
  authorID: string;
  username: string;
  // The thread the comment is in, so replies can be matched to threads the
  // viewer took part in. Absent when the forge doesn't say.
  discussionID?: string;
  // State of the submitting review (e.g. GitHub's APPROVED / COMMENTED / CHANGES_REQUESTED).
  reviewState?: string;
}

export interface FeedbackSnapshot {
  // False when a page is missing or the viewer is unknown. A complete snapshot
  // covers every comment, or the newest comments the forge reads.
  complete: boolean;
  // The ID of the user that the forge's CLI is logged in as.
  viewerID?: string;
  comments: ReviewComment[];
}

// Humans add and edit comments over a review, so new comments are announced
// only after no human comment has changed for this long.
// With the faster polls while feedback settles, a batch starts within about 5 minutes of its
// last comment, before a typical 5-minute prompt cache expires.
// Lives in this leaf module so the adapters and the watch modules share one constant without
// importing each other.
export const SETTLE_TIME = 4 * 60_000;

export type FeedbackTarget = Pick<ReviewRequest, 'forge' | 'url'>;

// Someone asked the viewer to review a PR/MR, as the forge's history records
// it. A repeated request is a new event, even while the viewer stays a
// reviewer.
export interface ReviewRequestEvent {
  // Identifies the event, for remembering which requests were announced.
  id: string;
  // Orders events and comments by when they were posted, like
  // `ReviewComment.order`.
  order: number;
  url: string;
  // When the request was made, in milliseconds.
  at: number;
  requester?: { id: string; username: string };
}

export interface OutgoingReviewRequest {
  order: number;
  at: number;
  // Lowercase usernames requested by the viewer.
  reviewers: string[];
}

export interface ReviewRequestHistory {
  // False when a page is missing or the viewer is unknown.
  complete: boolean;
  viewerID?: string;
  // The highest order the read saw, so monitoring starts after it.
  newest: number;
  // Requests of the viewer, oldest first.
  requests: ReviewRequestEvent[];
  // Requests made by the viewer for others' review, oldest first.
  outgoing?: OutgoingReviewRequest[];
}

// Reads a request's review comments, for announcing new human feedback.
export interface ReviewFeedback<Request extends ReviewRequest = ReviewRequest> {
  // The signed-in account's ID on the host.
  viewerID?(run: Exec, directory: string, host: string): Promise<string | undefined>;
  reviewerID?(
    run: Exec,
    directory: string,
    host: string,
    username: string,
  ): Promise<string | undefined>;
  subscribe?(
    run: Exec,
    directory: string,
    request: Request,
    events: FeedbackEvents,
    signal: AbortSignal,
  ): Promise<void>;
  // Undefined when the request doesn't exist.
  fetch(run: Exec, directory: string, request: Request): Promise<FeedbackSnapshot | undefined>;
  // The requests for the viewer's review in the PR/MR's history. Undefined
  // when the request doesn't exist.
  reviewRequests?(
    run: Exec,
    directory: string,
    request: FeedbackTarget,
  ): Promise<ReviewRequestHistory | undefined>;
  // The text of the comments with these IDs, for summarizing feedback. Leaves
  // out comments it can't read. The text is written by reviewers, so callers
  // treat it as untrusted.
  details?(
    run: Exec,
    directory: string,
    request: FeedbackTarget,
    ids: string[],
  ): Promise<CommentDetail[]>;
  // The comment ID a comment link names, for updates stored before they kept
  // their comment IDs. Undefined when the link doesn't name one.
  commentID?(url: string): string | undefined;
  // Links to other comments that these comments' own text names directly,
  // which a summary may read. Each is canonical, on the request's forge host,
  // and not one of the comments. Links in replies or code don't count.
  linkedNotes?(request: FeedbackTarget, details: readonly CommentDetail[]): string[];
  // Reads the comment a link from `linkedNotes` names. Undefined when it
  // can't be read, or when what the forge returns isn't that comment.
  linkedNote?(
    run: Exec,
    directory: string,
    request: FeedbackTarget,
    url: string,
  ): Promise<LinkedNote | undefined>;
}

// A comment that review feedback links to. Its text is untrusted.
export interface LinkedNote {
  url: string;
  username: string;
  body: string;
}

export interface CommentDetail {
  id: string;
  url: string;
  username: string;
  authorID?: string;
  bot?: boolean;
  reviewState?: string;
  body: string;
  // Whether the comment's thread is resolved, when the forge says.
  resolved?: boolean;
  path?: string;
  line?: number;
  // The code the comment is on: numbered file lines around it, or the diff
  // hunk that ends at it. Written by the PR/MR's author, so also untrusted.
  code?: { path: string; text: string };
  // Earlier comments in the same thread, oldest first.
  replies?: { username: string; body: string }[];
}

export interface FeedbackEvents {
  connected: () => void;
  changed: () => void;
}

// A type guard for one forge's requests, for its traits' `owns`.
export const ownedBy =
  <Kind extends ForgeKind>(kind: Kind) =>
  (request: ReviewRequest): request is Extract<ReviewRequest, { forge: Kind }> =>
    request.forge === kind;

// The server prefixes titles with the session's references, such as
// `[#123, !456] Title`. Returns the prefix, or "" without one.
export const titlePrefix = (title: string | undefined) => title?.match(/^\[[^\]]*\]/)?.[0] ?? '';

// The numbers that follow `sigil` in a title's managed prefix, in order.
export function prefixReferences(title: string | undefined, sigil: string): string[] {
  return titlePrefix(title)
    .slice(1, -1)
    .split(/[\s,]+/)
    .flatMap((token) =>
      token.startsWith(sigil) && /^[1-9]\d*$/.test(token.slice(sigil.length))
        ? [token.slice(sigil.length)]
        : [],
    );
}

export interface RequestStateSnapshot {
  iid: string;
  title: string;
  url: string;
  state: string;
  targetProject: string;
}

export interface IssueStateSnapshot {
  iid: string;
  open: boolean;
}

export interface Forge {
  readonly traits: ForgeTraits;
  // Looks up one PR/MR by number and returns the match from the first project
  // that has it, so `origin` wins over other remotes.
  findByNumber(
    projects: readonly RemoteProject[],
    number: string,
  ): Promise<ReviewRequest | undefined>;
  // Open PRs/MRs from the repository's current branch, newest first.
  findByBranch(repository: Repository): Promise<ReviewRequest[]>;
  // The number of the newest open PR/MR from the repository's current branch.
  // Unlike `findByBranch`, it reads no status, so session titles stay cheap.
  findNumberByBranch(repository: Repository): Promise<string | undefined>;
  // The branch a PR/MR was opened from. Undefined when the PR/MR doesn't exist.
  sourceBranch(ref: ReviewRef): Promise<string | undefined>;
  // The issue's fields, or undefined when it doesn't exist or can't be seen.
  issue?(ref: ReviewRef): Promise<IssueSnapshot | undefined>;
  // Lightweight batched PR/MR state lookup for session cleanup.
  requestStates?(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, RequestStateSnapshot>>;
  // Lightweight batched issue state lookup for session cleanup.
  issueStates?(
    project: RemoteProject,
    numbers: readonly string[],
  ): Promise<ReadonlyMap<string, IssueStateSnapshot>>;
  // Marks a draft PR/MR ready for review.
  markReady?(
    ref: ReviewRef,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void>;
  // Unresolved, resolvable review discussion threads on an open PR/MR.
  unresolvedDiscussions?(
    ref: ReviewRef,
  ): Promise<{ complete: boolean; discussions: UnresolvedDiscussion[] } | undefined>;
  discussion?(
    ref: ReviewRef,
    thread: Pick<UnresolvedDiscussion, 'id' | 'anchor'>,
  ): Promise<UnresolvedDiscussion | 'resolved' | undefined>;
  // Resolves a review discussion thread on the PR/MR.
  resolveDiscussion?(
    ref: ReviewRef,
    discussionID: string,
    options?: { beforeMutate?: () => Promise<void> | void },
  ): Promise<void>;
}
