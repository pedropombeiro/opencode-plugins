/** @jsxImportSource solid-js */
// The desktop app's part. Like the terminal part, it leases the sessions it
// shows so the server watches them, and renders what the server sends: a
// composer pill, side panels for the status and the inbox, commands, and the
// server's notices as toasts.
import {
  Command,
  ComposerPill,
  createKeyed,
  Panel,
  Plugin,
  Slot,
  Style,
  type ComposerPillView,
  type MountedSession,
  type PanelTab,
  type ServerRef,
} from '@opencode/plugin/gui';
import { createEffect, createMemo, createSignal, For, mapArray, onCleanup, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { errorMessage } from '../../_shared/src/index.ts';
import { automatedReview } from './automated-review-watch';
import {
  clientID,
  createFeedbackLoader,
  createLiveStatus,
  createProbeCooldown,
  loadFeedback,
  probeForgekeeper,
  type ForgeRpcClient,
} from './client-core';
import {
  canActOnFeedback,
  canReviewBlockingThreads,
  feedbackFooter,
  feedbackTime,
  formatFeedbackProgress,
  linkOptions,
  sessionItems,
  sortFeedbackItems,
  type FeedbackItem,
  type InboxState,
} from './feedback-inbox';
import { yesNo, type ForgeKind, type ReviewRequest } from './forge';
import { forgeScope, reference, requestNoun, requestPlural, traitsOf } from './forges';
import {
  detailsMessage,
  hasThreadReviewItem,
  mergeNextStep,
  newestRequestsFirst,
  pipelineTone,
  type MergeNextStep,
  type Tone,
} from './format';
import { statusPill } from './gui-status';
import { mapLimit } from './limit';
import { showNotice } from './notice';
import { ForgeSessionRpc, isRpcUnavailable, type CleanupProgress, type EventData } from './rpc';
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
  type CleanupCandidate,
  type CleanupProgressEvent,
  type CleanupResult,
  type CleanupScanResult,
  type WorktreeCleanupCandidate,
  type WorktreeCleanupResult,
} from './session-cleanup';
import type { Place } from './status-client';
import type { Repository } from './git';
import { snapshotForge, type Lookup, type Snapshot } from './store';

const CSS = `
.forgekeeper-panel { display: flex; flex-direction: column; gap: 12px; padding: 12px 16px; overflow-y: auto; height: 100%; font-size: 13px; line-height: 1.5; color: var(--v2-text-text-base); }
.forgekeeper-panel header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.forgekeeper-panel h2 { font-size: 13px; font-weight: 600; margin: 0; }
.forgekeeper-panel section { display: flex; flex-direction: column; gap: 2px; }
.forgekeeper-panel .fk-card { border: 1px solid var(--v2-border-border-muted); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
.forgekeeper-panel .fk-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.forgekeeper-panel .fk-muted, .fk-cleanup-dialog .fk-muted { color: var(--v2-text-text-muted); }
.forgekeeper-panel .fk-label, .fk-cleanup-dialog .fk-label { color: var(--v2-text-text-muted); }
.forgekeeper-panel .fk-success, .fk-cleanup-dialog .fk-success { color: var(--v2-state-fg-success); }
.forgekeeper-panel .fk-warning, .fk-cleanup-dialog .fk-warning { color: var(--v2-state-fg-warning); }
.forgekeeper-panel .fk-error, .fk-cleanup-dialog .fk-error { color: var(--v2-state-fg-danger); }
.forgekeeper-panel a { color: var(--v2-text-text-accent); cursor: pointer; text-decoration: underline; }
.forgekeeper-panel .fk-pre { white-space: pre-wrap; }
.fk-cleanup-dialog { display: flex; flex-direction: column; gap: 10px; font-size: 13px; color: var(--v2-text-text-base); }
.fk-cleanup-list { display: flex; flex-direction: column; gap: 2px; max-height: 360px; overflow-y: auto; }
.fk-cleanup-group { font-size: 11px; font-weight: 600; color: var(--v2-text-text-muted); padding: 6px 4px 2px; }
.fk-cleanup-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 6px 4px; border-top: 1px solid var(--v2-border-border-muted); }
.fk-cleanup-row:first-child { border-top: none; }
.fk-cleanup-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.fk-cleanup-title { cursor: pointer; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fk-cleanup-title:hover { text-decoration: underline; }
.fk-cleanup-meta { font-size: 12px; color: var(--v2-text-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fk-cleanup-footer { display: flex; align-items: center; gap: 8px; }
.fk-cleanup-confirm { border: 1px solid var(--v2-border-border-muted); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
.fk-cleanup-confirm-actions { display: flex; gap: 6px; justify-content: flex-end; }
`;

const STATUS_TAB = 'status';
const FEEDBACK_TAB = 'feedback';
const EMPTY: InboxState = { items: [], paused: false };
let nextGuiScanSeq = 0;
const nextGuiScanID = () => `gui-cleanup-${Date.now()}-${++nextGuiScanSeq}`;

function toneClass(tone?: Tone): string | undefined {
  switch (tone) {
    case 'success':
      return 'fk-success';
    case 'warning':
      return 'fk-warning';
    case 'error':
      return 'fk-error';
    case 'muted':
      return 'fk-muted';
    default:
      return undefined;
  }
}

type ForgeRpc = ForgeRpcClient &
  Record<string, (input: object, options: object) => Promise<unknown>>;

interface ServerForge {
  readonly id: string;
  readonly builtin: boolean;
  readonly connection: ReturnType<typeof createLiveStatus>;
  readonly feedback: ReturnType<typeof createFeedbackLoader>;
  readonly inboxes: Record<string, InboxState>;
  readonly inboxErrors: Record<string, string | undefined>;
  client(): ServerRef['client'];
  rpc(): ForgeRpc;
  isSupported(): boolean;
  setSupported(value: boolean): void;
  dispose(): void;
}

interface CleanupTarget {
  server: ServerRef;
  directory: string;
}

const toForgeRpc = (client: ServerRef['client']): ForgeRpc =>
  client.rpc(ForgeSessionRpc) as unknown as ForgeRpc;

export default Plugin.define({
  setup(ctx) {
    ctx.add(Style, CSS);
    const at = (directory: string) => ({ location: { directory } });

    const [version, setVersion] = createSignal(0);
    const bump = () => setVersion((value) => value + 1);
    const servers = new Map<string, ServerForge>();
    const probeCooldown = createProbeCooldown();

    function serverFor(ref: ServerRef): ServerForge {
      const existing = servers.get(ref.id);

      if (existing) return existing;

      const [inboxes, setInboxes] = createStore<Record<string, InboxState>>({});
      const [inboxErrors, setInboxErrors] = createStore<Record<string, string | undefined>>({});
      const optional = !ref.builtin;
      let supported = ref.builtin;
      const liveClient = () => ctx.servers.get(ref.id)?.client ?? ref.client;
      const rpc = () => toForgeRpc(liveClient());
      const feedback = createFeedbackLoader({
        load: (directory) => loadFeedback(rpc(), directory),
        changed: (directory, state) => {
          setInboxes(directory, state);
          setInboxErrors(directory, undefined);
          bump();
        },
        failed: (directory, error) => setInboxErrors(directory, error),
        optional,
        onMissing: bump,
      });
      const connection = createLiveStatus({
        clientID: clientID(),
        onChange: bump,
        heartbeat: () => void feedback.refresh(),
        optional,
      });
      const entry: ServerForge = {
        id: ref.id,
        builtin: ref.builtin,
        connection,
        feedback,
        inboxes,
        inboxErrors,
        client: liveClient,
        rpc,
        isSupported: () => {
          version();
          if (ref.builtin) return true;

          return supported && !connection.client?.missing() && !feedback.missing();
        },
        setSupported: (next: boolean) => {
          if (supported === next) return;

          supported = next;
          bump();
        },
        dispose: () => {
          supported = false;
          feedback.invalidate();
          connection.dispose();
        },
      };

      servers.set(ref.id, entry);
      return entry;
    }

    const directoryOf = (session: MountedSession) =>
      session.location?.directory ?? session.directory;
    const placeOf = (session: MountedSession): Place => ({
      directory: directoryOf(session),
      key: session.id,
    });
    const snapshotOf = (server: ServerRef, place: Place): Snapshot => {
      version();
      return serverFor(server).connection.client?.snapshot(place) ?? { loading: false };
    };

    const enabledFor = (server: ServerRef, directory: string) => {
      version();
      return serverFor(server).connection.client?.enabled(directory) ?? true;
    };

    const forgeFor = (server: ServerRef, directory: string): ForgeKind | undefined => {
      version();
      return serverFor(server).connection.client?.forge(directory);
    };

    const sessionForge = (server: ServerRef, place: Place): ForgeKind | undefined =>
      snapshotForge(snapshotOf(server, place), forgeFor(server, place.directory));
    const inboxOf = (server: ServerRef, directory: string) =>
      serverFor(server).inboxes[directory] ?? EMPTY;
    const requestsOf = (server: ServerRef, place: Place): ReviewRequest[] => {
      const lookup = snapshotOf(server, place).lookup;

      return lookup?.kind === 'found' ? lookup.requests : [];
    };

    const current = () => ctx.sessions.current();

    // The routed session is the one on screen. Its lease keeps its server
    // watching it, and its checkout's inbox loads.
    createKeyed(
      () => {
        const session = current();

        return session
          ? JSON.stringify([session.server.id, directoryOf(session), session.id])
          : undefined;
      },
      (key) => {
        const [serverID, directory, sessionID] = JSON.parse(key) as [string, string, string];
        const server = ctx.servers.get(serverID) ?? current()?.server;

        if (!server) return;

        const entry = serverFor(server);
        const place = { directory, key: sessionID };

        entry.connection.show(place);
        if (entry.isSupported()) void entry.feedback.reload(directory);
        onCleanup(() => entry.connection.hide(place));
      },
    );

    // Background tabs that move to another checkout transfer their leases too,
    // so the new checkout's server keeps watching them even before they are focused.
    createEffect(() => {
      for (const session of ctx.sessions.list()) {
        const directory = session.location?.directory;

        if (directory) servers.get(session.server.id)?.connection.move(session.id, directory);
      }
    });

    const open = (tab: string, session = current()) => {
      if (session) ctx.layout.open(`${ctx.id}:${tab}`, session, { tab: 'select' });
    };

    // Commands explain why nothing happens when the checkout has status off.
    const statusOff = (
      server: ServerRef,
      directory: string,
      forge = forgeFor(server, directory),
    ) => {
      if (enabledFor(server, directory)) return false;

      ctx.toast.show({
        title: `${requestNoun(forge)} status is off in the plugin's options (status: false)`,
      });
      return true;
    };

    function closeCleanedTabs(serverID: string, sessionIDs: readonly string[]) {
      if (!sessionIDs.length) return;

      const ids = new Set(sessionIDs);

      for (const tab of ctx.tabs.list()) {
        if (tab.session && tab.session.server.id === serverID && ids.has(tab.session.id)) {
          ctx.tabs.close(tab.key);
        }
      }
    }

    async function runSessionCleanup(
      server: ServerRef,
      directory: string,
      sessionIDs: string[],
      scanID?: string,
      onProgress?: (progress: CleanupProgressEvent) => void,
    ): Promise<CleanupResult | undefined> {
      const entry = serverFor(server);

      try {
        const archived: string[] = [];
        const alreadyArchived: string[] = [];
        const failed: CleanupResult['failed'][number][] = [];
        const sweptWorktrees: string[] = [];

        for (let i = 0; i < sessionIDs.length; i += 500) {
          const chunk = sessionIDs.slice(i, i + 500);
          const part = (await entry
            .rpc()
            .cleanupSessions(
              { sessionIDs: chunk, ...(scanID ? { scanID } : {}), allowClientArchive: true },
              at(directory),
            )) as CleanupResult;

          archived.push(...part.archived);
          alreadyArchived.push(...part.alreadyArchived);
          failed.push(...part.failed);
          if (part.sweptWorktrees) sweptWorktrees.push(...part.sweptWorktrees);
          const pendingClientArchive = part.needsClientArchive ?? [];

          if (pendingClientArchive.length > 0) {
            let checked = 0;
            const total = pendingClientArchive.length;

            onProgress?.({ phase: 'archiving', checked: 0, total });
            const clientArchived: string[] = [];

            await mapLimit(pendingClientArchive, 8, async (sessionID) => {
              try {
                await entry.client().session.update({ sessionID, archived: true });
                clientArchived.push(sessionID);
              } catch (error) {
                failed.push({
                  sessionID,
                  reason: errorMessage(error),
                });
              } finally {
                checked++;
                onProgress?.({ phase: 'archiving', checked, total });
              }
            });
            if (clientArchived.length > 0) {
              const finalized = (await entry.rpc().cleanupSessions(
                {
                  sessionIDs: clientArchived,
                  ...(scanID ? { scanID } : {}),
                  finalizeArchived: true,
                },
                at(directory),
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

        closeCleanedTabs(server.id, [...result.archived, ...result.alreadyArchived]);
        if (result.archived.length > 0) {
          const count = result.archived.length;

          ctx.toast.show({
            title:
              count === 1
                ? 'Archived 1 session and closed its tab.'
                : `Archived ${count} sessions and closed their tabs.`,
          });
        } else if (result.alreadyArchived.length > 0 && result.failed.length === 0) {
          const count = result.alreadyArchived.length;

          ctx.toast.show({
            title:
              count === 1
                ? 'Session was already archived.'
                : `${count} sessions were already archived.`,
          });
        }

        if (result.failed.length > 0) {
          ctx.toast.show({
            title: formatCleanupFailures(result.failed),
            variant: 'error',
          });
        }

        return result;
      } catch (error) {
        ctx.toast.show({
          title: errorMessage(error),
          variant: 'error',
        });
        return undefined;
      }
    }

    async function runWorktreeCleanup(
      server: ServerRef,
      directory: string,
      directories: string[],
    ): Promise<WorktreeCleanupResult | undefined> {
      const entry = serverFor(server);

      try {
        const result = (await entry
          .rpc()
          .cleanupWorktrees(
            { directories, allowClientArchive: true },
            at(directory),
          )) as WorktreeCleanupResult;
        const clientArchived: string[] = [];

        if (result.needsClientArchive?.length) {
          await mapLimit(result.needsClientArchive, 8, async (sessionID) => {
            try {
              await entry.client().session.update({ sessionID, archived: true });
              clientArchived.push(sessionID);
            } catch {
              // Best effort: the worktree itself is already removed.
            }
          });
        }

        const allArchivedSessions = [...result.archivedSessions, ...clientArchived];

        closeCleanedTabs(server.id, allArchivedSessions);
        if (result.removed.length > 0) {
          const count = result.removed.length;

          ctx.toast.show({
            title:
              count === 1
                ? 'Removed 1 Forgekeeper worktree.'
                : `Removed ${count} Forgekeeper worktrees.`,
          });
        }

        if (result.failed.length > 0) {
          ctx.toast.show({
            title: formatWorktreeCleanupFailures(result.failed),
            variant: 'error',
          });
        }

        return { ...result, archivedSessions: allArchivedSessions };
      } catch (error) {
        ctx.toast.show({
          title: errorMessage(error),
          variant: 'error',
        });
        return undefined;
      }
    }

    const resolveCleanupTarget = (
      server?: ServerRef,
      directory?: string,
    ): CleanupTarget | undefined => {
      if (server && directory) return { server, directory };

      const active = current();

      if (active) {
        const activeServer = ctx.servers.get(active.server.id) ?? active.server;

        return serverFor(activeServer).isSupported()
          ? { server: activeServer, directory: directory ?? directoryOf(active) }
          : undefined;
      }

      for (const tab of ctx.tabs.list()) {
        const tabSession = tab.session;
        const tabDir = tabSession?.location?.directory;

        if (!tabSession || !tabDir) continue;

        const tabServer = ctx.servers.get(tabSession.server.id) ?? tabSession.server;

        if (serverFor(tabServer).isSupported()) {
          return { server: tabServer, directory: directory ?? tabDir };
        }
      }

      return undefined;
    };

    function openCleanup(server?: ServerRef, directory?: string) {
      const target = resolveCleanupTarget(server, directory);

      if (!target) {
        const active = current();
        const unsupportedActive = active && !serverFor(active.server).isSupported();

        ctx.toast.show({
          title: unsupportedActive
            ? `Forgekeeper is not installed on ${active.server.name}.`
            : 'Open a project session to run /forge-cleanup.',
        });
        return;
      }

      if (statusOff(target.server, target.directory)) return;

      ctx.dialogs.open((dialog) => (
        <CleanupDialog server={target.server} directory={target.directory} close={dialog.close} />
      ));
    }

    ctx.add(ComposerPill, {
      id: 'status',
      show: (input) => pill(input.session),
    });
    function pill(session: MountedSession): ComposerPillView | undefined {
      const entry = serverFor(session.server);

      if (!entry.isSupported()) return undefined;

      const place = placeOf(session);

      if (!enabledFor(session.server, place.directory)) return undefined;

      const updates = feedbackFooter(inboxOf(session.server, place.directory), session.id);

      return statusPill(
        snapshotOf(session.server, place),
        updates,
        {
          external: (url) => ctx.system.openExternal(url),
          status: () => open(STATUS_TAB, session),
          feedback: () => open(FEEDBACK_TAB, session),
          cleanup: () => openCleanup(session.server, place.directory),
        },
        forgeFor(session.server, place.directory),
      );
    }

    const ui = ctx.ui;

    ctx.add(Slot, {
      at: 'session.header',
      render: (input) => {
        const ready = () => {
          if (!serverFor(input.session.server).isSupported()) return undefined;

          const place = placeOf(input.session);

          if (!enabledFor(input.session.server, place.directory)) return undefined;

          return cleanupReadyOf(snapshotOf(input.session.server, place));
        };

        return (
          <Show when={ready()}>
            {(value: () => NonNullable<ReturnType<typeof ready>>) => (
              <ui.Button
                size="small"
                variant="ghost"
                icon="archive"
                onClick={() => openCleanup(input.session.server, directoryOf(input.session))}
              >
                {input.compact ? 'Clean up' : `${value().reason} · /forge-cleanup`}
              </ui.Button>
            )}
          </Show>
        );
      },
    });

    function Field(props: { label: string; value: string; tone?: Tone; url?: string }) {
      return (
        <div>
          <span class="fk-label">{props.label}: </span>
          <Show when={props.url} fallback={<b class={toneClass(props.tone)}>{props.value}</b>}>
            <a class={toneClass(props.tone)} onClick={() => ctx.system.openExternal(props.url!)}>
              <b>{props.value}</b>
            </a>
          </Show>
        </div>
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
        <div class="fk-card">
          <a onClick={() => ctx.system.openExternal(request().url)}>
            <b>
              {reference(request())} {request().title}
            </b>
          </a>
          <Show
            when={mergeNextStep(request(), {
              canReviewThreads: props.canReviewThreads,
            })}
          >
            {(step: () => MergeNextStep) => (
              <Field label="Next step" value={step().detail} tone={step().tone} url={step().url} />
            )}
          </Show>
          <section>
            <Field
              label="State"
              value={request().state}
              tone={request().state === 'merged' ? 'success' : undefined}
            />
            <Field
              label="Target"
              value={`${request().targetProject} → ${request().targetBranch}`}
            />
            <Field
              label={traits().ci.charAt(0).toUpperCase() + traits().ci.slice(1)}
              value={request().pipeline?.label ?? 'none'}
              tone={pipelineTone(request().pipeline)}
              url={request().pipeline?.url}
            />
            <Field
              label="Unresolved threads"
              value={`${request().unresolvedThreads}${request().threadsComplete ? '' : '+'}`}
              tone={
                request().unresolvedThreads || !request().threadsComplete ? 'warning' : undefined
              }
            />
            <Field
              label="Draft"
              value={yesNo(request().draft)}
              tone={request().draft ? 'warning' : undefined}
            />
            <Field
              label="Conflicts"
              value={request().conflictsKnown ? yesNo(request().conflicts) : 'unknown'}
              tone={request().conflicts ? 'error' : undefined}
            />
          </section>
          <section>
            <b>Review and approval</b>
            <For each={traits().details(request())}>
              {(line) => {
                const separator = line.indexOf(': ');

                return separator < 0 ? (
                  <div>{line}</div>
                ) : (
                  <Field label={line.slice(0, separator)} value={line.slice(separator + 2)} />
                );
              }}
            </For>
            <Show when={review()}>
              {(value: () => NonNullable<ReturnType<typeof automatedReview>>) => (
                <Field
                  label={`${value().name} review`}
                  value={value().label}
                  tone={value().state === 'running' ? 'warning' : undefined}
                />
              )}
            </Show>
            <Show when={request().awaitingReviewers.length}>
              <Field
                label="Awaiting review"
                value={request()
                  .awaitingReviewers.map((username) => `@${username}`)
                  .join(', ')}
              />
            </Show>
          </section>
          <Show when={!request().reviewersComplete}>
            <div class="fk-warning">Reviewer list is partial</div>
          </Show>
          <Show when={props.head && request().headSha && props.head !== request().headSha}>
            <div class="fk-warning">
              Local HEAD differs from the {traits().noun} head commit (unpushed or not fetched)
            </div>
          </Show>
        </div>
      );
    }

    function StatusView(props: { session: MountedSession }) {
      const server = () => props.session.server;
      const entry = () => serverFor(server());
      const place = createMemo(() => placeOf(props.session), undefined, {
        equals: (a, b) => a.directory === b.directory && a.key === b.key,
      });
      const snapshot = createMemo(() => snapshotOf(server(), place()));
      const items = createMemo(() =>
        sessionItems(inboxOf(server(), place().directory), props.session.id),
      );
      const forge = createMemo(() =>
        snapshotForge(snapshot(), forgeFor(server(), place().directory)),
      );
      const noun = createMemo(() => requestNoun(forge()));
      const ready = createMemo(() => cleanupReadyOf(snapshot()));
      const [cleaning, setCleaning] = createSignal(false);
      const found = () => {
        const lookup = snapshot().lookup;

        return lookup?.kind === 'found' ? lookup : undefined;
      };

      return (
        <div class="forgekeeper-panel">
          <header>
            <h2>{noun()} status</h2>
            <Show when={entry().isSupported()}>
              <div class="fk-actions">
                <Show when={ready()}>
                  <ui.Button
                    size="small"
                    icon="archive"
                    busy={cleaning()}
                    onClick={() =>
                      void (async () => {
                        if (cleaning()) return;

                        setCleaning(true);
                        try {
                          await runSessionCleanup(server(), place().directory, [props.session.id]);
                        } finally {
                          setCleaning(false);
                        }
                      })()
                    }
                  >
                    Clean up session
                  </ui.Button>
                </Show>
                <ui.Button
                  size="small"
                  icon="refresh"
                  busy={snapshot().loading}
                  onClick={() => {
                    const currentEntry = entry();
                    const currentPlace = place();

                    void currentEntry.connection.client?.refresh(currentPlace);
                    if (currentEntry.feedback.missing()) {
                      void currentEntry.feedback.reload(currentPlace.directory, { force: true });
                    }
                  }}
                >
                  Refresh
                </ui.Button>
              </div>
            </Show>
          </header>
          <Show
            when={entry().isSupported()}
            fallback={<div class="fk-muted">Forgekeeper is not installed on {server().name}.</div>}
          >
            <Show
              when={enabledFor(server(), place().directory)}
              fallback={<div>{noun()} status is off.</div>}
            >
              <Show when={ready()}>
                {(value: () => NonNullable<ReturnType<typeof ready>>) => (
                  <div class="fk-success">
                    <b>✓ {value().reason}</b> — ready to archive with /forge-cleanup.
                  </div>
                )}
              </Show>
              <Show
                when={found()}
                fallback={
                  <div class={`fk-pre ${snapshot().error ? 'fk-error' : 'fk-muted'}`}>
                    {detailsMessage(snapshot(), forgeFor(server(), place().directory), items())}
                  </div>
                }
              >
                {(lookup: () => Extract<Lookup, { kind: 'found' }>) => (
                  <>
                    <Show when={lookup().repository}>
                      {(repository: () => Repository) => (
                        <section>
                          <Field label="Repository" value={repository().source.path} />
                          <Field
                            label="Branch"
                            value={
                              repository().branch === repository().sourceBranch
                                ? repository().branch
                                : `${repository().branch} (pushes to ${repository().sourceBranch})`
                            }
                          />
                        </section>
                      )}
                    </Show>
                    <Show when={!lookup().repository && lookup().sessionTarget}>
                      <Field label="Session target" value={lookup().sessionTarget!} />
                    </Show>
                    <For each={lookup().failed ?? []}>
                      {(failure) => (
                        <div class="fk-warning fk-pre">
                          <b>Unavailable</b>
                          {`\n${failure.url}\n${failure.reason}`}
                        </div>
                      )}
                    </For>
                    <Show when={lookup().requests.length === 0}>
                      <div class="fk-muted">No {noun()} status available.</div>
                    </Show>
                    <For each={newestRequestsFirst(lookup().requests)}>
                      {(request) => (
                        <RequestDetails
                          request={request}
                          head={lookup().repository?.head}
                          canReviewThreads={hasThreadReviewItem(items(), request.url)}
                        />
                      )}
                    </For>
                    <Show when={snapshot().error}>
                      {(error: () => NonNullable<Snapshot['error']>) => (
                        <div class="fk-error fk-pre">
                          <b>Last refresh failed at {new Date(error().at).toLocaleTimeString()}</b>
                          {`\n${error().message}`}
                        </div>
                      )}
                    </Show>
                    <Show when={snapshot().fetchedAt !== undefined}>
                      <div class="fk-muted">
                        Last fetched: {new Date(snapshot().fetchedAt!).toLocaleTimeString()}
                      </div>
                    </Show>
                  </>
                )}
              </Show>
            </Show>
          </Show>
        </div>
      );
    }

    // Runs an inbox action, and shows the inbox the server returns, or the
    // failure as a toast.
    async function inboxAction(
      server: ServerRef,
      directory: string,
      method: string,
      input: object,
    ) {
      const entry = serverFor(server);

      try {
        await entry.rpc()[method](input, at(directory));
        await entry.feedback.reload(directory, { force: true });
      } catch (error) {
        ctx.toast.show({
          title: errorMessage(error),
          variant: 'error',
        });
      }
    }

    function FeedbackItemView(props: { item: FeedbackItem; server: ServerRef; directory: string }) {
      const item = () => props.item;
      const facts = () =>
        [
          item().waitingForReviewer ? 'Waiting for reviewer' : undefined,
          item().read ? 'Read' : 'Unread',
          item().progress ? formatFeedbackProgress(item().progress!) : undefined,
          feedbackTime(item()),
          item().automation
            ? `${item().automation!.state}${item().automation!.reason ? `: ${item().automation!.reason}` : ''}`
            : undefined,
        ]
          .filter(Boolean)
          .join(' · ');
      const run = (method: string, input: object = {}) =>
        inboxAction(props.server, props.directory, method, { id: item().id, ...input });

      return (
        <div class="fk-card">
          <b class={toneClass(canReviewBlockingThreads(item()) ? 'warning' : undefined)}>
            {canReviewBlockingThreads(item()) ? `🚧 ${item().title}` : item().title}
          </b>
          <div class="fk-muted">{facts()}</div>
          <For each={item().details ?? []}>{(detail) => <div>{detail}</div>}</For>
          <section>
            <For each={linkOptions(item())}>
              {(link) => <a onClick={() => ctx.system.openExternal(link.value)}>{link.title}</a>}
            </For>
          </section>
          <div class="fk-actions">
            <ui.Button size="small" onClick={() => void run('summarizeFeedback')}>
              Summarize in session
            </ui.Button>
            <Show when={canActOnFeedback(item())}>
              <ui.Button size="small" onClick={() => void run('actOnFeedback')}>
                {canReviewBlockingThreads(item()) ? 'Review blocking threads' : 'Act on feedback'}
              </ui.Button>
              <ui.Button
                size="small"
                onClick={() =>
                  void (async () => {
                    const confirmed = await ctx.dialogs.confirm({
                      title: 'Retry feedback work?',
                      description: 'Retry may repeat earlier changes. Inspect the session first.',
                      confirm: 'Retry',
                      danger: true,
                    });

                    if (confirmed) await run('actOnFeedback', { retry: true });
                  })()
                }
              >
                Retry
              </ui.Button>
            </Show>
            <ui.Button size="small" onClick={() => void run('acknowledgeFeedback')}>
              Acknowledge
            </ui.Button>
          </div>
        </div>
      );
    }

    function FeedbackView(props: { session: MountedSession }) {
      const server = () => props.session.server;
      const entry = () => serverFor(server());
      const directory = () => directoryOf(props.session);
      const state = () => inboxOf(server(), directory());
      const items = createMemo(() => sortFeedbackItems(sessionItems(state(), props.session.id)));
      const readItems = createMemo(() => items().filter((item) => item.read));

      return (
        <div class="forgekeeper-panel">
          <header>
            <h2>Review updates{state().paused ? ' (monitoring paused)' : ''}</h2>
            <Show when={entry().isSupported()}>
              <ui.Button
                size="small"
                disabled={!items().some((item) => !item.read)}
                onClick={() =>
                  void inboxAction(server(), directory(), 'markFeedbackRead', {
                    ids: items().map((item) => item.id),
                  })
                }
              >
                Mark all as read
              </ui.Button>
              <Show when={readItems().length > 0}>
                <ui.Button
                  size="small"
                  onClick={() =>
                    void (async () => {
                      const snapshot = readItems();
                      const ids = snapshot.map((item) => item.id);
                      const activeAutomation = snapshot.filter(
                        (item) =>
                          item.automation?.state === 'queued' ||
                          item.automation?.state === 'running',
                      ).length;
                      const countLabel = `${ids.length} read update${ids.length === 1 ? '' : 's'}`;
                      const description =
                        activeAutomation > 0
                          ? `This removes ${countLabel} from the inbox, including ${activeAutomation} with queued or running automation.`
                          : `This removes ${countLabel} from the inbox.`;
                      const confirmed = await ctx.dialogs.confirm({
                        title: `Acknowledge ${countLabel}?`,
                        description,
                        confirm: `Acknowledge read (${ids.length})`,
                        danger: activeAutomation > 0,
                      });

                      if (confirmed) {
                        await inboxAction(server(), directory(), 'acknowledgeFeedback', { ids });
                      }
                    })()
                  }
                >
                  {`Acknowledge read (${readItems().length})`}
                </ui.Button>
              </Show>
              <ui.Button
                size="small"
                onClick={() =>
                  void inboxAction(server(), directory(), 'pauseFeedback', {
                    paused: !state().paused,
                  })
                }
              >
                {state().paused ? 'Enable feedback inbox' : 'Pause monitoring'}
              </ui.Button>
            </Show>
          </header>
          <Show
            when={entry().isSupported()}
            fallback={<div class="fk-muted">Forgekeeper is not installed on {server().name}.</div>}
          >
            <Show when={entry().inboxErrors[directory()]}>
              {(error: () => string) => (
                <div class="fk-error">
                  Could not load review updates: {error()}. Retrying automatically.
                </div>
              )}
            </Show>
            <Show
              when={items().length}
              fallback={
                <Show when={!entry().inboxErrors[directory()]}>
                  <div class="fk-muted">
                    {entry().inboxes[directory()]
                      ? 'No pending review updates for this session.'
                      : 'Loading review updates…'}
                  </div>
                </Show>
              }
            >
              <For each={items()}>
                {(item) => (
                  <FeedbackItemView item={item} server={server()} directory={directory()} />
                )}
              </For>
            </Show>
          </Show>
        </div>
      );
    }

    function CleanupDialog(props: { server: ServerRef; directory: string; close: () => void }) {
      const entry = serverFor(props.server);
      const [loading, setLoading] = createSignal(true);
      const [cleaningID, setCleaningID] = createSignal<string | undefined>();
      const [confirmWorktrees, setConfirmWorktrees] = createSignal<
        WorktreeCleanupCandidate[] | undefined
      >();
      const [error, setError] = createSignal<string | undefined>();
      const [progress, setProgress] = createSignal<CleanupProgressEvent | undefined>();
      const [scan, setScan] = createSignal<CleanupScanResult>({
        enabled: true,
        candidates: [],
        skippedErrors: 0,
      });

      let activeScanID = '';
      let loadController: AbortController | undefined;
      const offProgress = entry.rpc().events.on('cleanupProgress', (event) => {
        const data = event.data as CleanupProgress;

        if (data.scanID === activeScanID) setProgress(data);
      });

      onCleanup(() => {
        loadController?.abort();
        offProgress();
      });

      const load = async () => {
        loadController?.abort();
        const controller = new AbortController();

        loadController = controller;
        const scanID = nextGuiScanID();

        activeScanID = scanID;
        setProgress(undefined);
        setLoading(true);
        setError(undefined);
        try {
          const result = (await entry
            .rpc()
            .cleanupCandidates(
              { scanID },
              { ...at(props.directory), signal: controller.signal },
            )) as CleanupScanResult;

          if (!controller.signal.aborted) setScan(result);
        } catch (err) {
          if (!controller.signal.aborted) {
            const missingRemote = !props.server.builtin && isRpcUnavailable(err);

            setError(
              missingRemote
                ? `Forgekeeper is not installed on ${props.server.name}.`
                : errorMessage(err),
            );
          }
        } finally {
          if (loadController === controller) setLoading(false);
        }
      };

      void load();

      const candidates = () => scan().candidates;
      const worktrees = () => scan().worktrees ?? [];
      const removableWorktrees = createMemo(() => worktrees().filter((item) => item.removable));
      const openTabIDs = createMemo(
        () =>
          new Set(
            ctx.tabs
              .list()
              .flatMap((tab) =>
                tab.session && tab.session.server.id === props.server.id ? [tab.session.id] : [],
              ),
          ),
      );
      const groups = createMemo(() => {
        const list = candidates();
        const dirs = [...new Set(list.map((candidate) => candidate.directory))];
        const multi = dirs.length > 1;

        return dirs.map((directory) => ({
          directory,
          label: multi ? worktreeLabel(directory) : undefined,
          items: list.filter((candidate) => candidate.directory === directory),
        }));
      });

      const clean = async (ids: string[], key: string) => {
        if (cleaningID()) return;

        const scanID = nextGuiScanID();

        activeScanID = scanID;
        setProgress(undefined);
        setCleaningID(key);
        try {
          const result = await runSessionCleanup(
            props.server,
            props.directory,
            ids,
            scanID,
            setProgress,
          );
          const doneIDs = [...(result?.archived ?? []), ...(result?.alreadyArchived ?? [])];

          if (doneIDs.length) {
            const next = applySessionCleanupToScan(scan(), doneIDs, result?.sweptWorktrees);

            setScan(next);
            if (next.candidates.length === 0 && (next.worktrees?.length ?? 0) === 0) props.close();
          }
        } finally {
          setCleaningID(undefined);
          setProgress(undefined);
        }
      };

      const executeWorktreeCleanup = async (
        targets: readonly WorktreeCleanupCandidate[],
        key: string,
      ) => {
        if (cleaningID()) return;

        setConfirmWorktrees(undefined);
        setCleaningID(key);
        try {
          const result = await runWorktreeCleanup(
            props.server,
            props.directory,
            targets.map((item) => item.directory),
          );

          if (result && (result.removed.length > 0 || result.archivedSessions.length > 0)) {
            const next = applyWorktreeCleanupToScan(
              scan(),
              result.removed,
              result.archivedSessions,
            );

            setScan(next);
            if (next.candidates.length === 0 && (next.worktrees?.length ?? 0) === 0) props.close();
          }
        } finally {
          setCleaningID(undefined);
        }
      };

      const requestWorktreeCleanup = (
        targets: readonly WorktreeCleanupCandidate[],
        key: string,
      ) => {
        const removable = targets.filter((item) => item.removable);

        if (removable.length === 0) return;

        if (removable.some(worktreeNeedsForceConfirm)) {
          setConfirmWorktrees(removable);
          return;
        }

        void executeWorktreeCleanup(removable, key);
      };

      const forge = createMemo(() => forgeFor(props.server, props.directory));
      const noun = createMemo(() => requestNoun(forge()));
      const plural = createMemo(() => requestPlural(forge()));

      const fallbackMessage = () => {
        if (loading()) return formatCleanupProgress(progress(), 'scan', forge());

        if (scan().enabled) {
          return `No sessions with all ${plural()} merged or tracked issues closed, and no leftover Forgekeeper worktrees.`;
        }

        return `${noun()} status is off. Enable options.status in opencode.json to use this command.`;
      };

      const renderRow = (candidate: CleanupCandidate) => {
        const meta = () => {
          const parts = [formatCleanupSubtitle(candidate)];

          if (openTabIDs().has(candidate.sessionID)) parts.push('open tab');
          return parts.join(' · ');
        };

        return (
          <div class="fk-cleanup-row">
            <div class="fk-cleanup-main">
              <div
                class="fk-cleanup-title"
                onClick={() => {
                  props.close();
                  ctx.tabs.open(
                    { server: props.server.id, id: candidate.sessionID },
                    { focus: true },
                  );
                }}
              >
                {candidate.title}
              </div>
              <div class="fk-cleanup-meta">{meta()}</div>
            </div>
            <ui.Button
              size="small"
              icon="archive"
              busy={cleaningID() === candidate.sessionID}
              disabled={loading() || cleaningID() !== undefined}
              onClick={() => void clean([candidate.sessionID], candidate.sessionID)}
            >
              Clean up
            </ui.Button>
          </div>
        );
      };

      const renderWorktreeRow = (worktree: WorktreeCleanupCandidate) => {
        const key = `worktree:${worktree.directory}`;

        return (
          <div class="fk-cleanup-row">
            <div class="fk-cleanup-main">
              <div class="fk-cleanup-title">{worktree.name}</div>
              <div class="fk-cleanup-meta">{formatWorktreeCleanupSubtitle(worktree)}</div>
            </div>
            <ui.Button
              size="small"
              icon="trash"
              busy={cleaningID() === key}
              disabled={loading() || cleaningID() !== undefined || !worktree.removable}
              onClick={() => requestWorktreeCleanup([worktree], key)}
            >
              Remove
            </ui.Button>
          </div>
        );
      };

      return (
        <ui.Dialog
          title={
            worktrees().length > 0
              ? 'Clean up finished sessions & worktrees'
              : 'Clean up finished sessions'
          }
          description={`Archive idle sessions whose ${plural()} have merged or tracked issues have closed, and remove leftover Forgekeeper worktrees.`}
          size="large"
          footer={
            <div class="fk-cleanup-footer">
              <ui.Button
                size="small"
                icon="refresh"
                busy={loading()}
                disabled={cleaningID() !== undefined}
                onClick={() => {
                  setConfirmWorktrees(undefined);
                  void load();
                }}
              >
                Refresh
              </ui.Button>
              <Show when={removableWorktrees().length > 0}>
                <ui.Button
                  size="small"
                  icon="trash"
                  busy={cleaningID() === 'all-worktrees'}
                  disabled={loading() || cleaningID() !== undefined}
                  onClick={() => requestWorktreeCleanup(removableWorktrees(), 'all-worktrees')}
                >
                  {`Remove worktrees (${removableWorktrees().length})`}
                </ui.Button>
              </Show>
              <Show when={candidates().length > 0}>
                <ui.Button
                  size="small"
                  variant="contrast"
                  icon="archive"
                  busy={cleaningID() === 'all'}
                  disabled={loading() || cleaningID() !== undefined}
                  onClick={() =>
                    void clean(
                      candidates().map((candidate) => candidate.sessionID),
                      'all',
                    )
                  }
                >
                  {worktrees().length > 0
                    ? `Clean up sessions (${candidates().length})`
                    : `Clean up all (${candidates().length})`}
                </ui.Button>
              </Show>
            </div>
          }
        >
          <div class="fk-cleanup-dialog">
            <Show when={error()}>
              {(message: () => string) => <div class="fk-error">{message()}</div>}
            </Show>
            <Show when={scan().skippedErrors > 0}>
              <div class="fk-warning">
                {`Skipped ${scan().skippedErrors} session${scan().skippedErrors === 1 ? '' : 's'} whose target status could not be verified.`}
              </div>
            </Show>
            <Show when={confirmWorktrees()}>
              {(pending: () => WorktreeCleanupCandidate[]) => (
                <div class="fk-cleanup-confirm">
                  <div class="fk-warning">{formatWorktreeConfirmSummary(pending())}</div>
                  <div class="fk-cleanup-confirm-actions">
                    <ui.Button
                      size="small"
                      disabled={cleaningID() !== undefined}
                      onClick={() => setConfirmWorktrees(undefined)}
                    >
                      Cancel
                    </ui.Button>
                    <ui.Button
                      size="small"
                      variant="contrast"
                      icon="trash"
                      disabled={cleaningID() !== undefined}
                      onClick={() =>
                        void executeWorktreeCleanup(
                          pending(),
                          pending().length === 1
                            ? `worktree:${pending()[0].directory}`
                            : 'all-worktrees',
                        )
                      }
                    >
                      {pending().length === 1
                        ? 'Remove worktree'
                        : `Remove ${pending().length} worktrees`}
                    </ui.Button>
                  </div>
                </div>
              )}
            </Show>
            <Show when={cleaningID() !== undefined && progress()}>
              <div class="fk-muted">{formatCleanupProgress(progress(), 'cleanup', forge())}</div>
            </Show>
            <Show
              when={!loading() && (candidates().length > 0 || worktrees().length > 0)}
              fallback={
                <Show when={!error()}>
                  <div class="fk-muted">{fallbackMessage()}</div>
                </Show>
              }
            >
              <div class="fk-cleanup-list">
                <For each={groups()}>
                  {(group) => (
                    <>
                      <Show when={group.label}>
                        {(label: () => string) => <div class="fk-cleanup-group">{label()}</div>}
                      </Show>
                      <For each={group.items}>{(candidate) => renderRow(candidate)}</For>
                    </>
                  )}
                </For>
                <Show when={worktrees().length > 0}>
                  <div class="fk-cleanup-group">Forgekeeper worktrees</div>
                  <For each={worktrees()}>{(worktree) => renderWorktreeRow(worktree)}</For>
                </Show>
              </div>
            </Show>
          </div>
        </ui.Dialog>
      );
    }

    const tab = (id: string, title: string): PanelTab => ({ id, title, closable: 'hover' });
    const statusTabs = {
      github: tab(STATUS_TAB, 'PR status'),
      gitlab: tab(STATUS_TAB, 'MR status'),
      mixed: tab(STATUS_TAB, 'PR/MR status'),
    };
    const statusTabFor = (session: MountedSession): PanelTab => {
      const forge = sessionForge(session.server, placeOf(session));

      return forge ? statusTabs[forge] : statusTabs.mixed;
    };

    const feedbackTab = tab(FEEDBACK_TAB, 'Review updates');

    ctx.add(Panel, {
      id: STATUS_TAB,
      region: 'side',
      width: 420,
      list: (input) => (input.open.includes(STATUS_TAB) ? [statusTabFor(input.session)] : []),
      render: (props) => <StatusView session={props.session} />,
    });
    ctx.add(Panel, {
      id: FEEDBACK_TAB,
      region: 'side',
      width: 420,
      list: (input) => (input.open.includes(FEEDBACK_TAB) ? [feedbackTab] : []),
      render: (props) => <FeedbackView session={props.session} />,
    });

    const currentForge = () => {
      const session = current();

      return session ? sessionForge(session.server, placeOf(session)) : undefined;
    };

    const currentAvailable = () => {
      const session = current();

      return Boolean(session && serverFor(session.server).isSupported());
    };

    ctx.add(Command, (): Command => ({
      id: 'status',
      title: `Show ${requestNoun(currentForge())} status`,
      keywords: 'PR MR pull request merge request',
      group: 'Forge',
      slash: { name: 'forge-status' },
      enabled: currentAvailable(),
      run: () => {
        const session = current();

        if (!session) return;

        const entry = serverFor(session.server);
        const place = placeOf(session);

        if (statusOff(session.server, place.directory, sessionForge(session.server, place))) return;

        void entry.connection.client?.refresh(place);
        if (entry.feedback.missing()) {
          void entry.feedback.reload(place.directory, { force: true });
        }

        open(STATUS_TAB, session);
      },
    }));
    ctx.add(Command, (): Command => ({
      id: 'feedback',
      title: 'Show pending review feedback',
      group: 'Forge',
      slash: { name: 'forge-feedback' },
      enabled: currentAvailable(),
      run: () => {
        const session = current();

        if (!session) return;

        void serverFor(session.server).feedback.reload(directoryOf(session), { force: true });
        open(FEEDBACK_TAB, session);
      },
    }));
    ctx.add(Command, (): Command => ({
      id: 'open',
      title: `Open ${requestNoun(currentForge())} in browser`,
      keywords: 'PR MR pull request merge request',
      group: 'Forge',
      slash: { name: 'forge-open' },
      enabled: currentAvailable(),
      run: async () => {
        const session = current();

        if (!session) return;

        const entry = serverFor(session.server);
        const place = placeOf(session);

        if (statusOff(session.server, place.directory, sessionForge(session.server, place))) return;

        let requests = requestsOf(session.server, place);

        if (requests.length === 0) {
          await entry.connection.client?.refresh(place);
          requests = requestsOf(session.server, place);
        }

        if (requests.length === 0) {
          ctx.toast.show({
            title: entry.isSupported()
              ? `No ${requestNoun(sessionForge(session.server, place))} for this session`
              : `Forgekeeper is not installed on ${session.server.name}.`,
          });
          return;
        }

        const forge = forgeScope(requests.map((request) => request.forge));
        const url =
          requests.length === 1
            ? requests[0].url
            : await ctx.dialogs.select({
                title: `Open ${requestNoun(forge)}`,
                options: requests.map((request) => ({
                  title: `${reference(request)} ${request.title}`,
                  description: request.targetProject,
                  value: request.url,
                })),
              });

        if (url) ctx.system.openExternal(url);
      },
    }));
    ctx.add(Command, (): Command => ({
      id: 'cleanup',
      title: 'Clean up finished sessions',
      group: 'Forge',
      slash: { name: 'forge-cleanup' },
      enabled: !!resolveCleanupTarget(),
      run: () => openCleanup(),
    }));

    function wireServer(
      serverID: string,
      entry: ServerForge,
      serverClient: ServerRef['client'],
      currentRpc: ForgeRpc,
    ): () => void {
      entry.setSupported(true);
      entry.feedback.invalidate();
      entry.connection.connect(currentRpc);
      void entry.feedback.refresh();
      const active = current();

      if (active && active.server.id === serverID) {
        const directory = directoryOf(active);

        if (!entry.feedback.has(directory)) void entry.feedback.reload(directory);
      }

      const stops = [
        currentRpc.events.on('sessionsCleanedUp', (event) => {
          const { sessionIDs, archive } = event.data as EventData<'sessionsCleanedUp'>;

          closeCleanedTabs(serverID, sessionIDs);
          if (archive) {
            for (const sessionID of sessionIDs) {
              void serverClient.session.update({ sessionID, archived: true }).catch(() => {});
            }
          }
        }),
        currentRpc.events.on('feedbackChanged', (event) => {
          const { directory } = event.data as EventData<'feedbackChanged'>;

          if (entry.feedback.has(directory)) void entry.feedback.reload(directory);
        }),
        currentRpc.events.on('notice', (event) => {
          const notice = event.data as EventData<'notice'>;

          showNotice(notice, {
            hasShown: (sessionID) =>
              !!entry.connection.client?.hasShown(sessionID) ||
              (!!event.location?.directory && entry.feedback.has(event.location.directory)),
            openTab: (sessionID) => {
              ctx.tabs.open({ server: serverID, id: sessionID });
            },
            toast: ({ title, message, variant }) => {
              const sessionID = notice.sessionID;

              ctx.toast.show({
                title: title ?? message,
                ...(title ? { description: message } : {}),
                variant: variant === 'error' ? 'error' : 'default',
                ...(sessionID
                  ? {
                      actions: [
                        {
                          label: 'Open session',
                          run: () =>
                            ctx.tabs.open({ server: serverID, id: sessionID }, { focus: true }),
                        },
                      ],
                    }
                  : {}),
              });
              void ctx.attention.notify({
                title: title ?? 'Forgekeeper',
                message,
                variant: variant === 'error' ? 'error' : 'default',
                ...(sessionID ? { session: { server: serverID, id: sessionID } } : {}),
                id: `forgekeeper:${serverID}:${sessionID ?? ''}:${title ?? ''}:${message}`,
              });
            },
          });
        }),
      ];

      return () => {
        for (const stop of stops) stop();
        entry.feedback.invalidate();
        entry.connection.dispose();
        entry.setSupported(false);
      };
    }

    createMemo(
      mapArray(
        () => ctx.servers.list(),
        (serverID) => {
          let lastClient: ServerRef['client'] | undefined;

          createKeyed(
            () => {
              const ref = ctx.servers.get(serverID);

              if (!ref || ref.compatible === false) return undefined;
              if (!ref.builtin && ref.connected === false) return undefined;

              return { client: ref.client, builtin: ref.builtin };
            },
            ({ client: serverClient, builtin }) => {
              const ref = ctx.servers.get(serverID);

              if (!ref) return;

              if (serverClient !== lastClient) {
                lastClient = serverClient;
                probeCooldown.reset(serverID);
              }

              const entry = serverFor(ref);
              const currentRpc = toForgeRpc(serverClient);

              if (builtin) {
                onCleanup(wireServer(serverID, entry, serverClient, currentRpc));
                return;
              }

              const initialDelayMs = probeCooldown.remaining(serverID);
              const controller = new AbortController();
              let stopWired: (() => void) | undefined;

              onCleanup(() => {
                controller.abort();
                stopWired?.();
                stopWired = undefined;
              });

              void probeForgekeeper(currentRpc, {
                signal: controller.signal,
                initialDelayMs,
              }).then((present) => {
                if (controller.signal.aborted) return;

                if (!present) {
                  probeCooldown.record(serverID);
                  entry.setSupported(false);
                  return;
                }

                probeCooldown.reset(serverID);
                stopWired = wireServer(serverID, entry, serverClient, currentRpc);
              });
            },
            {
              equals: (previous, next) =>
                previous.client === next.client && previous.builtin === next.builtin,
            },
          );

          onCleanup(() => {
            probeCooldown.reset(serverID);
            const entry = servers.get(serverID);

            if (!entry) return;

            entry.dispose();
            servers.delete(serverID);
          });
        },
      ),
    );

    return () => {
      probeCooldown.clear();
      for (const entry of servers.values()) entry.dispose();
      servers.clear();
    };
  },
});
