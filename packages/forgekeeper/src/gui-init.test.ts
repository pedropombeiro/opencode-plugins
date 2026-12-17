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
              servers.map((server) => ({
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
