/** @jsxImportSource @opentui/solid */
// OpenCode loads this CLI entry point automatically because the server entry
// point in index.ts is configured in opencode.json. The server looks up and
// watches the PRs/MRs; this entry point renders their status and shows the
// server's notices as toasts. The server watches only sessions that a CLI has
// shown, so this entry point renews a lease on each of them.
import type { Plugin } from '@opencode/plugin/tui';
import type { BoxRenderable } from '@opentui/core';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { errorMessage } from '../../_shared/src/index.ts';
import { exec } from './exec';
import {
  detailsMessage,
  footerSegments,
  hasThreadReviewItem,
  mergeNextStep,
  newestRequestsFirst,
  pipelineTone,
  responsiveFooterSegments,
  segmentsWidth,
  type MergeNextStep,
  type Tone,
} from './format';
import { yesNo, type ForgeKind, type ReviewRequest } from './forge';
import {
  forgeScope,
  parseReference,
  reference,
  requestNoun,
  requestPlural,
  traitsOf,
} from './forges';
import { automatedReview } from './automated-review-watch';
import { mapLimit } from './limit';
import { showNotice } from './notice';
import {
  clientID,
  connectStatus,
  createFeedbackLoader,
  loadFeedback as fetchFeedback,
} from './client-core';
import { ForgeSessionRpc, HOME, type CleanupProgress, type EventData } from './rpc';
import {
  applySessionCleanupToScan,
  applyWorktreeCleanupToScan,
  cleanupReadyOf,
  formatCleanupFailures,
  formatCleanupProgress,
  formatCleanupSubtitle,
  formatWorktreeCleanupFailures,
  formatWorktreeCleanupSubtitle,
  formatWorktreeConfirmSummary,
  worktreeLabel,
  worktreeNeedsForceConfirm,
  type CleanupProgressEvent,
  type CleanupResult,
  type CleanupScanResult,
  type WorktreeCleanupCandidate,
  type WorktreeCleanupResult,
} from './session-cleanup';
import { samePlace, type Place } from './status-client';
import { snapshotForge, type Lookup, type Snapshot } from './store';
import {
  canActOnFeedback,
  canReviewBlockingThreads,
  feedbackFooter,
  feedbackTime,
  formatFeedbackProgress,
  isMergeBlocked,
  linkOptions,
  listAllowsAct,
  sessionItems,
  sortFeedbackItems,
  type FeedbackItem,
  type InboxState,
} from './feedback-inbox';
import type { Repository } from './git';

type StatusDialogAction = 'close' | 'cleanup' | 'refresh';

function branchLabel(repository: Repository): string {
  if (repository.branch === repository.sourceBranch) return repository.branch;

  return `${repository.branch} (pushes to ${repository.sourceBranch})`;
}

function statusActionLabel(action: StatusDialogAction, loading: boolean): string {
  switch (action) {
    case 'close':
      return 'Close';
    case 'cleanup':
      return 'Clean up session';
    case 'refresh':
      return loading ? 'Refreshing…' : 'Refresh';
  }
}

function feedbackItemDescription(item: FeedbackItem): string {
  const parts = [
    ...(item.waitingForReviewer ? ['Waiting for reviewer'] : []),
    item.read ? 'Read' : 'Unread',
    ...(item.progress ? [formatFeedbackProgress(item.progress)] : []),
    feedbackTime(item),
  ];

  if (canReviewBlockingThreads(item)) {
    parts.unshift('Review blocking threads · Ctrl+A');
  }

  if (item.automation) {
    const reason = item.automation.reason ? `: ${item.automation.reason}` : '';

    parts.push(`${item.automation.state}${reason}`);
  }

  if (item.details?.length) {
    const extra = item.details.length > 1 ? ` (+${item.details.length - 1})` : '';

    parts.push(`${item.details[0]}${extra}`);
  }

  return parts.join(' · ');
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;

let nextCleanupScanSeq = 0;
const nextScanID = () => `cleanup-${Date.now()}-${++nextCleanupScanSeq}`;

function emptyCleanupMessage(skippedErrors: number, forge?: ForgeKind): string {
  if (skippedErrors > 0) {
    return `No eligible sessions or worktrees found (${skippedErrors} skipped due to lookup errors).`;
  }

  return `No sessions with all ${requestPlural(forge)} merged or tracked issues closed, and no leftover Forgekeeper worktrees.`;
}

function cleanupDialogTitle(skippedErrors: number, hasWorktrees = false): string {
  const base = hasWorktrees
    ? 'Clean up finished sessions & worktrees'
    : 'Clean up finished sessions';

  if (skippedErrors > 0) return `${base} (${skippedErrors} skipped)`;

  return base;
}

export default {
  id: 'pedropombeiro.forgekeeper',
  async setup(context) {
    const rpc = context.client.rpc(ForgeSessionRpc);
    const [feedback, setFeedback] = createSignal<InboxState>({ items: [], paused: false });
    const feedbackDirectory = () => currentPlace().directory;
    const reportedFeedbackErrors = new Map<string, string>();
    const feedbackLoader = createFeedbackLoader({
      load: (directory) => fetchFeedback(rpc, directory),
      changed: (directory, state) => {
        reportedFeedbackErrors.delete(directory);
        if (directory === feedbackDirectory()) setFeedback(state);
      },
      failed: (directory, reason) => {
        if (directory !== feedbackDirectory()) return;
        if (reportedFeedbackErrors.get(directory) === reason) return;

        reportedFeedbackErrors.set(directory, reason);
        context.ui.toast.show({
          message: `Could not load review feedback: ${reason}`,
          variant: 'error',
        });
      },
    });
    const loadFeedback = (directory = feedbackDirectory()) => feedbackLoader.reload(directory);

    const [version, setVersion] = createSignal(0);
    const connection = connectStatus(rpc, {
      clientID: clientID(),
      onChange: () => setVersion((value) => value + 1),
      heartbeat: () => void loadFeedback(),
    });
    const client = connection.client;

    const [movedDirectories, setMovedDirectories] = createSignal<Readonly<Record<string, string>>>(
      {},
    );

    // The displayed session can live in a different worktree than the one the
    // TUI started in, so resolve the directory from the session first.
    const directoryFor = (sessionID?: string) =>
      (sessionID
        ? (context.data.session.get(sessionID)?.location.directory ?? movedDirectories()[sessionID])
        : undefined) ??
      context.location?.directory ??
      context.data.location.default().directory;

    const placeFor = (sessionID?: string): Place => ({
      directory: directoryFor(sessionID),
      key: sessionID ?? HOME,
    });

    const currentPlace = () => {
      const route = context.ui.router.current();

      return placeFor(route.type === 'session' ? route.sessionID : undefined);
    };

    const snapshotOf = (place: Place): Snapshot => {
      version();
      return client.snapshot(place);
    };

    // `status: false` on a directory's server turns its footer and
    // commands off. Each directory has its own options.
    const enabledFor = (directory: string) => {
      version();
      return client.enabled(directory);
    };

    const forgeFor = (directory: string): ForgeKind | undefined => {
      version();
      return client.forge(directory);
    };

    const sessionForge = (place = currentPlace()): ForgeKind | undefined =>
      snapshotForge(snapshotOf(place), forgeFor(place.directory));

    const refresh = (place: Place) => client.refresh(place);

    const color = (tone: Tone) => {
      const feedback = context.theme.text.feedback;

      switch (tone) {
        case 'success':
          return feedback.success.base;
        case 'warning':
          return feedback.warning.base;
        case 'error':
          return feedback.error.base;
        default:
          return context.theme.text.muted;
      }
    };

    function Footer(props: { sessionID?: string }) {
      const place = createMemo(() => placeFor(props.sessionID), undefined, { equals: samePlace });

      createEffect(() => {
        const current = place();

        client.show(current);
        onCleanup(() => client.hide(current));
      });

      const snapshot = createMemo(() => snapshotOf(place()));
      const forge = createMemo(() => forgeFor(place().directory));
      const fullWidth = createMemo(() =>
        enabledFor(place().directory) ? segmentsWidth(footerSegments(snapshot(), forge())) : 0,
      );
      const [availableWidth, setAvailableWidth] = createSignal(0);
      const segments = createMemo(() =>
        responsiveFooterSegments(snapshot(), availableWidth(), forge()),
      );

      return (
        <Show when={fullWidth() > 0}>
          <box
            flexDirection="row"
            width={fullWidth()}
            flexShrink={1}
            minWidth={0}
            height={1}
            overflow="hidden"
            onSizeChange={function (this: BoxRenderable) {
              const width = this.width;

              queueMicrotask(() => setAvailableWidth(width));
            }}
          >
            <For each={segments()}>
              {(segment, index) => (
                <>
                  <Show when={index() > 0}>
                    <text wrapMode="none" flexShrink={0} fg={context.theme.text.muted}>
                      {' · '}
                    </text>
                  </Show>
                  <Show
                    when={segment.url}
                    fallback={
                      // Segments without a link of their own open the status dialog,
                      // which has the full detail behind the abbreviated indicator.
                      <text
                        wrapMode="none"
                        flexShrink={0}
                        fg={color(segment.tone)}
                        onMouseUp={() => showStatus(place())}
                      >
                        {segment.text}
                      </text>
                    }
                  >
                    {(url: () => string) => (
                      <text
                        wrapMode="none"
                        flexShrink={0}
                        fg={color(segment.tone)}
                        onMouseUp={() => openUrl(url())}
                      >
                        <u>{segment.text}</u>
                      </text>
                    )}
                  </Show>
                </>
              )}
            </For>
          </box>
        </Show>
      );
    }

    const openUrl = (url: string) => {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';

      void exec(opener, [url], process.cwd()).then((result) => {
        if (result.code !== 0)
          context.ui.toast.show({ message: `Could not open ${url}`, variant: 'error' });
      });
    };

    const requestsFor = (place: Place): ReviewRequest[] => {
      const lookup = snapshotOf(place).lookup;

      return lookup?.kind === 'found' ? lookup.requests : [];
    };

    // Commands explain why nothing happens when the place's server has status off.
    const statusOff = (place: Place) => {
      if (enabledFor(place.directory)) return false;

      context.ui.toast.show({
        message: `${requestNoun(sessionForge(place))} status is off in the plugin's options (status: false)`,
        variant: 'info',
      });
      return true;
    };

    function DetailField(props: { label: string; value: string; tone?: Tone; url?: string }) {
      const foreground = () => (props.tone ? color(props.tone) : context.theme.text.base);

      return (
        <text fg={context.theme.text.muted} onMouseUp={() => props.url && openUrl(props.url)}>
          {props.label}
          {': '}
          <span style={{ fg: foreground() }}>
            <Show when={props.url} fallback={<b>{props.value}</b>}>
              <u>
                <b>{props.value}</b>
              </u>
            </Show>
          </span>
        </text>
      );
    }

    function RequestDetails(props: {
      request: ReviewRequest;
      head?: string;
      canReviewThreads?: boolean;
    }) {
      const request = () => props.request;
      const traits = () => traitsOf(request());
      const review = () => automatedReview(request());

      return (
        <box gap={1} flexShrink={0}>
          <text fg={context.theme.text.base} onMouseUp={() => openUrl(request().url)}>
            <u>
              <b>
                {reference(request())} {request().title}
              </b>
            </u>
          </text>
          <Show
            when={mergeNextStep(request(), {
              canReviewThreads: props.canReviewThreads,
            })}
          >
            {(step: () => MergeNextStep) => (
              <DetailField
                label="Next step"
                value={step().detail}
                tone={step().tone}
                url={step().url}
              />
            )}
          </Show>
          <box flexShrink={0}>
            <DetailField
              label="State"
              value={request().state}
              tone={request().state === 'merged' ? 'success' : undefined}
            />
            <DetailField
              label="Target"
              value={`${request().targetProject} → ${request().targetBranch}`}
            />
            <DetailField
              label={traits().ci.charAt(0).toUpperCase() + traits().ci.slice(1)}
              value={request().pipeline?.label ?? 'none'}
              tone={pipelineTone(request().pipeline)}
              url={request().pipeline?.url}
            />
            <DetailField
              label="Unresolved threads"
              value={`${request().unresolvedThreads}${request().threadsComplete ? '' : '+'}`}
              tone={
                request().unresolvedThreads || !request().threadsComplete ? 'warning' : undefined
              }
            />
            <DetailField
              label="Draft"
              value={yesNo(request().draft)}
              tone={request().draft ? 'warning' : undefined}
            />
            <DetailField
              label="Conflicts"
              value={request().conflictsKnown ? yesNo(request().conflicts) : 'unknown'}
              tone={request().conflicts ? 'error' : undefined}
            />
          </box>
          <box flexShrink={0}>
            <text fg={context.theme.text.base}>
              <b>Review and approval</b>
            </text>
            <For each={traits().details(request())}>
              {(line) => {
                const separator = line.indexOf(': ');

                return separator < 0 ? (
                  <text fg={context.theme.text.base}>{line}</text>
                ) : (
                  <DetailField label={line.slice(0, separator)} value={line.slice(separator + 2)} />
                );
              }}
            </For>
            <Show when={review()}>
              {(value: () => NonNullable<ReturnType<typeof automatedReview>>) => (
                <DetailField
                  label={`${value().name} review`}
                  value={value().label}
                  tone={value().state === 'running' ? 'warning' : undefined}
                />
              )}
            </Show>
            <Show when={request().awaitingReviewers.length}>
              <DetailField
                label="Awaiting review"
                value={request()
                  .awaitingReviewers.map((username) => `@${username}`)
                  .join(', ')}
              />
            </Show>
          </box>
          <Show when={!request().reviewersComplete}>
            <text fg={color('warning')}>Reviewer list is partial</text>
          </Show>
          <Show when={props.head && request().headSha && props.head !== request().headSha}>
            <text fg={color('warning')}>
              Local HEAD differs from the {traits().noun} head commit (unpushed or not fetched)
            </text>
          </Show>
        </box>
      );
    }

    function StatusDetails(props: {
      snapshot: Snapshot;
      forge?: ForgeKind;
      items?: readonly FeedbackItem[];
    }) {
      const lookup = () => {
        const value = props.snapshot.lookup;

        return value?.kind === 'found' ? value : undefined;
      };

      const noun = () => requestNoun(snapshotForge(props.snapshot, props.forge));

      return (
        <box gap={1} flexShrink={0}>
          <Show
            when={lookup()}
            fallback={
              <text fg={props.snapshot.error ? color('error') : context.theme.text.muted}>
                {detailsMessage(props.snapshot, props.forge, props.items)}
              </text>
            }
          >
            {(found: () => Extract<Lookup, { kind: 'found' }>) => (
              <>
                <Show when={found().repository}>
                  {(repository: () => Repository) => (
                    <box flexShrink={0}>
                      <DetailField label="Repository" value={repository().source.path} />
                      <DetailField label="Branch" value={branchLabel(repository())} />
                    </box>
                  )}
                </Show>
                <Show when={!found().repository && found().sessionTarget}>
                  <DetailField label="Session target" value={found().sessionTarget!} />
                </Show>
                <For each={found().failed ?? []}>
                  {(failure) => (
                    <text fg={color('warning')}>
                      <b>Unavailable</b>
                      {'\n'}
                      {failure.url}
                      {'\n'}
                      {failure.reason}
                    </text>
                  )}
                </For>
                <Show when={found().requests.length === 0}>
                  <text fg={context.theme.text.muted}>No {noun()} status available.</text>
                </Show>
                <For each={newestRequestsFirst(found().requests)}>
                  {(request) => (
                    <RequestDetails
                      request={request}
                      head={found().repository?.head}
                      canReviewThreads={
                        props.items ? hasThreadReviewItem(props.items, request.url) : false
                      }
                    />
                  )}
                </For>
                <Show when={props.snapshot.error}>
                  {(error: () => NonNullable<Snapshot['error']>) => (
                    <text fg={color('error')}>
                      <b>Last refresh failed at {new Date(error().at).toLocaleTimeString()}</b>
                      {'\n'}
                      {error().message}
                    </text>
                  )}
                </Show>
                <Show when={props.snapshot.fetchedAt !== undefined}>
                  <text fg={context.theme.text.muted}>
                    Last fetched: {new Date(props.snapshot.fetchedAt!).toLocaleTimeString()}
                  </text>
                </Show>
              </>
            )}
          </Show>
        </box>
      );
    }

    function closeCleanedSessions(sessionIDs: readonly string[]) {
      if (!sessionIDs.length) return;

      const ids = new Set(sessionIDs);

      if (context.ui.tabs.enabled()) {
        for (const id of ids) context.ui.tabs.close(id);
      }

      const route = context.ui.router.current();

      if (route.type === 'session' && ids.has(route.sessionID)) {
        context.ui.router.navigate({ type: 'home' });
      }
    }

    function CleanupProgressDialog(props: {
      title: string;
      mode: 'scan' | 'cleanup';
      forge?: () => ForgeKind | undefined;
      progress: () => CleanupProgressEvent | undefined;
    }) {
      const [frame, setFrame] = createSignal(0);
      const timer = setInterval(() => {
        setFrame((index) => (index + 1) % SPINNER_FRAMES.length);
      }, 80);

      onCleanup(() => clearInterval(timer));

      return (
        <box height={5} paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
          <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={context.theme.text.base}>
              <b>{props.title}</b>
            </text>
            <text fg={context.theme.text.muted} onMouseUp={() => context.ui.dialog.clear()}>
              esc
            </text>
          </box>
          <box height={1} flexShrink={0}>
            <text wrapMode="none" fg={context.theme.text.muted}>
              {SPINNER_FRAMES[frame()]}{' '}
              {formatCleanupProgress(props.progress(), props.mode, props.forge?.())}
            </text>
          </box>
        </box>
      );
    }

    async function runSessionCleanup(
      directory: string,
      sessionIDs: string[],
      showProgressDialog = false,
    ): Promise<CleanupResult | undefined> {
      const scanID = nextScanID();
      const [progress, setProgress] = createSignal<CleanupProgressEvent | undefined>();
      const offProgress = rpc.events.on('cleanupProgress', (event) => {
        const data = event.data as CleanupProgress;

        if (data.scanID === scanID) setProgress(data);
      });
      let progressOpen = false;

      if (showProgressDialog) {
        progressOpen = true;
        context.ui.dialog.set({ size: 'medium', centered: true });
        context.ui.dialog.show(
          () => (
            <CleanupProgressDialog
              title="Clean up finished sessions"
              mode="cleanup"
              forge={() => forgeFor(directory)}
              progress={progress}
            />
          ),
          () => {
            progressOpen = false;
          },
        );
      }

      try {
        const archived: string[] = [];
        const alreadyArchived: string[] = [];
        const failed: CleanupResult['failed'][number][] = [];
        const sweptWorktrees: string[] = [];

        for (let i = 0; i < sessionIDs.length; i += 500) {
          const chunk = sessionIDs.slice(i, i + 500);
          const part = (await rpc.cleanupSessions(
            { sessionIDs: chunk, scanID, allowClientArchive: true },
            { location: { directory } },
          )) as CleanupResult;

          archived.push(...part.archived);
          alreadyArchived.push(...part.alreadyArchived);
          failed.push(...part.failed);
          if (part.sweptWorktrees) sweptWorktrees.push(...part.sweptWorktrees);
          const pendingClientArchive = part.needsClientArchive ?? [];

          if (pendingClientArchive.length > 0) {
            let checked = 0;
            const total = pendingClientArchive.length;

            setProgress({ phase: 'archiving', checked: 0, total });
            const clientArchived: string[] = [];

            await mapLimit(pendingClientArchive, 8, async (sessionID) => {
              try {
                await context.client.session.update({ sessionID, archived: true });
                clientArchived.push(sessionID);
              } catch (error) {
                failed.push({
                  sessionID,
                  reason: errorMessage(error),
                });
              } finally {
                checked++;
                setProgress({ phase: 'archiving', checked, total });
              }
            });
            if (clientArchived.length > 0) {
              const finalized = (await rpc.cleanupSessions(
                { sessionIDs: clientArchived, scanID, finalizeArchived: true },
                { location: { directory } },
              )) as CleanupResult;

              archived.push(...finalized.archived);
              alreadyArchived.push(...finalized.alreadyArchived);
              failed.push(...finalized.failed);
              if (finalized.sweptWorktrees) sweptWorktrees.push(...finalized.sweptWorktrees);
            }
          }
        }

        const result: CleanupResult = {
          archived,
          alreadyArchived,
          failed,
          ...(sweptWorktrees.length > 0 ? { sweptWorktrees: [...new Set(sweptWorktrees)] } : {}),
        };

        if (progressOpen) context.ui.dialog.clear();
        closeCleanedSessions([...result.archived, ...result.alreadyArchived]);
        if (result.archived.length > 0) {
          const count = result.archived.length;

          context.ui.toast.show({
            message:
              count === 1
                ? 'Archived 1 session and closed its tab.'
                : `Archived ${count} sessions and closed their tabs.`,
            variant: 'info',
          });
        } else if (result.alreadyArchived.length > 0 && result.failed.length === 0) {
          const count = result.alreadyArchived.length;

          context.ui.toast.show({
            message:
              count === 1
                ? 'Session was already archived.'
                : `${count} sessions were already archived.`,
            variant: 'info',
          });
        }

        if (result.failed.length > 0) {
          context.ui.toast.show({
            message: formatCleanupFailures(result.failed),
            variant: 'error',
          });
        }

        return result;
      } catch (error) {
        if (progressOpen) context.ui.dialog.clear();
        context.ui.toast.show({
          message: errorMessage(error),
          variant: 'error',
        });
        return undefined;
      } finally {
        offProgress();
      }
    }

    async function runWorktreeCleanup(
      directory: string,
      targets: readonly WorktreeCleanupCandidate[],
    ): Promise<WorktreeCleanupResult | undefined> {
      const removable = targets.filter((item) => item.removable);

      if (removable.length === 0) {
        context.ui.toast.show({
          message: 'Cannot remove worktree while a session is running in it.',
          variant: 'info',
        });
        return undefined;
      }

      if (removable.some(worktreeNeedsForceConfirm)) {
        const confirmed = await context.ui.dialog.select({
          title: formatWorktreeConfirmSummary(removable),
          options: [
            { title: 'Cancel', value: 'cancel' },
            {
              title:
                removable.length === 1 ? 'Remove worktree' : `Remove ${removable.length} worktrees`,
              value: 'remove',
            },
          ],
        });

        if (confirmed !== 'remove') return undefined;
      }

      try {
        const result = (await rpc.cleanupWorktrees(
          {
            directories: removable.map((item) => item.directory),
            allowClientArchive: true,
          },
          { location: { directory } },
        )) as WorktreeCleanupResult;
        const clientArchived: string[] = [];

        if (result.needsClientArchive?.length) {
          await mapLimit(result.needsClientArchive, 8, async (sessionID) => {
            try {
              await context.client.session.update({ sessionID, archived: true });
              clientArchived.push(sessionID);
            } catch {
              // Best effort: the worktree itself is already removed.
            }
          });
        }

        const allArchivedSessions = [...result.archivedSessions, ...clientArchived];

        closeCleanedSessions(allArchivedSessions);
        if (result.removed.length > 0) {
          const count = result.removed.length;

          context.ui.toast.show({
            message:
              count === 1
                ? 'Removed 1 Forgekeeper worktree.'
                : `Removed ${count} Forgekeeper worktrees.`,
            variant: 'info',
          });
        }

        if (result.failed.length > 0) {
          context.ui.toast.show({
            message: formatWorktreeCleanupFailures(result.failed),
            variant: 'error',
          });
        }

        return { ...result, archivedSessions: allArchivedSessions };
      } catch (error) {
        context.ui.toast.show({
          message: errorMessage(error),
          variant: 'error',
        });
        return undefined;
      }
    }

    function StatusDialog(props: { place: Place }) {
      const [terminalHeight, setTerminalHeight] = createSignal(context.renderer.height);
      const onResize = () => setTerminalHeight(context.renderer.height);

      context.renderer.on('resize', onResize);
      onCleanup(() => context.renderer.off('resize', onResize));
      // Leave room for the dialog host, title, gaps, footer, and padding.
      // A maxHeight alone lets the scrollbox's content grow the dialog.
      const contentHeight = createMemo(() =>
        Math.max(1, Math.min(24, Math.floor(terminalHeight() * 0.6) - 5)),
      );
      const snapshot = createMemo(() => snapshotOf(props.place));
      const defaultForge = createMemo(() => forgeFor(props.place.directory));
      const noun = createMemo(() => requestNoun(snapshotForge(snapshot(), defaultForge())));
      const issueOnly = createMemo(() => {
        const lookup = snapshot().lookup;

        return lookup?.kind === 'none' && !lookup.explicitTarget && !!lookup.issues?.length;
      });
      const items = createMemo(() =>
        props.place.directory === feedbackDirectory()
          ? sessionItems(feedback(), props.place.key === HOME ? undefined : props.place.key)
          : [],
      );
      const canCleanup = createMemo(() => props.place.key !== HOME && !!cleanupReadyOf(snapshot()));
      const [cleaning, setCleaning] = createSignal(false);
      const reload = () => {
        if (!snapshot().loading) void refresh(props.place);
      };

      const cleanSession = () => {
        if (!canCleanup() || cleaning()) return;

        setCleaning(true);
        context.ui.dialog.clear();
        void runSessionCleanup(props.place.directory, [props.place.key]);
      };

      const availableActions = createMemo<readonly StatusDialogAction[]>(() =>
        canCleanup() ? ['close', 'cleanup', 'refresh'] : ['close', 'refresh'],
      );
      const [activeAction, setActiveAction] = createSignal<StatusDialogAction>('refresh');

      createEffect(() => {
        if (!availableActions().includes(activeAction())) {
          setActiveAction('refresh');
        }
      });
      const stepAction = (delta: 1 | -1) =>
        setActiveAction((current) => {
          const actions = availableActions().filter(
            (action) => !(action === 'refresh' && snapshot().loading),
          );
          const index = actions.indexOf(current);
          const next = index < 0 ? 0 : (index + delta + actions.length) % actions.length;

          return actions[next] ?? 'close';
        });
      const close = () => context.ui.dialog.clear();
      const runDialogAction = (action: StatusDialogAction) => {
        switch (action) {
          case 'refresh':
            reload();
            break;
          case 'cleanup':
            cleanSession();
            break;
          case 'close':
            close();
            break;
        }
      };

      const actionColor = (disabled: boolean, active: boolean) => {
        if (disabled) return context.theme.text.action.primary.disabled;
        if (active) return context.theme.text.action.primary.focused;

        return context.theme.text.muted;
      };

      context.keymap.layer(() => ({
        mode: 'modal',
        commands: [
          {
            id: 'forge.review.status.refresh',
            bind: 'ctrl+r',
            enabled: () => !snapshot().loading,
            run: reload,
          },
          {
            id: 'forge.review.status.cleanup',
            bind: 'ctrl+d',
            enabled: () => canCleanup() && !cleaning(),
            run: cleanSession,
          },
          { bind: 'tab', title: 'Next dialog action', run: () => stepAction(1) },
          { bind: 'shift+tab', title: 'Previous dialog action', run: () => stepAction(-1) },
          { bind: 'left', title: 'Previous dialog action', run: () => stepAction(-1) },
          { bind: 'right', title: 'Next dialog action', run: () => stepAction(1) },
          {
            bind: 'return',
            title: 'Activate dialog action',
            run: () => runDialogAction(activeAction()),
          },
        ],
      }));

      return (
        <box
          height={contentHeight() + 5}
          paddingLeft={2}
          paddingRight={2}
          paddingBottom={1}
          gap={1}
        >
          <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
            <text fg={context.theme.text.base}>
              <b>{issueOnly() ? 'Issue status' : `${noun()} status`}</b>
            </text>
            <text fg={context.theme.text.muted} onMouseUp={close}>
              esc
            </text>
          </box>
          <scrollbox
            height={contentHeight()}
            minHeight={1}
            flexShrink={0}
            scrollX={false}
            contentOptions={{ flexShrink: 0 }}
          >
            <StatusDetails snapshot={snapshot()} forge={defaultForge()} items={items()} />
          </scrollbox>
          <box height={1} flexShrink={0} flexDirection="row" justifyContent="flex-end">
            <For each={availableActions()}>
              {(action) => {
                const disabled = () =>
                  (action === 'refresh' && snapshot().loading) ||
                  (action === 'cleanup' && cleaning());
                const active = () => activeAction() === action && !disabled();

                return (
                  <box
                    paddingLeft={1}
                    paddingRight={1}
                    flexShrink={0}
                    backgroundColor={
                      active() ? context.theme.background.action.primary.focused : undefined
                    }
                    onMouseMove={() => {
                      if (!disabled()) setActiveAction(action);
                    }}
                    onMouseUp={() => {
                      if (disabled()) return;

                      setActiveAction(action);
                      runDialogAction(action);
                    }}
                  >
                    <text wrapMode="none" fg={actionColor(disabled(), active())}>
                      {statusActionLabel(action, snapshot().loading)}
                    </text>
                  </box>
                );
              }}
            </For>
          </box>
        </box>
      );
    }

    function showStatus(place = currentPlace()) {
      if (statusOff(place)) return;

      void refresh(place);
      void loadFeedback(place.directory);
      context.ui.dialog.set({ size: 'large', centered: true });
      context.ui.dialog.show(() => <StatusDialog place={place} />);
    }

    async function showFeedback(place = currentPlace(), resumeIndex?: number) {
      const directory = place.directory;

      reportedFeedbackErrors.delete(directory);
      const state = await loadFeedback(directory);

      if (!state) {
        if (!reportedFeedbackErrors.has(directory)) {
          context.ui.toast.show({
            message: 'Could not load review feedback. Try again.',
            variant: 'error',
          });
        }

        return;
      }

      const items = sortFeedbackItems(sessionItems(state, place.key || undefined));
      const readItems = items.filter((item) => item.read);
      const triggerAct = async (id: string, retry = false) => {
        const item = items.find((entry) => entry.id === id);

        if (!item || !canActOnFeedback(item)) return;

        const needsRetry =
          retry || item.automation?.state === 'completed' || item.automation?.state === 'failed';

        if (needsRetry) {
          const confirmed = await context.ui.dialog.select({
            title: 'Retry may repeat earlier changes. Inspect the session first.',
            options: [
              { title: 'Cancel', value: 'cancel' },
              { title: 'Retry feedback work', value: 'retry' },
            ],
          });

          if (confirmed !== 'retry') return;
        }

        const threadReview = isMergeBlocked(item);

        context.ui.dialog.clear();
        context.ui.toast.show({
          message: threadReview
            ? 'Requesting a review of the blocking threads…'
            : 'Submitting feedback work…',
          variant: 'info',
        });
        try {
          const updated = (await rpc.actOnFeedback(
            { id, ...(needsRetry ? { retry: true } : {}) },
            { location: { directory } },
          )) as InboxState;
          const attempt = updated.items.find((entry) => entry.id === id)?.automation;

          if (attempt?.state === 'skipped' || attempt?.state === 'failed') {
            if (directory === feedbackDirectory()) void loadFeedback(directory);
            context.ui.toast.show({
              message:
                attempt.reason ?? 'Feedback work could not start. See the session for details.',
              variant: 'error',
            });
            return;
          }

          if (threadReview) {
            if (directory === feedbackDirectory()) void loadFeedback(directory);
            if (!context.ui.tabs.enabled() || !context.ui.tabs.focus(item.sessionID)) {
              context.ui.router.navigate({ type: 'session', sessionID: item.sessionID });
            }
          } else {
            void showFeedback();
          }

          context.ui.toast.show({
            message: threadReview
              ? 'Thread review submitted. Follow its progress in this session.'
              : 'Feedback work submitted.',
            variant: 'info',
          });
        } catch (error) {
          context.ui.toast.show({
            message: `Could not start feedback work: ${errorMessage(error)}`,
            variant: 'error',
          });
        }
      };

      const triggerSummarize = async (id: string) => {
        context.ui.dialog.clear();
        try {
          await rpc.summarizeFeedback({ id }, { location: { directory } });
          context.ui.toast.show({
            message: 'Summarizing the update in its session, without tools.',
            variant: 'info',
          });
        } catch (error) {
          context.ui.toast.show({
            message: `Could not summarize: ${errorMessage(error)}`,
            variant: 'error',
          });
        }
      };

      const triggerAcknowledge = async (id: string) => {
        try {
          await rpc.acknowledgeFeedback({ id }, { location: { directory } });
          context.ui.dialog.clear();
          void showFeedback(
            place,
            items.findIndex((item) => item.id === id),
          );
        } catch (error) {
          context.ui.toast.show({
            message: `Could not acknowledge feedback: ${errorMessage(error)}`,
            variant: 'error',
          });
        }
      };

      const inboxForge =
        forgeScope(items.map((item) => parseReference(item.url)?.ref.forge)) ?? sessionForge(place);
      const allActionable = listAllowsAct(items);
      const firstThreadReview = items.find(canReviewBlockingThreads);
      const selected = await context.ui.dialog.select({
        title: `Review feedback and ${requestNoun(inboxForge)} updates${state.paused ? ' (monitoring paused)' : ''}`,
        current:
          resumeIndex === undefined
            ? firstThreadReview?.id
            : items[Math.min(resumeIndex, items.length - 1)]?.id,
        options: items.map((item) => ({
          title: canReviewBlockingThreads(item) ? `🚧 ${item.title}` : item.title,
          description: feedbackItemDescription(item),
          value: item.id,
        })),
        actions: [
          ...(allActionable || firstThreadReview
            ? [
                {
                  bind: 'ctrl+a',
                  title: allActionable ? 'Act on feedback' : 'Review blocking threads',
                  onTrigger: (id: string) => {
                    const item = items.find((entry) => entry.id === id);

                    if (item && (allActionable || canReviewBlockingThreads(item))) {
                      void triggerAct(id);
                    } else {
                      context.ui.toast.show({
                        message: 'Select the update about unresolved blocking threads first.',
                        variant: 'info',
                      });
                    }
                  },
                },
              ]
            : []),
          ...(allActionable
            ? [
                {
                  bind: 'ctrl+t',
                  title: 'Retry feedback work',
                  onTrigger: (id: string) => void triggerAct(id, true),
                },
              ]
            : []),
          {
            bind: 'ctrl+d',
            title: 'Acknowledge',
            onTrigger: (id) => void triggerAcknowledge(id),
          },
          {
            bind: 'ctrl+r',
            title: 'Summarize in session',
            onTrigger: (id) => void triggerSummarize(id),
          },
          {
            bind: 'ctrl+u',
            title: 'Mark all as read',
            selection: 'none',
            onTrigger: () =>
              void (async () => {
                try {
                  await rpc.markFeedbackRead(
                    { ids: items.map((item) => item.id) },
                    { location: { directory } },
                  );
                  context.ui.dialog.clear();
                  void showFeedback();
                } catch (error) {
                  context.ui.toast.show({
                    message: `Could not mark feedback as read: ${errorMessage(error)}`,
                    variant: 'error',
                  });
                }
              })(),
          },
          ...(readItems.length > 0
            ? [
                {
                  bind: 'ctrl+x',
                  title: `Acknowledge read (${readItems.length})`,
                  selection: 'none' as const,
                  onTrigger: async () => {
                    const snapshotIDs = readItems.map((item) => item.id);
                    const activeAutomation = readItems.filter(
                      (item) =>
                        item.automation?.state === 'queued' || item.automation?.state === 'running',
                    ).length;
                    const countLabel = `${snapshotIDs.length} read update${snapshotIDs.length === 1 ? '' : 's'}`;
                    const warning =
                      activeAutomation > 0
                        ? ` (${activeAutomation} with queued or running automation)`
                        : '';
                    const confirmed = await context.ui.dialog.select({
                      title: `Acknowledge ${countLabel}${warning}?`,
                      options: [
                        { title: 'Cancel', value: 'cancel' },
                        {
                          title: `Acknowledge read (${snapshotIDs.length})`,
                          value: 'acknowledge',
                        },
                      ],
                    });

                    if (confirmed !== 'acknowledge') {
                      void showFeedback();
                      return;
                    }

                    try {
                      await rpc.acknowledgeFeedback(
                        { ids: snapshotIDs },
                        { location: { directory } },
                      );
                      context.ui.dialog.clear();
                      void showFeedback();
                    } catch (error) {
                      context.ui.toast.show({
                        message: `Could not acknowledge feedback: ${errorMessage(error)}`,
                        variant: 'error',
                      });
                    }
                  },
                },
              ]
            : []),
          {
            bind: 'ctrl+s',
            title: state.paused ? 'Enable feedback inbox' : 'Pause monitoring',
            selection: 'none',
            onTrigger: () =>
              void (async () => {
                try {
                  await rpc.pauseFeedback({ paused: !state.paused }, { location: { directory } });
                  context.ui.dialog.clear();
                  void showFeedback();
                } catch (error) {
                  context.ui.toast.show({
                    message: `Could not update feedback monitoring: ${errorMessage(error)}`,
                    variant: 'error',
                  });
                }
              })(),
          },
        ],
      });
      const item = items.find((entry) => entry.id === selected);

      if (!item) return;

      const canReviewThreads = canReviewBlockingThreads(item);
      const reviewThreads = 'review-blocking-threads';
      const link = await context.ui.dialog.select({
        title: item.title,
        options: [
          ...(canReviewThreads
            ? [
                {
                  title: 'Review blocking threads',
                  description:
                    'Start a session turn to resolve threads that need no further action.',
                  value: reviewThreads,
                },
              ]
            : []),
          ...linkOptions(item),
        ],
        actions: [
          ...(canActOnFeedback(item)
            ? [
                {
                  bind: 'ctrl+a',
                  title: canReviewThreads ? 'Review blocking threads' : 'Act on feedback',
                  selection: 'none' as const,
                  onTrigger: () => void triggerAct(item.id, false),
                },
                {
                  bind: 'ctrl+t',
                  title: 'Retry feedback work',
                  selection: 'none' as const,
                  onTrigger: () => void triggerAct(item.id, true),
                },
              ]
            : []),
          {
            bind: 'ctrl+r',
            title: 'Summarize in session',
            selection: 'none',
            onTrigger: () => void triggerSummarize(item.id),
          },
          {
            bind: 'ctrl+d',
            title: 'Acknowledge',
            selection: 'none',
            onTrigger: () => void triggerAcknowledge(item.id),
          },
        ],
      });

      if (link === reviewThreads) await triggerAct(item.id);
      else if (link) openUrl(link);
    }

    async function openRequest() {
      const place = currentPlace();

      if (statusOff(place)) return;

      let requests = requestsFor(place);

      if (requests.length === 0) {
        await refresh(place);
        requests = requestsFor(place);
      }

      if (requests.length === 0) {
        context.ui.toast.show({
          message: `No ${requestNoun(sessionForge(place))} for this session`,
          variant: 'info',
        });
        return;
      }

      if (requests.length === 1) return openUrl(requests[0].url);

      const forge = forgeScope(requests.map((mr) => mr.forge));
      const url = await context.ui.dialog.select({
        title: `Open ${requestNoun(forge)}`,
        actions: [
          {
            bind: 'ctrl+w',
            title: 'Close',
            side: 'right',
            selection: 'none',
            onTrigger: () => context.ui.dialog.clear(),
          },
        ],
        options: requests.map((mr) => ({
          title: `${reference(mr)} ${mr.title}`,
          value: mr.url,
          description: mr.targetProject,
        })),
      });

      if (url) openUrl(url);
    }

    let activeCleanupScan: AbortController | undefined;

    async function showCleanup(prefetched?: CleanupScanResult, targetDirectory?: string) {
      const directory = targetDirectory ?? currentPlace().directory;

      if (statusOff({ directory, key: HOME })) return;

      activeCleanupScan?.abort();
      let scan = prefetched;

      if (!scan) {
        const scanID = nextScanID();
        const controller = new AbortController();

        activeCleanupScan = controller;
        const [progress, setProgress] = createSignal<CleanupProgressEvent | undefined>();
        const offProgress = rpc.events.on('cleanupProgress', (event) => {
          const data = event.data as CleanupProgress;

          if (data.scanID === scanID) setProgress(data);
        });
        let transitioning = false;
        let progressOpen = true;

        context.ui.dialog.set({ size: 'medium', centered: true });
        context.ui.dialog.show(
          () => (
            <CleanupProgressDialog
              title="Clean up finished sessions"
              mode="scan"
              forge={() => forgeFor(directory)}
              progress={progress}
            />
          ),
          () => {
            progressOpen = false;
            if (!transitioning) controller.abort();
          },
        );
        try {
          scan = (await rpc.cleanupCandidates(
            { scanID },
            { location: { directory }, signal: controller.signal },
          )) as CleanupScanResult;
        } catch (error) {
          offProgress();
          if (activeCleanupScan === controller) activeCleanupScan = undefined;
          if (controller.signal.aborted) return;

          transitioning = true;
          if (progressOpen) context.ui.dialog.clear();
          context.ui.toast.show({
            message: errorMessage(error),
            variant: 'error',
          });
          return;
        }

        offProgress();
        if (activeCleanupScan === controller) activeCleanupScan = undefined;
        if (controller.signal.aborted) return;

        if (!scan.enabled) {
          transitioning = true;
          if (progressOpen) context.ui.dialog.clear();
          context.ui.toast.show({
            message: `${requestNoun(forgeFor(directory))} status is off. Enable options.status in opencode.json to use this command.`,
            variant: 'info',
          });
          return;
        }

        if (!scan.candidates.length && !(scan.worktrees?.length ?? 0)) {
          transitioning = true;
          if (progressOpen) context.ui.dialog.clear();
          context.ui.toast.show({
            message: emptyCleanupMessage(scan.skippedErrors, forgeFor(directory)),
            variant: 'info',
          });
          return;
        }

        transitioning = true;
      } else if (!scan.candidates.length && !(scan.worktrees?.length ?? 0)) {
        return;
      }

      const worktrees = scan.worktrees ?? [];
      const removableWorktrees = worktrees.filter((item) => item.removable);
      const openTabIDs = new Set(
        context.ui.tabs.enabled() ? context.ui.tabs.list().map((tab) => tab.sessionID) : [],
      );
      const directories = new Set(scan.candidates.map((candidate) => candidate.directory));
      const multiWorktree = directories.size > 1;
      const hasWorktrees = worktrees.length > 0;

      context.ui.dialog.set({ size: 'large', centered: true });
      queueMicrotask(() => context.ui.dialog.set({ size: 'large', centered: true }));
      const sessionOptionCategory = (sessionDirectory: string): string | undefined => {
        if (multiWorktree) return worktreeLabel(sessionDirectory);
        if (hasWorktrees) return 'Finished sessions';

        return undefined;
      };

      const sessionOptions = scan.candidates.map((candidate) => {
        const category = sessionOptionCategory(candidate.directory);

        return {
          title: candidate.title,
          description: formatCleanupSubtitle(candidate),
          ...(openTabIDs.has(candidate.sessionID) ? { footer: 'open tab' } : {}),
          ...(category ? { category } : {}),
          value: `session:${candidate.sessionID}`,
        };
      });
      const worktreeOptions = worktrees.map((worktree) => ({
        title: worktree.name,
        description: formatWorktreeCleanupSubtitle(worktree),
        ...(worktree.removable ? {} : { footer: 'busy' }),
        category: 'Forgekeeper worktrees',
        value: `worktree:${worktree.directory}`,
      }));
      const reopenIfRemaining = (next: CleanupScanResult) => {
        if (next.candidates.length > 0 || (next.worktrees?.length ?? 0) > 0) {
          void showCleanup(next, directory);
        }
      };

      const actions = [
        ...(scan.candidates.length > 0
          ? [
              {
                bind: 'ctrl+a',
                title: hasWorktrees
                  ? `Clean up sessions (${scan.candidates.length})`
                  : `Clean up all (${scan.candidates.length})`,
                selection: 'none' as const,
                onTrigger: async () => {
                  context.ui.dialog.clear();
                  const result = await runSessionCleanup(
                    directory,
                    scan.candidates.map((candidate) => candidate.sessionID),
                    true,
                  );
                  const doneIDs = [...(result?.archived ?? []), ...(result?.alreadyArchived ?? [])];
                  const next = applySessionCleanupToScan(scan, doneIDs, result?.sweptWorktrees);

                  reopenIfRemaining(next);
                },
              },
            ]
          : []),
        ...(removableWorktrees.length > 0
          ? [
              {
                bind: 'ctrl+w',
                title: `Remove worktrees (${removableWorktrees.length})`,
                selection: 'none' as const,
                onTrigger: async () => {
                  context.ui.dialog.clear();
                  const result = await runWorktreeCleanup(directory, removableWorktrees);
                  const next = result
                    ? applyWorktreeCleanupToScan(scan, result.removed, result.archivedSessions)
                    : scan;

                  reopenIfRemaining(next);
                },
              },
            ]
          : []),
        {
          bind: 'ctrl+o',
          title: 'Open session',
          onTrigger: (selectedValue: string) => {
            if (selectedValue.startsWith('session:')) {
              const sessionID = selectedValue.slice('session:'.length);

              context.ui.dialog.clear();
              if (context.ui.tabs.enabled() && context.ui.tabs.focus(sessionID)) return;

              context.ui.router.navigate({ type: 'session', sessionID });
              return;
            }

            if (selectedValue.startsWith('worktree:')) {
              const dir = selectedValue.slice('worktree:'.length);
              const target = worktrees.find((item) => item.directory === dir);
              const sessionID = target?.extraSessions[0]?.sessionID ?? target?.linkedSessionIDs[0];

              if (!sessionID) return;

              context.ui.dialog.clear();
              if (context.ui.tabs.enabled() && context.ui.tabs.focus(sessionID)) return;

              context.ui.router.navigate({ type: 'session', sessionID });
            }
          },
        },
        {
          bind: 'ctrl+r',
          title: 'Refresh',
          selection: 'none' as const,
          onTrigger: () => {
            context.ui.dialog.clear();
            void showCleanup(undefined, directory);
          },
        },
      ];
      const selected = await context.ui.dialog.select({
        title: cleanupDialogTitle(scan.skippedErrors, hasWorktrees),
        options: [...sessionOptions, ...worktreeOptions],
        actions,
      });

      if (!selected) return;

      if (selected.startsWith('session:')) {
        const sessionID = selected.slice('session:'.length);
        const result = await runSessionCleanup(directory, [sessionID]);
        const doneIDs = [...(result?.archived ?? []), ...(result?.alreadyArchived ?? [])];

        if (doneIDs.length > 0) {
          reopenIfRemaining(applySessionCleanupToScan(scan, doneIDs, result?.sweptWorktrees));
        }

        return;
      }

      if (selected.startsWith('worktree:')) {
        const dir = selected.slice('worktree:'.length);
        const target = worktrees.find((item) => item.directory === dir);

        if (!target) return;

        const result = await runWorktreeCleanup(directory, [target]);
        const next = result
          ? applyWorktreeCleanupToScan(scan, result.removed, result.archivedSessions)
          : scan;

        reopenIfRemaining(next);
      }
    }

    context.ui.slot({
      append: 'session.composer.top',
      render: (input) => {
        const place = () => placeFor(input.sessionID);
        const ready = () =>
          enabledFor(place().directory) ? cleanupReadyOf(snapshotOf(place())) : undefined;

        return (
          <Show when={ready()}>
            {(value: () => NonNullable<ReturnType<typeof ready>>) => (
              <box paddingLeft={1} paddingRight={1} height={1} flexShrink={0}>
                <text
                  wrapMode="none"
                  fg={color('success')}
                  onMouseUp={() => void showCleanup(undefined, place().directory)}
                >
                  ✓ {value().reason} — run <b>/forge-cleanup</b> to archive this session
                </text>
              </box>
            )}
          </Show>
        );
      },
    });

    context.ui.slot({
      append: 'prompt.footer.status',
      render: (input) => <Footer sessionID={input.sessionID} />,
    });

    context.ui.slot({
      append: 'app',
      render: () => {
        createEffect(() => {
          const directory = feedbackDirectory();

          setFeedback({ items: [], paused: false });
          void loadFeedback(directory);
        });
        context.keymap.layer(() => ({
          mode: 'global',
          commands: [
            {
              id: 'forge.review.feedback',
              title: 'Show pending review feedback',
              description: 'Reload the review updates inbox and show its actions',
              group: 'Forge',
              palette: true,
              slash: { name: 'forge-feedback' },
              run: () => showFeedback(),
            },
            {
              id: 'forge.review.status',
              title: `Show ${requestNoun(sessionForge())} status`,
              description: 'Refresh the session and show the status of its tracked requests',
              group: 'Forge',
              palette: true,
              slash: { name: 'forge-status', aliases: ['mr-status', 'pr-status'] },
              run: () => showStatus(),
            },
            {
              id: 'forge.review.open',
              title: `Open ${requestNoun(sessionForge())} in browser`,
              description: 'Open the tracked PR/MR in the browser, choosing between several',
              group: 'Forge',
              palette: true,
              slash: { name: 'forge-open', aliases: ['mr-open', 'pr-open'] },
              run: openRequest,
            },
            {
              id: 'forge.review.cleanup',
              title: 'Clean up finished sessions',
              description: 'Archive finished sessions and remove leftover Forgekeeper worktrees',
              group: 'Forge',
              palette: true,
              slash: { name: 'forge-cleanup', aliases: ['mr-cleanup', 'pr-cleanup'] },
              run: () => showCleanup(),
            },
          ],
        }));
        return null;
      },
    });

    context.ui.slot({
      append: 'prompt.footer.status',
      render: (input) => {
        const text = () => feedbackFooter(feedback(), input.sessionID);

        return (
          <Show when={text()}>
            <text fg={context.theme.text.muted} onMouseUp={() => void showFeedback()}>
              {text()}
            </text>
          </Show>
        );
      },
    });

    const stops = [
      context.data.on('session.moved', (event) => {
        const sessionID = event.data.sessionID;
        const directory = event.data.location.directory;

        setMovedDirectories((current) =>
          current[sessionID] === directory ? current : { ...current, [sessionID]: directory },
        );
        client.move(sessionID, directory);
      }),
      context.data.on('session.deleted', (event) => {
        const sessionID = event.data.sessionID;

        setMovedDirectories((current) => {
          if (!(sessionID in current)) return current;

          const next = { ...current };

          delete next[sessionID];
          return next;
        });
      }),
      rpc.events.on('sessionsCleanedUp', (event) => {
        const { sessionIDs, archive } = event.data as EventData<'sessionsCleanedUp'>;

        closeCleanedSessions(sessionIDs);
        if (archive) {
          for (const sessionID of sessionIDs) {
            void context.client.session.update({ sessionID, archived: true }).catch(() => {});
          }
        }
      }),
      rpc.events.on('feedbackChanged', (event) => {
        const { directory } = event.data as EventData<'feedbackChanged'>;

        if (directory === feedbackDirectory()) void loadFeedback(directory);
      }),
      rpc.events.on('notice', (event) =>
        showNotice(event.data as EventData<'notice'>, {
          hasShown: (sessionID) =>
            client.hasShown(sessionID) || event.location?.directory === feedbackDirectory(),
          openTab: (sessionID) => context.ui.tabs.open(sessionID),
          toast: context.ui.toast.show,
        }),
      ),
    ];

    return () => {
      for (const stop of stops) stop();
      connection.dispose();
    };
  },
} satisfies Plugin.Definition;
