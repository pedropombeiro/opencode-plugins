import { beforeAll, expect, mock, test } from 'bun:test';

// The desktop part loads as a Psychoscript plugin. The test drives `setup.js`
// directly with a fake context and a fake `@opencode/ui`; `init.js` only wires
// it to the host's `defineWindow`.

interface FakeNode {
  kind: string;
  props: Record<string, unknown>;
  content?: string | number;
  children: FakeNode[];
}

const container =
  (kind: string) =>
  (...args: unknown[]): FakeNode => {
    const props =
      typeof args[0] === 'object' && args[0] !== null ? (args[0] as Record<string, unknown>) : {};
    const children = (Array.isArray(args[1]) ? args[1] : []) as FakeNode[];

    return { kind, props, children };
  };

const uiFake = {
  box: container('box'),
  col: container('col'),
  row: container('row'),
  text: (content: string | number, props: Record<string, unknown> = {}): FakeNode => ({
    kind: 'text',
    props,
    content,
    children: [],
  }),
  button: (props: Record<string, unknown>): FakeNode => ({ kind: 'button', props, children: [] }),
  icon: (name: string, props: Record<string, unknown> = {}): FakeNode => ({
    kind: 'icon',
    props,
    content: name,
    children: [],
  }),
};

void mock.module('@opencode/ui', () => uiFake);

const viewFake = {
  Memo: (_key: string, _version: unknown, build: () => FakeNode | undefined) => build(),
  Handler: (callback: unknown) => callback,
};

const texts = (node: FakeNode | undefined): string[] =>
  node
    ? [
        ...(node.content === undefined ? [] : [String(node.content)]),
        ...node.children.flatMap(texts),
      ]
    : [];

const findAll = (node: FakeNode | undefined, kind: string): FakeNode[] =>
  node
    ? [
        ...(node.kind === kind ? [node] : []),
        ...node.children.flatMap((child) => findAll(child, kind)),
      ]
    : [];

function button(root: FakeNode | undefined, label: string): FakeNode {
  const found = findAll(root, 'button').find((node) => node.props.text === label);

  if (!found) throw new Error(`No ${label} button in the rendered tree.`);

  return found;
}

const press = async (node: FakeNode) => {
  await (node.props.onPress as (() => unknown) | undefined)?.();
};

// Lets the untracked promise chains, such as inbox retries, run to completion.
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

const pressRow = async (node: FakeNode | undefined, title: string) => {
  const found = findAll(node, 'box').find((box) => {
    const text = box.children[0] as FakeNode | undefined;

    return box.props.cursor === 'pointer' && text?.content === title;
  });

  if (!found) throw new Error(`No tappable row titled ${title}.`);
  await press(found);
};

interface PillSpec {
  id: string;
  show(props: { sessionId: string; directory: string }): PillView | undefined;
  renderMenu?(
    view: {
      Memo: (
        key: string,
        version: string,
        build: () => FakeNode | undefined,
      ) => FakeNode | undefined;
    },
    props: { sessionId: string; directory: string },
  ): FakeNode | undefined;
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

interface PanelSpec {
  id: string;
  title: string;
  tabTitle?: (sessionId: string) => string;
  render(view: unknown, props: Record<string, unknown>): FakeNode | undefined;
}

interface CommandSpec {
  id: string;
  title: string;
  enabled?: () => boolean;
  run(input?: string): unknown;
}

interface DialogSpec {
  id: string;
  render(view: unknown, props: { data?: Record<string, unknown> }): FakeNode | undefined;
}

interface RpcCall {
  rpcId: string;
  method: string;
  input: Record<string, unknown>;
  options: Record<string, unknown>;
}

interface FakeSession {
  id: string;
  directory: string;
  serverId: string;
}

interface RpcResponse {
  ok: boolean;
  status?: number;
  json?: unknown;
  text?: string;
  error?: string;
}

const PROBE_ATTEMPTS = 6;
const MR_URL = 'https://gitlab.com/group/project/-/merge_requests/4281';
const ISSUE_URL = 'https://gitlab.com/group/project/-/issues/42';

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

const inboxItem = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'fb_1',
  sessionID: 'ses_1',
  kind: 'review-request',
  title: 'New comment on the MR',
  url: MR_URL,
  links: [],
  read: false,
  postedAt: 1_700_000_000_000,
  details: [],
  ...overrides,
});

const candidate = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  sessionID: 'ses_9',
  title: 'Finished work',
  directory: '/repo',
  reason: 'merged-requests',
  targets: [],
  pendingFeedback: 0,
  ...overrides,
});

const worktree = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  directory: '/repo/.forgekeeper/wt-1',
  name: 'wt-1',
  url: MR_URL,
  reference: '!4281',
  state: 'merged',
  superseded: false,
  dirtyFiles: 0,
  hasLocalCommits: false,
  extraSessions: [],
  linkedSessionIDs: [],
  reasons: [],
  autoSafe: true,
  removable: true,
  ...overrides,
});

let setup: ((ctx: unknown) => void) | undefined;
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
      wait: async (seconds: number) => seconds,
      cancel: () => {},
    },
    configurable: true,
  });

  // A non-literal specifier keeps tsc from resolving the CommonJS module.
  const setupPath = '../gui/setup.js';
  const mod = (await import(setupPath)) as { setup: (ctx: unknown) => void };

  setup = mod.setup;
});

function signal() {
  const listeners: ((...args: never[]) => void)[] = [];
  let version = 0;

  return {
    Connect: (callback: (...args: never[]) => void) => {
      listeners.push(callback);
    },
    Version: () => version,
    fire: (...args: unknown[]) => {
      version++;
      for (const listener of listeners) (listener as (...args: unknown[]) => void)(...args);
    },
    Fire: (...args: unknown[]) => {
      version++;
      for (const listener of listeners) (listener as (...args: unknown[]) => void)(...args);
    },
  };
}

interface HarnessOptions {
  statuses?: Record<string, unknown>;
  enabled?: boolean;
  ok?: boolean;
  serverId?: string;
  inbox?: Record<string, unknown>;
  servers?: { key: string; name: string }[];
  sessions?: Record<string, FakeSession>;
  requestError?: string;
  routes?: Record<
    string,
    | RpcResponse
    | ((input: Record<string, unknown>, options: Record<string, unknown>) => RpcResponse)
  >;
}

function harness(options: HarnessOptions = {}) {
  pending = [];
  delayed = [];
  const {
    statuses = { ses_1: snapshotOf(mr()) },
    enabled = true,
    ok = true,
    serverId = 'local',
    inbox = { items: [], paused: false },
    servers = [{ key: 'local', name: 'This machine' }],
    sessions = { ses_1: { id: 'ses_1', directory: '/repo', serverId } },
    requestError,
    routes = {},
  } = options;

  const calls: RpcCall[] = [];
  const requests: { method: string; path: string; body: unknown; options: unknown }[] = [];
  const opened: string[] = [];
  const panelsOpened: { panelId: string; options: unknown }[] = [];
  const dialogsOpened: { id: string; data?: Record<string, unknown> }[] = [];
  const dialogsClosed: number[] = [];
  const confirms: Record<string, unknown>[] = [];
  const prompts: Record<string, unknown>[] = [];
  const selects: Record<string, unknown>[] = [];
  const toasts: Record<string, unknown>[] = [];
  const tabsOpened: Record<string, unknown>[] = [];
  const tabsClosed: string[] = [];
  const confirmAnswers: boolean[] = [];
  const promptAnswers: (string | null)[] = [];
  const selectAnswers: (string | null)[] = [];
  const routedChanged = signal();
  const sessionChanged = signal();
  const serversChanged = signal();
  const serverEvents = signal();
  let serverList = [...servers];
  let routed: FakeSession | undefined = sessions.ses_1 ?? {
    id: 'ses_1',
    directory: '/repo',
    serverId,
  };
  let pill: PillSpec | undefined;
  let dispose: (() => void) | undefined;
  let dialog: DialogSpec | undefined;
  const panels = new Map<string, PanelSpec>();
  const commands = new Map<string, CommandSpec>();
  const tabs = [
    { id: 'tab_0', kind: 'chat', server: routed.serverId },
    { id: 'tab_1', kind: 'session', server: routed.serverId, sessionId: 'ses_1' },
    { id: 'tab_2', kind: 'session', server: routed.serverId, sessionId: 'ses_9' },
  ];

  const respond = (
    method: string,
    input: Record<string, unknown>,
    options: Record<string, unknown>,
  ): RpcResponse => {
    const route = routes[method];

    if (route) return typeof route === 'function' ? route(input, options) : route;

    switch (method) {
      case 'watch':
        return ok
          ? { ok: true, json: { output: { enabled, forge: 'gitlab', statuses } } }
          : { ok: false, status: 500, text: 'boom' };
      case 'refresh':
        return {
          ok: true,
          json: { output: { enabled, forge: 'gitlab', snapshot: statuses.ses_1 ?? {} } },
        };
      case 'feedback':
        return { ok: true, json: { output: inbox } };
      case 'setTarget':
        return { ok: true, json: { output: { url: input.url } } };
      case 'cleanupCandidates':
        return { ok: true, json: { output: { enabled: true, candidates: [], skippedErrors: 0 } } };
      case 'cleanupSessions':
        return {
          ok: true,
          json: { output: { archived: [], alreadyArchived: [], failed: [] } },
        };
      case 'cleanupWorktrees':
        return {
          ok: true,
          json: { output: { removed: [], archivedSessions: [], failed: [] } },
        };
      default:
        return { ok: true, json: { output: {} } };
    }
  };

  const ctx = {
    GetService: (name: string) => {
      switch (name) {
        case 'Server':
          return {
            RpcAsync: async (
              rpcId: string,
              method: string,
              input: Record<string, unknown>,
              requestOptions: Record<string, unknown> = {},
            ) => {
              calls.push({ rpcId, method, input, options: requestOptions });

              return respond(method, input ?? {}, requestOptions);
            },
            RequestAsync: async (
              method: string,
              path: string,
              body: unknown,
              requestOptions: unknown,
            ) => {
              requests.push({ method, path, body, options: requestOptions });

              if (requestError) throw new Error(requestError);

              return { ok: true, status: 200, json: {} };
            },
            EncodeUri: (value: string) => value,
            OnEvent: () => serverEvents,
          };
        case 'Sessions':
          return {
            Routed: () => routed,
            RoutedChanged: routedChanged,
            Changed: sessionChanged,
            Get: (id: string) => sessions[id] ?? null,
          };
        case 'Servers':
          return {
            List: () =>
              serverList.map((server) => ({
                key: server.key,
                name: server.name,
                isLocal: server.key === 'local',
                current: server.key === 'local',
                state: 'ready',
              })),
            Changed: serversChanged,
          };
        case 'System':
          return {
            OpenExternal: (url: string) => {
              opened.push(url);
            },
          };
        case 'Layout':
          return {
            OpenPanel: (panelId: string, panelOptions: unknown) => {
              panelsOpened.push({ panelId, options: panelOptions });
            },
          };
        case 'Dialog':
          return {
            Open: (id: string, data?: Record<string, unknown>) => {
              dialogsOpened.push({ id, data });
            },
            Close: () => {
              dialogsClosed.push(1);
            },
            ConfirmAsync: async (spec: Record<string, unknown>) => {
              confirms.push(spec);

              return confirmAnswers.shift() ?? true;
            },
            PromptAsync: async (spec: Record<string, unknown>) => {
              prompts.push(spec);

              return promptAnswers.shift() ?? null;
            },
            SelectAsync: async (spec: Record<string, unknown>) => {
              selects.push(spec);

              return selectAnswers.shift() ?? null;
            },
          };
        case 'Toast':
          return {
            Show: (spec: Record<string, unknown>) => {
              toasts.push(spec);
            },
            Info: (title: string) => {
              toasts.push({ title, variant: 'default' });
            },
            Success: (title: string) => {
              toasts.push({ title, variant: 'success' });
            },
            Error: (title: string) => {
              toasts.push({ title, variant: 'error' });
            },
          };
        case 'Tabs':
          return {
            List: () => tabs,
            Open: (spec: Record<string, unknown>) => {
              tabsOpened.push(spec);

              return 'tab_new';
            },
            Close: (tabId: string) => {
              tabsClosed.push(tabId);
            },
          };
        default:
          throw new Error(`Unexpected service ${name}`);
      }
    },
    CreateSignal: () => signal(),
    AddComposerPill: (spec: PillSpec) => {
      pill = spec;
    },
    AddPanel: (spec: PanelSpec) => {
      panels.set(spec.id, spec);
    },
    AddCommand: (spec: CommandSpec) => {
      commands.set(spec.id, spec);
    },
    AddDialog: (spec: DialogSpec) => {
      dialog = spec;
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
    requests,
    opened,
    panelsOpened,
    dialogsOpened,
    dialogsClosed,
    confirms,
    prompts,
    selects,
    toasts,
    tabsOpened,
    tabsClosed,
    confirmAnswers,
    promptAnswers,
    selectAnswers,
    panels,
    commands,
    get dialog() {
      return dialog!;
    },
    flush,
    show: (sessionId = 'ses_1', directory = '/repo') => pill!.show({ sessionId, directory }),
    renderMenu: (sessionId = 'ses_1', directory = '/repo') =>
      pill!.renderMenu?.(viewFake, { sessionId, directory }),
    renderPanel: (id: string, sessionId = 'ses_1', directory = '/repo') =>
      panels.get(id)!.render(viewFake, { sessionId, directory, active: true, placement: 'side' }),
    tabTitle: (id: string, sessionId = 'ses_1') => panels.get(id)!.tabTitle!(sessionId),
    runCommand: (id: string) => commands.get(id)!.run(),
    renderDialog: (data: Record<string, unknown> = {}) => dialog!.render(viewFake, { data }),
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
      serverEvents.fire({ type: `rpc.opencode-forgekeeper.${type}`, data, serverId: 'local' }),
    fireServersChanged: (next?: { key: string; name: string }[]) => {
      if (next) serverList = next;
      serversChanged.fire();
    },
    runDelayed: async () => {
      const callbacks = delayed;

      delayed = [];
      await Promise.all(callbacks.map((callback) => callback()));
    },
  };
}

const watchCalls = (calls: RpcCall[]) => calls.filter((call) => call.method === 'watch');
const callsOf = (app: ReturnType<typeof harness>, method: string) =>
  app.calls.filter((call) => call.method === method);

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
  const app = harness({ statuses: { ses_1: snapshotOf(mr()) }, enabled: false });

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

  app.fireRouted({ id: 'ses_2', directory: '/repo2', serverId: 'local' });
  await app.flush();
  expect(watchCalls(app.calls).at(-1)?.input.keys).toEqual(['ses_2']);

  app.calls.length = 0;
  // The session moved to another worktree: the host reports the new checkout
  // on the session, then fires the change event.
  app.moveRouted({ id: 'ses_2', directory: '/repo3', serverId: 'local' });
  app.fireSessionChanged({ id: 'ses_2', directory: '/repo3', serverId: 'local' });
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

test('renders the pill rows as a host menu whose press opens the URL', async () => {
  const app = harness();

  await app.flush();

  const menu = app.renderMenu();

  expect(menu?.kind).toBe('col');

  const row = menu?.children[0];

  expect(row?.kind).toBe('row');
  (row?.props.onPress as (() => void) | undefined)?.();
  expect(app.opened).toEqual([MR_URL]);
});

test('menu rows without an action open the status panel', async () => {
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'none',
          reason: 'All session targets are merged',
          cleanupReady: { kind: 'merged-requests', reason: 'All MRs merged' },
        },
        loading: false,
      },
    },
  });

  await app.flush();

  const menu = app.renderMenu();

  const row = menu?.children[0];

  expect(row?.kind).toBe('row');
  expect(row?.children[0]?.content).toBe('All MRs merged');
  (row?.props.onPress as (() => void) | undefined)?.();
  expect(app.panelsOpened).toEqual([{ panelId: 'status', options: { sessionId: 'ses_1' } }]);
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
  const app = harness({ statuses: { ses_1: snapshotOf(mr()) }, ok: false });

  await app.flush();

  expect(app.show()).toBeUndefined();
});

test('watches nothing when no session is routed, and ignores other sessions', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireRouted(undefined);
  app.fireSessionChanged({ id: 'ses_other', directory: '/repo', serverId: 'local' });
  app.fireServerEvent({}, 'notice');
  await app.flush();
  expect(watchCalls(app.calls)).toHaveLength(0);
});

test("the status panel shows the session's tracked request", async () => {
  const app = harness();

  await app.flush();

  const node = app.renderPanel('status');

  expect(texts(node)).toContain('MR status');
  expect(texts(node).some((text) => text.includes('!4281'))).toBe(true);
  expect(app.tabTitle('status')).toBe('MR status');
});

test('the status panel names issue-only sessions', async () => {
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'none',
          explicitTarget: false,
          issues: [{ url: ISSUE_URL, open: true }],
        },
        loading: false,
      },
    },
  });

  await app.flush();

  expect(app.tabTitle('status')).toBe('Issue status');
});

test('the status panel says when the server lacks Forgekeeper', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: {
      watch: { ok: false, status: 404, text: 'rpc not found' },
    },
  });

  await app.flush();

  const node = app.renderPanel('status');

  expect(texts(node)).toContain('Forgekeeper is not installed on NAS.');
});

test('the status panel says when status monitoring is off', async () => {
  const app = harness({ enabled: false });

  await app.flush();

  expect(texts(app.renderPanel('status'))).toContain('MR status is off.');
});

test('the feedback panel lists the inbox rows and counts them', async () => {
  const app = harness({
    inbox: { items: [inboxItem()], paused: false },
  });

  await app.flush();

  const node = app.renderPanel('feedback');

  expect(texts(node)).toContain('New comment on the MR');
  expect(texts(node).some((text) => text.includes('Unread'))).toBe(true);
  expect(app.tabTitle('feedback')).toBe('Review updates (1)');
});

test('marking all as read calls the RPC and reloads the inbox', async () => {
  const app = harness({
    inbox: {
      items: [inboxItem({ id: 'fb_1' }), inboxItem({ id: 'fb_2', read: true })],
      paused: false,
    },
  });

  await app.flush();

  const node = app.renderPanel('feedback');

  await press(button(node, 'Mark all as read'));

  const call = callsOf(app, 'markFeedbackRead').at(-1);

  expect(call?.input.ids).toEqual(['fb_1', 'fb_2']);
  expect(callsOf(app, 'feedback').length).toBeGreaterThan(1);
});

test('the retry action confirms before acting on feedback', async () => {
  const app = harness({
    inbox: {
      items: [inboxItem({ kind: 'merge-blocked', mergeBlocker: 'threads', canAct: true })],
      paused: false,
    },
  });

  await app.flush();

  const node = app.renderPanel('feedback');

  await press(button(node, 'Retry'));
  await app.flush();

  expect(app.confirms).toHaveLength(1);
  const call = callsOf(app, 'actOnFeedback').at(-1);

  expect(call?.input).toEqual({ id: 'fb_1', retry: true });
});

test('cancelling the retry confirmation acts on nothing', async () => {
  const app = harness({
    inbox: {
      items: [inboxItem({ kind: 'merge-blocked', mergeBlocker: 'threads', canAct: true })],
      paused: false,
    },
  });

  await app.flush();
  app.confirmAnswers.push(false);

  const node = app.renderPanel('feedback');

  await press(button(node, 'Retry'));
  await app.flush();

  expect(callsOf(app, 'actOnFeedback')).toHaveLength(0);
});

test('pausing monitoring calls the RPC', async () => {
  const app = harness({ inbox: { items: [], paused: false } });

  await app.flush();

  await press(button(app.renderPanel('feedback'), 'Pause monitoring'));

  expect(callsOf(app, 'pauseFeedback').at(-1)?.input).toEqual({ paused: true });
});

test('forge-status refreshes the session and opens the status panel', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  await app.runCommand('status');

  expect(callsOf(app, 'refresh')).toHaveLength(1);
  expect(app.panelsOpened).toEqual([
    { panelId: 'status', options: { sessionId: 'ses_1', mode: 'select' } },
  ]);
});

test('forge-feedback reloads the inbox and opens the panel', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  await app.runCommand('feedback');

  expect(callsOf(app, 'feedback').length).toBeGreaterThanOrEqual(1);
  expect(app.panelsOpened.at(-1)?.panelId).toBe('feedback');
});

test('forge-open opens the single tracked request', async () => {
  const app = harness();

  await app.flush();

  await app.runCommand('open');

  expect(app.opened).toEqual([MR_URL]);
});

test('forge-open picks between several requests', async () => {
  const second = 'https://gitlab.com/group/project/-/merge_requests/4282';
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'found',
          explicitTarget: true,
          requests: [mr(), mr({ iid: '4282', url: second })],
        },
        loading: false,
      },
    },
  });

  await app.flush();
  app.selectAnswers.push(second);

  await app.runCommand('open');

  expect(app.selects).toHaveLength(1);
  expect(app.opened).toEqual([second]);
});

test('forge-open toasts when the session tracks nothing', async () => {
  const app = harness({ statuses: {} });

  await app.flush();

  await app.runCommand('open');

  expect(app.opened).toEqual([]);
  expect(app.toasts.at(-1)?.title).toContain('No MR for this session');
});

test('forge-target prompts for a URL and sets the target', async () => {
  const app = harness();

  await app.flush();
  app.promptAnswers.push('  https://gitlab.com/group/project/-/merge_requests/4290  ');

  await app.runCommand('target');

  const call = callsOf(app, 'setTarget').at(-1);

  expect(call?.input).toEqual({
    sessionID: 'ses_1',
    url: 'https://gitlab.com/group/project/-/merge_requests/4290',
  });
  expect(app.toasts.at(-1)?.title).toContain('4290');
});

test('forge-target reports a rejected URL', async () => {
  const app = harness({
    routes: { setTarget: { ok: false, status: 400, text: 'Use a GitHub or GitLab issue URL.' } },
  });

  await app.flush();
  app.promptAnswers.push('https://example.com/x');

  await app.runCommand('target');

  expect(app.toasts.at(-1)?.variant).toBe('error');
});

test('forge-cleanup opens the dialog and loads the candidates', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
    },
  });

  await app.flush();

  await app.runCommand('cleanup');
  await app.flush();

  expect(app.dialogsOpened).toEqual([
    { id: 'cleanup', data: { server: 'local', directory: '/repo' } },
  ]);
  expect(callsOf(app, 'cleanupCandidates')).toHaveLength(1);
});

test('the cleanup dialog lists candidates and archives one', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
      cleanupSessions: (input) =>
        input.finalizeArchived
          ? {
              ok: true,
              json: { output: { archived: ['ses_9'], alreadyArchived: [], failed: [] } },
            }
          : {
              ok: true,
              json: {
                output: {
                  archived: [],
                  alreadyArchived: [],
                  failed: [],
                  needsClientArchive: ['ses_9'],
                },
              },
            },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  const node = app.renderDialog();

  expect(texts(node)).toContain('Finished work');
  await press(button(node, 'Clean up'));
  await app.flush();

  expect(app.requests).toHaveLength(1);
  expect(app.requests[0]).toMatchObject({ method: 'PATCH', path: '/api/session/ses_9' });
  expect(callsOf(app, 'cleanupSessions')).toHaveLength(2);
  expect(app.tabsClosed).toEqual(['tab_2']);
  expect(app.toasts.some((toast) => String(toast.title).includes('Archived 1 session'))).toBe(true);
  expect(app.dialogsClosed).toHaveLength(1);
});

test('the cleanup dialog force-confirms a dirty worktree before removing it', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            candidates: [],
            skippedErrors: 0,
            worktrees: [worktree({ dirtyFiles: 2 })],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  const node = app.renderDialog();

  await press(button(node, 'Remove'));
  expect(texts(app.renderDialog()).some((text) => text.includes('2 uncommitted files'))).toBe(true);

  await press(button(app.renderDialog(), 'Remove worktree'));
  await app.flush();

  const call = callsOf(app, 'cleanupWorktrees').at(-1);

  expect(call?.input.directories).toEqual(['/repo/.forgekeeper/wt-1']);
});

test('cleanup progress events reach the open dialog', async () => {
  const app = harness();

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  const scanID = callsOf(app, 'cleanupCandidates').at(-1)!.input.scanID as string;

  app.fireServerEvent({ scanID, phase: 'archiving', checked: 1, total: 2 }, 'cleanupProgress');

  expect(texts(app.renderDialog()).some((text) => text.includes('Archiving sessions… (1/2)'))).toBe(
    true,
  );
});

test('a notice toasts the watched session and reopens its tab in the background', async () => {
  const app = harness();

  await app.flush();

  app.fireServerEvent({ sessionID: 'ses_1', variant: 'info', message: 'Review ready' }, 'notice');

  expect(app.tabsOpened).toEqual([{ server: 'local', sessionId: 'ses_1', focus: false }]);
  expect(app.toasts.at(-1)).toMatchObject({ title: 'Review ready', variant: 'default' });
});

test('a notice ignores sessions this window does not show', async () => {
  const app = harness();

  await app.flush();
  app.toasts.length = 0;

  app.fireServerEvent({ sessionID: 'ses_other', variant: 'info', message: 'Elsewhere' }, 'notice');

  expect(app.toasts).toHaveLength(0);
});

test('sessionsCleanedUp closes the tabs and archives the sessions', async () => {
  const app = harness();

  await app.flush();

  app.fireServerEvent({ sessionIDs: ['ses_1'], archive: true }, 'sessionsCleanedUp');
  await app.flush();

  expect(app.tabsClosed).toEqual(['tab_1']);
  expect(app.requests).toHaveLength(1);
  expect(app.requests[0]).toMatchObject({ method: 'PATCH', path: '/api/session/ses_1' });
});

test('probes a remote server that answers the watch RPC', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
  });

  await app.flush();

  const node = app.renderPanel('status');

  expect(texts(node)).toContain('MR status');
  expect(watchCalls(app.calls).every((call) => call.options.server === 'nas')).toBe(true);
});

test('the status panel renders the full request card', async () => {
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'found',
          explicitTarget: true,
          sessionTarget: 'https://gitlab.com/group/project/-/issues/42',
          failed: [
            { url: 'https://gitlab.com/group/project/-/merge_requests/4282', reason: '404' },
          ],
          repository: {
            source: { host: 'gitlab.com', path: 'group/project' },
            branch: 'feature',
            sourceBranch: 'main',
            head: 'other',
            targets: [],
          },
          requests: [
            mr({
              awaitingReviewers: ['david'],
              headSha: 'abc123',
              targetProject: 'group/project',
              targetBranch: 'main',
              duoReviewState: 'REVIEW_STARTED',
              missingRules: [1, 2, 3, 4].map((n) => ({
                name: `Rule ${n}`,
                required: 2,
                eligibleReviewers: [],
                eligible: [],
              })),
            }),
          ],
        },
        error: { kind: 'request', message: 'timed out', at: 1_700_000_012_345 },
        fetchedAt: 1_700_000_000_000,
        loading: false,
      },
    },
  });

  await app.flush();

  const body = texts(app.renderPanel('status')).join(' ');

  expect(body).toContain('group/project');
  expect(body).toContain('pushes to main');
  expect(body).toContain('Session target:');
  expect(body).toContain('https://gitlab.com/group/project/-/issues/42');
  expect(body).toContain('Unavailable');
  expect(body).toContain('Last refresh failed');
  expect(body).toContain('timed out');
  expect(body).toContain('Awaiting review:  @david');
  expect(body).toContain('GitLab Duo review:  review started');
  expect(body).toContain('Local HEAD differs from the head commit (unpushed or not fetched)');
  expect(body).toContain('+2 more rules');
  expect(body).toContain('Last fetched');
});

test('the issue-only status panel links its URLs and shows the fetch time once', async () => {
  const issue = 'https://github.com/acme/app/issues/2539';
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'none',
          reason: 'The session target is not an MR',
          issues: [{ url: issue, open: true }],
        },
        fetchedAt: 1_700_000_000_000,
        loading: false,
      },
    },
  });

  await app.flush();

  const tree = app.renderPanel('status');
  const body = texts(tree).join(' ');

  expect(body).toContain(`Issue open: ${issue}`);
  expect(body.match(/Last fetched/g)).toHaveLength(1);

  const link = findAll(tree, 'box').find((node) => typeof node.props.onPress === 'function');

  (link?.props.onPress as (() => void) | undefined)?.();
  expect(app.opened).toEqual([issue]);
});

test('a ready status panel offers cleanup and opens the dialog', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
    },
    statuses: {
      ses_1: {
        lookup: {
          kind: 'found',
          explicitTarget: true,
          cleanupReady: { kind: 'merged-requests', reason: 'MR merged' },
          requests: [mr({ state: 'merged' })],
        },
        loading: false,
      },
    },
  });

  await app.flush();

  const node = app.renderPanel('status');
  const body = texts(node);

  expect(body).toContain('✓ MR merged — ready to archive with /forge-cleanup.');
  await press(button(node, 'Clean up session'));
  await app.flush();

  expect(app.dialogsOpened).toEqual([
    { id: 'cleanup', data: { server: 'local', directory: '/repo' } },
  ]);
});

test('a found lookup without requests says no status is available', async () => {
  const app = harness({
    statuses: {
      ses_1: { lookup: { kind: 'found', explicitTarget: true, requests: [] }, loading: false },
    },
  });

  await app.flush();

  expect(texts(app.renderPanel('status'))).toContain('No MR status available.');
});

test('the feedback panel says when the server lacks Forgekeeper', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: { watch: { ok: false, status: 404, text: 'rpc not found' } },
  });

  await app.flush();

  expect(texts(app.renderPanel('feedback'))).toContain('Forgekeeper is not installed on NAS.');
});

test('acknowledging read items confirms and clears them', async () => {
  const app = harness({
    inbox: { items: [inboxItem({ read: true, id: 'fb_2' })], paused: false },
  });

  await app.flush();
  app.confirmAnswers.push(true);

  await press(button(app.renderPanel('feedback'), 'Acknowledge read (1)'));

  const call = callsOf(app, 'acknowledgeFeedback').at(-1);

  expect(call?.input).toEqual({ ids: ['fb_2'] });
});

test('summarize and acknowledge actions call their RPCs', async () => {
  const app = harness({ inbox: { items: [inboxItem()], paused: false } });

  await app.flush();

  const node = app.renderPanel('feedback');

  await press(button(node, 'Summarize in session'));
  await press(button(node, 'Acknowledge'));

  expect(callsOf(app, 'summarizeFeedback')).toHaveLength(1);
  expect(callsOf(app, 'acknowledgeFeedback')).toHaveLength(1);
});

test('the feedback panel shows a repeated load failure', async () => {
  const app = harness({ routes: { feedback: { ok: false, status: 500, text: 'boom' } } });

  await app.flush();
  await settle();

  expect(
    texts(app.renderPanel('feedback')).some((line) =>
      line.startsWith('Could not load review updates: boom'),
    ),
  ).toBe(true);
});

test('the status command explains when monitoring is off', async () => {
  const app = harness({ enabled: false });

  await app.flush();

  await app.runCommand('status');

  expect(app.toasts.at(-1)?.title).toContain('status is off in the plugin');
  expect(app.panelsOpened).toEqual([]);
});

test('a failed refresh toasts the error', async () => {
  const app = harness({ routes: { refresh: { ok: false, status: 500, text: 'boom' } } });

  await app.flush();

  await app.runCommand('status');

  expect(app.toasts.at(-1)?.variant).toBe('error');
});

test('a failed inbox action toasts the error', async () => {
  const app = harness({
    routes: { markFeedbackRead: { ok: false, status: 500, text: 'boom' } },
  });

  await app.flush();

  await press(button(app.renderPanel('feedback'), 'Mark all as read'));

  expect(app.toasts.at(-1)?.variant).toBe('error');
});

test('ignores inbox changes for directories this window did not load', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireServerEvent({ directory: '/other' }, 'feedbackChanged');
  await app.flush();

  expect(callsOf(app, 'feedback')).toHaveLength(0);
});

test('ignores unknown server events', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;
  app.toasts.length = 0;

  app.fireServerEvent({ sessionID: 'ses_1' }, 'somethingElse');
  await app.flush();

  expect(app.toasts).toHaveLength(0);
});

test('sessionsCleanedUp without the archive flag skips the client PATCH', async () => {
  const app = harness();

  await app.flush();

  app.fireServerEvent({ sessionIDs: ['ses_1'] }, 'sessionsCleanedUp');
  await app.flush();

  expect(app.tabsClosed).toEqual(['tab_1']);
  expect(app.requests).toHaveLength(0);
});

test('a failed client archive stays silent', async () => {
  const app = harness({ requestError: 'locked' });

  await app.flush();

  app.fireServerEvent({ sessionIDs: ['ses_1'], archive: true }, 'sessionsCleanedUp');
  await app.flush();

  expect(app.tabsClosed).toEqual(['tab_1']);
  expect(app.requests).toHaveLength(1);
  expect(app.toasts).toHaveLength(0);
});

test('drops cached support for servers that went away', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: { watch: { ok: false, status: 404, text: 'rpc not found' } },
  });

  await app.flush();

  expect(texts(app.renderPanel('status'))).toContain('Forgekeeper is not installed on NAS.');

  app.fireServersChanged([{ key: 'local', name: 'This machine' }]);

  expect(texts(app.renderPanel('status'))).not.toContain('Forgekeeper is not installed on NAS.');
});

test('falls back to a timestamp client ID without crypto', async () => {
  const savedCrypto = globalThis.crypto;

  Reflect.deleteProperty(globalThis, 'crypto');

  try {
    const app = harness();

    await app.flush();

    const [watch] = watchCalls(app.calls);

    expect(watch.input.clientID).toMatch(/^[0-9]+-[0-9a-z]+$/);
  } finally {
    Object.defineProperty(globalThis, 'crypto', {
      value: savedCrypto,
      configurable: true,
      writable: true,
    });
  }
});

test('re-watching the same session does not refetch', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  app.fireSessionChanged({ id: 'ses_1', directory: '/repo', serverId: 'local' });
  await app.flush();

  expect(watchCalls(app.calls)).toHaveLength(0);
});

test('probe retries then marks the server unsupported', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: { watch: { ok: false, status: 500, text: 'boom' } },
  });

  await app.flush();

  const node = app.renderPanel('status');

  expect(texts(node)).toContain('Forgekeeper is not installed on NAS.');
  await app.flush();
  expect(texts(app.renderPanel('status'))).toContain('Forgekeeper is not installed on NAS.');
  expect(
    watchCalls(app.calls).filter((call) => (call.input.keys as string[]).length === 0),
  ).toHaveLength(PROBE_ATTEMPTS);
});

test('a successful probe enables the server', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: {
      watch: (input) =>
        (input.keys as string[] | undefined)?.length
          ? { ok: false, status: 500, text: 'boom' }
          : { ok: true, json: { output: {} } },
    },
  });

  await app.flush();

  expect(texts(app.renderPanel('status'))).toContain('Forgekeeper is not installed on NAS.');
  await app.flush();

  const node = app.renderPanel('status');

  expect(texts(node)).not.toContain('Forgekeeper is not installed on NAS.');
});

test('a crashing probe marks the server unsupported', async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: {
      watch: (input) => {
        if ((input.keys as string[] | undefined)?.length)
          return { ok: false, status: 500, text: 'boom' };

        throw new Error('down');
      },
    },
  });

  await app.flush();

  expect(texts(app.renderPanel('status'))).toContain('Forgekeeper is not installed on NAS.');
});

test('the cleanup dialog reports skipped and multi-checkout scans', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 2,
            candidates: [
              candidate({ directory: '/repo-a' }),
              candidate({ directory: '/repo-b', sessionID: 'ses_10' }),
            ],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  const body = texts(app.renderDialog());

  expect(body).toContain('Skipped 2 sessions whose target status could not be verified.');
  expect(body).toContain('repo-a');
  expect(body).toContain('repo-b');
});

test('the cleanup dialog shows its load error', async () => {
  const app = harness({
    routes: { cleanupCandidates: { ok: false, status: 500, text: 'boom' } },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  expect(texts(app.renderDialog())).toContain('boom');
});

test('reports already-archived sessions', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
      cleanupSessions: {
        ok: true,
        json: { output: { archived: [], alreadyArchived: ['ses_9'], failed: [] } },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up'));
  await app.flush();

  expect(app.toasts.some((toast) => String(toast.title).includes('already archived'))).toBe(true);
  expect(app.requests).toHaveLength(0);
  expect(app.dialogsClosed).toHaveLength(1);
});

test('cleans all candidates at once', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [
              candidate({ sessionID: 'ses_9' }),
              candidate({ sessionID: 'ses_10', title: 'Second' }),
            ],
          },
        },
      },
      cleanupSessions: {
        ok: true,
        json: { output: { archived: ['ses_9', 'ses_10'], alreadyArchived: [], failed: [] } },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up all (2)'));
  await app.flush();

  const call = callsOf(app, 'cleanupSessions').at(-1);

  expect(call?.input.sessionIDs).toEqual(['ses_9', 'ses_10']);
  expect(app.toasts.some((toast) => String(toast.title).includes('Archived 2 sessions'))).toBe(
    true,
  );
});

test('a failed client archive leaves the session for the next run', async () => {
  const app = harness({
    requestError: 'locked',
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
      cleanupSessions: {
        ok: true,
        json: {
          output: { archived: [], alreadyArchived: [], failed: [], needsClientArchive: ['ses_9'] },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up'));
  await app.flush();

  expect(callsOf(app, 'cleanupSessions')).toHaveLength(1);
  expect(app.toasts).toHaveLength(0);
  expect(app.dialogsClosed).toHaveLength(0);
});

test('a failed cleanup toasts the error and keeps the dialog open', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
      cleanupSessions: { ok: false, status: 500, text: 'boom' },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up'));
  await app.flush();

  expect(app.toasts.at(-1)?.variant).toBe('error');
  expect(app.dialogsClosed).toHaveLength(0);
});

test('auto-safe worktrees remove without a confirmation', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [worktree()],
          },
        },
      },
      cleanupWorktrees: {
        ok: true,
        json: {
          output: {
            removed: ['/repo/.forgekeeper/wt-1'],
            archivedSessions: [],
            needsClientArchive: ['ses_9'],
            failed: [],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove'));
  await app.flush();

  expect(callsOf(app, 'cleanupWorktrees')).toHaveLength(1);
  expect(app.requests).toHaveLength(1);
  expect(app.tabsClosed).toEqual(['tab_2']);
  expect(
    app.toasts.some((toast) => String(toast.title).includes('Removed 1 Forgekeeper worktree')),
  ).toBe(true);
});

test('a failed worktree removal toasts the error', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [worktree()],
          },
        },
      },
      cleanupWorktrees: { ok: false, status: 500, text: 'boom' },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove'));
  await app.flush();

  expect(app.toasts.at(-1)?.variant).toBe('error');
});

test('worktree failures toast their reasons', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [worktree()],
          },
        },
      },
      cleanupWorktrees: {
        ok: true,
        json: {
          output: {
            removed: [],
            archivedSessions: [],
            failed: [{ directory: '/repo/.forgekeeper/wt-1', reason: 'not a worktree' }],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove'));
  await app.flush();

  expect(app.toasts.at(-1)?.variant).toBe('error');
  expect(app.toasts.at(-1)?.title).toContain('not a worktree');
});

test('a dialog row opens its session', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await pressRow(app.renderDialog(), 'Finished work');

  expect(app.tabsOpened).toEqual([{ server: 'local', sessionId: 'ses_9', focus: true }]);
});

test('cancelling a worktree confirmation keeps the worktree', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [worktree({ dirtyFiles: 2 })],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove'));

  expect(callsOf(app, 'cleanupWorktrees')).toHaveLength(0);

  await press(button(app.renderDialog(), 'Cancel'));

  const stillOpen = findAll(app.renderDialog(), 'button').some(
    (node) => node.props.text === 'Remove worktree',
  );

  expect(stillOpen).toBe(false);
});

test('removing all flagged worktrees confirms once', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [
              worktree({ dirtyFiles: 2 }),
              worktree({ name: 'wt-2', directory: '/repo/.forgekeeper/wt-2', dirtyFiles: 1 }),
            ],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove worktrees (2)'));

  const node = app.renderDialog();
  const body = texts(node);

  expect(body.some((text) => text.includes('wt-1'))).toBe(true);
  expect(body.some((text) => text.includes('wt-2'))).toBe(true);

  await press(button(node, 'Remove 2 worktrees'));
  await app.flush();

  const call = callsOf(app, 'cleanupWorktrees').at(-1);

  expect(call?.input.directories).toEqual(['/repo/.forgekeeper/wt-1', '/repo/.forgekeeper/wt-2']);
});
test('the status panel refresh button refreshes the session', async () => {
  const app = harness();

  await app.flush();
  app.calls.length = 0;

  await press(button(app.renderPanel('status'), 'Refresh'));
  await app.flush();

  expect(callsOf(app, 'refresh')).toHaveLength(1);
});

test('a repository that tracks its own branch shows only the branch', async () => {
  const app = harness({
    statuses: {
      ses_1: {
        lookup: {
          kind: 'found',
          explicitTarget: true,
          repository: {
            source: { host: 'gitlab.com', path: 'group/project' },
            branch: 'feature',
            sourceBranch: 'feature',
            head: 'abc123',
            targets: [],
          },
          requests: [mr()],
        },
        loading: false,
      },
    },
  });

  await app.flush();

  const body = texts(app.renderPanel('status')).join(' ');

  expect(body).toContain('Branch:  feature');
  expect(body).not.toContain('pushes to');
});

test('acting on feedback sends no retry flag', async () => {
  const app = harness({
    inbox: { items: [inboxItem({ kind: 'ci-failed', canAct: true })], paused: false },
  });

  await app.flush();

  const node = app.renderPanel('feedback');
  const call = callsOf(app, 'actOnFeedback').at(-1);

  expect(call).toBeUndefined();

  await press(button(node, 'Act on feedback'));

  expect(callsOf(app, 'actOnFeedback').at(-1)?.input).toEqual({ id: 'fb_1' });
});

test('cleanup falls back to the session a tab shows', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
    },
  });

  await app.flush();
  app.fireRouted(undefined);

  await app.runCommand('cleanup');
  await app.flush();

  expect(app.dialogsOpened).toEqual([
    { id: 'cleanup', data: { server: 'local', directory: '/repo' } },
  ]);
});

test('cleanup toasts when no session is routed', async () => {
  const app = harness({ sessions: {} });

  await app.flush();
  app.fireRouted(undefined);

  await app.runCommand('cleanup');

  expect(app.toasts.at(-1)?.title).toContain('Open a project session');
});

test("cleanup toasts when the routed session's server lacks Forgekeeper", async () => {
  const app = harness({
    serverId: 'nas',
    servers: [
      { key: 'local', name: 'This machine' },
      { key: 'nas', name: 'NAS' },
    ],
    sessions: { ses_1: { id: 'ses_1', directory: '/repo', serverId: 'nas' } },
    routes: { watch: { ok: false, status: 404, text: 'rpc not found' } },
  });

  await app.flush();

  await app.runCommand('cleanup');

  expect(app.toasts.at(-1)?.title).toContain('Forgekeeper is not installed on NAS.');
});

test('failed session cleanup toasts the failures', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
      cleanupSessions: {
        ok: true,
        json: {
          output: {
            archived: [],
            alreadyArchived: [],
            failed: [{ sessionID: 'ses_9', reason: 'gone' }],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up'));
  await app.flush();

  expect(app.toasts.at(-1)?.variant).toBe('error');
  expect(app.toasts.at(-1)?.title).toContain('gone');
});

test('a failed worktree client archive stays silent', async () => {
  const app = harness({
    requestError: 'locked',
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [worktree()],
          },
        },
      },
      cleanupWorktrees: {
        ok: true,
        json: {
          output: {
            removed: ['/repo/.forgekeeper/wt-1'],
            archivedSessions: [],
            needsClientArchive: ['ses_9'],
            failed: [],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove'));
  await app.flush();

  expect(
    app.toasts.some((toast) => String(toast.title).includes('Removed 1 Forgekeeper worktree')),
  ).toBe(true);
});

test('pressing a request link opens the MR', async () => {
  const app = harness();

  await app.flush();

  await pressRow(app.renderPanel('status'), '!4281 undefined');

  expect(app.opened).toEqual([MR_URL]);
});

test('reports several already-archived sessions', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [candidate(), candidate({ sessionID: 'ses_10', title: 'Second' })],
          },
        },
      },
      cleanupSessions: {
        ok: true,
        json: { output: { archived: [], alreadyArchived: ['ses_9', 'ses_10'], failed: [] } },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Clean up all (2)'));
  await app.flush();

  expect(
    app.toasts.some((toast) => String(toast.title).includes('2 sessions were already archived')),
  ).toBe(true);
});

test('removes several worktrees at once', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: {
          output: {
            enabled: true,
            skippedErrors: 0,
            candidates: [],
            worktrees: [
              worktree(),
              worktree({ name: 'wt-2', directory: '/repo/.forgekeeper/wt-2' }),
            ],
          },
        },
      },
      cleanupWorktrees: {
        ok: true,
        json: {
          output: {
            removed: ['/repo/.forgekeeper/wt-1', '/repo/.forgekeeper/wt-2'],
            archivedSessions: [],
            failed: [],
          },
        },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Remove worktrees (2)'));
  await app.flush();

  expect(
    app.toasts.some((toast) => String(toast.title).includes('Removed 2 Forgekeeper worktrees')),
  ).toBe(true);
});

test('the dialog refresh button rescans', async () => {
  const app = harness({
    routes: {
      cleanupCandidates: {
        ok: true,
        json: { output: { enabled: true, candidates: [candidate()], skippedErrors: 0 } },
      },
    },
  });

  await app.flush();
  await app.runCommand('cleanup');
  await app.flush();

  await press(button(app.renderDialog(), 'Refresh'));
  await app.flush();

  expect(callsOf(app, 'cleanupCandidates')).toHaveLength(2);
});

test('pressing an inbox link opens it', async () => {
  const app = harness({
    inbox: {
      items: [inboxItem({ links: ['https://gitlab.com/group/project/-/commit/abc#note_1'] })],
      paused: false,
    },
  });

  await app.flush();

  await pressRow(app.renderPanel('feedback'), 'Comment (#note_1)');

  expect(app.opened).toContain('https://gitlab.com/group/project/-/commit/abc#note_1');
});

test('pressing a status field link opens it', async () => {
  const app = harness({
    statuses: {
      ses_1: snapshotOf(
        mr({
          pipeline: {
            status: 'SUCCESS',
            label: 'passed',
            url: 'https://gitlab.com/group/project/-/pipelines/1',
          },
        }),
      ),
    },
  });

  await app.flush();

  await pressRow(app.renderPanel('status'), 'passed');

  expect(app.opened).toEqual(['https://gitlab.com/group/project/-/pipelines/1']);
});
