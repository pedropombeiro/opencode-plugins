import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as gui from '@opencode/plugin/gui';
import * as solid from 'solid-js';

interface FakeNode {
  text: string;
  children: unknown[];
  get firstChild(): FakeNode;
  get nextSibling(): FakeNode;
  setAttribute: () => void;
}

function makeFakeNode(): FakeNode {
  const node: FakeNode = {
    text: '',
    children: [],
    get firstChild() {
      return makeFakeNode();
    },
    get nextSibling() {
      return makeFakeNode();
    },
    setAttribute() {},
  };

  return node;
}

const insertedValues: (() => unknown)[] = [];
const buttonClicks: (() => void)[] = [];

const solidWebStub = {
  template: () => () => makeFakeNode(),
  createComponent: (
    component: (props: Record<string, unknown>) => unknown,
    props: Record<string, unknown>,
  ) => component(props),
  insert(_parent: unknown, value: unknown) {
    if (typeof value === 'function') {
      insertedValues.push(value as () => unknown);
      const rendered = (value as () => unknown)();

      if (Array.isArray(rendered)) {
        for (const item of rendered as unknown[]) {
          if (typeof item === 'function') (item as () => void)();
        }
      }
    }
  },
  effect: (fn: () => void) => solid.createEffect(fn),
  memo: (fn: () => unknown) => solid.createMemo(fn),
  setAttribute() {},
  delegateEvents() {},
};

function makeResult(sessionID: string, title: string) {
  return {
    query: 'hello',
    mode: 'phrase',
    include: [],
    searches: [],
    total_sessions: 1,
    sessions: [
      {
        id: sessionID,
        title,
        directory: '/remote/repo',
        parent_id: null,
        project_id: 'proj',
        same_project: true,
        archived: false,
        created: '',
        updated: '',
        match_count: 1,
        last_match: '',
        matches: [],
      },
    ],
  };
}

function createFakeServer(options: {
  id: string;
  name: string;
  builtin: boolean;
  resultSessionID?: string;
  unavailable?: boolean;
}) {
  const calls: { input: Record<string, unknown>; options: Record<string, unknown> }[] = [];

  return {
    id: options.id,
    name: options.name,
    builtin: options.builtin,
    calls,
    client: {
      rpc: () => ({
        search: async (input: Record<string, unknown>, callOpts: Record<string, unknown>) => {
          calls.push({ input, options: callOpts });
          if (options.unavailable) {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
            throw {
              type: 'rpc.unavailable',
              message: 'RPC is unavailable: opencode-session-finder',
            };
          }

          return makeResult(options.resultSessionID ?? 'ses_hit', `Match on ${options.name}`);
        },
      }),
    },
  };
}

const localServer = createFakeServer({
  id: 'sidecar',
  name: 'Local',
  builtin: true,
  resultSessionID: 'ses_local_hit',
});
const remoteServer = createFakeServer({
  id: 'http://nas:4096',
  name: 'nas',
  builtin: false,
  resultSessionID: 'ses_remote_hit',
});
const plainServer = createFakeServer({
  id: 'http://plain:4096',
  name: 'plain',
  builtin: false,
  unavailable: true,
});

const [servers, setServers] = solid.createSignal([localServer, remoteServer, plainServer]);
const [current, setCurrent] = solid.createSignal<
  | {
      id: string;
      directory: string;
      location: { directory: string };
      server: ReturnType<typeof createFakeServer>;
    }
  | undefined
>({
  id: 'ses_remote_active',
  directory: '/remote/repo',
  location: { directory: '/remote/repo' },
  server: remoteServer,
});

const openedTabs: { server: string; id: string }[] = [];
const dialogTitles: string[] = [];
let dialogClosed = 0;
let commandFactory: (() => gui.Command) | undefined;
const exports: { default?: gui.Plugin.Definition } = {};

runInNewContext(readFileSync(process.argv[2], 'utf8'), {
  exports,
  require(name: string) {
    if (name === '@opencode/plugin/gui') return gui;
    if (name === 'solid-js') return solid;
    if (name === 'solid-js/web') return solidWebStub;

    throw new Error(`Unexpected runtime module: ${name}`);
  },
  AbortController,
  AbortSignal,
});

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

let dispose = () => {};

solid.createRoot((cleanup) => {
  dispose = cleanup;
  exports.default!.setup!({
    id: 'opencode-session-finder',
    options: {},
    client: localServer.client,
    add(registry: unknown, item: unknown) {
      if (registry === gui.Command) commandFactory = item as () => gui.Command;
    },
    sessions: { current, list: () => [] },
    servers: {
      list: () => servers().map((server) => server.id),
      get: (id: string) => servers().find((server) => server.id === id),
    },
    tabs: {
      open: (target: { server: string; id: string }) => openedTabs.push(target),
    },
    dialogs: {
      open(render: (dialog: { close: () => void }) => unknown) {
        insertedValues.length = 0;
        buttonClicks.length = 0;
        render({ close: () => dialogClosed++ });
      },
    },
    ui: {
      Dialog: (props: { title: string; children: unknown }) => {
        dialogTitles.push(props.title);
        return props.children;
      },
      TextInput: () => null,
      Button: (props: { onClick?: () => void; variant?: string }) => {
        if (props.variant === 'ghost' && props.onClick) buttonClicks.push(props.onClick);
        return null;
      },
    },
  } as unknown as Parameters<NonNullable<gui.Plugin.Definition['setup']>>[0]);
});

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// 1. Remote session routes search to remote server with remote directory/sessionID and opens remote tab.
const registered = commandFactory!();

assert.equal(registered.title, 'Search session messages');
assert.equal(registered.description, 'Search titles, messages, and tool output');
assert.equal(registered.keywords, 'session finder search history');
assert.equal(registered.bind, 'mod+alt+f');
assert.deepEqual(plain(registered.slash), { name: 'search-session', arguments: true });
assert.equal(registered.enabled, true);
await registered.run?.('hello');
await settle();
assert.deepEqual(dialogTitles, ['Search session messages']);

assert.equal(localServer.calls.length, 0, 'Search on remote session must not call built-in server');
assert.equal(remoteServer.calls.length, 2, 'Search must run title + full queries on remote server');
assert.deepEqual(plain(remoteServer.calls[0].input), {
  query: 'hello',
  limit: 30,
  directory: '/remote/repo',
  sessionID: 'ses_remote_active',
});
assert.deepEqual(plain(remoteServer.calls[0].options.location), { directory: '/remote/repo' });

// Evaluate reactive getters so result buttons mount, then click the result button.
for (const getter of [...insertedValues]) getter();
assert.equal(buttonClicks.length, 1);
buttonClicks[0]();
assert.equal(dialogClosed, 1);
assert.deepEqual(plain(openedTabs), [{ server: 'http://nas:4096', id: 'ses_remote_hit' }]);

// 2. Home screen (no routed session) falls back to built-in server.
setCurrent(undefined);
await commandFactory!().run?.('home query');
await settle();
assert.equal(localServer.calls.length, 2, 'Home search must fall back to built-in server');
assert.deepEqual(plain(localServer.calls[0].input), { query: 'home query', limit: 30 });

// 3. Remote server without session-finder shows clean error message.
setCurrent({
  id: 'ses_plain',
  directory: '/plain/repo',
  location: { directory: '/plain/repo' },
  server: plainServer,
});
await commandFactory!().run?.('missing');
await settle();
const renderedTexts = insertedValues.map((getter) => getter()).filter((v) => typeof v === 'string');

assert.equal(
  renderedTexts.includes('Session search is not installed on plain.'),
  true,
  `Expected clean unavailable message, got: ${JSON.stringify(renderedTexts)}`,
);

// 4. Disabled when no servers are listed.
setCurrent(undefined);
setServers([]);
assert.equal(commandFactory!().enabled, false);

dispose();
