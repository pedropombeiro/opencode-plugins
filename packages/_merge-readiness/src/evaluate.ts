// Pure Tier-1 (summary) and Tier-2 (deep) role-aware merge readiness evaluator.
// Performs zero I/O and has zero OpenCode dependencies.
import {
  approvalsSatisfied as gitlabApprovalsSatisfied,
  forgeCiNoun,
  forgeNoun,
  gitlabMergeStatusBlocker,
  hasRequestedChanges,
  hasUnresolvedThreads,
  isAutomatedReviewRunning,
} from './legacy.ts';
import {
  approvalsComplete,
  approverKind,
  approversOf,
  humanize,
  pipelineFails,
  pipelineRunning,
  type CopilotReview,
  type EvaluateOptions,
  type MergeReadiness,
  type ReadinessCompleteness,
  type ReadinessFacts,
  type ReadinessStage,
  type ReviewRequest,
  type ThreadAssessment,
  type ThreadSpeakerRole,
  type TodoItem,
  type TriState,
  type UnresolvedDiscussion,
  type ViewerContext,
  type ViewerIdentity,
  type ViewerPerspective,
} from './types.ts';

const DUO_FEEDBACK = new Set(['REVIEWED', 'REQUESTED_CHANGES']);

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatMentions(usernames: readonly string[]): string {
  return usernames.map((username) => `@${username}`).join(', ');
}

function sameIdentity(
  viewer: ViewerIdentity | undefined,
  candidate: { id?: string; username?: string },
): boolean {
  if (!viewer) return false;
  if (viewer.id && candidate.id) return viewer.id === candidate.id;

  if (viewer.username && candidate.username) {
    return viewer.username.toLowerCase() === candidate.username.toLowerCase();
  }

  return false;
}

function automatedReviewSummary(
  request: ReviewRequest,
): ReadinessFacts['automatedReview'] | undefined {
  if (request.forge === 'gitlab') {
    const state = request.duoReviewState;

    if (!state) return undefined;

    let mapped: 'running' | 'feedback' | 'settled';

    if (state === 'REVIEW_STARTED') mapped = 'running';
    else mapped = DUO_FEEDBACK.has(state) ? 'feedback' : 'settled';
    return { name: 'GitLab Duo', state: mapped, label: humanize(state) };
  }

  const review: CopilotReview | undefined = request.copilotReview;

  if (!review) return undefined;

  const feedback = review.comments > 0 && !review.dismissed;
  let label: string;

  if (review.dismissed) label = 'dismissed';
  else label = feedback ? 'commented' : 'no comments';
  if (review.requested) return { name: 'GitHub Copilot', state: 'running', label: 'reviewing' };
  if (!review.reviewID) return undefined;

  return {
    name: 'GitHub Copilot',
    state: feedback ? 'feedback' : 'settled',
    label,
  };
}

function isPendingHumanReviewer(request: ReviewRequest, identity: ViewerIdentity): boolean {
  if (request.pendingHumanReviewers !== undefined) {
    return request.pendingHumanReviewers.some((entry) => sameIdentity(identity, entry));
  }

  if (!identity.username) return false;

  const target = identity.username.toLowerCase();

  return request.awaitingReviewers.some((username) => username.toLowerCase() === target);
}

export function resolveViewerContext(
  request: ReviewRequest,
  options: Pick<EvaluateOptions, 'viewer' | 'viewerMatchesAuthenticated' | 'role'> = {},
): { viewer: ViewerContext; perspective: ViewerPerspective } {
  const identity = options.viewer;
  const verified = Boolean(identity?.id || identity?.username);

  let isAuthenticatedAccount: boolean;

  if (options.viewerMatchesAuthenticated !== undefined) {
    isAuthenticatedAccount = options.viewerMatchesAuthenticated;
  } else if (verified) {
    isAuthenticatedAccount = true;
  } else if (options.role) {
    isAuthenticatedAccount = false;
  } else {
    isAuthenticatedAccount = true;
  }

  const isAuthor = sameIdentity(identity, {
    id: request.authorID,
    username: request.authorUsername,
  });
  const isRequestedReviewer =
    verified && identity ? isPendingHumanReviewer(request, identity) : false;
  const hasApproved =
    verified && identity
      ? approversOf(request).some((approver) => sameIdentity(identity, approver))
      : false;

  const eligibleForMissingRules: string[] = [];

  if (
    request.forge === 'gitlab' &&
    request.approvalRequirementsSatisfied !== true &&
    !hasApproved &&
    identity?.username
  ) {
    const target = identity.username.toLowerCase();

    for (const rule of request.missingRules ?? []) {
      const matchesReviewer = rule.eligibleReviewers.some(
        (username) => username.toLowerCase() === target,
      );
      const matchesShortlist = rule.eligible.some((username) => username.toLowerCase() === target);

      if (matchesReviewer || matchesShortlist) eligibleForMissingRules.push(rule.name);
    }
  }

  let perspective: ViewerPerspective;

  if (options.role) {
    perspective = options.role;
  } else if (isAuthor) {
    perspective = 'author';
  } else if (isRequestedReviewer || hasApproved || eligibleForMissingRules.length > 0) {
    perspective = 'reviewer';
  } else if (identity?.id && request.reviewerIDs?.includes(identity.id)) {
    perspective = 'reviewer';
  } else {
    perspective = 'observer';
  }

  return {
    viewer: {
      ...(identity?.id ? { id: identity.id } : {}),
      ...(identity?.username ? { username: identity.username } : {}),
      verified,
      isAuthenticatedAccount,
      isAuthor,
      isRequestedReviewer,
      hasApproved,
      eligibleForMissingRules,
    },
    perspective,
  };
}

function actionableFor(viewer: ViewerContext, condition: TriState): TriState {
  if (!viewer.verified) return 'unknown';

  return condition;
}

function threadHint(
  incomplete: boolean,
  allBotNotes: boolean,
  lastSpeakerRole: ThreadSpeakerRole,
  perspective: ViewerPerspective,
  viewer: ViewerContext,
): string {
  if (incomplete) {
    return 'Thread replies are incomplete; open the thread directly to inspect all replies.';
  }

  if (allBotNotes) {
    return 'Bot-only thread; inspect to see whether it is informational or requires action.';
  }

  switch (lastSpeakerRole) {
    case 'author':
      if (perspective === 'author') {
        return viewer.isAuthor
          ? 'You posted the last reply; waiting on reviewer inspection or follow-up.'
          : 'Author posted the last reply; waiting on reviewer inspection or follow-up.';
      }

      return "Inspect the author's reply before resolving or following up.";
    case 'reviewer':
      if (perspective === 'author') {
        return "Inspect the reviewer's comment and reply or address feedback.";
      }

      if (perspective === 'reviewer') {
        return 'Reviewer posted the last comment; waiting on author response or follow-up.';
      }

      return 'Reviewer posted the last comment; inspect or respond before resolving.';
    default:
      return 'Inspect the unresolved thread before resolving or following up.';
  }
}

function assessThreads(
  request: ReviewRequest,
  discussions: readonly UnresolvedDiscussion[],
  perspective: ViewerPerspective,
  viewer: ViewerContext,
): ThreadAssessment[] {
  return discussions.map((discussion) => {
    const incomplete = discussion.incomplete === true || discussion.notes.length === 0;
    const notes = discussion.notes;
    const allBotNotes = !incomplete && notes.length > 0 && notes.every((note) => note.bot);
    const lastNote = incomplete ? undefined : notes[notes.length - 1];
    let lastSpeakerRole: ThreadSpeakerRole = 'unknown';

    if (lastNote) {
      if (lastNote.bot) lastSpeakerRole = 'bot';
      else if (request.authorID && lastNote.authorID && lastNote.authorID === request.authorID) {
        lastSpeakerRole = 'author';
      } else {
        lastSpeakerRole = 'reviewer';
      }
    }

    const viewerParticipated =
      viewer.verified &&
      notes.some((note) => sameIdentity(viewer, { id: note.authorID, username: note.username }));
    const firstPositioned = notes.find((note) => note.path);

    return {
      id: discussion.id,
      ...(discussion.url ? { url: discussion.url } : {}),
      ...(firstPositioned?.path ? { path: firstPositioned.path } : {}),
      ...(firstPositioned?.line === undefined ? {} : { line: firstPositioned.line }),
      noteCount: notes.length,
      incomplete,
      allBotNotes,
      lastSpeakerRole,
      ...(lastNote?.username ? { lastSpeakerUsername: lastNote.username } : {}),
      viewerParticipated,
      hint: threadHint(incomplete, allBotNotes, lastSpeakerRole, perspective, viewer),
    };
  });
}

function computeCompleteness(
  request: ReviewRequest,
  tier: 'summary' | 'deep',
  discussionsInput: EvaluateOptions['discussions'],
  threads: readonly ThreadAssessment[] | undefined,
): ReadinessCompleteness {
  const conflictsKnown = request.conflictsKnown;
  const reviewersComplete = request.reviewersComplete;
  const completeApprovals = approvalsComplete(request);
  const threadsComplete = request.threadsComplete;
  const failedJobsComplete = request.pipeline?.failedJobsComplete !== false;
  const discussionResolutionKnown =
    (request.unresolvedThreads === 0 && threadsComplete) ||
    (request.forge === 'gitlab' && request.mergeStatus === 'DISCUSSIONS_NOT_RESOLVED') ||
    request.discussionResolutionRequired !== undefined;

  const baseComplete =
    conflictsKnown &&
    reviewersComplete &&
    completeApprovals &&
    threadsComplete &&
    failedJobsComplete &&
    discussionResolutionKnown;

  if (tier === 'summary') {
    return {
      complete: baseComplete,
      conflictsKnown,
      reviewersComplete,
      approvalsComplete: completeApprovals,
      threadsComplete,
      failedJobsComplete,
      discussionResolutionKnown,
    };
  }

  const discussionsComplete = discussionsInput
    ? discussionsInput.complete
    : request.unresolvedThreads === 0 && threadsComplete;
  const incompleteThreadCount = (threads ?? []).filter((thread) => thread.incomplete).length;

  // Deep thread hydration (`discussionsComplete`, `incompleteThreadCount`) is
  // advisory/hint-only and never downgrades mergeability completeness (`complete`).
  return {
    complete: baseComplete,
    conflictsKnown,
    reviewersComplete,
    approvalsComplete: completeApprovals,
    threadsComplete,
    failedJobsComplete,
    discussionResolutionKnown,
    discussionsComplete,
    incompleteThreadCount,
  };
}

function isStaleOnlyPipeline(pipeline: ReviewRequest['pipeline']): boolean {
  const label = pipeline?.label?.toLowerCase() ?? '';

  return label.includes('stale') && !label.includes('cancelled') && !label.includes('canceled');
}

function computeApprovalsSatisfiedTriState(request: ReviewRequest): TriState {
  if (request.forge === 'gitlab') {
    if (
      (request.missingRules?.length ?? 0) > 0 ||
      (request.approvalsLeft ?? 0) > 0 ||
      request.mergeStatus === 'NOT_APPROVED'
    ) {
      return false;
    }

    if (!approvalsComplete(request)) {
      return request.approvalRequirementsSatisfied === false ? false : 'unknown';
    }

    if (request.approvalRequirementsSatisfied === null) return 'unknown';

    return gitlabApprovalsSatisfied(request);
  }

  switch (request.reviewDecision) {
    case 'CHANGES_REQUESTED':
    case 'REVIEW_REQUIRED':
      return false;
    case 'APPROVED':
      return approvalsComplete(request) && request.changesRequested !== true ? true : 'unknown';
    default:
      // GitHub returns null/undefined when no required-review rule applies to the base branch
      // (or when branch protection isn't reported via reviewDecision).
      return 'unknown';
  }
}

function buildSummary(
  request: ReviewRequest,
  stage: ReadinessStage,
  canMergeNow: TriState,
  canEnableAutoMerge: TriState,
  approvalsSatisfiedState: TriState,
  ciUncertain: boolean,
  completenessComplete: boolean,
  perspective: ViewerPerspective,
  viewer: ViewerContext,
  todos: readonly TodoItem[],
): string {
  const noun = forgeNoun(request.forge);

  switch (stage) {
    case 'merged':
      return `${noun} is already merged.`;
    case 'closed':
      return `${noun} is ${request.state}.`;
    case 'draft':
      return perspective === 'author'
        ? `${noun} is a draft; mark it ready for review when done.`
        : `${noun} is still a draft.`;
    case 'auto-merge-active':
      if (request.forge === 'gitlab' && request.mergeTrainIndex != null) {
        return `${noun} is in the merge train at position ${request.mergeTrainIndex + 1}.`;
      }

      return `Auto-merge is enabled on this ${noun}.`;
    case 'ready':
      if (canMergeNow === true) return `${noun} is ready to merge.`;
      if (canEnableAutoMerge === true) return `${noun} is ready to set to auto-merge.`;

      if (
        request.forge === 'gitlab' &&
        viewer.isAuthenticatedAccount &&
        request.canMerge === false
      ) {
        return `${noun} meets merge requirements, but the current account does not have permission to merge.`;
      }

      if (request.forge === 'github') {
        const passingChecks = request.pipeline?.status === 'SUCCESS';

        if (approvalsSatisfiedState === true && passingChecks) {
          return `${noun} is approved with passing checks; merge permissions and branch protection are not verified.`;
        }

        if (approvalsSatisfiedState === true) {
          return `${noun} is approved with no checks reported; merge permissions and branch protection are not verified.`;
        }

        if (passingChecks) {
          return `${noun} has no detected merge blockers and passing checks; merge permissions and branch protection are not verified.`;
        }

        return `${noun} has no detected merge blockers; merge permissions and branch protection are not verified.`;
      }

      return `${noun} meets merge requirements; merge permission could not be verified.`;
    case 'indeterminate':
      if (ciUncertain && completenessComplete && request.conflictsKnown) {
        if (request.forge === 'github') {
          const reason = isStaleOnlyPipeline(request.pipeline) ? 'are stale' : 'were cancelled';

          return `${noun} readiness is indeterminate because checks ${reason} (${request.pipeline?.label ?? 'cancelled'}) and required checks are unknown.`;
        }

        return `${noun} readiness is indeterminate because the pipeline was cancelled and mergeability is unconfirmed.`;
      }

      if (
        completenessComplete &&
        request.conflictsKnown &&
        request.forge === 'gitlab' &&
        request.mergeStatus &&
        request.mergeStatus !== 'MERGEABLE'
      ) {
        return `${noun} merge status is ${humanize(request.mergeStatus)}.`;
      }

      return `${noun} readiness is indeterminate because some forge data is incomplete or still updating.`;
    case 'waiting-on-ci':
      return `${noun} is waiting on ${forgeCiNoun(request.forge)} to finish.`;
    case 'needs-review':
      if (viewer.verified && viewer.isRequestedReviewer) {
        return `Your review is requested on this ${noun}.`;
      }

      if (viewer.verified && viewer.eligibleForMissingRules.length > 0) {
        const rulesLabel =
          viewer.eligibleForMissingRules.length === 1
            ? `rule "${viewer.eligibleForMissingRules[0]}"`
            : `${viewer.eligibleForMissingRules.length} missing approval rules`;

        return `You can approve ${rulesLabel}.`;
      }

      return todos.find((todo) => todo.blocking)?.summary ?? `${noun} is awaiting review.`;
    case 'blocked': {
      const blocking = todos.filter((todo) => todo.blocking);

      if (blocking.length === 1) return blocking[0].summary;

      if (blocking.length > 1) {
        return `${blocking[0].summary} (+${blocking.length - 1} more ${blocking.length === 2 ? 'blocker' : 'blockers'}).`;
      }

      return `${noun} is blocked from merging.`;
    }
  }
}

export function evaluateMergeReadiness(
  request: ReviewRequest,
  options: EvaluateOptions = {},
): MergeReadiness {
  const tier = options.tier ?? (options.discussions ? 'deep' : 'summary');
  const { viewer, perspective } = resolveViewerContext(request, options);
  const noun = forgeNoun(request.forge);
  const ci = forgeCiNoun(request.forge);

  const threads =
    tier === 'deep'
      ? assessThreads(request, options.discussions?.items ?? [], perspective, viewer)
      : undefined;
  const completeness = computeCompleteness(request, tier, options.discussions, threads);
  const automatedReview = automatedReviewSummary(request);
  const autoMergeActive =
    request.autoMergeEnabled === true ||
    (request.forge === 'gitlab' && request.mergeTrainIndex != null);

  const completeApprovals = approvalsComplete(request);
  const approvalsSatisfiedState = computeApprovalsSatisfiedTriState(request);
  const changesRequested = hasRequestedChanges(request);
  // On GitHub, required-check branch protection rules aren't available without
  // admin permissions, so any failed or still-running check in the commit rollup
  // is conservatively treated as blocking (`ciFailed`) or `waiting-on-ci` (`canMergeNow: false`).
  const ciFailed = pipelineFails(request.pipeline) || request.pipeline?.status === 'FAILED';
  const ciRunning = !ciFailed && pipelineRunning(request.pipeline);
  const ciCancelled =
    !ciFailed &&
    !ciRunning &&
    (request.pipeline?.status === 'CANCELLED' || request.pipeline?.status === 'CANCELED');
  const ciUncertain =
    ciCancelled && (request.forge === 'github' || request.mergeStatus !== 'MERGEABLE');
  const automatedRunning = isAutomatedReviewRunning(request);
  const statusBlocker =
    request.forge === 'gitlab' ? gitlabMergeStatusBlocker(request.mergeStatus) : undefined;
  const threadsBlocking =
    request.forge === 'gitlab'
      ? hasUnresolvedThreads(request)
      : request.discussionResolutionRequired === true && request.unresolvedThreads > 0;
  const hasConflict = request.conflictsKnown && request.conflicts;
  const hasHardBlocker =
    hasConflict ||
    ciFailed ||
    changesRequested === true ||
    threadsBlocking ||
    Boolean(statusBlocker);
  const gitlabRequirementsConfirmed =
    request.forge === 'gitlab' &&
    request.approvalRequirementsSatisfied === true &&
    (request.missingRules?.length ?? 0) === 0 &&
    !(request.approvalsLeft && request.approvalsLeft > 0) &&
    request.mergeStatus !== 'NOT_APPROVED';
  const awaitingReviewBlocks =
    request.awaitingReviewers.length > 0 &&
    approvalsSatisfiedState !== true &&
    !gitlabRequirementsConfirmed;
  const needsReview = approvalsSatisfiedState === false || awaitingReviewBlocks || automatedRunning;

  // Determine canMergeNow & canEnableAutoMerge (separate tri-states).
  let canMergeNow: TriState = false;
  let canEnableAutoMerge: TriState = false;

  if (request.state === 'opened' && !request.draft && !hasHardBlocker && !needsReview) {
    if (request.forge === 'gitlab') {
      if (request.canMerge === false && viewer.isAuthenticatedAccount) {
        canMergeNow = false;
        canEnableAutoMerge = false;
      } else if (!completeness.complete || !request.conflictsKnown || !request.mergeStatus) {
        canMergeNow = 'unknown';
        canEnableAutoMerge = autoMergeActive ? false : 'unknown';
      } else if (request.mergeStatus === 'CI_STILL_RUNNING') {
        canMergeNow = false;
        if (autoMergeActive) {
          canEnableAutoMerge = false;
        } else if (!viewer.isAuthenticatedAccount) {
          canEnableAutoMerge = 'unknown';
        } else if (ciRunning) {
          canEnableAutoMerge = request.autoMergeAvailable ?? 'unknown';
        } else {
          canEnableAutoMerge = false;
        }
      } else if (request.mergeStatus === 'MERGEABLE') {
        if (!viewer.isAuthenticatedAccount) {
          canMergeNow = 'unknown';
          canEnableAutoMerge = autoMergeActive ? false : 'unknown';
        } else {
          canMergeNow = request.canMerge ?? 'unknown';
          canEnableAutoMerge = autoMergeActive ? false : (request.autoMergeAvailable ?? 'unknown');
        }
      } else {
        canMergeNow = 'unknown';
        canEnableAutoMerge = autoMergeActive ? false : 'unknown';
      }
    } else {
      // GitHub: branch-protection mergeability and viewer merge permissions are not fetched.
      canMergeNow = ciRunning ? false : 'unknown';
      canEnableAutoMerge = autoMergeActive ? false : 'unknown';
    }
  }

  // Determine ReadinessStage.
  let stage: ReadinessStage;

  if (request.state === 'merged') {
    stage = 'merged';
  } else if (request.state !== 'opened') {
    stage = 'closed';
  } else if (request.draft) {
    stage = 'draft';
  } else if (hasHardBlocker) {
    stage = 'blocked';
  } else if (needsReview) {
    stage = 'needs-review';
  } else if (!completeness.complete || !request.conflictsKnown) {
    stage = 'indeterminate';
  } else if (autoMergeActive) {
    stage = 'auto-merge-active';
  } else if (
    request.forge === 'gitlab' &&
    request.mergeStatus === 'CI_STILL_RUNNING' &&
    canEnableAutoMerge === true
  ) {
    stage = 'ready';
  } else if (ciRunning) {
    stage = 'waiting-on-ci';
  } else if (ciUncertain) {
    stage = 'indeterminate';
  } else if (request.forge === 'gitlab' && request.mergeStatus !== 'MERGEABLE') {
    stage = 'indeterminate';
  } else {
    stage = 'ready';
  }

  // Build ordered todos list for open requests.
  const todos: TodoItem[] = [];

  if (request.state === 'opened') {
    if (request.draft) {
      todos.push({
        code: 'draft',
        blocking: true,
        severity: 'warning',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary:
          perspective === 'author'
            ? `Mark ${noun} as ready for review`
            : `${noun} is still a draft`,
      });
    }

    if (hasConflict) {
      todos.push({
        code: 'conflicts',
        blocking: true,
        severity: 'error',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary:
          perspective === 'author'
            ? `Resolve merge conflicts with ${request.targetBranch}`
            : `${noun} has merge conflicts with ${request.targetBranch}`,
      });
    } else if (!request.conflictsKnown) {
      todos.push({
        code: 'mergeability-unknown',
        blocking: false,
        severity: 'info',
        owner: 'forge',
        actionableByViewer: false,
        summary: `${noun} mergeability is still being checked`,
      });
    }

    if (ciFailed) {
      const failedNames = request.pipeline?.failedJobs?.map((job) => job.name) ?? [];
      let ciDetail: string | undefined;

      if (failedNames.length) ciDetail = `Failed: ${failedNames.join(', ')}`;
      else if (request.pipeline?.label) ciDetail = request.pipeline.label;
      todos.push({
        code: 'ci-failed',
        blocking: true,
        severity: 'error',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary: perspective === 'author' ? `Fix failing ${ci}` : `${capitalize(ci)} failed`,
        ...(ciDetail ? { detail: ciDetail } : {}),
        ...(request.pipeline?.url ? { url: request.pipeline.url } : {}),
        meta: {
          status: request.pipeline?.status,
          failedJobs: failedNames,
          failedJobsComplete: request.pipeline?.failedJobsComplete !== false,
        },
      });
    }

    if (changesRequested === true) {
      todos.push({
        code: 'changes-requested',
        blocking: true,
        severity: 'warning',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary:
          perspective === 'author' ? 'Address requested changes' : 'Changes have been requested',
      });
    }

    switch (statusBlocker) {
      case 'rebase':
        todos.push({
          code: 'needs-rebase',
          blocking: true,
          severity: 'warning',
          owner: 'author',
          actionableByViewer: actionableFor(viewer, viewer.isAuthor),
          summary:
            perspective === 'author'
              ? `Rebase onto ${request.targetBranch}`
              : `${noun} needs rebase onto ${request.targetBranch}`,
        });
        break;
      case 'jira':
        todos.push({
          code: 'missing-jira',
          blocking: true,
          severity: 'warning',
          owner: 'author',
          actionableByViewer: actionableFor(viewer, viewer.isAuthor),
          summary:
            perspective === 'author'
              ? 'Associate a Jira issue'
              : 'Missing required Jira issue association',
        });
        break;
      case 'status-checks':
        todos.push({
          code: 'status-checks-pending',
          blocking: true,
          severity: 'warning',
          owner: 'forge',
          actionableByViewer: false,
          summary: 'External status checks are pending',
        });
        break;
      case 'blocked':
        todos.push({
          code: 'merge-blocked',
          blocking: true,
          severity: 'warning',
          owner: 'forge',
          actionableByViewer: false,
          summary: `${noun} is blocked from merging`,
        });
        break;
      default:
        break;
    }

    if (request.unresolvedThreads > 0 || threadsBlocking) {
      const count = request.unresolvedThreads;
      let countText = 'unresolved threads';

      if (count > 0) {
        const suffix = request.threadsComplete ? '' : '+';
        const nounWord = count === 1 && request.threadsComplete ? 'thread' : 'threads';

        countText = `${count}${suffix} unresolved ${nounWord}`;
      }

      const viewerInvolved =
        viewer.isAuthor ||
        viewer.isRequestedReviewer ||
        viewer.hasApproved ||
        Boolean(viewer.id && request.reviewerIDs?.includes(viewer.id)) ||
        Boolean(threads?.some((thread) => thread.viewerParticipated));
      let threadSummary: string;

      if (threadsBlocking) {
        threadSummary =
          perspective === 'reviewer' ? `Inspect and resolve ${countText}` : `Resolve ${countText}`;
      } else if (request.discussionResolutionRequired === false) {
        threadSummary = `${capitalize(countText)} (resolution not required to merge)`;
      } else {
        threadSummary = `${capitalize(countText)} (merge requirement unknown)`;
      }

      let threadActionable: TriState = 'unknown';

      if (viewer.verified && viewerInvolved) threadActionable = true;
      todos.push({
        code: 'unresolved-threads',
        blocking: threadsBlocking,
        severity: threadsBlocking ? 'warning' : 'info',
        owner: perspective === 'reviewer' ? 'reviewer' : 'author',
        actionableByViewer: threadActionable,
        summary: threadSummary,
        meta: {
          unresolvedThreads: request.unresolvedThreads,
          threadsComplete: request.threadsComplete,
          discussionResolutionRequired: request.discussionResolutionRequired,
        },
      });
    } else if (!request.threadsComplete) {
      todos.push({
        code: 'unresolved-threads-incomplete',
        blocking: false,
        severity: 'warning',
        owner: 'forge',
        actionableByViewer: false,
        summary: 'Discussion list is incomplete; additional unresolved threads may exist',
      });
    }

    if (tier === 'deep') {
      if (completeness.discussionsComplete === false) {
        todos.push({
          code: 'unresolved-threads-incomplete',
          blocking: false,
          severity: 'warning',
          owner: 'forge',
          actionableByViewer: false,
          summary:
            'Unresolved discussion details are incomplete; additional threads were not loaded',
        });
      }

      for (const thread of threads ?? []) {
        if (!thread.incomplete) continue;
        todos.push({
          code: 'thread-incomplete',
          blocking: false,
          severity: 'warning',
          owner: 'forge',
          actionableByViewer: 'unknown',
          summary: 'Thread replies are incomplete; inspect directly on the forge',
          ...(thread.url ? { url: thread.url } : {}),
          meta: {
            threadId: thread.id,
            ...(thread.path ? { path: thread.path } : {}),
            ...(thread.line === undefined ? {} : { line: thread.line }),
          },
        });
      }
    }

    if (automatedRunning && automatedReview) {
      todos.push({
        code: 'automated-review-running',
        blocking: true,
        severity: 'info',
        owner: 'ci',
        actionableByViewer: false,
        summary: `${automatedReview.name} review is in progress`,
      });
    }

    if (request.awaitingReviewers.length > 0) {
      if (viewer.verified && viewer.isRequestedReviewer) {
        const others = request.awaitingReviewers.filter(
          (username) =>
            !viewer.username || username.toLowerCase() !== viewer.username.toLowerCase(),
        );
        let detail: string | undefined;

        if (awaitingReviewBlocks) {
          detail = others.length ? `Also awaiting ${formatMentions(others)}` : undefined;
        } else {
          detail = others.length
            ? `Approval requirements are already satisfied; also awaiting ${formatMentions(others)}`
            : 'Approval requirements are already satisfied';
        }

        todos.push({
          code: 'awaiting-review',
          blocking: awaitingReviewBlocks,
          severity: awaitingReviewBlocks ? 'warning' : 'info',
          owner: 'reviewer',
          actionableByViewer: true,
          summary: 'Your review is requested',
          ...(detail ? { detail } : {}),
          meta: { awaitingReviewers: request.awaitingReviewers },
        });
      } else {
        const mentions = formatMentions(request.awaitingReviewers);

        todos.push({
          code: 'awaiting-review',
          blocking: awaitingReviewBlocks,
          severity: 'info',
          owner: 'reviewer',
          actionableByViewer: viewer.verified ? false : 'unknown',
          summary:
            perspective === 'author'
              ? `Waiting for review from ${mentions}`
              : `Awaiting review from ${mentions}`,
          ...(awaitingReviewBlocks
            ? {}
            : { detail: 'Approval requirements are already satisfied' }),
          meta: { awaitingReviewers: request.awaitingReviewers },
        });
      }
    }

    const missingRules =
      request.forge === 'gitlab' && request.approvalRequirementsSatisfied !== true
        ? (request.missingRules ?? [])
        : [];

    for (const rule of missingRules) {
      const viewerEligible = viewer.verified && viewer.eligibleForMissingRules.includes(rule.name);
      const remainingIsOne =
        rule.required === 1 ||
        (missingRules.length === 1 && request.forge === 'gitlab' && request.approvalsLeft === 1);
      const shortlistTruncated =
        (rule.eligibleCount ?? rule.eligible.length) > rule.eligible.length;

      let ruleActionable: TriState;

      if (!viewer.verified) {
        ruleActionable = 'unknown';
      } else if (viewerEligible) {
        ruleActionable = true;
      } else if (viewer.isAuthor) {
        ruleActionable = rule.eligibleReviewers.length === 0;
      } else if (viewer.hasApproved) {
        ruleActionable = false;
      } else {
        ruleActionable = shortlistTruncated ? 'unknown' : false;
      }

      let ruleSummary: string;

      if (viewerEligible) {
        ruleSummary = remainingIsOne
          ? `Your approval can satisfy rule: ${rule.name}`
          : `You can contribute an approval for rule: ${rule.name}`;
      } else if (perspective === 'author' && rule.eligibleReviewers.length === 0) {
        ruleSummary = `Request an eligible approver for rule: ${rule.name} (${rule.required} required in total)`;
      } else {
        ruleSummary = `Approval needed for rule: ${rule.name} (${rule.required} required in total)`;
      }

      let ruleDetail: string | undefined;

      if (rule.eligibleReviewers.length > 0) {
        ruleDetail = `Assigned eligible reviewers: ${formatMentions(rule.eligibleReviewers)}`;
      } else if (rule.eligible.length > 0) {
        const extra = (rule.eligibleCount ?? rule.eligible.length) - rule.eligible.length;
        const suffix = extra > 0 ? ` (+${extra} more)` : '';

        ruleDetail = `Eligible approvers: ${formatMentions(rule.eligible)}${suffix}`;
      }

      todos.push({
        code: 'missing-approval-rule',
        blocking: true,
        severity: viewerEligible ? 'warning' : 'info',
        owner: viewerEligible || rule.eligibleReviewers.length > 0 ? 'reviewer' : 'author',
        actionableByViewer: ruleActionable,
        summary: ruleSummary,
        ...(ruleDetail ? { detail: ruleDetail } : {}),
        meta: {
          rule: rule.name,
          required: rule.required,
          ...(rule.type ? { type: rule.type } : {}),
          eligibleReviewers: rule.eligibleReviewers,
          eligible: rule.eligible,
          ...(rule.eligibleCount === undefined ? {} : { eligibleCount: rule.eligibleCount }),
        },
      });
    }

    if (
      approvalsSatisfiedState === false &&
      changesRequested !== true &&
      request.awaitingReviewers.length === 0 &&
      missingRules.length === 0
    ) {
      todos.push({
        code: 'needs-reviewer',
        blocking: true,
        severity: 'warning',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary:
          perspective === 'author'
            ? `Request a reviewer to approve this ${noun}`
            : `${noun} needs a reviewer for required approval`,
      });
    }

    if (ciRunning && request.pipeline) {
      todos.push({
        code: 'ci-running',
        blocking: !autoMergeActive && canEnableAutoMerge !== true,
        severity: 'info',
        owner: 'ci',
        actionableByViewer: false,
        summary: `${capitalize(ci)} still running (${request.pipeline.label})`,
        ...(request.pipeline.url ? { url: request.pipeline.url } : {}),
      });
    }

    if (ciCancelled && request.pipeline) {
      const stateWord = isStaleOnlyPipeline(request.pipeline) ? 'stale' : 'cancelled';

      todos.push({
        code: 'ci-cancelled',
        blocking: false,
        severity: ciUncertain ? 'warning' : 'info',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary: ciUncertain
          ? `${capitalize(ci)} ${stateWord} (${request.pipeline.label}); merge requirement unknown`
          : `${capitalize(ci)} ${stateWord} (${request.pipeline.label})`,
        ...(request.pipeline.url ? { url: request.pipeline.url } : {}),
        meta: {
          status: request.pipeline.status,
          label: request.pipeline.label,
        },
      });
    }

    if (!request.reviewersComplete) {
      todos.push({
        code: 'reviewers-incomplete',
        blocking: false,
        severity: 'warning',
        owner: 'forge',
        actionableByViewer: false,
        summary: 'Reviewer list is incomplete',
      });
    }

    if (request.approvalsComplete === false) {
      todos.push({
        code: 'approvals-incomplete',
        blocking: false,
        severity: 'warning',
        owner: 'forge',
        actionableByViewer: false,
        summary: 'Approval list is incomplete',
      });
    }

    if (stage === 'ready') {
      if (canMergeNow === true) {
        todos.push({
          code: 'ready-to-merge',
          blocking: false,
          severity: 'info',
          owner: 'maintainer',
          actionableByViewer: viewer.verified ? true : 'unknown',
          summary: `Ready to merge ${noun}`,
          url: request.url,
        });
      } else if (canEnableAutoMerge === true) {
        todos.push({
          code: 'ready-to-auto-merge',
          blocking: false,
          severity: 'info',
          owner: 'maintainer',
          actionableByViewer: viewer.verified ? true : 'unknown',
          summary: 'Set to auto-merge in GitLab',
          url: request.url,
        });
      }
    }

    if (options.localHeadSha && request.headSha && options.localHeadSha !== request.headSha) {
      todos.push({
        code: 'local-head-mismatch',
        blocking: false,
        severity: 'info',
        owner: 'author',
        actionableByViewer: actionableFor(viewer, viewer.isAuthor),
        summary: `Local HEAD differs from the ${noun} head commit (unpushed or not fetched)`,
        meta: {
          localHeadSha: options.localHeadSha,
          remoteHeadSha: request.headSha,
        },
      });
    }
  }

  const facts: ReadinessFacts = {
    targetProject: request.targetProject,
    targetBranch: request.targetBranch,
    ...(request.sourceProject ? { sourceProject: request.sourceProject } : {}),
    ...(request.sourceBranch ? { sourceBranch: request.sourceBranch } : {}),
    ...(request.headSha ? { headSha: request.headSha } : {}),
    ...(options.localHeadSha ? { localHeadSha: options.localHeadSha } : {}),
    conflicts: request.conflictsKnown ? request.conflicts : 'unknown',
    unresolvedThreads: request.unresolvedThreads,
    ...(request.discussionResolutionRequired === undefined
      ? {}
      : { discussionResolutionRequired: request.discussionResolutionRequired }),
    approved: completeApprovals ? request.approved : 'unknown',
    approvalsSatisfied: approvalsSatisfiedState,
    changesRequested: changesRequested ?? 'unknown',
    awaitingReviewers: request.awaitingReviewers,
    approvers: approversOf(request).map((entry) => ({
      username: entry.username,
      kind: approverKind(entry),
      ...(entry.id ? { id: entry.id } : {}),
    })),
    ...(request.pipeline
      ? {
          pipeline: {
            status: request.pipeline.status,
            label: request.pipeline.label,
            running: pipelineRunning(request.pipeline),
            failed: ciFailed,
            ...(request.pipeline.url ? { url: request.pipeline.url } : {}),
            failedJobsCount: request.pipeline.failedJobs?.length ?? 0,
            failedJobsComplete: request.pipeline.failedJobsComplete !== false,
          },
        }
      : {}),
    ...(request.forge === 'gitlab' && request.mergeStatus
      ? { mergeStatus: request.mergeStatus }
      : {}),
    ...(request.forge === 'github' && request.reviewDecision
      ? { reviewDecision: request.reviewDecision }
      : {}),
    ...(request.autoMergeEnabled === undefined
      ? {}
      : { autoMergeEnabled: request.autoMergeEnabled }),
    ...(request.forge === 'gitlab' && request.mergeTrainIndex !== undefined
      ? { mergeTrainIndex: request.mergeTrainIndex }
      : {}),
    ...(automatedReview ? { automatedReview } : {}),
  };

  return {
    tier,
    forge: request.forge,
    url: request.url,
    iid: request.iid,
    title: request.title,
    state: request.state,
    draft: request.draft,
    stage,
    canMergeNow,
    canEnableAutoMerge,
    autoMergeActive,
    perspective,
    viewer,
    completeness,
    summary: buildSummary(
      request,
      stage,
      canMergeNow,
      canEnableAutoMerge,
      approvalsSatisfiedState,
      ciUncertain,
      completeness.complete,
      perspective,
      viewer,
      todos,
    ),
    todos,
    ...(threads === undefined ? {} : { threads }),
    facts,
  };
}
