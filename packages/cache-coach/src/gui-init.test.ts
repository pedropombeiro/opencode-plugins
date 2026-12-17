import { beforeAll, expect, mock, test } from 'bun:test';

// The desktop part loads as a Psychoscript plugin. The test drives `setup.js`
// directly with a fake context; `init.js` only wires it to the host's
// `defineWindow`. The `@opencode/ui` node constructors are faked too: they
// return plain trees the test walks.

interface UiProps {
  text?: string;
  [key: string]: unknown;
}

interface UiNode {
  kind: string;
  props: UiProps;
  children?: unknown[];
  content?: unknown;
}

interface Signal {
  Connect: (callback: (...args: unknown[]) => void) => void;
  fire: (...args: unknown[]) => void;
}

interface ServerCall {
  method: string;
  path: string;
  options?: Record<string, unknown>;
}

interface ToastRecord {
  title: string;
  description?: string;
  actions?: { label: string; run: () => void }[];
}

interface NotifyRecord {
  id?: string;
  title: string;
  body?: string;
  sessionId?: string;
}

const uiModule = {
  col: (props: UiProps, children: unknown[] = []): UiNode => ({ kind: 'col', props, children }),
  text: (content: unknown, props: UiProps = {}): UiNode => ({ kind: 'text', props, content }),
};

function signal(): Signal {
  const listeners: ((...args: unknown[]) => void)[] = [];

  return {
    Connect: (callback) => {
      listeners.push(callback);
    },
    fire: (...args) => {
      for (const listener of listeners) listener(...args);
    },
  };
}

type DiagnoseRpc = (
  method: string,
  input: Record<string, unknown>,
) => { ok: boolean; json?: unknown } | never;

const TOKENS = {
  input: 60_000,
  output: 1_000,
  reasoning: 0,
  cache: { read: 10_000, write: 5_000 },
};

const sessionSnapshot = (overrides: Record<string, unknown> = {}) => ({
  id: 'ses_1',
  directory: '/repo',
  cost: 0.5,
  providerId: 'google',
  modelId: 'neon',
  busy: false,
  ...overrides,
});

const assistantMessage = (overrides: Record<string, unknown> = {}) => ({
  id: 'a1',
  type: 'assistant',
  agent: 'build',
  model: { providerID: 'google', id: 'neon' },
  tokens: TOKENS,
  time: { created: 2, completed: 3 },
  content: [],
  finish: 'stop',
  ...overrides,
});

const MODELS = [
  {
    id: 'neon',
    modelID: 'neon',
    providerID: 'google',
    name: 'Gemini Neon',
    cost: [{ input: 3, output: 10, cache: { read: 0.1, write: 3 } }],
    limit: { context: 200_000, output: 8192 },
  },
  {
    id: 'compact',
    modelID: 'compact',
    providerID: 'google',
    name: 'Compact Model',
    cost: [{ input: 0.5, output: 2, cache: { read: 0.1, write: 0.5 } }],
    limit: { context: 200_000, output: 8192 },
  },
];

const PROVIDERS = [{ id: 'google', name: 'Google' }];

let setup: ((ctx: unknown) => void) | undefined;
let delayed: (() => void)[] = [];

beforeAll(async () => {
  await mock.module('@opencode/ui', () => uiModule);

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
  const mod = (await import(setupPath)) as { setup: (ctx: unknown) => void };

  setup = mod.setup;
});

let pending: Promise<unknown>[] = [];

function findAll(node: unknown, kind: string, out: UiNode[] = []): UiNode[] {
  if (!node || typeof node !== 'object') return out;

  const candidate = node as UiNode;

  if (candidate.kind === kind) out.push(candidate);

  for (const child of candidate.children ?? []) findAll(child, kind, out);

  return out;
}

function harness(options?: Record<string, unknown>, rpc?: DiagnoseRpc) {
  pending = [];
  delayed = [];
  const serverCalls: ServerCall[] = [];
  const rpcCalls: Record<string, unknown>[] = [];
  const toasts: ToastRecord[] = [];
  const notifications: NotifyRecord[] = [];
  const panels: { id: string; options?: Record<string, unknown> }[] = [];
  const tabs: Record<string, unknown>[] = [];
  const sessions = new Map([['ses_1', sessionSnapshot()]]);
  const messages: Record<string, unknown>[] = [assistantMessage()];
  let model: { providerId: string; modelId: string } | undefined = {
    providerId: 'google',
    modelId: 'neon',
  };
  let routed: Record<string, unknown> | undefined = sessions.get('ses_1');

  const signals = new Map<string, Signal>();
  const composerChanged = signal();
  const commands: Record<string, unknown>[] = [];
  const panelsSpec: Record<string, unknown>[] = [];
  const pills: Record<string, unknown>[] = [];
  let dispose: (() => void) | undefined;

  const ctx = {
    options,
    GetService: (name: string) => {
      switch (name) {
        case 'Server':
          return {
            RequestAsync: async (
              method: string,
              path: string,
              _body: unknown,
              options?: Record<string, unknown>,
            ) => {
              serverCalls.push({ method, path, options });

              if (path.startsWith('/api/session/') && path.includes('/message'))
                return { ok: true, json: { data: messages } };

              if (path === '/api/model') return { ok: true, json: { data: MODELS } };
              if (path === '/api/provider') return { ok: true, json: { data: PROVIDERS } };
              if (path === '/api/config') return { ok: true, json: [] };

              return { ok: false, status: 404, text: '' };
            },
            RpcAsync: async (rpcId: string, method: string, input: Record<string, unknown>) => {
              rpcCalls.push({ rpcId, method, input });

              if (rpc) return rpc(method, input);

              return { ok: true, json: { output: { diagnosis: { cause: 'tools' } } } };
            },
            OnEvent: (prefix: string) => {
              if (!signals.has(prefix)) signals.set(prefix, signal());
              return signals.get(prefix)!;
            },
          };
        case 'Sessions':
          return {
            Get: (sessionID: string) => sessions.get(sessionID) ?? null,
            Open: () => [...sessions.values()],
            Routed: () => routed,
            Changed: signal(),
            RoutedChanged: signal(),
          };
        case 'Composer':
          return {
            Model: () => model,
            PickerChanged: composerChanged,
          };
        case 'Toast':
          return { Show: (toast: ToastRecord) => toasts.push(toast) };
        case 'Notifications':
          return { Notify: (record: NotifyRecord) => notifications.push(record) };
        case 'Layout':
          return {
            OpenPanel: (id: string, options?: Record<string, unknown>) =>
              panels.push({ id, options }),
          };
        case 'Tabs':
          return { Open: (spec: Record<string, unknown>) => tabs.push(spec) };
        default:
          throw new Error(`Unexpected service ${name}`);
      }
    },
    CreateSignal: () => ({ Fire: () => {}, Version: () => 1 }),
    AddComposerPill: (spec: Record<string, unknown>) => pills.push(spec),
    AddPanel: (spec: Record<string, unknown>) => panelsSpec.push(spec),
    AddCommand: (spec: Record<string, unknown>) => commands.push(spec),
    Disposing: {
      Connect: (callback: () => void) => {
        dispose = callback;
      },
    },
  };

  setup!(ctx);

  return {
    serverCalls,
    rpcCalls,
    toasts,
    notifications,
    panels,
    tabs,
    sessions,
    messages,
    pill: () =>
      pills[0] as {
        show: (props: {
          sessionId: string;
          directory: string;
        }) => Record<string, unknown> | undefined;
        run: (props: { sessionId: string }) => void;
      },
    command: () => commands[0] as { run: (input?: string) => unknown; enabled: () => boolean },
    panel: () =>
      panelsSpec[0] as {
        render: (view: unknown, props: { sessionId: string }) => UiNode;
        list: (sessionId: string, open: string[]) => unknown[];
      },
    select: (next: { providerId: string; modelId: string } | undefined) => {
      model = next;
      composerChanged.fire({});
    },
    emit: (type: string, data: Record<string, unknown>) => {
      const prefix = `${type.split('.')[0]}.`;

      signals.get(prefix)?.fire({ type, data });
    },
    firePicker: () => signals.get('composer.')?.fire(undefined),
    runDelayed: () => {
      const running = delayed;

      delayed = [];
      for (const fn of running) fn();
    },
    flush: async () => {
      const running = pending;

      pending = [];
      await Promise.all(running);
    },
    route: (session: Record<string, unknown> | undefined) => {
      routed = session;
    },
    release: () => dispose!(),
  };
}

test('the pill shows the cache indicator once the messages land', async () => {
  const app = harness();

  // Before the read lands the coach has no step, so no indicator shows.
  expect(app.pill().show({ sessionId: 'ses_1', directory: '/repo' })).toBeUndefined();
  await app.flush();

  const view = app.pill().show({ sessionId: 'ses_1', directory: '/repo' });

  expect(view?.label).toContain('cache');
  expect(view?.title).toBe('Prompt cache');
  expect(app.serverCalls.some(({ path }) => path === '/api/model')).toBe(true);
});

test('the slash command opens the panel and the command runs', () => {
  const app = harness();
  const command = app.command();

  expect(command.enabled()).toBe(true);
  command.run();

  expect(app.panels).toEqual([{ id: 'details', options: { sessionId: 'ses_1' } }]);
});

test('the panel renders the coach details', async () => {
  const app = harness();

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  const tree = app
    .panel()
    .render(
      { Memo: (_key: string, _version: unknown, build: () => UiNode) => build() },
      { sessionId: 'ses_1' },
    );

  const texts = findAll(tree, 'text').map(({ content }) => content);

  expect(texts).toContain('Prompt cache');
  expect(texts.some((text) => typeof text === 'string' && text.includes('Gemini Neon'))).toBe(true);
});

test('a finished assistant message with a large tool output toasts', async () => {
  const app = harness();

  app.messages.length = 0;
  app.messages.push(
    assistantMessage({
      content: [
        {
          type: 'tool',
          id: 't1',
          name: 'Bash',
          state: { output: [{ type: 'text', text: 'x'.repeat(80_001) }] },
        },
      ],
    }),
  );

  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  expect(app.toasts).toHaveLength(1);
  expect(app.toasts[0]?.title).toBe('Large tool output');
});

test('a model switch tips the cache rewrite', async () => {
  const app = harness();

  // Load the catalog through a first pill render.
  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  app.select({ providerId: 'google', modelId: 'compact' });
  await app.flush();

  expect(app.toasts).toHaveLength(1);
  expect(app.toasts[0]?.title).toBe('The cache already expired');
});

test('config events refetch the catalog', async () => {
  const app = harness();

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();
  const before = app.serverCalls.filter(({ path }) => path === '/api/model').length;

  app.emit('config.updated', {});
  await app.flush();

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  const after = app.serverCalls.filter(({ path }) => path === '/api/model').length;

  expect(after).toBeGreaterThan(before);
});

test('stops reacting after disposal', async () => {
  const app = harness();

  app.release();
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  expect(app.serverCalls).toHaveLength(0);
});

test('the toast action opens the session tab and the details panel', async () => {
  const app = harness();

  app.messages.length = 0;
  app.messages.push(
    assistantMessage({
      content: [
        {
          type: 'tool',
          id: 't1',
          name: 'Bash',
          state: { output: [{ type: 'text', text: 'x'.repeat(80_001) }] },
        },
      ],
    }),
  );

  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  app.toasts[0]?.actions?.[0]?.run();

  expect(app.tabs).toEqual([{ sessionId: 'ses_1', focus: true }]);
  expect(app.panels).toEqual([{ id: 'details', options: { sessionId: 'ses_1' } }]);
});

test('a page without an assistant message leaves the pill empty', async () => {
  const app = harness();

  app.messages.length = 0;
  app.messages.push({ id: 'u1', type: 'user', time: { created: 1 } });
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  expect(app.pill().show({ sessionId: 'ses_1', directory: '/repo' })).toBeUndefined();
  expect(app.toasts).toHaveLength(0);
});

test('an idle session completes a step whose message has no completion time', async () => {
  const app = harness();

  app.messages.length = 0;
  app.messages.push(assistantMessage({ time: { created: 2 } }));
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  // The session is idle, so the step counts as finished without
  // time.completed and the indicator shows.
  expect(app.pill().show({ sessionId: 'ses_1', directory: '/repo' })?.label).toContain('cache');
});

test('a completed compaction resets the coach without ending a step', async () => {
  const app = harness();

  app.messages.length = 0;
  app.messages.push({ id: 'c1', type: 'compaction', status: 'completed' }, assistantMessage());
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  // The compaction short-circuits the read; no step tip fires.
  expect(app.toasts).toHaveLength(0);
});

test('session events track the busy flip and tolerate an id-less event', async () => {
  const app = harness();

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  const session = app.sessions.get('ses_1')!;

  session.busy = true;
  app.emit('session.updated', { sessionID: 'ses_1' });
  session.busy = false;
  app.emit('session.updated', { sessionID: 'ses_1' });
  app.emit('session.updated', {});

  expect(app.pill().show({ sessionId: 'ses_1', directory: '/repo' })).toBeDefined();
});

test('an expired notice delivers on the clock and leaves the panel', async () => {
  const app = harness();

  // The step started 4.5 minutes ago on the default 5-minute TTL, so the
  // notice is inside its 60-second delivery window right now; the first
  // clock tick delivers it.
  const started = Date.now() - 270_000;

  app.messages.length = 0;
  app.messages.push(assistantMessage({ time: { created: started, completed: started + 1 } }));
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  const render = () =>
    app
      .panel()
      .render(
        { Memo: (_key: string, _version: unknown, build: () => UiNode) => build() },
        { sessionId: 'ses_1' },
      );

  expect(
    findAll(render(), 'text')
      .map(({ content }) => content)
      .some((text) => typeof text === 'string' && text.includes('Estimated prompt cache expiry')),
  ).toBe(true);

  app.runDelayed();

  expect(app.toasts.map(({ title }) => title)).toContain('Prompt cache may expire soon');
  expect(app.notifications.map(({ title }) => title)).toContain('Prompt cache may expire soon');
  expect(
    findAll(render(), 'text')
      .map(({ content }) => content)
      .some((text) => typeof text === 'string' && text.includes('Estimated prompt cache expiry')),
  ).toBe(false);
});

test('a cache miss explains through the server and tips the cause', async () => {
  // The step rewrote most of the context and read none of the previous
  // cache, so the coach flags an unexpected miss and asks the server.
  const app = harness({ minCost: 0.01 });

  // The harness serves the page newest-first, so the current step goes first.
  app.messages.length = 0;
  app.messages.push(
    assistantMessage({
      id: 'a1',
      tokens: { input: 10_000, output: 1_000, reasoning: 0, cache: { read: 0, write: 60_000 } },
      time: { created: 5, completed: 6 },
    }),
    assistantMessage({ id: 'a0', time: { created: 1, completed: 2 } }),
  );
  app.emit('message.updated', { sessionID: 'ses_1' });
  await app.flush();

  expect(app.rpcCalls.map(({ method }) => method)).toContain('diagnose');
  expect(app.toasts.map(({ title }) => title)).toContain('Cache miss');
});

test('a failed or empty diagnosis stays quiet', async () => {
  const missMessages = () => [
    assistantMessage({
      id: 'a1',
      tokens: { input: 10_000, output: 1_000, reasoning: 0, cache: { read: 0, write: 60_000 } },
      time: { created: 5, completed: 6 },
    }),
    assistantMessage({ id: 'a0', time: { created: 1, completed: 2 } }),
  ];

  const failed = harness({ minCost: 0.01 }, () => ({ ok: false }));

  failed.messages.length = 0;
  failed.messages.push(...missMessages());
  failed.emit('message.updated', { sessionID: 'ses_1' });
  await failed.flush();

  expect(failed.rpcCalls.map(({ method }) => method)).toContain('diagnose');
  expect(failed.toasts.map(({ title }) => title)).not.toContain('Cache miss');

  const empty = harness({ minCost: 0.01 }, () => ({ ok: true, json: {} }));

  empty.messages.length = 0;
  empty.messages.push(...missMessages());
  empty.emit('message.updated', { sessionID: 'ses_1' });
  await empty.flush();

  expect(empty.toasts.map(({ title }) => title)).not.toContain('Cache miss');

  const throwing = harness({ minCost: 0.01 }, () => {
    throw new Error('no diagnose method');
  });

  throwing.messages.length = 0;
  throwing.messages.push(...missMessages());
  throwing.emit('message.updated', { sessionID: 'ses_1' });
  await throwing.flush();

  expect(throwing.toasts).toHaveLength(0);
});

test('the panel lists its instance only while open', () => {
  const app = harness();

  expect(app.panel().list('ses_1', ['details'])).toEqual([
    { instance: 'details', title: 'Prompt cache' },
  ]);
  expect(app.panel().list('ses_1', [])).toEqual([]);
});

test('the panel offers the configured compaction model', async () => {
  const app = harness({ compactionModel: 'google/compact' });

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  const tree = app
    .panel()
    .render(
      { Memo: (_key: string, _version: unknown, build: () => UiNode) => build() },
      { sessionId: 'ses_1' },
    );

  expect(
    findAll(tree, 'text')
      .map(({ content }) => content)
      .some((text) => typeof text === 'string' && text.startsWith('Compacting on Compact Model')),
  ).toBe(true);
});

test('a model switch stays quiet without a session or a model', async () => {
  const app = harness();

  app.pill().show({ sessionId: 'ses_1', directory: '/repo' });
  await app.flush();

  app.route(undefined);
  app.select({ providerId: 'google', modelId: 'compact' });
  await app.flush();

  expect(app.toasts).toHaveLength(0);

  app.route(app.sessions.get('ses_1'));
  app.select(undefined);
  await app.flush();

  expect(app.toasts).toHaveLength(0);
});
