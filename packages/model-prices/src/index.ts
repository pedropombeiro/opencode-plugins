import type { Plugin } from '@opencode/plugin';
import { createDuoCreditsStore, type DuoCreditsStore } from './duo-credits.ts';
import { ModelPricesRpc, type DuoCreditsSnapshot } from './rpc.ts';

interface SharedStore {
  readonly store: DuoCreditsStore;
  readonly controller: AbortController;
  refs: number;
}

let shared: SharedStore | undefined;

function acquireSharedStore(createStore: typeof createDuoCreditsStore): {
  store: DuoCreditsStore;
  release: () => void;
} {
  if (!shared) {
    const controller = new AbortController();

    shared = {
      store: createStore({ signal: controller.signal }),
      controller,
      refs: 0,
    };
  }

  const entry = shared;

  entry.refs += 1;
  let released = false;

  return {
    store: entry.store,
    release() {
      if (released) return;

      released = true;
      entry.refs -= 1;
      if (entry.refs === 0 && shared === entry) {
        entry.controller.abort();
        shared = undefined;
      }
    },
  };
}

function toSnapshot(store: DuoCreditsStore): DuoCreditsSnapshot {
  const catalog = store.catalog();

  return {
    source: catalog.source,
    fetchedAt: catalog.fetchedAt,
    resolvedFor: catalog.resolvedFor,
    rates: catalog.rates,
    fresh: store.isFresh(),
  };
}

export interface ModelPricesServerDependencies {
  readonly createStore?: typeof createDuoCreditsStore;
}

export function createModelPricesServerPlugin(
  deps: ModelPricesServerDependencies = {},
): Plugin.Plugin {
  const createStore = deps.createStore ?? createDuoCreditsStore;

  return {
    id: 'opencode-model-prices',
    async setup(ctx) {
      const lease = deps.createStore
        ? (() => {
            const controller = new AbortController();

            return {
              store: createStore({ signal: controller.signal }),
              release: () => controller.abort(),
            };
          })()
        : acquireSharedStore(createStore);
      const { store } = lease;

      if (!store.isFresh()) {
        void store.refresh();
      }

      const rpc = await ctx.rpc.register(ModelPricesRpc, {
        duoCredits: async () => toSnapshot(store),
        refreshDuoCredits: async () => {
          await store.refresh();
          return toSnapshot(store);
        },
      });

      return async () => {
        lease.release();
        await rpc.dispose();
      };
    },
  };
}

export default createModelPricesServerPlugin() satisfies Plugin.Plugin;
