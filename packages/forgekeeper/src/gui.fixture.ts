import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as gui from '@opencode/plugin/gui';
import * as solid from 'solid-js';
import * as solidStore from 'solid-js/store';

type EventHandler = (event: { data: unknown; location?: { directory?: string } }) => void;

const mrSnapshot = (iid: string, url: string) => ({
  loading: false,
  revision: 1,
  lookup: {
    kind: 'found',
    explicitTarget: true,
    requests: [
      {
        forge: 'gitlab',
        iid,
        title: `MR ${iid}`,
        url,
        state: 'opened',
        draft: false,
        conflicts: false,
        conflictsKnown: true,
        approved: false,
        hasApprovals: false,
        approvalRequirementsSatisfied: false,
        awaitingReviewers: [],
        reviewersComplete: true,
        targetProject: 'group/project',
        targetBranch: 'main',
        headSha: 'abc',
        pipeline: { status: 'SUCCESS', label: 'passed' },
        unresolvedThreads: 0,
        threadsComplete: true,
      },
    ],
  },
});

function createFakeClient(options: {
  iid?: string;
  url?: string;
  unavailable?: boolean;
  failAttempts?: number;
  failDirectoryAttempts?: Record<string, number>;
}) {
  const calls: { method: string; directory: string; input: unknown }[] = [];
  const archived: string[] = [];
  const handlers = new Map<string, Set<EventHandler>>();
  let unavailable = options.unavailable ?? false;
  let remainingFailures = options.failAttempts ?? 0;
  const remainingWatchByDir = new Map(Object.entries(options.failDirectoryAttempts ?? {}));
  const remainingFeedbackByDir = new Map(Object.entries(options.failDirectoryAttempts ?? {}));
  let snap = options.iid ? mrSnapshot(options.iid, options.url!) : { loading: false };
  const unavailableError = {
    type: 'rpc.unavailable',
    message: 'RPC is unavailable: opencode-forgekeeper',
  };
  const failUnavailable = (): never => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
    throw unavailableError;
  };
  const consumeDirFailure = (counts: Map<string, number>, directory: string) => {
    const remaining = counts.get(directory) ?? 0;

    if (remaining <= 0) return;

    counts.set(directory, remaining - 1);
    failUnavailable();
  };

  const rpcProxy = {
    watch: async (input: { keys: string[] }, opts?: { location?: { directory: string } }) => {
      const directory = opts?.location?.directory ?? '';

      calls.push({ method: 'watch', directory, input });
      if (unavailable) failUnavailable();
      if (remainingFailures > 0) {
        remainingFailures--;
        failUnavailable();
      }

      consumeDirFailure(remainingWatchByDir, directory);

      const statuses: Record<string, unknown> = {};

      for (const key of input.keys) statuses[key] = snap;
      return { enabled: true, forge: 'gitlab', statuses };
    },
    refresh: async (input: { key: string }, opts?: { location?: { directory: string } }) => {
      calls.push({ method: 'refresh', directory: opts?.location?.directory ?? '', input });
      if (unavailable) failUnavailable();

      return { enabled: true, forge: 'gitlab', snapshot: snap };
    },
    release: async (input: unknown, opts?: { location?: { directory: string } }) => {
      calls.push({ method: 'release', directory: opts?.location?.directory ?? '', input });
      return {};
    },
    feedback: async (input: unknown, opts?: { location?: { directory: string } }) => {
      const directory = opts?.location?.directory ?? '';

      calls.push({ method: 'feedback', directory, input });
      if (unavailable) failUnavailable();
      consumeDirFailure(remainingFeedbackByDir, directory);

      return { items: [], paused: false };
    },
    events: {
      on(name: string, listener: EventHandler) {
        const set = handlers.get(name) ?? new Set<EventHandler>();

        set.add(listener);
        handlers.set(name, set);
        return () => set.delete(listener);
      },
    },
  };

  return {
    calls,
    archived,
    setAvailable(next: { iid?: string; url?: string; unavailable: boolean }) {
      unavailable = next.unavailable;
      if (next.iid && next.url) snap = mrSnapshot(next.iid, next.url);
    },
    client: {
      rpc: () => rpcProxy,
      session: {
        update: async (input: { sessionID: string; archived?: boolean }) => {
          archived.push(input.sessionID);
          return {};
        },
      },
    },
    emit(name: string, data: unknown, directory?: string) {
      for (const handler of handlers.get(name) ?? []) {
        handler({ data, ...(directory ? { location: { directory } } : {}) });
      }
    },
    listeners: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

interface FakeServer {
  id: string;
  name: string;
  builtin: boolean;
  compatible: boolean;
  connected: boolean;
  client: ReturnType<typeof createFakeClient>['client'];
}

const localConn = createFakeClient({
  iid: '101',
  url: 'https://gitlab.com/group/project/-/merge_requests/101',
});
const remoteConn = createFakeClient({
  iid: '202',
  url: 'https://gitlab.com/group/project/-/merge_requests/202',
  failAttempts: 2,
});
const plainConn = createFakeClient({ unavailable: true });
const incompatibleConn = createFakeClient({
  iid: '404',
  url: 'https://gitlab.com/group/project/-/merge_requests/404',
});

const makeServer = (
  id: string,
  name: string,
  builtin: boolean,
  conn: ReturnType<typeof createFakeClient>,
  flags?: { compatible?: boolean; connected?: boolean },
): FakeServer => ({
  id,
  name,
  builtin,
  compatible: flags?.compatible ?? true,
  connected: flags?.connected ?? true,
  client: conn.client,
});

const localServer = makeServer('sidecar', 'Local', true, localConn);
const remoteServer = makeServer('http://nas:4096', 'nas', false, remoteConn);
const plainServer = makeServer('http://plain:4096', 'plain', false, plainConn);
const incompatibleServer = makeServer('http://old:4096', 'old', false, incompatibleConn, {
  compatible: false,
});

const [servers, setServers] = solid.createSignal<FakeServer[]>([
  localServer,
  remoteServer,
  plainServer,
  incompatibleServer,
]);

const sessionRef = (server: FakeServer, id = 'ses_shared', directory = '/repo') => ({
  key: `${server.id}\n${id}`,
  id,
  tab: `tab:${server.id}:${id}`,
  server,
  pending: false,
  directory,
  location: { directory },
});

const [current, setCurrent] = solid.createSignal<ReturnType<typeof sessionRef> | undefined>(
  sessionRef(localServer),
);
const [sessions, setSessions] = solid.createSignal([
  sessionRef(localServer),
  sessionRef(remoteServer),
  sessionRef(plainServer),
  sessionRef(incompatibleServer),
]);

const openedTabs: { server: string; id: string }[] = [];
const closedTabs: string[] = [];
const openedExternal: string[] = [];
const toasts: { title: string; variant?: string }[] = [];
const notifications: { id: string; session?: { server: string; id: string } }[] = [];
const commands: (() => gui.Command)[] = [];
let composerPill:
  { show: (input: { session: unknown }) => gui.ComposerPillView | undefined } | undefined;
const intervals = new Set<() => void>();
let now = 100_000;
let nextTimeoutID = 1;
const timeouts = new Map<number, { fn: () => void; ms: number }>();
const FakeDate = Object.assign(
  (...args: ConstructorParameters<typeof Date>) =>
    args.length ? new Date(...args) : new Date(now),
  { now: () => now },
);
const exports: { default?: gui.Plugin.Definition } = {};

runInNewContext(readFileSync(process.argv[2], 'utf8'), {
  exports,
  Date: FakeDate,
  require(name: string) {
    if (name === '@opencode/plugin/gui') return gui;
    if (name === 'solid-js') return solid;
    if (name === 'solid-js/store') return solidStore;

    if (name === 'solid-js/web') {
      return { template: () => () => undefined, delegateEvents: () => {} };
    }

    // Rollup keeps bare requires for Node built-ins imported by shared server
    // modules; returning an empty object verifies the GUI never calls them.
    if (isBuiltin(name)) return {};

    throw new Error(`Unexpected runtime module: ${name}`);
  },
  setInterval(callback: () => void) {
    intervals.add(callback);
    return callback;
  },
  clearInterval(callback: () => void) {
    intervals.delete(callback);
  },
  setTimeout(callback: () => void, ms = 0) {
    if (ms <= 0) return setTimeout(callback, 0);

    const id = nextTimeoutID++;

    timeouts.set(id, { fn: callback, ms });
    return id;
  },
  clearTimeout(id: number) {
    timeouts.delete(id);
  },
  queueMicrotask,
  AbortController,
});

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const drainTimers = async () => {
  for (let round = 0; round < 20 && timeouts.size > 0; round++) {
    const batch = [...timeouts.entries()];

    timeouts.clear();
    let maxDelay = 0;

    for (const [, entry] of batch) {
      if (entry.ms > maxDelay) maxDelay = entry.ms;
      entry.fn();
    }

    now += maxDelay;
    await settle();
  }
};

let dispose = () => {};
const stop = solid.createRoot((cleanup) => {
  dispose = cleanup;
  return exports.default!.setup!({
    id: 'opencode-forgekeeper',
    options: {},
    client: localServer.client,
    add(registry: unknown, item: unknown) {
      if (registry === gui.ComposerPill) {
        composerPill = item as typeof composerPill;
      } else if (registry === gui.Command) {
        commands.push(item as () => gui.Command);
      }
    },
    sessions: { current, list: sessions },
    tabs: {
      list: () => sessions().map((session) => ({ key: session.tab, session })),
      open: (target: { server: string; id: string }) => openedTabs.push(target),
      close: (key: string) => closedTabs.push(key),
    },
    servers: {
      list: () => servers().map((server) => server.id),
      get: (id: string) => servers().find((server) => server.id === id),
    },
    system: { openExternal: (url: string) => openedExternal.push(url) },
    toast: { show: (value: { title: string; variant?: string }) => toasts.push(value) },
    layout: { open: () => {} },
    dialogs: { open: () => {}, confirm: async () => false, select: async () => undefined },
    attention: {
      notify: async (value: { id: string; session?: { server: string; id: string } }) => {
        notifications.push(value);
        return {};
      },
    },
    ui: {},
  } as unknown as Parameters<NonNullable<gui.Plugin.Definition['setup']>>[0]);
});

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const commandById = (id: string) => commands.map((fn) => fn()).find((cmd) => cmd.id === id)!;

await settle();
// Incompatible servers are skipped without probing or wiring.
assert.equal(incompatibleConn.calls.length, 0, 'Incompatible server must not be probed');
assert.equal(incompatibleConn.listeners(), 0);
// Remote server is still retrying its startup rpc.unavailable; drain timers so probes settle.
await drainTimers();
assert.equal(
  remoteConn.calls.filter((call) => call.method === 'watch' && call.directory === '').length,
  3,
  'Remote server probe must recover after transient startup rpc.unavailable',
);
assert.equal(
  plainConn.calls.filter((call) => call.method === 'watch').length,
  11,
  'Plain remote server probe must stop after bounded retries',
);
assert.equal(plainConn.listeners(), 0, 'Plain remote server must attach no RPC event listeners');
assert.equal(
  plainConn.calls.some((call) => call.method === 'feedback'),
  false,
  'Plain remote server must not call feedback before probe succeeds',
);

// 1. Local built-in server shows its MR pill.
const localPill = composerPill!.show({ session: current() });

assert.match(localPill?.label ?? '', /^!101\b/, 'Built-in server must show MR !101');

// 2. Switching to remote server with the SAME directory and session ID shows remote MR !202.
setCurrent(sessionRef(remoteServer));
await settle();
const remotePill = composerPill!.show({ session: current() });

assert.match(remotePill?.label ?? '', /^!202\b/, 'Remote server must show its own MR !202');
assert.equal(commandById('status').enabled, true);
assert.equal(commandById('open').enabled, true);
assert.equal(commandById('cleanup').enabled, true);

await commandById('open').run?.('');
assert.deepEqual(openedExternal, ['https://gitlab.com/group/project/-/merge_requests/202']);

// 3. Remote notice targets remote server ID, never sidecar.
remoteConn.emit(
  'notice',
  { sessionID: 'ses_shared', title: 'Review received', message: 'New comment', variant: 'info' },
  '/repo',
);
assert.deepEqual(plain(openedTabs), [{ server: 'http://nas:4096', id: 'ses_shared' }]);
assert.deepEqual(plain(notifications.at(-1)?.session), {
  server: 'http://nas:4096',
  id: 'ses_shared',
});
assert.match(notifications.at(-1)?.id ?? '', /^forgekeeper:http:\/\/nas:4096:/);

// 4. Remote sessionsCleanedUp archives via remote client and closes only remote tab.
remoteConn.emit('sessionsCleanedUp', { sessionIDs: ['ses_shared'], archive: true }, '/repo');
await settle();
assert.deepEqual(closedTabs, ['tab:http://nas:4096:ses_shared']);
assert.deepEqual(remoteConn.archived, ['ses_shared']);
assert.deepEqual(localConn.archived, []);

// 5. Reconnecting remote server unsubscribes old client, releases old leases, and watches on new client.
const remoteReconnectedConn = createFakeClient({
  iid: '203',
  url: 'https://gitlab.com/group/project/-/merge_requests/203',
});
const remoteReconnected = makeServer('http://nas:4096', 'nas', false, remoteReconnectedConn);

setServers([localServer, remoteReconnected, plainServer]);
setSessions([sessionRef(localServer), sessionRef(remoteReconnected), sessionRef(plainServer)]);
setCurrent(sessionRef(remoteReconnected));
await settle();
assert.equal(remoteConn.listeners(), 0, 'Reconnect must unsubscribe old remote RPC listeners');
assert.equal(
  remoteConn.calls.some((call) => call.method === 'release'),
  true,
  'Reconnect must release leases on old remote client',
);
assert.match(
  composerPill!.show({ session: current() })?.label ?? '',
  /^!203\b/,
  'Reconnected remote server must show updated MR !203',
);

// 6. Remote server without Forgekeeper degrades silently and never polls or subscribes.
setCurrent(sessionRef(plainServer));
await settle();
assert.equal(
  composerPill!.show({ session: current() }),
  undefined,
  'Remote server without Forgekeeper must hide the composer pill',
);
assert.equal(commandById('status').enabled, false);
assert.equal(commandById('feedback').enabled, false);
assert.equal(commandById('open').enabled, false);
assert.equal(commandById('cleanup').enabled, false);
assert.equal(plainConn.listeners(), 0);
const plainCallsBeforeHeartbeat = plainConn.calls.length;

for (const tick of intervals) tick();
await settle();
assert.equal(
  plainConn.calls.length,
  plainCallsBeforeHeartbeat,
  'Heartbeat must not poll a remote server where Forgekeeper is unavailable',
);

// Home screen skips unsupported remote tabs when resolving /forge-cleanup.
setCurrent(undefined);
setSessions([sessionRef(plainServer)]);
await settle();
assert.equal(
  commandById('cleanup').enabled,
  false,
  'Cleanup command must stay disabled when only unsupported remote tabs exist',
);
setSessions([sessionRef(localServer), sessionRef(remoteReconnected), sessionRef(plainServer)]);

// 7. Reconnecting inside cooldown sends no RPC immediately, then probes automatically once cooldown expires.
plainConn.setAvailable({
  iid: '301',
  url: 'https://gitlab.com/group/project/-/merge_requests/301',
  unavailable: false,
});
setServers([
  localServer,
  remoteReconnected,
  makeServer('http://plain:4096', 'plain', false, plainConn, { connected: false }),
]);
await settle();
const plainReconnected = makeServer('http://plain:4096', 'plain', false, plainConn, {
  connected: true,
});

setServers([localServer, remoteReconnected, plainReconnected]);
setSessions([sessionRef(localServer), sessionRef(remoteReconnected), sessionRef(plainReconnected)]);
setCurrent(sessionRef(plainReconnected));
await settle();
assert.equal(
  plainConn.calls.length,
  plainCallsBeforeHeartbeat,
  'Reconnect inside probe cooldown must not send a probe RPC immediately',
);
assert.equal(
  timeouts.size,
  1,
  'Reconnect inside probe cooldown must schedule a delayed re-probe for the remaining window',
);

// Letting the scheduled cooldown timer fire recovers on the same client without a second reconnect.
await drainTimers();
assert.match(
  composerPill!.show({ session: current() })?.label ?? '',
  /^!301\b/,
  'Scheduled re-probe after cooldown must recover once Forgekeeper is installed',
);
assert.equal(commandById('status').enabled, true);

// Removing Forgekeeper from a previously wired remote server and reconnecting drops it silently.
const toastsBeforeUninstall = toasts.length;

plainConn.setAvailable({ unavailable: true });
setServers([
  localServer,
  remoteReconnected,
  makeServer('http://plain:4096', 'plain', false, plainConn, { connected: false }),
]);
await settle();
const plainUninstalled = makeServer('http://plain:4096', 'plain', false, plainConn, {
  connected: true,
});

setServers([localServer, remoteReconnected, plainUninstalled]);
setSessions([sessionRef(localServer), sessionRef(remoteReconnected), sessionRef(plainUninstalled)]);
setCurrent(sessionRef(plainUninstalled));
await settle();
await drainTimers();
assert.equal(composerPill!.show({ session: current() }), undefined);
assert.equal(commandById('status').enabled, false);
assert.equal(plainConn.listeners(), 0);
assert.equal(toasts.length, toastsBeforeUninstall, 'Uninstalled remote plugin must show no error');

// Replacing the client identity bypasses cooldown and recovers immediately.
const plainRecoveredConn = createFakeClient({
  iid: '303',
  url: 'https://gitlab.com/group/project/-/merge_requests/303',
});
const plainRecovered = makeServer('http://plain:4096', 'plain', false, plainRecoveredConn);

setServers([localServer, remoteReconnected, plainRecovered]);
setSessions([sessionRef(localServer), sessionRef(remoteReconnected), sessionRef(plainRecovered)]);
setCurrent(sessionRef(plainRecovered));
await settle();
assert.match(
  composerPill!.show({ session: current() })?.label ?? '',
  /^!303\b/,
  'Reconnecting with a new client must bypass cooldown and recover the pill',
);
assert.equal(commandById('status').enabled, true);

// 8. A server that starts incompatible or disconnected waits until compatible and connected.
const lateConn = createFakeClient({
  iid: '505',
  url: 'https://gitlab.com/group/project/-/merge_requests/505',
  failDirectoryAttempts: { '/cold-worktree': 1 },
});
const lateOffline = makeServer('http://late:4096', 'late', false, lateConn, { connected: false });

setServers([localServer, remoteReconnected, plainRecovered, lateOffline]);
await settle();
assert.equal(lateConn.calls.length, 0, 'Disconnected remote server must not be probed');
const lateOnline = makeServer('http://late:4096', 'late', false, lateConn, { connected: true });
const lateColdSession = sessionRef(lateOnline, 'ses_cold', '/cold-worktree');

setServers([localServer, remoteReconnected, plainRecovered, lateOnline]);
setSessions([
  sessionRef(localServer),
  sessionRef(remoteReconnected),
  sessionRef(plainRecovered),
  lateColdSession,
]);
setCurrent(lateColdSession);
await settle();
// A cold remote directory returning transient rpc.unavailable after probe succeeds must stay
// supported and retry both watch and feedback until the directory's Location finishes loading.
assert.equal(
  commandById('status').enabled,
  true,
  'Cold remote directory rpc.unavailable must not disable commands after probe succeeded',
);
await drainTimers();
assert.match(
  composerPill!.show({ session: current() })?.label ?? '',
  /^!505\b/,
  'Remote server must recover pill after cold directory watch/feedback retry',
);
assert.equal(
  lateConn.calls.filter((call) => call.method === 'watch' && call.directory === '/cold-worktree')
    .length,
  2,
  'Cold remote directory must retry watch after transient rpc.unavailable',
);
assert.equal(
  lateConn.calls.filter((call) => call.method === 'feedback' && call.directory === '/cold-worktree')
    .length,
  2,
  'Cold remote directory must retry feedback after transient rpc.unavailable',
);

// 9. Removing a server cleans up its listeners; unloading clears all timers and listeners.
setServers([localServer]);
await settle();
assert.equal(remoteReconnectedConn.listeners(), 0);
assert.equal(plainRecoveredConn.listeners(), 0);
assert.equal(lateConn.listeners(), 0);

if (stop) await stop();
dispose();
assert.equal(localConn.listeners(), 0);
assert.equal(intervals.size, 0);
assert.equal(timeouts.size, 0);
