// The desktop part for OpenCode Rune: a composer pill showing each session's
// PR/MR and issue status. The server part watches the sessions this window
// shows, through the same RPC lease the TUI uses, and pushes status changes.
// The view model bundles from src/gui-pill.ts into gui/pill.js.
const { statusPill } = require('./pill.js');

// The server part's RPC id, and the lease cadence its watch RPC expects.
const RPC_ID = 'opencode-forgekeeper';
const HEARTBEAT = 60;

function setup(ctx) {
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');
  const System = ctx.GetService('System');
  const changed = ctx.CreateSignal();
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
  const watched = { id: undefined, directory: undefined };
  let heartbeatHandle;
  let enabled = true;
  let forge;

  async function fetchStatus(sessionId, directory) {
    const res = await Server.RpcAsync(
      RPC_ID,
      'watch',
      { clientID, keys: [sessionId], visible: sessionId },
      { directory },
    );

    if (!res.ok) return;

    // The RPC contract wraps results in `{ output: ... }`; the typed TUI
    // client unwraps it, this raw call must too.
    const body = res.json?.output ?? res.json ?? {};

    enabled = body.enabled !== false;
    forge = body.forge;
    snapshots.clear();
    for (const [key, snapshot] of Object.entries(body.statuses ?? {})) {
      snapshots.set(key, { directory, snapshot });
    }

    changed.Fire();
  }

  // Leases the session this window shows, so the server keeps watching its
  // targets. Re-watches only when the session or its checkout changed.
  function watch(sessionId, directory) {
    if (watched.id === sessionId && watched.directory === directory) return;

    watched.id = sessionId;
    watched.directory = directory;
    task.spawn(() => fetchStatus(sessionId, directory));
  }

  function refreshRouted() {
    const session = Sessions.Routed();

    if (session) watch(session.id, session.directory);

    changed.Fire();
  }

  function startHeartbeat() {
    heartbeatHandle = task.delay(HEARTBEAT, async () => {
      const session = Sessions.Routed();

      if (session) await fetchStatus(session.id, session.directory);

      startHeartbeat();
    });
  }

  const prefix = `rpc.${RPC_ID}.`;

  Server.OnEvent(prefix).Connect((event) => {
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
        if (session && session.id === event.data.sessionID)
          task.spawn(() => fetchStatus(session.id, session.directory));

        return;
      }
      default:
        return;
    }
  });

  Sessions.RoutedChanged.Connect(refreshRouted);
  Sessions.Changed.Connect((session) => {
    const routed = Sessions.Routed();

    if (routed && session.id === routed.id) watch(routed.id, routed.directory);
  });

  ctx.AddComposerPill({
    id: 'status',
    show: (props) => {
      if (!enabled) return undefined;

      const entry = snapshots.get(props.sessionId);

      if (!entry) return undefined;

      const view = statusPill(
        entry.snapshot,
        { external: (url) => System.OpenExternal(url) },
        forge,
      );

      if (!view) return undefined;

      return view;
    },
  });

  ctx.Disposing.Connect(() => {
    if (heartbeatHandle) task.cancel(heartbeatHandle);
    task.spawn(() => Server.RpcAsync(RPC_ID, 'release', { clientID }));
  });

  refreshRouted();
  startHeartbeat();
}

module.exports = { setup };
