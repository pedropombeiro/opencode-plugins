// The desktop panels', the inbox's, and the cleanup dialog's view models for
// the Psychoscript GUI part. Like the pill's view model (gui-pill.ts) it is
// pure data: the GUI modules in gui/ map it to host UI nodes. It bundles to
// gui/views.js.
import { yesNo, type ForgeKind, type ReviewRequest } from './forge';
import { requestNoun, requestPlural, reference, traitsOf } from './forges';
import {
  detailsMessage,
  hasThreadReviewItem,
  mergeNextStep,
  newestRequestsFirst,
  pipelineTone,
  type Tone,
} from './format';
import { automatedReview } from './automated-review-watch';
import {
  canActOnFeedback,
  canReviewBlockingThreads,
  feedbackTime,
  formatFeedbackProgress,
  linkOptions,
  sessionItems,
  sortFeedbackItems,
  type FeedbackItem,
  type InboxState,
} from './feedback-inbox';
import {
  cleanupReadyOf,
  formatCleanupProgress,
  formatCleanupSubtitle,
  formatWorktreeCleanupSubtitle,
  formatWorktreeConfirmSummary,
  worktreeLabel,
  type CleanupProgressEvent,
  type CleanupScanResult,
  type WorktreeCleanupCandidate,
} from './session-cleanup';
import { snapshotForge, type Snapshot } from './store';

export { reference, requestNoun } from './forges';
export { sessionItems } from './feedback-inbox';
export {
  applySessionCleanupToScan,
  applyWorktreeCleanupToScan,
  formatCleanupFailures,
  formatWorktreeCleanupFailures,
  worktreeNeedsForceConfirm,
} from './session-cleanup';
export { errorMessage } from '../../_shared/src/index.ts';

// The status panel's tab title for a snapshot: the title the panel body shows,
// without building the rest of the view.
export function statusTitle(snapshot: Snapshot, defaultForge?: ForgeKind): string {
  const noun = requestNoun(snapshotForge(snapshot, defaultForge));
  const { lookup } = snapshot;
  const issueOnly = lookup?.kind === 'none' && !lookup.explicitTarget && !!lookup.issues?.length;

  return issueOnly ? 'Issue status' : `${noun} status`;
}

export interface ViewField {
  label: string;
  value: string;
  tone?: Tone;
  url?: string;
}

export interface ViewRequest {
  ref: string;
  title: string;
  url: string;
  nextStep?: { detail: string; tone?: Tone; url?: string };
  fields: ViewField[];
  reviewDetails: string[];
  review?: { name: string; label: string; running?: boolean };
  awaitingReviewers: string[];
  reviewersPartial: boolean;
  headMismatch: boolean;
}

export interface StatusView {
  title: string;
  noun: string;
  plural: string;
  ready?: { reason: string };
  repository?: { path: string; branch: string; pushesTo?: string };
  sessionTarget?: string;
  failures: { url: string; reason: string }[];
  requests: ViewRequest[];
  noRequests: boolean;
  fallback?: string;
  error?: { at: number; message: string };
  fetchedAt?: number;
}

export function statusView(
  snapshot: Snapshot,
  items: readonly FeedbackItem[],
  defaultForge?: ForgeKind,
): StatusView {
  const forge = snapshotForge(snapshot, defaultForge);
  const noun = requestNoun(forge);
  const { lookup, error, fetchedAt } = snapshot;
  const issueOnly = lookup?.kind === 'none' && !lookup.explicitTarget && !!lookup.issues?.length;
  const base = {
    title: issueOnly ? 'Issue status' : `${noun} status`,
    noun,
    plural: requestPlural(forge),
    failures: lookup?.kind === 'found' ? (lookup.failed ?? []) : [],
    ...(fetchedAt === undefined ? {} : { fetchedAt }),
    ...(error ? { error: { at: error.at, message: error.message } } : {}),
  };
  const ready = cleanupReadyOf(snapshot);

  if (lookup?.kind !== 'found') {
    return {
      ...base,
      requests: [],
      noRequests: false,
      fallback: detailsMessage(snapshot, defaultForge, items),
      ...(ready ? { ready: { reason: ready.reason } } : {}),
    };
  }

  const repository = lookup.repository
    ? {
        path: lookup.repository.source.path,
        branch: lookup.repository.branch,
        ...(lookup.repository.branch === lookup.repository.sourceBranch
          ? {}
          : { pushesTo: lookup.repository.sourceBranch }),
      }
    : undefined;

  return {
    ...base,
    ...(repository ? { repository } : {}),
    ...(lookup.sessionTarget ? { sessionTarget: lookup.sessionTarget } : {}),
    requests: newestRequestsFirst(lookup.requests).map((request) =>
      requestView(request, items, lookup.repository?.head),
    ),
    noRequests: lookup.requests.length === 0,
    ...(ready ? { ready: { reason: ready.reason } } : {}),
  };
}

function requestView(
  request: ReviewRequest,
  items: readonly FeedbackItem[],
  head: string | undefined,
): ViewRequest {
  const traits = traitsOf(request);
  const review = automatedReview(request);
  const nextStep = mergeNextStep(request, {
    canReviewThreads: hasThreadReviewItem(items, request.url),
  });
  const fields: ViewField[] = [
    {
      label: 'State',
      value: request.state,
      ...(request.state === 'merged' ? { tone: 'success' as const } : {}),
    },
    { label: 'Target', value: `${request.targetProject} → ${request.targetBranch}` },
    {
      label: traits.ci.charAt(0).toUpperCase() + traits.ci.slice(1),
      value: request.pipeline?.label ?? 'none',
      tone: pipelineTone(request.pipeline),
      ...(request.pipeline?.url ? { url: request.pipeline.url } : {}),
    },
    {
      label: 'Unresolved threads',
      value: `${request.unresolvedThreads}${request.threadsComplete ? '' : '+'}`,
      ...(request.unresolvedThreads || !request.threadsComplete
        ? { tone: 'warning' as const }
        : {}),
    },
    {
      label: 'Draft',
      value: yesNo(request.draft),
      ...(request.draft ? { tone: 'warning' as const } : {}),
    },
    {
      label: 'Conflicts',
      value: request.conflictsKnown ? yesNo(request.conflicts) : 'unknown',
      ...(request.conflicts ? { tone: 'error' as const } : {}),
    },
  ];

  return {
    ref: reference(request),
    title: request.title,
    url: request.url,
    ...(nextStep
      ? {
          nextStep: {
            detail: nextStep.detail,
            ...(nextStep.tone ? { tone: nextStep.tone } : {}),
            ...(nextStep.url ? { url: nextStep.url } : {}),
          },
        }
      : {}),
    fields,
    reviewDetails: traits.details(request),
    ...(review
      ? {
          review: {
            name: review.name,
            label: review.label,
            ...(review.state === 'running' ? { running: true } : {}),
          },
        }
      : {}),
    awaitingReviewers: request.awaitingReviewers,
    reviewersPartial: !request.reviewersComplete,
    headMismatch: !!(head && request.headSha && head !== request.headSha),
  };
}

export interface ViewAction {
  id: string;
  label: string;
  danger?: boolean;
  confirm?: { title: string; description: string; confirm: string };
}

export interface ViewFeedbackItem {
  id: string;
  title: string;
  blocking: boolean;
  facts: string;
  details: string[];
  links: { title: string; value: string }[];
  actions: ViewAction[];
}

export interface FeedbackView {
  title: string;
  paused: boolean;
  error?: string;
  loaded: boolean;
  rows: ViewFeedbackItem[];
  unread: number;
  readCount: number;
  confirmAcknowledge?: { title: string; description: string; confirm: string; danger: boolean };
}

export const EMPTY_INBOX: InboxState = { items: [], paused: false };

export function feedbackView(
  state: InboxState | undefined,
  sessionID: string,
  error?: string,
): FeedbackView {
  const inbox = state ?? EMPTY_INBOX;
  const items = sortFeedbackItems(sessionItems(inbox, sessionID));
  const readItems = items.filter((item) => item.read);
  const unread = items.filter((item) => !item.read).length;
  const activeAutomation = readItems.filter(
    (item) => item.automation?.state === 'queued' || item.automation?.state === 'running',
  ).length;
  const countLabel = `${readItems.length} read update${readItems.length === 1 ? '' : 's'}`;

  return {
    title: `Review updates${inbox.paused ? ' (monitoring paused)' : ''}`,
    paused: inbox.paused,
    ...(error ? { error } : {}),
    loaded: state !== undefined,
    unread,
    readCount: readItems.length,
    ...(readItems.length > 0
      ? {
          confirmAcknowledge: {
            title: `Acknowledge ${countLabel}?`,
            description:
              activeAutomation > 0
                ? `This removes ${countLabel} from the inbox, including ${activeAutomation} with queued or running automation.`
                : `This removes ${countLabel} from the inbox.`,
            confirm: `Acknowledge read (${readItems.length})`,
            danger: activeAutomation > 0,
          },
        }
      : {}),
    rows: items.map((item) => feedbackItemView(item)),
  };
}

function feedbackItemView(item: FeedbackItem): ViewFeedbackItem {
  const blocking = canReviewBlockingThreads(item);
  const facts = [
    item.waitingForReviewer ? 'Waiting for reviewer' : undefined,
    item.read ? 'Read' : 'Unread',
    item.progress ? formatFeedbackProgress(item.progress) : undefined,
    feedbackTime(item),
    item.automation
      ? `${item.automation.state}${item.automation.reason ? `: ${item.automation.reason}` : ''}`
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  const actions: ViewAction[] = [{ id: 'summarize', label: 'Summarize in session' }];

  if (canActOnFeedback(item)) {
    actions.push({
      id: 'act',
      label: blocking ? 'Review blocking threads' : 'Act on feedback',
    });
    actions.push({
      id: 'retry',
      label: 'Retry',
      danger: true,
      confirm: {
        title: 'Retry feedback work?',
        description: 'Retry may repeat earlier changes. Inspect the session first.',
        confirm: 'Retry',
      },
    });
  }

  actions.push({ id: 'acknowledge', label: 'Acknowledge' });

  return {
    id: item.id,
    title: item.title,
    blocking,
    facts,
    details: item.details ?? [],
    links: linkOptions(item).map((link) => ({ title: link.title, value: link.value })),
    actions,
  };
}

export interface CleanupRow {
  kind: 'session' | 'worktree';
  key: string;
  title: string;
  meta: string;
  removable: boolean;
}

export interface CleanupGroup {
  directory: string;
  label?: string;
  rows: CleanupRow[];
}

export interface CleanupView {
  title: string;
  description: string;
  noun: string;
  plural: string;
  loading: boolean;
  enabled: boolean;
  error?: string;
  skipped: number;
  fallback?: string;
  groups: CleanupGroup[];
  worktrees: CleanupRow[];
  canRemoveWorktrees: boolean;
  canCleanAll: boolean;
  cleanAllLabel: string;
  confirm?: { summary: string; label: string };
  progress?: string;
}

export interface CleanupViewState {
  loading: boolean;
  error?: string;
  cleaningKey?: string;
  progress?: CleanupProgressEvent;
  progressPhase?: 'scan' | 'cleanup';
  confirmKey?: string;
  openTabs?: ReadonlySet<string>;
}

export function cleanupView(
  scan: CleanupScanResult,
  state: CleanupViewState,
  defaultForge?: ForgeKind,
): CleanupView {
  const noun = requestNoun(defaultForge);
  const plural = requestPlural(defaultForge);
  const candidates = scan.candidates;
  const worktrees = scan.worktrees ?? [];
  const removable = worktrees.filter((worktree) => worktree.removable);
  const confirm = cleanupConfirm(state.confirmKey, removable);
  const dirs = [...new Set(candidates.map((candidate) => candidate.directory))];
  const multi = dirs.length > 1;
  const hasWorktrees = worktrees.length > 0;

  const sessionRows = (directory: string): CleanupRow[] =>
    candidates
      .filter((candidate) => candidate.directory === directory)
      .map((candidate) => {
        const meta = [formatCleanupSubtitle(candidate)];

        if (state.openTabs?.has(candidate.sessionID)) meta.push('open tab');

        return {
          kind: 'session',
          key: candidate.sessionID,
          title: candidate.title,
          meta: meta.join(' · '),
          removable: true,
        };
      });

  const worktreeRows: CleanupRow[] = worktrees.map((worktree) => ({
    kind: 'worktree',
    key: worktree.directory,
    title: worktree.name,
    meta: formatWorktreeCleanupSubtitle(worktree),
    removable: worktree.removable,
  }));

  return {
    title: hasWorktrees ? 'Clean up finished sessions & worktrees' : 'Clean up finished sessions',
    description: `Archive idle sessions whose ${plural} have merged or tracked issues have closed, and remove leftover Forgekeeper worktrees.`,
    noun,
    plural,
    loading: state.loading,
    enabled: scan.enabled,
    ...(state.error ? { error: state.error } : {}),
    skipped: scan.skippedErrors,
    fallback: cleanupFallback(scan, state, noun, plural, defaultForge),
    groups: dirs.map((directory) => ({
      directory,
      ...(multi ? { label: worktreeLabel(directory) } : {}),
      rows: sessionRows(directory),
    })),
    worktrees: worktreeRows,
    canRemoveWorktrees: removable.length > 0,
    canCleanAll: candidates.length > 0,
    cleanAllLabel:
      hasWorktrees && candidates.length > 0
        ? `Clean up sessions (${candidates.length})`
        : `Clean up all (${candidates.length})`,
    ...(confirm ? { confirm } : {}),
    ...(state.progress
      ? {
          progress: formatCleanupProgress(
            state.progress,
            state.progressPhase ?? 'cleanup',
            defaultForge,
          ),
        }
      : {}),
  };
}

// The worktree removal confirmation for the open key, or undefined when no
// removal is pending confirmation.
function cleanupConfirm(
  confirmKey: string | undefined,
  removable: WorktreeCleanupCandidate[],
): { summary: string; label: string } | undefined {
  if (!confirmKey) return undefined;

  if (confirmKey === 'all-worktrees')
    return {
      summary: formatWorktreeConfirmSummary(removable),
      label: `Remove ${removable.length} worktrees`,
    };

  return {
    summary: formatWorktreeConfirmSummary(
      removable.filter((worktree) => worktree.directory === confirmKey),
    ),
    label: 'Remove worktree',
  };
}

function cleanupFallback(
  scan: CleanupScanResult,
  state: CleanupViewState,
  noun: string,
  plural: string,
  defaultForge?: ForgeKind,
): string | undefined {
  if (state.loading) return formatCleanupProgress(state.progress, 'scan', defaultForge);

  if (scan.enabled)
    return `No sessions with all ${plural} merged or tracked issues closed, and no leftover Forgekeeper worktrees.`;

  return `${noun} status is off. Enable options.status in opencode.json to use this command.`;
}
