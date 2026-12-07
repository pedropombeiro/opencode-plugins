// Forge-neutral review request types and role-aware merge readiness contracts.
// Zero OpenCode or runtime-specific dependencies so both plugins, CLIs, and
// web services can consume this package directly.

export type ForgeKind = 'gitlab' | 'github';

export type TriState = boolean | 'unknown';

export interface Pipeline {
  status: string;
  label: string;
  url?: string;
  // Identifies the run, so another run counts as new: GitLab's pipeline ID,
  // or the commit GitHub's checks ran on.
  id?: string;
  // Jobs or checks that failed and fail the run, not ones allowed to fail or
  // retried. Absent when the forge doesn't say.
  failedJobs?: FailedJob[];
  // False when the run has more failed jobs than the adapter reads, which may
  // or may not fail it.
  failedJobsComplete?: boolean;
  // Whether jobs are still running, when the status doesn't say, such as for
  // GitHub checks that report a failure while others run.
  running?: boolean;
}

export interface FailedJob {
  // Identifies the attempt, so a retry that fails again is a new failure.
  id?: string;
  name: string;
  url?: string;
  stage?: string;
}

// A failed job's identity, falling back to its name.
export const jobKey = (job: FailedJob) => job.id ?? `name:${job.name}`;

// Pipeline statuses that mean the run is over, on either forge.
const FINISHED = new Set(['SUCCESS', 'FAILED', 'CANCELED', 'CANCELLED', 'SKIPPED', 'MANUAL']);

export const pipelineRunning = (pipeline: Pipeline | undefined) =>
  !!pipeline && (pipeline.running ?? !FINISHED.has(pipeline.status));

// Whether a failed job the adapter didn't read fails the run. Only the run's
// status can tell, once it's over: jobs allowed to fail never fail it.
export const unlistedFailure = (pipeline: Pipeline | undefined) =>
  pipeline?.failedJobsComplete === false &&
  !pipeline.failedJobs?.length &&
  pipeline.status === 'FAILED';

// Whether a job that isn't allowed to fail failed the run. One is enough.
export const pipelineFails = (pipeline: Pipeline | undefined) =>
  !!pipeline?.failedJobs?.length || unlistedFailure(pipeline);

export interface ReviewerApproval {
  id?: string;
  username: string;
  bot?: boolean;
  automated?: boolean;
  reviewID?: string;
}

export interface ChangeRequester {
  id?: string;
  username: string;
  bot?: boolean;
  automated?: boolean;
  reviewID?: string;
}

export interface PendingHumanReviewer {
  id?: string;
  username: string;
}

export interface MissingRule {
  name: string;
  required: number;
  type?: string;
  // Unapproved assigned reviewers who can approve this rule.
  eligibleReviewers: string[];
  // The first few people who can approve this rule at all.
  eligible: string[];
  eligibleCount?: number;
}

export interface CopilotReview {
  requested: boolean;
  reviewID?: string;
  comments: number;
  dismissed?: boolean;
}

interface CommonReviewRequest {
  iid: string;
  title: string;
  url: string;
  // opened, merged, closed, or locked.
  state: string;
  draft: boolean;
  conflicts: boolean;
  // False while the forge hasn't computed mergeability yet.
  conflictsKnown: boolean;
  // Approved, with no human reviewer still pending.
  approved: boolean;
  // Human reviewers (or GitHub teams) who haven't approved or requested changes yet.
  awaitingReviewers: string[];
  // Verified pending human reviewers (excludes teams and bots) when the source knows them.
  pendingHumanReviewers?: PendingHumanReviewer[];
  // False when more reviewers exist than the adapter fetches.
  reviewersComplete: boolean;
  changesRequested?: boolean;
  // Reviewers currently requesting changes on this request, when known.
  changeRequesters?: ChangeRequester[];
  // False when change-request sources are truncated or could not be read completely.
  changeRequestersComplete?: boolean;
  // False when approval sources are truncated or could not be paginated completely.
  approvalsComplete?: boolean;
  // The account IDs of the PR/MR's reviewers, requested or done, in the form
  // the forge's `viewerID` reports. Absent when the forge doesn't say.
  reviewerIDs?: string[];
  approvers?: ReviewerApproval[];
  targetProject: string;
  targetBranch: string;
  // Where the PR/MR's commits come from. Absent when the forge doesn't say,
  // such as for a deleted fork.
  sourceProject?: string;
  sourceBranch?: string;
  headSha?: string;
  // The author's account ID, in the form the forge's `viewerID` reports.
  authorID?: string;
  authorUsername?: string;
  updatedAt?: string;
  pipeline?: Pipeline;
  autoMergeEnabled?: boolean;
  unresolvedThreads: number;
  // False when more thread pages exist than the adapter fetches.
  threadsComplete: boolean;
  // Whether the forge requires resolving discussions to merge this request.
  discussionResolutionRequired?: boolean;
}

export interface GitLabMergeRequest extends CommonReviewRequest {
  forge: 'gitlab';
  // Approvals from people; bot approvals such as Duo's don't count.
  hasApprovals: boolean;
  approvalRequirementsSatisfied: boolean | null;
  approvalsRequired?: number;
  approvalsLeft?: number;
  // Approval rules that need approvals and don't have them yet.
  missingRules?: MissingRule[];
  // Zero-based position in the merge train, when the MR is in one.
  mergeTrainIndex?: number | null;
  mergeStatus?: string;
  autoMergeAvailable?: boolean;
  // Whether the authenticated GitLab account has permission to merge this MR.
  canMerge?: boolean;
  duoReviewState?: string;
}

export interface GitHubPullRequest extends CommonReviewRequest {
  forge: 'github';
  // GitHub's review decision. It doesn't cover every branch protection rule.
  reviewDecision?: string;
  changeReviewIDs?: string[];
  copilotReview?: CopilotReview;
}

export type ReviewRequest = GitLabMergeRequest | GitHubPullRequest;

export type MergeBlockerReason = 'threads' | 'rebase' | 'jira' | 'status-checks' | 'blocked';

export type ReadyToMergeMode = 'auto-merge' | 'merge' | 'maintainer-merge';

export interface ReviewRef {
  forge: ForgeKind;
  host: string;
  project: string;
  iid: string;
}

export type Tone = 'muted' | 'success' | 'warning' | 'error';

export interface Indicator {
  text: string;
  tone: Tone;
  url?: string;
  compact?: string;
  essential?: boolean;
  optional?: boolean;
}

export type MergeNextStep = Indicator & { detail: string };

export type ErrorKind = 'auth' | 'rate-limit' | 'missing-glab' | 'missing-gh' | 'request';

export class ForgeError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface DiscussionNoteItem {
  id: string;
  url?: string;
  authorID?: string;
  username: string;
  bot: boolean;
  body: string;
  createdAt?: string;
  path?: string;
  line?: number;
}

export interface UnresolvedDiscussion {
  id: string;
  url?: string;
  notes: DiscussionNoteItem[];
  incomplete?: boolean;
  // GitLab addresses a discussion through one of its notes.
  anchor?: string;
}

export function approversOf(request: ReviewRequest): ReviewerApproval[] {
  if (request.approvers) return request.approvers;

  if (request.forge === 'gitlab' && request.duoReviewState === 'APPROVED') {
    return [{ username: 'GitLabDuo', bot: true, automated: true }];
  }

  return [];
}

export const approvalsComplete = (request: ReviewRequest): boolean =>
  request.approvalsComplete !== false && request.reviewersComplete !== false;

export function changesRequestedState(request: ReviewRequest): boolean | undefined {
  return request.state === 'opened' && !request.draft ? request.changesRequested : false;
}

export function changeRequestersOf(request: ReviewRequest): ChangeRequester[] | undefined {
  if (request.state !== 'opened' || request.draft) return [];

  return request.changeRequesters;
}

export function changeRequestersComplete(request: ReviewRequest): boolean {
  if (request.state !== 'opened' || request.draft) return true;
  if (request.changeRequestersComplete !== undefined) return request.changeRequestersComplete;

  return request.changeRequesters !== undefined && request.reviewersComplete !== false;
}

export const approverKind = (approver: ReviewerApproval): 'automated' | 'bot' | 'human' => {
  if (approver.automated) return 'automated';

  return approver.bot ? 'bot' : 'human';
};

export const yesNo = (value: boolean) => (value ? 'yes' : 'no');
export const humanize = (value: string) => value.toLowerCase().replace(/_/g, ' ');

export function awaitingText(reviewers: string[]): string {
  if (reviewers.length > 2) return `awaiting ${reviewers.length} reviewers`;

  return `awaiting ${reviewers.map((username) => `@${username}`).join(', ')}`;
}

// Self-managed GitLab instances are usually named gitlab.<domain>.
export const isGitLabHost = (host: string) => /(^|\.)gitlab\./.test(host);

export function parseWebUrl(
  kind: ForgeKind,
  value: string,
  pattern: RegExp,
): ReviewRef | undefined {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  if (!['https:', 'http:'].includes(url.protocol)) return undefined;

  const match = url.pathname.match(pattern);

  if (!match) return undefined;

  let project: string;

  try {
    project = decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }

  return {
    forge: kind,
    host: url.host.toLowerCase(),
    project,
    iid: match[2],
  };
}

export const parseGitLabUrl = (url: string): ReviewRef | undefined =>
  parseWebUrl('gitlab', url, /^\/(.+)\/-\/merge_requests\/([1-9]\d*)\/?$/);

export function parseGitHubUrl(url: string): ReviewRef | undefined {
  const ref = parseWebUrl('github', url, /^\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)\/?$/);

  return ref && !isGitLabHost(ref.host) ? ref : undefined;
}

export const parseReviewUrl = (url: string): ReviewRef | undefined =>
  parseGitLabUrl(url) ?? parseGitHubUrl(url);

// --- Role-aware merge readiness types ---

export interface ViewerIdentity {
  id?: string;
  username?: string;
}

export type ViewerPerspective = 'author' | 'reviewer' | 'observer';

export interface ViewerContext {
  id?: string;
  username?: string;
  verified: boolean;
  isAuthenticatedAccount: boolean;
  isAuthor: boolean;
  isRequestedReviewer: boolean;
  hasApproved: boolean;
  eligibleForMissingRules: string[];
}

export type ReadinessTier = 'summary' | 'deep';

export type ReadinessStage =
  | 'merged'
  | 'closed'
  | 'draft'
  | 'blocked'
  | 'needs-review'
  | 'waiting-on-ci'
  | 'indeterminate'
  | 'auto-merge-active'
  | 'ready';

export type TodoCode =
  | 'draft'
  | 'conflicts'
  | 'mergeability-unknown'
  | 'ci-failed'
  | 'ci-running'
  | 'ci-cancelled'
  | 'changes-requested'
  | 'unresolved-threads'
  | 'unresolved-threads-incomplete'
  | 'thread-incomplete'
  | 'missing-approval-rule'
  | 'awaiting-review'
  | 'needs-reviewer'
  | 'automated-review-running'
  | 'needs-rebase'
  | 'missing-jira'
  | 'status-checks-pending'
  | 'merge-blocked'
  | 'reviewers-incomplete'
  | 'approvals-incomplete'
  | 'ready-to-merge'
  | 'ready-to-auto-merge'
  | 'local-head-mismatch';

export type TodoSeverity = 'error' | 'warning' | 'info';

export type TodoOwner = 'author' | 'reviewer' | 'maintainer' | 'ci' | 'forge';

export interface TodoItem {
  code: TodoCode;
  blocking: boolean;
  severity: TodoSeverity;
  owner: TodoOwner;
  actionableByViewer: TriState;
  summary: string;
  detail?: string;
  url?: string;
  meta?: Record<string, unknown>;
}

export type ThreadSpeakerRole = 'author' | 'reviewer' | 'bot' | 'unknown';

export interface ThreadAssessment {
  id: string;
  url?: string;
  path?: string;
  line?: number;
  noteCount: number;
  incomplete: boolean;
  // Navigation hint only — never proof that a thread is safe to auto-resolve.
  allBotNotes: boolean;
  lastSpeakerRole: ThreadSpeakerRole;
  lastSpeakerUsername?: string;
  viewerParticipated: boolean;
  hint: string;
}

export interface ReadinessCompleteness {
  complete: boolean;
  conflictsKnown: boolean;
  reviewersComplete: boolean;
  approvalsComplete: boolean;
  threadsComplete: boolean;
  failedJobsComplete: boolean;
  discussionResolutionKnown: boolean;
  discussionsComplete?: boolean;
  incompleteThreadCount?: number;
}

export interface ReadinessFacts {
  targetProject: string;
  targetBranch: string;
  sourceProject?: string;
  sourceBranch?: string;
  headSha?: string;
  localHeadSha?: string;
  conflicts: TriState;
  unresolvedThreads: number;
  discussionResolutionRequired?: boolean;
  approved: TriState;
  approvalsSatisfied: TriState;
  changesRequested: TriState;
  awaitingReviewers: string[];
  approvers: { username: string; kind: 'automated' | 'bot' | 'human'; id?: string }[];
  // On GitHub, branch-protection required-check rules aren't available without
  // admin permissions, so any failed or still-running check in the commit rollup
  // is conservatively treated as blocking (`ci-failed`) or `waiting-on-ci`
  // (`canMergeNow: false`).
  pipeline?: {
    status: string;
    label: string;
    running: boolean;
    failed: boolean;
    url?: string;
    failedJobsCount: number;
    failedJobsComplete: boolean;
  };
  mergeStatus?: string;
  reviewDecision?: string;
  autoMergeEnabled?: boolean;
  mergeTrainIndex?: number | null;
  automatedReview?: {
    name: string;
    state: 'running' | 'feedback' | 'settled';
    label: string;
  };
}

export interface MergeReadiness {
  tier: ReadinessTier;
  forge: ForgeKind;
  url: string;
  iid: string;
  title: string;
  state: string;
  draft: boolean;
  stage: ReadinessStage;
  canMergeNow: TriState;
  canEnableAutoMerge: TriState;
  autoMergeActive: boolean;
  perspective: ViewerPerspective;
  viewer: ViewerContext;
  completeness: ReadinessCompleteness;
  summary: string;
  todos: TodoItem[];
  threads?: ThreadAssessment[];
  facts: ReadinessFacts;
}

export interface EvaluateOptions {
  tier?: ReadinessTier;
  viewer?: ViewerIdentity;
  viewerMatchesAuthenticated?: boolean;
  role?: ViewerPerspective;
  localHeadSha?: string;
  discussions?: {
    complete: boolean;
    items: readonly UnresolvedDiscussion[];
  };
}
