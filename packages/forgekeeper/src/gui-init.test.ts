import { beforeAll, expect, test } from 'bun:test';

// The desktop part loads as a Psychoscript plugin. The test drives `setup.js`
// directly with a fake context; `init.js` only wires it to the host's
// `defineWindow`.

interface FakeSignal {
  Connect(callback: (...args: never[]) => void): void;
}

interface FakeCtx {
  GetService(name: string): object;
  CreateSignal(): { Fire(): void };
  AddComposerPill(spec: PillSpec): void;
  Disposing: FakeSignal;
}

interface PillSpec {
  id: string;
  show(props: { sessionId: string; directory: string }): PillView | undefined;
}

interface PillRow {
  id: string;
  label: string;
  run?: () => void;
}

interface PillView {
  label: string;
  rows: PillRow[];
}

interface RpcCall {
  rpcId: string;
  method: string;
  input: Record<string, unknown>;
}

interface FakeSession {
  id: string;
  directory: string;
}

const MR_URL = 'https://gitlab.com/group/project/-/merge_requests/4281';

const mr = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  forge: 'gitlab',
  iid: '4281',
  url: MR_URL,
  state: 'opened',
  conflicts: false,
  conflictsKnown: true,
  approved: false,
  awaitingReviewers: [],
  reviewersComplete: true,
  pipeline: { status: 'SUCCESS', label: 'passed' },
  unresolvedThreads: 0,
  threadsComplete: true,
  ...overrides,
});

const snapshotOf = (request: Record<string, unknown>): Record<string, unknown> => ({
  lookup: { kind: 'found', explicitTarget: true, requests: [request] },
  loading: false,
});

let setup: ((ctx: FakeCtx) => void) | undefined;
let pending: Promise<unknown>[] = [];
let delayed: (() => void)[] = [];

beforeAll(async () => {
  Object.defineProperty(globalThis, 'task', {
    value: {
      spawn: (fn: () => unknown) => {
        const result = fn();

        if (result instanceof Promise) pending.push(result);

        return {};
      },
      delay: (_seconds: number, fn: () => void) => {
        delayed.push(fn);

        return {};
      },
      cancel: () => {},
    },
    configurable: true,
  });

  // A non-literal specifier keeps tsc from resolving the CommonJS module.
  const setupPath = '../gui/setup.js';
  const mod = (await import(setupPath)) as { setup: (ctx: FakeCtx) => void };

  setup = mod.setup;
});

function signal() {
  const listeners: ((...args: never[]) => void)[] = [];

  return {
    Connect: (callback: (...args: never[]) => void) => {
      listeners.push(callback);
    },
    fire: (...args: unknown[]) => {
      for (const listener of listeners) (listener as (...args: unknown[]) => void)(...args);
    },
  };
}

function harness(
  statuses: Record<string, unknown> = { ses_1: snapshotOf(mr()) },
  enabled = true,
  ok = true,
) {
  pending = [];
  delayed = [];
  const calls: RpcCall[] = [];
  const opened: string[] = [];
  const routedChanged = signal();
  const sessionChanged = signal();
  const serverEvents = signal();
  let routed: FakeSession | undefined = { id: 'ses_1', directory: '/repo' };
  let pill: PillSpec | undefined;
  let dispose: (() => void) | undefined;

  const ctx: FakeCtx = {
    GetService: (name) => {
      switch (name) {
        case 'Server':
          return {
            RpcAsync: async (rpcId: string, method: string, input: Record<string, unknown>) => {
              calls.push({ rpcId, method, input });

              if (method === 'watch') {
                if (!ok) return { ok: false, status: 500, text: 'boom' };

                // The host wraps RPC results in `{ output: ... }`.
                return { ok: true, json: { output: { enabled, forge: 'gitlab', statuses } } };
              }

              return { ok: true, json: {} };
            },
            OnEvent: () => serverEvents,
          };
        case 'Sessions':
          return {
            Routed: () => routed,
            RoutedChanged: routedChanged,
            Changed: sessionChanged,
          };
        case 'System':
          return {
            OpenExternal: (url: string) => {
              opened.push(url);
            },
          };
        default:
          throw new Error(`Unexpected service ${name}`);
      }
    },
    CreateSignal: () => ({ Fire: () => {} }),
    AddComposerPill: (spec) => {
      pill = spec;
    },
    Disposing: {
      Connect: (callback: () => void) => {
        dispose = callback;
      },
    },
  };

  setup!(ctx);

  const flush = async () => {
    const running = pending;

    pending = [];
    await Promise.all(running);
  };

  return {
    calls,
    opened,
    flush,
    show: (sessionId = 'ses_1', directory = '/repo') => pill!.show({ sessionId, directory }),
    release: () => dispose!(),
    fireRouted: (session: FakeSession | undefined) => {
      routed = session;
      routedChanged.fire();
    },
    moveRouted: (session: FakeSession) => {
      routed = session;
    },
    fireSessionChanged: (session: FakeSession) => sessionChanged.fire(session),
    fireServerEvent: (data: Record<string, unknown>, type = 'status') =>
      serverEvents.fire({ type: `rpc.opencode-forgekeeper.${type}`, data }),
    runDelayed: async () => {
      const callbacks = delayed;

      delayed = [];
      await Promise.all(callbacks.map((callback) => callback()));
    },
  };
}

const watchCalls = (calls: RpcCall[]) => calls.filter((call) => call.method === 'watch');

test('leases the routed session and shows the pill from its snapshot', async () => {
  const app = harness();

  await app.flush();

  const [watch] = watchCalls(app.calls);

  expect(watch.rpcId).toBe('opencode-forgekeeper');
  expect(watch.input.keys).toEqual(['ses_1']);
  expect(watch.input.visible).toBe('ses_1');
  expect(typeof watch.input.clientID).toBe('string');

  const view = app.show();

  expect(view?.label).toContain('!4281');
  expect(view?.rows.map((row) => row.id)).toContain('segment-0');
});

test('hides the pill when the server reports status monitoring off', async () => {
  const app = harness({ ses_1: snapshotOf(mr()) }, false);

  await app.flush();

  expect(app.show()).toBeUndefined();
});

test('refreshes from status events for its own checkout', async () => {
  const app = harness();

  await app.flush();
  expect(app.show()?.label).toContain('!4281');

  app.fireServerEvent({
    directory: '/repo',
    key: 'ses_1',
    snapshot: snapshotOf(mr({ state: 'merged' })),
  });
  expect(app.show()?.label).toContain('merged');

  app.fireServerEvent({ directory: '/other', key: 'ses_1', snapshot: snapshotOf(mr()) });
  expect(app.show()?.label).toContain('merged');
});

test('refetches on targetChanged for the routed session only', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireServerEvent({ sessionID: 'ses_other' }, 'targetChanged');
  await app.flush();
  expect(watchCalls(app.calls)).toHaveLength(0);

  app.fireServerEvent({ sessionID: 'ses_1' }, 'targetChanged');
  await app.flush();
  expect(watchCalls(app.calls)).toHaveLength(1);
});

test('re-watches when the routed session or its checkout changes', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireRouted({ id: 'ses_2', directory: '/repo2' });
  await app.flush();
  expect(watchCalls(app.calls).at(-1)?.input.keys).toEqual(['ses_2']);

  app.calls.length = 0;
  // The session moved to another worktree: the host reports the new checkout
  // on the session, then fires the change event.
  app.moveRouted({ id: 'ses_2', directory: '/repo3' });
  app.fireSessionChanged({ id: 'ses_2', directory: '/repo3' });
  await app.flush();
  expect(watchCalls(app.calls).at(-1)?.input.visible).toBe('ses_2');
  expect(watchCalls(app.calls).at(-1)?.input.keys).toEqual(['ses_2']);
});

test('opens the tracked PR/MR from the pill menu', async () => {
  const app = harness();

  await app.flush();

  const view = app.show();

  view?.rows.find((row) => row.id === 'segment-0')?.run?.();
  expect(app.opened).toEqual([MR_URL]);
});

test('renews the lease on the heartbeat', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  await app.runDelayed();
  await app.flush();
  expect(watchCalls(app.calls)).toHaveLength(1);
});

test('releases the lease when the window goes away', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.release();
  await app.flush();
  expect(app.calls.filter((call) => call.method === 'release')).toHaveLength(1);
});

test('ignores a failed watch answer', async () => {
  const app = harness({ ses_1: snapshotOf(mr()) }, true, false);

  await app.flush();

  expect(app.show()).toBeUndefined();
});

test('watches nothing when no session is routed, and ignores other sessions', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireRouted(undefined);
  app.fireSessionChanged({ id: 'ses_other', directory: '/repo' });
  app.fireServerEvent({}, 'notice');
  await app.flush();
  expect(watchCalls(app.calls)).toHaveLength(0);
});
