import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as gui from '@opencode/plugin/gui';
import * as solid from 'solid-js';
import type { DuoCreditsSnapshot } from './rpc.ts';

interface ModelRecord {
  id: string;
  modelID?: string;
  providerID: string;
  name?: string;
  cost?: { input?: number; output?: number; cache?: { read?: number; write?: number } }[];
}

interface ToastRecord {
  title?: string;
  description?: string;
  variant?: string;
  duration?: number;
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createServer(
  id: string,
  initialModels: ModelRecord[],
  onSync?: (models: ModelRecord[]) => void,
) {
  const models = [...initialModels];
  let syncs = 0;

  return {
    id,
    data: {
      location: {
        default: () => `/loc/${id}`,
        model: {
          list: () => models,
          sync: async () => {
            syncs += 1;
            onSync?.(models);
          },
        },
      },
    },
    syncs: () => syncs,
  };
}

const localServer = createServer(
  'local',
  [
    {
      id: 'neon',
      providerID: 'google',
      name: 'Gemini Neon',
      cost: [{ input: 2, output: 10, cache: { read: 0.1 } }],
    },
    {
      id: 'uncached',
      providerID: 'google',
      name: 'Uncached Model',
    },
    {
      id: 'duo-chat-gpt-6-2-astra',
      providerID: 'gitlab',
      name: 'GPT-6.2 Astra',
    },
    {
      id: 'duo-chat-brand-new',
      providerID: 'gitlab',
      name: 'Brand New Duo',
    },
  ],
  (models) => {
    const entry = models.find((m) => m.id === 'uncached');

    if (entry) entry.cost = [{ input: 1.5, output: 6 }];
  },
);

const remoteServer = createServer('remote', [
  {
    id: 'remote-model',
    providerID: 'openai',
    name: 'Remote GPT',
    cost: [{ input: 3, output: 15 }],
  },
]);

const servers = new Map([
  [localServer.id, localServer],
  [remoteServer.id, remoteServer],
]);

const sessionA = {
  key: 'local:session-a',
  id: 'session-a',
  location: '/loc/local',
  server: localServer,
};
const sessionB = {
  key: 'remote:session-b',
  id: 'session-b',
  location: '/loc/remote',
  server: remoteServer,
};

const [currentSession, setCurrentSession] = solid.createSignal<
  typeof sessionA | typeof sessionB | undefined
>(sessionA);
const [selectedModel, setSelectedModel] = solid.createSignal<
  { providerID: string; modelID: string; variant?: string } | undefined
>({ providerID: 'google', modelID: 'neon', variant: 'low' });

let duoSnapshot: DuoCreditsSnapshot = {
  source: 'fallback',
  fetchedAt: 0,
  resolvedFor: '2026-12-10',
  fresh: false,
  rates: {
    'gpt-6-2-astra': {
      type: 'tiered',
      tiers: [
        { tokenLimit: 272_000, credits: 1.493 },
        { tokenLimit: null, credits: 2.632 },
      ],
    },
  },
};

let refreshCalls = 0;
const toasts: ToastRecord[] = [];
const registrations = new Map<unknown, unknown>();
const bundlePath = process.argv[2];

assert.ok(bundlePath, 'Expected bundle path as argv[2]');

const exports: { default?: gui.Plugin.Definition } = {};
const modules: Record<string, unknown> = {
  '@opencode/plugin/gui': gui,
  'solid-js': solid,
};

runInNewContext(readFileSync(bundlePath, 'utf8'), {
  exports,
  module: { exports },
  require(id: string) {
    if (id in modules) return modules[id];

    throw new Error(`Unexpected module request: ${id}`);
  },
});

let disposeRoot = () => {};
const stop = solid.createRoot((cleanup) => {
  disposeRoot = cleanup;
  return exports.default!.setup!({
    id: 'opencode-model-prices',
    add(registry: unknown, item: unknown) {
      registrations.set(registry, item);
    },
    client: {
      rpc: () => ({
        duoCredits: async () => duoSnapshot,
        refreshDuoCredits: async () => {
          refreshCalls += 1;
          duoSnapshot = {
            source: 'gitlab-docs',
            fetchedAt: Date.now(),
            resolvedFor: '2026-12-10',
            fresh: true,
            rates: {
              ...duoSnapshot.rates,
              'brand-new': { type: 'flat', credits: 0.5 },
            },
          };
          return duoSnapshot;
        },
      }),
    },
    sessions: { current: currentSession },
    screen: {
      current: () => (currentSession() ? { composer: { model: selectedModel } } : undefined),
    },
    servers: {
      get: (id: string) => servers.get(id),
    },
    toast: {
      show: (toast: ToastRecord) => {
        toasts.push(toast);
      },
    },
  } as unknown as Parameters<NonNullable<gui.Plugin.Definition['setup']>>[0]);
});

await flush();
assert.equal(toasts.length, 0, 'Initial model selection must not toast');

// Variant-only change on the same model must not toast.
setSelectedModel({ providerID: 'google', modelID: 'neon', variant: 'high' });
assert.equal(toasts.length, 0, 'Variant-only change must not toast');

// Switching to a GitLab Duo model shows inline tiered credits.
setSelectedModel({ providerID: 'gitlab', modelID: 'duo-chat-gpt-6-2-astra' });
assert.equal(toasts.length, 1);
assert.equal(toasts.at(-1)?.title, 'GPT-6.2 Astra · Duo credits/call');
assert.equal(toasts.at(-1)?.description, '≤272k 1.493 cr · >272k 2.632 cr');

// Switching to an unknown Duo model refreshes via RPC and re-toasts once resolved.
setSelectedModel({ providerID: 'gitlab', modelID: 'duo-chat-brand-new' });
assert.equal(toasts.length, 2);
assert.equal(toasts.at(-1)?.description, 'No Duo credit data available');
await flush();
assert.equal(refreshCalls, 1);
assert.equal(toasts.length, 3);
assert.equal(toasts.at(-1)?.title, 'Brand New Duo · Duo credits/call');
assert.equal(toasts.at(-1)?.description, 'per call 0.5 cr');

// Switching to a model without pricing triggers model.sync and re-toasts when pricing arrives.
setSelectedModel({ providerID: 'google', modelID: 'uncached' });
assert.equal(toasts.length, 4);
assert.equal(toasts.at(-1)?.description, 'No pricing data available');
await flush();
assert.equal(localServer.syncs(), 1);
assert.equal(toasts.length, 5);
assert.equal(toasts.at(-1)?.title, 'Uncached Model · $/1M tokens');
assert.equal(toasts.at(-1)?.description, 'input $1.5 · output $6');

// Navigating to another session tab (on a remote server) must not toast.
solid.batch(() => {
  setCurrentSession(sessionB);
  setSelectedModel({ providerID: 'openai', modelID: 'remote-model' });
});
assert.equal(toasts.length, 5, 'Session tab navigation must not trigger a switch toast');

// /model-price command toasts the active remote server model on demand.
const command = registrations.get(gui.Command) as () => gui.Command;

assert.equal(command().enabled, true);
assert.equal(command().slash?.name, 'model-price');
void command().run();
assert.equal(toasts.length, 6);
assert.equal(toasts.at(-1)?.title, 'Remote GPT · $/1M tokens');
assert.equal(toasts.at(-1)?.description, 'input $3 · output $15');

// Leaving session disables command and resets switch watcher.
setCurrentSession(undefined);
assert.equal(command().enabled, false);

if (stop) await stop();

disposeRoot();
