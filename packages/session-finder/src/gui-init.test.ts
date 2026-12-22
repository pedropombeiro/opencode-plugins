import { beforeAll, expect, mock, test } from 'bun:test';
import type { Result } from './db.ts';

// The desktop part loads as a Psychoscript plugin. The test drives `setup.js`
// directly with a fake context; `init.js` only wires it to the host's
// `defineWindow`. The `@opencode/ui` node constructors are faked too: they
// return plain trees the test walks.

interface UiProps {
  text?: string;
  variant?: string;
  disabled?: boolean;
  onPress?: () => void;
  [key: string]: unknown;
}

interface UiNode {
  kind: string;
  props: UiProps;
  children?: unknown[];
  content?: unknown;
}

interface UiOption {
  value: string;
  title: string;
  description: string;
  category: string;
}

interface CommandSpec {
  id: string;
  slash?: { name: string; arguments?: boolean };
  bind?: string;
  run: (input?: string) => unknown;
}

interface DialogSpec {
  id: string;
  title?: string;
  render: (view: unknown, props: unknown) => UiNode;
}

interface FakeEditor {
  Text: () => string;
  SetText: (value: string) => void;
  Version: () => number;
  Changed: FakeSignal;
  Submitted: FakeSignal;
  submit: (value: string) => void;
}

interface FakeSignal {
  Connect: (callback: (...args: unknown[]) => void) => void;
  fire: (...args: unknown[]) => void;
}

interface RpcCall {
  rpcId: string;
  method: string;
  input: Record<string, unknown>;
}

interface PendingRpc {
  complete: (result: Result) => void;
  fail: (error: Error) => void;
}

const uiModule = {
  col: (props: UiProps, children: unknown[] = []): UiNode => ({ kind: 'col', props, children }),
  row: (props: UiProps, children: unknown[] = []): UiNode => ({ kind: 'row', props, children }),
  field: (props: UiProps): UiNode => ({ kind: 'field', props }),
  button: (props: UiProps): UiNode => ({ kind: 'button', props }),
  text: (content: unknown, props: UiProps = {}): UiNode => ({ kind: 'text', props, content }),
  each: (
    items: UiOption[],
    key: unknown,
    version: unknown,
    build: (item: UiOption) => UiNode,
  ): UiNode[] =>
    items.map((item) => {
      // The host calls the key and version accessors per item for memoization.
      const keyOf = typeof key === 'function' ? (key as (item: UiOption) => unknown) : () => key;
      const versionOf =
        typeof version === 'function' ? (version as (item: UiOption) => unknown) : () => version;

      keyOf(item);
      versionOf(item);

      return build(item);
    }),
};

function signal(): FakeSignal {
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

function fakeEditor(): FakeEditor {
  let text = '';
  // Start above the fake signal's version (1) so a memo versioned only by
  // the signal cannot accidentally match the editor version.
  let version = 2;
  const Changed = signal();
  const Submitted = signal();

  return {
    Text: () => text,
    SetText: (value) => {
      text = value;
      version += 1;
      Changed.fire(value);
    },
    Version: () => version,
    Changed,
    Submitted,
    submit: (value) => {
      text = value;
      version += 1;
      Submitted.fire(value);
    },
  };
}

function result(...ids: string[]): Result {
  return {
    query: 'term',
    mode: 'phrase',
    include: [],
    searches: [],
    total_sessions: ids.length,
    sessions: ids.map((id) => ({
      id,
      title: id,
      directory: '/repo',
      parent_id: null,
      project_id: 'project',
      same_project: true,
      archived: false,
      created: '',
      updated: '',
      match_count: 1,
      last_match: '',
      matches: [],
    })),
  };
}

let setup: ((ctx: unknown) => void) | undefined;

beforeAll(async () => {
  await mock.module('@opencode/ui', () => uiModule);

  // A non-literal specifier keeps tsc from resolving the CommonJS module.
  const setupPath = '../gui/setup.js';
  const mod = (await import(setupPath)) as { setup: (ctx: unknown) => void };

  setup = mod.setup;
});

function findAll(node: unknown, kind: string, out: UiNode[] = []): UiNode[] {
  if (!node || typeof node !== 'object') return out;

  const candidate = node as UiNode;

  if (candidate.kind === kind) out.push(candidate);

  for (const child of candidate.children ?? []) findAll(child, kind, out);

  return out;
}

function harness(options: { manualRpc?: boolean } = {}) {
  const rpcCalls: RpcCall[] = [];
  const pendingRpcs: PendingRpc[] = [];
  const tabsOpened: Record<string, unknown>[] = [];
  const dialogOpens: string[] = [];
  let dialogClosed = false;
  let dialog: DialogSpec | undefined;
  let command: CommandSpec | undefined;
  let dispose: (() => void) | undefined;
  const editor = fakeEditor();
  const routed: { id: string; directory: string } | undefined = { id: 'ses_1', directory: '/repo' };
  const memoVersions: unknown[] = [];

  const ctx = {
    GetService: (name: string) => {
      switch (name) {
        case 'Server':
          return {
            RpcAsync: async (rpcId: string, method: string, input: Record<string, unknown>) => {
              rpcCalls.push({ rpcId, method, input });

              if (!options.manualRpc) return { ok: true, json: { output: result('alpha') } };

              const { promise, resolve, reject } = Promise.withResolvers<Result>();

              pendingRpcs.push({ complete: resolve, fail: reject });
              return promise;
            },
          };
        case 'Sessions':
          return { Routed: () => routed };
        case 'Dialog':
          return {
            Open: (id: string) => {
              dialogOpens.push(id);
            },
            Close: () => {
              dialogClosed = true;
            },
          };
        case 'Tabs':
          return {
            Open: (spec: Record<string, unknown>) => {
              tabsOpened.push(spec);
              return 'tab_1';
            },
          };
        default:
          throw new Error(`Unexpected service ${name}`);
      }
    },
    CreateSignal: () => ({ Fire: () => {}, Version: () => 1 }),
    CreateEditor: () => editor,
    AddDialog: (spec: DialogSpec) => {
      dialog = spec;
    },
    AddCommand: (spec: CommandSpec) => {
      command = spec;
    },
    Disposing: {
      Connect: (callback: () => void) => {
        dispose = callback;
      },
    },
  };

  setup!(ctx);

  return {
    editor,
    rpcCalls,
    pendingRpcs,
    tabsOpened,
    dialogOpens,
    get command() {
      return command!;
    },
    render: () =>
      dialog!.render(
        {
          Memo: (_key: string, version: unknown, build: () => UiNode) => {
            memoVersions.push(version);

            return build();
          },
        },
        {},
      ),
    memoVersions,
    isDialogClosed: () => dialogClosed,
    release: () => dispose!(),
  };
}

const flush = () => Bun.sleep(0);

test('the slash command opens the dialog and searches its argument', async () => {
  const app = harness();
  const command = app.command;

  expect(command.slash).toEqual({ name: 'search-session', arguments: true });
  expect(command.bind).toBe('mod+alt+f');

  command.run(' keyword ');
  await flush();

  expect(app.dialogOpens).toEqual(['search']);
  expect(app.rpcCalls).toHaveLength(2);
  expect(app.rpcCalls[0]).toMatchObject({
    rpcId: 'opencode-session-finder',
    method: 'search',
    input: { query: 'keyword', limit: 30, titles: true, sessionID: 'ses_1', directory: '/repo' },
  });

  const buttons = findAll(app.render(), 'text');

  expect(buttons.some((text) => text.content === 'alpha')).toBe(true);
});

test('submitting runs the search and an empty query stays quiet', async () => {
  const app = harness();

  app.command.run();
  await flush();
  expect(app.rpcCalls).toHaveLength(0);

  // A second submit while the first search runs does not restart it.
  app.editor.submit(' term ');
  app.editor.submit(' term ');
  await flush();
  expect(app.rpcCalls).toHaveLength(2);
});

test('clicking a result opens its session and closes the dialog', async () => {
  const app = harness();

  app.command.run('term');
  await flush();

  const row = findAll(app.render(), 'col').find(
    (node) =>
      typeof node.props.onPress === 'function' &&
      node.children?.some((child) => (child as UiNode).content === 'alpha'),
  );

  row?.props.onPress?.();

  expect(app.tabsOpened).toEqual([{ sessionId: 'alpha', focus: true }]);
  expect(app.isDialogClosed()).toBe(true);
});

test('dialog memos version the editor they read', async () => {
  const app = harness();

  app.command.run('term');
  await flush();
  app.render();

  // A memo that omits editor.Version() evicts the editor's tracked reads and
  // drops the field's focus (anomalyco/opencode#74815). No memo passes
  // vacuously; any memo must version editor.Version().
  for (const version of app.memoVersions) expect(version).toBe(app.editor.Version());
});

test('a typed change supersedes a running search', async () => {
  const app = harness({ manualRpc: true });

  app.command.run('old');
  app.editor.SetText('new');
  expect(app.rpcCalls).toHaveLength(2);

  // The superseded run's responses arrive late and change nothing.
  app.pendingRpcs[0]?.complete(result('old title'));
  app.pendingRpcs[1]?.complete(result('old message'));
  await flush();

  const buttons = findAll(app.render(), 'button');

  expect(buttons.some((button) => button.props.text === 'old title')).toBe(false);

  app.editor.submit('new');
  await flush();
  expect(app.rpcCalls).toHaveLength(4);
});

test('a failed search shows the error status', async () => {
  const app = harness({ manualRpc: true });

  app.command.run('term');
  app.pendingRpcs[0]?.complete(result('title'));
  await flush();
  app.pendingRpcs[1]?.fail(new Error('Search database unavailable'));
  await flush();

  const status = findAll(app.render(), 'text').find(
    (node) => node.content === 'Search database unavailable',
  );

  expect(status).toBeDefined();
});

test('stops updating after disposal', async () => {
  const app = harness({ manualRpc: true });

  app.command.run('term');
  app.release();
  app.pendingRpcs[0]?.complete(result('title'));
  app.pendingRpcs[1]?.complete(result('alpha'));
  await flush();

  const buttons = findAll(app.render(), 'button');

  expect(buttons.some((button) => button.props.text === 'alpha')).toBe(false);
});
