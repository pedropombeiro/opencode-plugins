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

function createFakeClient(options: { iid?: string; url?: string; unavailable?: boolean }) {
  const calls: { method: string; directory: string; input: unknown }[] = [];
  const archived: string[] = [];
  const handlers = new Map<string, Set<EventHandler>>();
  const unavailableError = {
    type: 'rpc.unavailable',
    message: 'RPC is unavailable: opencode-forgekeeper',
  };
  const failUnavailable = (): never => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
    throw unavailableError;
  };
  const snap = options.iid ? mrSnapshot(options.iid, options.url!) : { loading: false };

  const rpcProxy = {
    watch: async (input: { keys: string[] }, opts: { location: { directory: string } }) => {
      calls.push({ method: 'watch', directory: opts.location.directory, input });
      if (options.unavailable) failUnavailable();

      const statuses: Record<string, unknown> = {};

      for (const key of input.keys) statuses[key] = snap;
      return { enabled: true, forge: 'gitlab', statuses };
    },
    refresh: async (input: { key: string }, opts: { location: { directory: string } }) => {
      calls.push({ method: 'refresh', directory: opts.location.directory, input });
      if (options.unavailable) failUnavailable();

      return { enabled: true, forge: 'gitlab', snapshot: snap };
    },
    release: async (input: unknown, opts: { location: { directory: string } }) => {
      calls.push({ method: 'release', directory: opts.location.directory, input });
      return {};
    },
    feedback: async (input: unknown, opts: { location: { directory: string } }) => {
      calls.push({ method: 'feedback', directory: opts.location.directory, input });
      if (options.unavailable) failUnavailable();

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
  client: ReturnType<typeof createFakeClient>['client'];
}

const localConn = createFakeClient({
  iid: '101',
  url: 'https://gitlab.com/group/project/-/merge_requests/101',
});
const remoteConn = createFakeClient({
  iid: '202',
  url: 'https://gitlab.com/group/project/-/merge_requests/202',
});
const plainConn = createFakeClient({ unavailable: true });

const makeServer = (
  id: string,
  name: string,
  builtin: boolean,
  conn: ReturnType<typeof createFakeClient>,
): FakeServer => ({
  id,
  name,
  builtin,
  client: conn.client,
});

const localServer = makeServer('sidecar', 'Local', true, localConn);
const remoteServer = makeServer('http://nas:4096', 'nas', false, remoteConn);
const plainServer = makeServer('http://plain:4096', 'plain', false, plainConn);

const [servers, setServers] = solid.createSignal<FakeServer[]>([
  localServer,
  remoteServer,
  plainServer,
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
const exports: { default?: gui.Plugin.Definition } = {};

runInNewContext(readFileSync(process.argv[2], 'utf8'), {
  exports,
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
  setTimeout,
  clearTimeout,
  queueMicrotask,
  AbortController,
});

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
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

// 6. Remote server without Forgekeeper degrades silently and stops heartbeat polling.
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
const plainCallsBeforeHeartbeat = plainConn.calls.length;

for (const tick of intervals) tick();
await settle();
assert.equal(
  plainConn.calls.length,
  plainCallsBeforeHeartbeat,
  'Heartbeat must not poll a remote server where Forgekeeper is unavailable',
);

// Reconnecting the previously-missing remote server once Forgekeeper is installed recovers cleanly.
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
  'Reconnecting a remote server with Forgekeeper installed must recover the pill',
);
assert.equal(commandById('status').enabled, true);

// 7. Removing a server cleans up its listeners; unloading clears all timers and listeners.
setServers([localServer]);
await settle();
assert.equal(remoteReconnectedConn.listeners(), 0);
assert.equal(plainRecoveredConn.listeners(), 0);

if (stop) await stop();
dispose();
assert.equal(localConn.listeners(), 0);
assert.equal(intervals.size, 0);
