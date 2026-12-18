import { beforeAll, expect, test } from 'bun:test';

// The desktop part loads as a Psychoscript plugin. The test drives `setup.js`
// directly with a fake context; `init.js` only wires it to the host's
// `defineWindow`.

interface ToastRecord {
  title: string;
  description?: string;
}

interface CommandSpec {
  id: string;
  slash?: { name: string };
  enabled?: boolean | (() => boolean);
  run: (input?: string) => unknown;
}

interface SelectedModel {
  providerId: string;
  modelId: string;
  variant?: string;
}

const TIERED = {
  type: 'tiered',
  tiers: [
    { tokenLimit: 272_000, credits: 1.493 },
    { tokenLimit: null, credits: 2.632 },
  ],
};

// The GET /api/model shape the server SDK returns, flattened by
// `gui-views.ts` into the catalog `pricing.ts` expects.
const catalogResponse = {
  data: [
    {
      providerID: 'google',
      id: 'neon',
      name: 'Gemini Neon',
      cost: { input: 2, output: 10, cache: { read: 0.1 } },
    },
    { providerID: 'google', id: 'uncached', name: 'Uncached Model' },
    { providerID: 'gitlab', id: 'duo-chat-gpt-6-2-astra', name: 'GPT-6.2 Astra' },
    { providerID: 'gitlab', id: 'duo-chat-brand-new', name: 'Brand New Duo' },
  ],
};

const snapshot = (rates: Record<string, unknown>, fresh: boolean) => ({
  source: fresh ? 'gitlab-docs' : 'fallback',
  fetchedAt: 1_765_000_000_000,
  resolvedFor: '2026-12-10',
  fresh,
  rates,
});

let setup: ((ctx: unknown) => void) | undefined;
let pending: Promise<unknown>[] = [];

beforeAll(async () => {
  Object.defineProperty(globalThis, 'task', {
    value: {
      spawn: (fn: () => unknown) => {
        const result = fn();

        if (result instanceof Promise) pending.push(result);

        return {};
      },
      delay: () => ({}),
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

  return {
    Connect: (callback: (...args: never[]) => void) => {
      listeners.push(callback);
    },
    fire: (...args: unknown[]) => {
      for (const listener of listeners) (listener as (...args: unknown[]) => void)(...args);
    },
  };
}

function harness() {
  pending = [];
  const toasts: ToastRecord[] = [];
  const rpcCalls: string[] = [];
  const requests: string[] = [];
  const pickerChanged = signal();
  const sessionChanged = signal();
  const routedChanged = signal();
  const modelsChanged = signal();
  let command: CommandSpec | undefined;
  let dispose: (() => void) | undefined;
  let routed: { id: string } | undefined = { id: 'ses_1' };
  let model: SelectedModel | undefined = { providerId: 'google', modelId: 'neon', variant: 'low' };
  let rates: Record<string, unknown> = { 'gpt-6-2-astra': TIERED };
  let fresh = false;

  const ctx = {
    GetService: (name: string) => {
      switch (name) {
        case 'Server':
          return {
            RpcAsync: async (_rpcId: string, method: string) => {
              rpcCalls.push(method);

              if (method === 'duoCredits') {
                // The host wraps RPC results in `{ output: ... }`.
                return { ok: true, json: { output: snapshot(rates, fresh) } };
              }

              rates = { ...rates, 'brand-new': { type: 'flat', credits: 0.5 } };
              fresh = true;

              return { ok: true, json: { output: snapshot(rates, fresh) } };
            },
            RequestAsync: async (_method: string, path: string) => {
              expect(path).toBe('/api/model');
              requests.push(path);

              return { ok: true, json: catalogResponse };
            },
          };
        case 'Sessions':
          return {
            Routed: () => routed,
            Changed: sessionChanged,
            RoutedChanged: routedChanged,
          };
        case 'Composer':
          return { Model: () => model, PickerChanged: pickerChanged };
        case 'Models':
          return { Changed: modelsChanged };
        case 'Toast':
          return { Show: (toast: ToastRecord) => toasts.push(toast) };
        default:
          throw new Error(`Unexpected service ${name}`);
      }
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

  const flush = async () => {
    const running = pending;

    pending = [];
    await Promise.all(running);
  };

  return {
    toasts,
    rpcCalls,
    requests,
    flush,
    command: () => command!,
    modelsChanged: () => modelsChanged.fire(undefined),
    select: (next: SelectedModel | undefined) => {
      model = next;
      pickerChanged.fire(undefined);
    },
    route: (session: { id: string } | undefined) => {
      routed = session;
      routedChanged.fire(session);
    },
    changeSession: (session: { id: string }) => {
      routed = session;
      sessionChanged.fire(session);
    },
    release: () => dispose!(),
  };
}

test('loads the Duo credits snapshot without toasting the initial model', async () => {
  const app = harness();

  await app.flush();

  expect(app.rpcCalls).toContain('duoCredits');
  expect(app.toasts).toHaveLength(0);
});

test('a variant-only change does not toast', async () => {
  const app = harness();

  await app.flush();
  app.select({ providerId: 'google', modelId: 'neon', variant: 'high' });
  await app.flush();

  expect(app.toasts).toHaveLength(0);
});

test('switching to a GitLab Duo model toasts inline tiered credits', async () => {
  const app = harness();

  await app.flush();
  app.select({ providerId: 'gitlab', modelId: 'duo-chat-gpt-6-2-astra' });
  await app.flush();

  expect(app.toasts).toHaveLength(1);
  expect(app.toasts[0]?.title).toBe('GPT-6.2 Astra · Duo credits/call');
  expect(app.toasts[0]?.description).toBe('≤272k 1.493 cr · >272k 2.632 cr');
});

test('an unknown Duo model refreshes through the RPC and re-toasts once resolved', async () => {
  const app = harness();

  await app.flush();
  app.select({ providerId: 'gitlab', modelId: 'duo-chat-brand-new' });
  await app.flush();

  expect(app.rpcCalls.filter((call) => call === 'refreshDuoCredits')).toHaveLength(1);
  expect(app.toasts).toHaveLength(2);
  expect(app.toasts[0]?.description).toBe('No Duo credit data available');
  expect(app.toasts[1]?.title).toBe('Brand New Duo · Duo credits/call');
  expect(app.toasts[1]?.description).toBe('per call 0.5 cr');
});

test('a model without pricing toasts the missing-data notice', async () => {
  const app = harness();

  await app.flush();
  app.select({ providerId: 'google', modelId: 'uncached' });
  await app.flush();

  expect(app.toasts).toHaveLength(1);
  expect(app.toasts[0]?.title).toBe('Uncached Model');
  expect(app.toasts[0]?.description).toBe('No pricing data available');
});

test('routing another session re-baselines the switch watcher', async () => {
  const app = harness();

  await app.flush();
  app.route({ id: 'ses_2' });
  app.select({ providerId: 'google', modelId: 'uncached' });
  await app.flush();

  // The switch belongs to the new session, so it toasts.
  expect(app.toasts).toHaveLength(1);

  app.changeSession({ id: 'ses_3' });
  app.toasts.length = 0;
  app.select({ providerId: 'google', modelId: 'neon' });
  await app.flush();
  expect(app.toasts).toHaveLength(1);

  // Routing without a model change stays quiet.
  app.toasts.length = 0;
  app.route({ id: 'ses_4' });
  await app.flush();
  expect(app.toasts).toHaveLength(0);
});

test('the command toasts the selected model on demand', async () => {
  const app = harness();

  await app.flush();
  const command = app.command();

  expect(command.slash?.name).toBe('model-price');
  expect(typeof command.enabled).toBe('function');
  expect((command.enabled as () => boolean)()).toBe(true);

  command.run();
  await app.flush();

  expect(app.toasts).toHaveLength(1);
  expect(app.toasts[0]?.title).toBe('Gemini Neon · $/1M tokens');
  expect(app.toasts[0]?.description).toBe('input $2 · output $10 · cache read $0.1');

  app.route(undefined);
  expect((command.enabled as () => boolean)()).toBe(false);
});

test('stops reacting after disposal', async () => {
  const app = harness();

  await app.flush();
  app.release();
  app.select({ providerId: 'google', modelId: 'uncached' });
  await app.flush();

  expect(app.toasts).toHaveLength(0);
});

test('a session without a model clears the baseline instead of toasting', async () => {
  const app = harness();

  await app.flush();
  app.select(undefined);
  await app.flush();

  expect(app.toasts).toHaveLength(0);

  // The baseline is gone, so the next selection only re-baselines; with the
  // old baseline kept, this switch would toast.
  app.select({ providerId: 'gitlab', modelId: 'duo-chat-gpt-6-2-astra' });
  await app.flush();
  expect(app.toasts).toHaveLength(0);
});

test('a host catalog change drops the cached catalog', async () => {
  const app = harness();

  await app.flush();
  app.command().run();
  await app.flush();

  const loaded = app.requests.filter((path) => path === '/api/model').length;

  expect(loaded).toBe(1);

  app.modelsChanged();
  app.command().run();
  await app.flush();

  // The cached catalog was dropped, so the command fetches it again.
  expect(app.requests.filter((path) => path === '/api/model')).toHaveLength(2);
});
