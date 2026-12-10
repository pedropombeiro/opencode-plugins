import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { createDuoCreditsStore } from './duo-credits.ts';
import defaultPlugin, { createModelPricesServerPlugin } from './index.ts';
import { ModelPricesRpc, type DuoCreditsSnapshot } from './rpc.ts';

const TEST_DOCS = `
## Credit multipliers

### Premium models

| Model | Calls with one credit |
|-------|-----------------------|
| \`claude-opus-5.5\` | 1.35 |
| \`brand-new-model\` | 2.0 |
`;

function createHarness(options: {
  fetchDocs?: (signal?: AbortSignal) => Promise<string | undefined>;
  defaultStore?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'model-prices-server-'));
  const cachePath = join(dir, 'duo-credits.json');
  let registered: Record<string, (input: unknown) => Promise<unknown>> | undefined;
  let disposed = 0;

  const ctx = {
    rpc: {
      register: async (
        contract: typeof ModelPricesRpc,
        handlers: Record<string, (input: unknown) => Promise<unknown>>,
      ) => {
        expect(contract).toBe(ModelPricesRpc);
        registered = handlers;
        return {
          dispose: async () => {
            disposed += 1;
          },
        };
      },
    },
  } as unknown as Parameters<Plugin.Plugin['setup']>[0];

  const plugin = options.defaultStore
    ? defaultPlugin
    : createModelPricesServerPlugin({
        createStore: (storeOptions) =>
          createDuoCreditsStore({
            cachePath,
            now: () => Date.UTC(2026, 11, 10),
            fetchDocs: options.fetchDocs ?? (async () => TEST_DOCS),
            ...storeOptions,
          }),
      });

  return {
    ctx,
    plugin,
    handlers: () => registered!,
    disposed: () => disposed,
    cleanupDir: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe('opencode-model-prices server plugin', () => {
  test('registers RPC, warms stale cache, and serves duoCredits + refreshDuoCredits', async () => {
    let fetches = 0;
    const harness = createHarness({
      fetchDocs: async () => {
        fetches += 1;
        return TEST_DOCS;
      },
    });

    try {
      const cleanup = await harness.plugin.setup(harness.ctx);
      const warmed = (await harness.handlers().duoCredits({})) as DuoCreditsSnapshot;

      expect(fetches).toBe(1);
      expect(warmed.source).toBe('gitlab-docs');
      expect(warmed.fresh).toBe(true);
      expect(warmed.rates['brand-new-model']).toEqual({ type: 'flat', credits: 0.5 });

      const refreshed = (await harness.handlers().refreshDuoCredits({})) as DuoCreditsSnapshot;

      expect(fetches).toBe(2);
      expect(refreshed).toEqual(warmed);

      if (cleanup) await cleanup();

      expect(harness.disposed()).toBe(1);
    } finally {
      harness.cleanupDir();
    }
  });

  test('falls back cleanly when remote docs are unavailable', async () => {
    const harness = createHarness({
      fetchDocs: async () => undefined,
    });

    try {
      const cleanup = await harness.plugin.setup(harness.ctx);
      const snapshot = (await harness.handlers().duoCredits({})) as DuoCreditsSnapshot;

      expect(snapshot.source).toBe('fallback');
      expect(snapshot.fresh).toBe(false);
      expect(snapshot.rates['opus-5-5']).toEqual({ type: 'flat', credits: 0.741 });

      if (cleanup) await cleanup();
    } finally {
      harness.cleanupDir();
    }
  });

  test('shares and ref-counts the default store across multiple setups', async () => {
    const first = createHarness({ defaultStore: true });
    const second = createHarness({ defaultStore: true });

    try {
      const cleanupFirst = await first.plugin.setup(first.ctx);
      const cleanupSecond = await second.plugin.setup(second.ctx);

      expect(defaultPlugin.id).toBe('opencode-model-prices');

      if (cleanupFirst) await cleanupFirst();
      if (cleanupFirst) await cleanupFirst();
      if (cleanupSecond) await cleanupSecond();

      expect(first.disposed()).toBe(2);
      expect(second.disposed()).toBe(1);
    } finally {
      first.cleanupDir();
      second.cleanupDir();
    }
  });
});
