// The desktop part for OpenCode Rune: a composer pill with each session's
// PR/MR and issue status, side panels for the status and the feedback inbox,
// commands, a cleanup dialog, and the server's notices as toasts. The server
// part watches the sessions this window shows, through the same RPC lease the
// TUI uses, and pushes status changes. The view models bundle from
// src/gui-pill.ts and src/gui-views.ts into gui/pill.js and gui/views.js.
const ui = require('@opencode/ui');
const { renderCleanup } = require('./cleanup.js');
const { renderFeedback, renderStatus } = require('./panels.js');
const { statusPill } = require('./pill.js');
const {
  applySessionCleanupToScan,
  applyWorktreeCleanupToScan,
  cleanupView,
  errorMessage,
  feedbackView,
  formatCleanupFailures,
  formatWorktreeCleanupFailures,
  reference,
  requestNoun,
  sessionItems,
  statusTitle,
  statusView,
  worktreeNeedsForceConfirm,
} = require('./views.js');

// The server part's RPC id, and the lease cadence its watch RPC expects.
const RPC_ID = 'opencode-forgekeeper';
const HEARTBEAT = 60;
// A probe or a load retries a while before it gives up: while OpenCode starts,
// a call can land before the server part registers its RPC.
const RETRIES = 5;
const RETRY_SECONDS = 1;
// A server whose probe failed stays marked unsupported this long.
const PROBE_COOLDOWN_MS = 30_000;

function setup(ctx) {
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');
  const Servers = ctx.GetService('Servers');
  const System = ctx.GetService('System');
  const Layout = ctx.GetService('Layout');
  const Dialog = ctx.GetService('Dialog');
  const Toast = ctx.GetService('Toast');
  const Tabs = ctx.GetService('Tabs');
  const changed = ctx.CreateSignal();
  const inboxChanged = ctx.CreateSignal();
  const cleanupChanged = ctx.CreateSignal();
  // A client ID for leases. `crypto.randomUUID` needs a secure context, which
  // a browser on a plain-HTTP address lacks, and the GUI sandbox may lack
  // `crypto` entirely, so fall back to a timestamp ID.
  let clientID;

  try {
    clientID = crypto.randomUUID();
  } catch {
    clientID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  // Session id to the snapshot the server last reported for it, plus the
  // checkout that snapshot belongs to.
  const snapshots = new Map();
  const watched = { id: undefined, directory: undefined, server: undefined };
  let heartbeatHandle;
  let enabled = true;
  let forge;
  // The checkout whose inbox loads, the inbox itself, and its load state.
  let inboxDirectory;
  const inboxes = new Map();
  const inboxErrors = new Map();
  let inboxBusy = false;
  // Server keys with a known Forgekeeper presence, probe failures' times, and
  // the probes in flight.
  const supported = new Map();
  const probeFailedAt = new Map();
  const probing = new Set();
  // The cleanup dialog's state.
  const cleanup = {
    server: undefined,
    directory: undefined,
    scan: undefined,
    loading: false,
    error: undefined,
    cleaningKey: undefined,
    progress: undefined,
    progressPhase: 'scan',
    confirmKey: undefined,
    scanID: '',
  };
  let cleanupScanSeq = 0;

  const errorText = (res) => res.error || res.text || `Request failed with status ${res.status}`;

  // Calls one RPC method and unwraps the contract's `{ output: ... }` envelope;
  // the typed TUI client unwraps it, this raw call must too.
  async function call(method, input, options = {}) {
    const res = await Server.RpcAsync(RPC_ID, method, input, {
      ...(options.server === undefined ? {} : { server: options.server }),
      ...(options.directory === undefined ? {} : { directory: options.directory }),
    });

    if (!res.ok) {
      const error = new Error(errorText(res));

      error.status = res.status;
      throw error;
    }

    return res.json?.output ?? res.json ?? {};
  }

  const serverName = (server) =>
    Servers.List().find((info) => info.key === server)?.name ?? server ?? 'the server';

  // Whether the server runs Forgekeeper. The app's own server runs the
  // configured plugins, so it always counts as supported. Remote servers get
  // one probe, with a cooldown after a failure.
  function isSupported(server) {
    if (server === undefined || server === 'local') return true;

    const cached = supported.get(server);

    if (cached !== undefined) return cached;

    task.spawn(() => probe(server));

    return false;
  }

  async function probe(server) {
    if (probing.has(server)) return;

    const failedAt = probeFailedAt.get(server);

    if (failedAt !== undefined && Date.now() - failedAt < PROBE_COOLDOWN_MS) return;

    probing.add(server);
    try {
      for (let attempt = 0; ; attempt++) {
        const res = await Server.RpcAsync(
          RPC_ID,
          'watch',
          { clientID: `probe-${Date.now()}`, keys: [] },
          { server },
        );

        if (res.ok) {
          supported.set(server, true);
          probeFailedAt.delete(server);
          changed.Fire();

          return;
        }
        // A missing RPC means the server has no Forgekeeper; other failures
        // may be the server starting, so retry a few times.
        if (res.status !== 404 && attempt < RETRIES) {
          await task.wait(RETRY_SECONDS);

          continue;
        }

        supported.set(server, false);
        probeFailedAt.set(server, Date.now());
        changed.Fire();

        return;
      }
    } catch {
      supported.set(server, false);
      probeFailedAt.set(server, Date.now());
      changed.Fire();
    } finally {
      probing.delete(server);
    }
  }

  async function fetchStatus(session) {
    const res = await Server.RpcAsync(
      RPC_ID,
      'watch',
      { clientID, keys: [session.id], visible: session.id },
      { directory: session.directory, server: session.serverId },
    );

    if (!res.ok) {
      if (res.status === 404 && session.serverId !== 'local') {
        supported.set(session.serverId, false);
        changed.Fire();
      }

      return;
    }

    const body = res.json?.output ?? res.json ?? {};

    if (session.serverId !== 'local') {
      supported.set(session.serverId, true);
      probeFailedAt.delete(session.serverId);
    }
    enabled = body.enabled !== false;
    forge = body.forge;
    snapshots.clear();
    for (const [key, snapshot] of Object.entries(body.statuses ?? {})) {
      snapshots.set(key, { directory: session.directory, snapshot });
    }

    changed.Fire();
  }

  // Leases the session this window shows, so the server keeps watching its
  // targets. Re-watches only when the session or its checkout changed.
  function watch(session) {
    if (
      watched.id === session.id &&
      watched.directory === session.directory &&
      watched.server === session.serverId
    )
      return;

    watched.id = session.id;
    watched.directory = session.directory;
    watched.server = session.serverId;
    task.spawn(() => fetchStatus(session));
  }

  function refreshRouted() {
    const session = Sessions.Routed();

    if (session) {
      watch(session);
      loadInbox(session.directory).catch(() => {});
    }

    changed.Fire();
  }

  function startHeartbeat() {
    heartbeatHandle = task.delay(HEARTBEAT, async () => {
      const session = Sessions.Routed();

      if (session) {
        await fetchStatus(session);
        await loadInbox(session.directory).catch(() => {});
      }

      startHeartbeat();
    });
  }

  // Looks the key up now and replaces its snapshot, the way the TUI's
  // /forge-status does.
  async function refreshSession(session) {
    try {
      const body = await call(
        'refresh',
        { key: session.id },
        {
          directory: session.directory,
          server: session.serverId,
        },
      );

      if (body.enabled !== undefined) enabled = body.enabled;
      snapshots.set(session.id, { directory: session.directory, snapshot: body.snapshot });
      changed.Fire();
    } catch (error) {
      Toast.Error(errorMessage(error));
    }
  }

  async function loadInbox(directory) {
    inboxDirectory = directory;

    for (let attempt = 0; ; attempt++) {
      try {
        const state = await call('feedback', {}, { directory });

        inboxes.set(directory, state);
        inboxErrors.delete(directory);
        inboxChanged.Fire();

        return;
      } catch (error) {
        if (error.status !== 404 && attempt < RETRIES) {
          await task.wait(RETRY_SECONDS);

          continue;
        }

        inboxErrors.set(directory, errorMessage(error));
        inboxChanged.Fire();

        return;
      }
    }
  }

  // Runs an inbox action, then reloads the inbox the server's answer left
  // behind, or shows the failure as a toast.
  async function inboxAction(method, input) {
    if (inboxBusy) return;

    inboxBusy = true;
    inboxChanged.Fire();
    try {
      await call(method, input, { directory: inboxDirectory });
      await loadInbox(inboxDirectory);
    } catch (error) {
      Toast.Error(errorMessage(error));
    } finally {
      inboxBusy = false;
      inboxChanged.Fire();
    }
  }

  const prefix = `rpc.${RPC_ID}.`;

  Server.OnEvent(prefix, { server: '*' }).Connect((event) => {
    switch (event.type.slice(prefix.length)) {
      case 'status': {
        const entry = snapshots.get(event.data.key);

        if (entry && entry.directory === event.data.directory) {
          entry.snapshot = event.data.snapshot;
          changed.Fire();
        }

        return;
      }
      case 'targetChanged': {
        const session = Sessions.Routed();

        // Bypasses the re-watch guard: the targets changed, so the pill must
        // refresh now instead of waiting for the next status event.
        if (session && session.id === event.data.sessionID) task.spawn(() => fetchStatus(session));

        return;
      }
      case 'feedbackChanged': {
        if (inboxes.has(event.data.directory)) task.spawn(() => loadInbox(event.data.directory));

        return;
      }
      case 'notice': {
        showNotice(event);

        return;
      }
      case 'sessionsCleanedUp': {
        const { sessionIDs, archive } = event.data;

        closeTabs(event.serverId, sessionIDs);
        if (archive)
          for (const sessionID of sessionIDs)
            task.spawn(() => archiveSession(event.serverId, sessionID));

        return;
      }
      case 'cleanupProgress': {
        if (cleanup.scanID === event.data.scanID) {
          cleanup.progress = event.data;
          cleanup.progressPhase = 'cleanup';
          cleanupChanged.Fire();
        }

        return;
      }
      default:
        return;
    }
  });

  // A notice about a session reaches the window that shows it: the leased
  // session, or the checkout whose inbox loaded. The toast reopens the
  // session's tab in the background, so a closed tab can still be found.
  function showNotice(event) {
    const notice = event.data;
    const { sessionID } = notice;

    if (sessionID) {
      const shown = sessionID === watched.id || (event.directory && inboxes.has(event.directory));

      if (!shown) return;
    }

    if (sessionID && notice.variant === 'info' && notice.openTab !== false) {
      Tabs.Open({ server: event.serverId, sessionId: sessionID, focus: false });
    }

    Toast.Show({
      title: notice.title ?? notice.message,
      ...(notice.title ? { description: notice.message } : {}),
      variant: notice.variant === 'error' ? 'error' : 'default',
      ...(sessionID
        ? {
            actions: [
              {
                label: 'Open session',
                run: () => Tabs.Open({ server: event.serverId, sessionId: sessionID, focus: true }),
              },
            ],
          }
        : {}),
    });
  }

  function closeTabs(server, sessionIDs) {
    const ids = new Set(sessionIDs);

    for (const tab of Tabs.List()) {
      if (tab.kind === 'session' && tab.server === server && ids.has(tab.sessionId))
        Tabs.Close(tab.id);
    }
  }

  async function archiveSession(server, sessionID) {
    try {
      await Server.RequestAsync(
        'PATCH',
        `/api/session/${Server.EncodeUri(sessionID)}`,
        { archived: true },
        { server },
      );
    } catch {
      // Best effort: the server already cleaned the session up.
    }
  }

  Servers.Changed.Connect(() => {
    const keys = new Set(Servers.List().map((info) => info.key));

    for (const key of [...supported.keys()]) {
      if (!keys.has(key)) {
        supported.delete(key);
        probeFailedAt.delete(key);
      }
    }
    changed.Fire();
  });

  Sessions.RoutedChanged.Connect(refreshRouted);
  Sessions.Changed.Connect((session) => {
    const routed = Sessions.Routed();

    if (routed && session.id === routed.id) watch(routed);
  });

  const openExternal = (url) => System.OpenExternal(url);

  ctx.AddComposerPill({
    id: 'status',
    show: (props) => {
      if (!enabled) return undefined;

      const entry = snapshots.get(props.sessionId);

      if (!entry) return undefined;

      const view = statusPill(entry.snapshot, { external: openExternal }, forge);

      if (!view) return undefined;

      return view;
    },
    // The native Desktop host opens the menu only through renderMenu; the
    // view's rows alone do nothing there. The first argument is the view
    // module, not the pill view, so the menu recomputes the rows from the
    // session's snapshot, the way the status panel does.
    renderMenu: (view, props) =>
      view.Memo(
        'status',
        `${props.sessionId}:${changed.Version()}`,
        () => {
          const entry = snapshots.get(props.sessionId);
          const pill = entry ? statusPill(entry.snapshot, { external: openExternal }, forge) : undefined;
          const rows = pill?.rows ?? [];

          // Rows without their own action, like the cleanup summary or a
          // bare status word, open the status panel, where the request
          // URLs are clickable.
          const actionable = rows.map((row) =>
            row.run
              ? row
              : { ...row, run: () => Layout.OpenPanel('status', { sessionId: props.sessionId }) },
          );

          return ui.col(
            { gap: 6 },
            actionable.map((row) =>
              ui.row(
                {
                  gap: 8,
                  align: 'center',
                  px: 8,
                  py: 4,
                  cursor: 'pointer',
                  hover: 'surface-hover',
                  press: 'surface-press',
                  onPress: row.run,
                },
                [
                  ...(row.icon ? [ui.icon(row.icon, { tone: row.tone })] : []),
                  ui.text(row.label, { grow: 1, noWrap: true, truncate: true }),
                  ...(row.detail
                    ? [ui.text(row.detail, { size: 12, color: 'text-weak', noWrap: true })]
                    : []),
                ],
              ),
            ),
          );
        },
      ),
  });

  const routedSession = (sessionId) => Sessions.Get(sessionId) ?? undefined;

  // The status panel's body data: the routed session's snapshot and inbox
  // items, with the host's actions.
  function statusPanel(props) {
    const session = routedSession(props.sessionId);
    const server = session?.serverId;
    const items = sessionItems(
      inboxes.get(props.directory) ?? { items: [], paused: false },
      props.sessionId,
    );
    const snapshot = snapshots.get(props.sessionId)?.snapshot ?? { loading: false };
    const noun = requestNoun(forge);

    return {
      session,
      host: {
        supported: isSupported(server),
        serverName: serverName(server),
        enabled,
        noun,
        sessionId: props.sessionId,
        canAct: isSupported(server) && enabled,
        onOpen: openExternal,
        onRefresh: () => session && task.spawn(() => refreshSession(session)),
        onClean: (sessionId) => openCleanup({ server, directory: props.directory, sessionId }),
      },
      model: statusView(snapshot, items, forge),
      noun,
    };
  }

  ctx.AddPanel({
    id: 'status',
    title: 'PR/MR status',
    icon: 'review',
    width: 420,
    tabTitle: (sessionId) => {
      const entry = snapshots.get(sessionId);

      return entry ? statusTitle(entry.snapshot, forge) : 'PR/MR status';
    },
    render: (view, props) =>
      view.Memo(
        'status',
        `${props.sessionId}:${changed.Version()}:${inboxChanged.Version()}`,
        () => {
          const { host, model, noun } = statusPanel(props);

          if (!host.supported) return renderStatus({ noun }, { ...host, supported: false });
          if (!host.enabled) return renderStatus({ noun }, host);

          return renderStatus(model, host);
        },
      ),
  });

  function feedbackPanelHost(props) {
    const server = routedSession(props.sessionId)?.serverId;

    return {
      supported: isSupported(server),
      serverName: serverName(server),
      canAct: isSupported(server),
      busy: inboxBusy,
      onOpen: openExternal,
      confirm: (spec) =>
        Dialog.ConfirmAsync({
          title: spec.title,
          body: spec.description,
          confirmLabel: spec.confirm,
          ...(spec.danger ? { destructive: true } : {}),
        }),
      onMarkAllRead: () => {
        const inbox = inboxes.get(props.directory);
        const ids = (inbox?.items ?? []).map((item) => item.id);

        return inboxAction('markFeedbackRead', { ids });
      },
      onAcknowledgeRead: () => {
        const inbox = inboxes.get(props.directory);
        const ids = (inbox?.items ?? []).filter((item) => item.read).map((item) => item.id);

        return inboxAction('acknowledgeFeedback', { ids });
      },
      onTogglePause: () => {
        const paused = !(inboxes.get(props.directory)?.paused ?? false);

        return inboxAction('pauseFeedback', { paused });
      },
      onItemAction: (id, action) => {
        switch (action) {
          case 'summarize':
            return inboxAction('summarizeFeedback', { id });
          case 'act':
            return inboxAction('actOnFeedback', { id });
          case 'retry':
            return inboxAction('actOnFeedback', { id, retry: true });
          case 'acknowledge':
            return inboxAction('acknowledgeFeedback', { id });
        }
      },
    };
  }

  ctx.AddPanel({
    id: 'feedback',
    title: 'Review updates',
    icon: 'review',
    width: 420,
    tabTitle: (sessionId) => {
      const inbox = inboxes.get(inboxDirectory);

      if (!inbox) return 'Review updates';

      const unread = sessionItems(inbox, sessionId).filter((item) => !item.read).length;

      if (inbox.paused) return 'Review updates (paused)';

      return unread > 0 ? `Review updates (${unread})` : 'Review updates';
    },
    render: (view, props) =>
      view.Memo(
        'feedback',
        `${props.sessionId}:${inboxChanged.Version()}:${changed.Version()}`,
        () => {
          const model = feedbackView(
            inboxes.get(props.directory),
            props.sessionId,
            inboxErrors.get(props.directory),
          );

          return renderFeedback(model, feedbackPanelHost(props));
        },
      ),
  });

  // Commands explain why nothing happens when the checkout has status off.
  const statusOff = () => {
    if (enabled) return false;

    Toast.Show({
      title: `${requestNoun(forge)} status is off in the plugin's options (status: false)`,
    });

    return true;
  };

  ctx.AddCommand({
    id: 'status',
    title: 'Show PR/MR status',
    description: 'Refresh the session and show the status of its tracked requests',
    keywords: 'PR MR pull request merge request issue',
    group: 'Forge',
    slash: { name: 'forge-status' },
    enabled: () => Boolean(Sessions.Routed()),
    run: async () => {
      const session = Sessions.Routed();

      if (!session) return;
      if (statusOff()) return;

      await refreshSession(session);
      Layout.OpenPanel('status', { sessionId: session.id, mode: 'select' });
    },
  });

  ctx.AddCommand({
    id: 'feedback',
    title: 'Show pending review feedback',
    description: 'Reload the review updates inbox and show its actions',
    group: 'Forge',
    slash: { name: 'forge-feedback' },
    enabled: () => Boolean(Sessions.Routed()),
    run: async () => {
      const session = Sessions.Routed();

      if (!session) return;

      await loadInbox(session.directory);
      Layout.OpenPanel('feedback', { sessionId: session.id, mode: 'select' });
    },
  });

  ctx.AddCommand({
    id: 'open',
    title: 'Open PR/MR in browser',
    description: 'Open the tracked PR/MR in the browser, choosing between several',
    keywords: 'PR MR pull request merge request',
    group: 'Forge',
    slash: { name: 'forge-open' },
    enabled: () => Boolean(Sessions.Routed()),
    run: async () => {
      const session = Sessions.Routed();

      if (!session) return;
      if (statusOff()) return;

      let requests = requestsOf(session.id);

      if (requests.length === 0) {
        await refreshSession(session);
        requests = requestsOf(session.id);
      }

      if (requests.length === 0) {
        Toast.Show({ title: `No ${requestNoun(forge)} for this session` });

        return;
      }

      if (requests.length === 1) {
        openExternal(requests[0].url);

        return;
      }

      const url = await Dialog.SelectAsync({
        title: `Open ${requestNoun(forge)}`,
        options: requests.map((request) => ({
          value: request.url,
          label: `${reference(request)} ${request.title}`,
          description: request.targetProject,
        })),
      });

      if (url) openExternal(url);
    },
  });

  ctx.AddCommand({
    id: 'target',
    title: 'Set session target',
    description: 'Set a PR/MR or issue as the session target, or clear it with "none"',
    keywords: 'target URL issue PR MR',
    group: 'Forge',
    slash: { name: 'forge-target' },
    enabled: () => Boolean(Sessions.Routed()),
    run: async () => {
      const session = Sessions.Routed();

      if (!session) return;

      const url = await Dialog.PromptAsync({
        title: 'Set session target',
        body: 'A full GitHub or GitLab issue, pull request, or merge request URL, or "none" to clear.',
        placeholder: 'https://github.com/owner/repo/pull/1',
      });

      if (!url) return;

      try {
        const output = await call(
          'setTarget',
          { sessionID: session.id, url: url.trim() },
          { directory: session.directory, server: session.serverId },
        );

        Toast.Success(
          output.url ? `Session target set to ${output.url}` : 'Session targets cleared.',
        );
      } catch (error) {
        Toast.Error(errorMessage(error));
      }
    },
  });

  ctx.AddCommand({
    id: 'cleanup',
    title: 'Clean up finished sessions',
    description: 'Archive finished sessions and remove leftover Forgekeeper worktrees',
    group: 'Forge',
    slash: { name: 'forge-cleanup' },
    enabled: () => Boolean(Sessions.Routed()),
    run: () => openCleanup(),
  });

  function requestsOf(sessionId) {
    const lookup = snapshots.get(sessionId)?.snapshot.lookup;

    return lookup?.kind === 'found' ? lookup.requests : [];
  }

  // Resolves the cleanup target: the given session, the routed one, or the
  // first tab's session on a supported server.
  function resolveCleanupTarget(target) {
    if (target?.server) return target;

    const active = Sessions.Routed();

    if (active && isSupported(active.serverId))
      return { server: active.serverId, directory: active.directory };

    for (const tab of Tabs.List()) {
      if (tab.kind !== 'session' || !tab.sessionId) continue;

      const session = Sessions.Get(tab.sessionId, tab.server);

      if (session && isSupported(session.serverId))
        return { server: session.serverId, directory: session.directory };
    }

    return undefined;
  }

  function openCleanup(target) {
    const resolved = resolveCleanupTarget(target);

    if (!resolved) {
      const active = Sessions.Routed();

      Toast.Show({
        title:
          active && !isSupported(active.serverId)
            ? `Forgekeeper is not installed on ${serverName(active.serverId)}.`
            : 'Open a project session to run /forge-cleanup.',
      });

      return;
    }

    if (statusOff()) return;

    cleanup.server = resolved.server;
    cleanup.directory = resolved.directory;
    cleanup.scan = undefined;
    cleanup.error = undefined;
    cleanup.progress = undefined;
    cleanup.confirmKey = undefined;
    Dialog.Open('cleanup', { server: resolved.server, directory: resolved.directory });
    task.spawn(() => loadScan());
  }

  const nextScanID = () => `gui-cleanup-${Date.now()}-${++cleanupScanSeq}`;

  async function loadScan() {
    const scanID = nextScanID();

    cleanup.scanID = scanID;
    cleanup.loading = true;
    cleanup.error = undefined;
    cleanup.progress = undefined;
    cleanupChanged.Fire();
    try {
      const scan = await call(
        'cleanupCandidates',
        { scanID },
        { server: cleanup.server, directory: cleanup.directory },
      );

      cleanup.scan = scan;
    } catch (error) {
      cleanup.error = errorMessage(error);
    } finally {
      cleanup.loading = false;
      cleanupChanged.Fire();
    }
  }

  const cleanupTarget = () => ({
    server: cleanup.server,
    directory: cleanup.directory,
  });

  async function cleanSessions(ids, key) {
    if (cleanup.cleaningKey !== undefined) return;

    cleanup.cleaningKey = key;
    cleanup.progress = undefined;
    cleanup.progressPhase = 'cleanup';
    cleanupChanged.Fire();
    const scanID = nextScanID();

    cleanup.scanID = scanID;
    const archived = [];
    const alreadyArchived = [];
    const failed = [];
    const sweptWorktrees = [];

    try {
      // The RPC takes at most 500 sessions per call, as the legacy GUI did.
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const result = await call(
          'cleanupSessions',
          { sessionIDs: chunk, scanID, allowClientArchive: true },
          cleanupTarget(),
        );

        archived.push(...result.archived);
        alreadyArchived.push(...result.alreadyArchived);
        failed.push(...result.failed);
        if (result.sweptWorktrees) sweptWorktrees.push(...result.sweptWorktrees);

        const pendingClientArchive = result.needsClientArchive ?? [];

        if (pendingClientArchive.length > 0) {
          const clientArchived = [];

          for (const sessionID of pendingClientArchive) {
            try {
              await Server.RequestAsync(
                'PATCH',
                `/api/session/${Server.EncodeUri(sessionID)}`,
                { archived: true },
                { server: cleanup.server },
              );
              clientArchived.push(sessionID);
            } catch {
              // Best effort: the session stays unarchived for the next run.
            }
          }
          if (clientArchived.length > 0) {
            const finalized = await call(
              'cleanupSessions',
              { sessionIDs: clientArchived, scanID, finalizeArchived: true },
              cleanupTarget(),
            );

            archived.push(...finalized.archived);
            alreadyArchived.push(...finalized.alreadyArchived);
            failed.push(...finalized.failed);
          }
        }
      }

      closeTabs(cleanup.server, [...archived, ...alreadyArchived]);
      if (archived.length > 0) {
        const count = archived.length;

        Toast.Show({
          title:
            count === 1
              ? 'Archived 1 session and closed its tab.'
              : `Archived ${count} sessions and closed their tabs.`,
        });
      } else if (alreadyArchived.length > 0 && failed.length === 0) {
        Toast.Show({
          title:
            alreadyArchived.length === 1
              ? 'Session was already archived.'
              : `${alreadyArchived.length} sessions were already archived.`,
        });
      }
      if (failed.length > 0) Toast.Show({ title: formatCleanupFailures(failed), variant: 'error' });

      const doneIDs = [...archived, ...alreadyArchived];

      if (doneIDs.length && cleanup.scan) {
        const next = applySessionCleanupToScan(
          cleanup.scan,
          doneIDs,
          sweptWorktrees.length > 0 ? [...new Set(sweptWorktrees)] : undefined,
        );

        cleanup.scan = next;
        if (next.candidates.length === 0 && (next.worktrees?.length ?? 0) === 0) Dialog.Close();
      }
    } catch (error) {
      Toast.Error(errorMessage(error));
    } finally {
      cleanup.cleaningKey = undefined;
      cleanup.progress = undefined;
      cleanupChanged.Fire();
    }
  }

  function requestWorktreeCleanup(keys) {
    const worktrees = cleanup.scan?.worktrees ?? [];
    const removable = keys
      ? worktrees.filter((worktree) => keys.includes(worktree.directory) && worktree.removable)
      : worktrees.filter((worktree) => worktree.removable);

    if (removable.length === 0) return;

    if (removable.some(worktreeNeedsForceConfirm)) {
      cleanup.confirmKey = keys ? removable[0].directory : 'all-worktrees';
      cleanupChanged.Fire();

      return;
    }

    task.spawn(() =>
      executeWorktreeCleanup(
        removable.map((worktree) => worktree.directory),
        keys ? keys[0] : 'all-worktrees',
      ),
    );
  }

  async function executeWorktreeCleanup(directories, key) {
    if (cleanup.cleaningKey !== undefined) return;

    cleanup.confirmKey = undefined;
    cleanup.cleaningKey = key;
    cleanupChanged.Fire();
    try {
      const result = await call(
        'cleanupWorktrees',
        { directories, allowClientArchive: true },
        cleanupTarget(),
      );
      const clientArchived = [];

      for (const sessionID of result.needsClientArchive ?? []) {
        try {
          await Server.RequestAsync(
            'PATCH',
            `/api/session/${Server.EncodeUri(sessionID)}`,
            { archived: true },
            { server: cleanup.server },
          );
          clientArchived.push(sessionID);
        } catch {
          // Best effort: the worktree itself is already removed.
        }
      }

      closeTabs(cleanup.server, [...result.archivedSessions, ...clientArchived]);
      if (result.removed.length > 0) {
        const count = result.removed.length;

        Toast.Show({
          title:
            count === 1
              ? 'Removed 1 Forgekeeper worktree.'
              : `Removed ${count} Forgekeeper worktrees.`,
        });
      }
      if (result.failed.length > 0)
        Toast.Show({
          title: formatWorktreeCleanupFailures(result.failed),
          variant: 'error',
        });

      if (cleanup.scan)
        cleanup.scan = applyWorktreeCleanupToScan(
          cleanup.scan,
          result.removed,
          result.archivedSessions,
        );
    } catch (error) {
      Toast.Error(errorMessage(error));
    } finally {
      cleanup.cleaningKey = undefined;
      cleanupChanged.Fire();
    }
  }

  ctx.AddDialog({
    id: 'cleanup',
    size: 'large',
    render: (view, props) =>
      view.Memo('cleanup', cleanupChanged.Version(), () => {
        const scan = cleanup.scan ?? { enabled: true, candidates: [], skippedErrors: 0 };
        const model = cleanupViewState(scan);
        const host = {
          cleaningKey: cleanup.cleaningKey,
          disabled: cleanup.loading || cleanup.cleaningKey !== undefined,
          onOpenTab: (row) => {
            Dialog.Close();
            Tabs.Open({ server: cleanup.server, sessionId: row.key, focus: true });
          },
          onCleanSession: (row) => task.spawn(() => cleanSessions([row.key], row.key)),
          onCleanAll: () =>
            task.spawn(() =>
              cleanSessions(
                (cleanup.scan?.candidates ?? []).map((candidate) => candidate.sessionID),
                'all',
              ),
            ),
          onRemoveWorktrees: (keys) => requestWorktreeCleanup(keys),
          onRemoveConfirmed: () => {
            const worktrees = cleanup.scan?.worktrees ?? [];
            const removable =
              cleanup.confirmKey === 'all-worktrees'
                ? worktrees.filter((worktree) => worktree.removable)
                : worktrees.filter((worktree) => worktree.directory === cleanup.confirmKey);

            task.spawn(() =>
              executeWorktreeCleanup(
                removable.map((worktree) => worktree.directory),
                cleanup.confirmKey === 'all-worktrees' ? 'all-worktrees' : cleanup.confirmKey,
              ),
            );
          },
          onCancelConfirm: () => {
            cleanup.confirmKey = undefined;
            cleanupChanged.Fire();
          },
          onRefresh: () => void loadScan(),
        };

        return renderCleanup(model, host);
      }),
  });

  function cleanupViewState(scan) {
    return cleanupView(
      scan,
      {
        loading: cleanup.loading,
        ...(cleanup.error ? { error: cleanup.error } : {}),
        ...(cleanup.cleaningKey !== undefined ? { cleaningKey: cleanup.cleaningKey } : {}),
        ...(cleanup.progress
          ? { progress: cleanup.progress, progressPhase: cleanup.progressPhase }
          : {}),
        ...(cleanup.confirmKey !== undefined ? { confirmKey: cleanup.confirmKey } : {}),
        openTabs: new Set(
          Tabs.List()
            .filter((tab) => tab.sessionId)
            .map((tab) => tab.sessionId),
        ),
      },
      forge,
    );
  }

  ctx.Disposing.Connect(() => {
    if (heartbeatHandle) task.cancel(heartbeatHandle);
    task.spawn(() => Server.RpcAsync(RPC_ID, 'release', { clientID }));
  });

  refreshRouted();
  startHeartbeat();
}

module.exports = { setup };
