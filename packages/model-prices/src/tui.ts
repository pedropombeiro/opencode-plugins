// Toasts the current model's pricing whenever the model changes.
//
// Non-Duo models show per-1M-token USD prices from the server's model list
// (models.dev data). GitLab Duo models (gitlab/*) show only GitLab Credits per
// full call, fetched from the public GitLab Credits docs with a built-in
// fallback snapshot. Variant-only changes (e.g. reasoning-effort cycling) do
// not retrigger the toast.
import type { Plugin } from '@opencode/plugin/tui';
import { createEffect, createRoot } from 'solid-js';
import { createDuoCreditsStore, formatDuoCreditsToast } from './duo-credits.ts';

type ModelEntry = NonNullable<
  ReturnType<Plugin.Context['data']['location']['model']['list']>
>[number];
type ModelCostEntry = NonNullable<ModelEntry['cost']>[number];

export function formatPrice(value: number | undefined | null): string {
  if (value === undefined || value === null) return '$0';
  if (value >= 10) return `$${value.toFixed(0)}`;

  return `$${value.toFixed(2).replace(/\.?0+$/, '')}`;
}

function findModel(
  models: readonly ModelEntry[] | undefined,
  providerID: string,
  modelID: string,
): ModelEntry | undefined {
  if (!models) return undefined;

  return (
    models.find((m) => m.providerID === providerID && m.id === modelID) ??
    models.find((m) => m.providerID === providerID && m.modelID === modelID)
  );
}

function formatCostToast(name: string, cost: ModelCostEntry): { title: string; message: string } {
  const rows: [string, number | undefined | null][] = [
    ['input', cost.input],
    ['output', cost.output],
    ['cache read', cost.cache?.read],
    ['cache write', cost.cache?.write],
  ];
  // One line per item; the toast text node renders "\n" as a line break.
  const lines = rows
    .filter(([label, value]) => !label.startsWith('cache') || Boolean(value))
    .map(([label, value]) => `${label.padEnd(12)}${formatPrice(value)}`);

  return {
    title: `${name} · $/1M tokens`,
    message: lines.join('\n'),
  };
}

export interface ModelPricesDependencies {
  readonly createStore?: typeof createDuoCreditsStore;
  readonly createRoot?: typeof createRoot;
  readonly createEffect?: typeof createEffect;
}

export function createModelPricesPlugin(deps: ModelPricesDependencies = {}): Plugin.Definition {
  const createStore = deps.createStore ?? createDuoCreditsStore;
  const runRoot = deps.createRoot ?? createRoot;
  const runEffect = deps.createEffect ?? createEffect;

  return {
    id: 'opencode-model-prices',
    setup(context) {
      let lastKey: string | undefined;
      let lastShownMissing = false;
      let disposed = false;
      const controller = new AbortController();
      const duoCredits = createStore({ signal: controller.signal });

      if (!duoCredits.isFresh()) {
        void duoCredits.refresh();
      }

      return runRoot((dispose) => {
        runEffect(() => {
          const current = context.ui.model.current();
          const providerID = current?.providerID;
          const modelID = current?.modelID;

          if (!providerID || !modelID) return;

          const key = `${providerID}/${modelID}`;

          const location = context.location ?? context.data.location.default();
          const model = findModel(context.data.location.model.list(location), providerID, modelID);

          if (key === lastKey) {
            if (!lastShownMissing) return;

            const cost = model?.cost?.[0];

            if (!cost) return;

            lastShownMissing = false;
            context.ui.toast.show({
              ...formatCostToast(model.name ?? key, cost),
              variant: 'info',
              duration: 5000,
            });
            return;
          }

          lastKey = key;
          lastShownMissing = false;
          const name = model?.name ?? key;

          if (providerID === 'gitlab') {
            const rate = duoCredits.lookup(modelID);
            const toast = formatDuoCreditsToast(name, rate);

            context.ui.toast.show({ ...toast, variant: 'info', duration: 5000 });
            if (!rate && !duoCredits.isFresh()) {
              void duoCredits.refresh().then((updated) => {
                if (!updated || disposed || lastKey !== key) return;

                const refreshed = duoCredits.lookup(modelID);

                if (!refreshed) return;

                context.ui.toast.show({
                  ...formatDuoCreditsToast(name, refreshed),
                  variant: 'info',
                  duration: 5000,
                });
              });
            }

            return;
          }

          const cost = model?.cost?.[0];

          if (cost) {
            context.ui.toast.show({
              ...formatCostToast(name, cost),
              variant: 'info',
              duration: 5000,
            });
            return;
          }

          lastShownMissing = true;
          context.ui.toast.show({
            title: name,
            message: 'No pricing data available',
            variant: 'info',
            duration: 5000,
          });
          void context.data.location.model
            .sync(location)
            .then(() => {
              if (disposed || lastKey !== key || !lastShownMissing) return;

              const synced = findModel(
                context.data.location.model.list(location),
                providerID,
                modelID,
              );
              const syncedCost = synced?.cost?.[0];

              if (!syncedCost) return;

              lastShownMissing = false;
              context.ui.toast.show({
                ...formatCostToast(synced?.name ?? name, syncedCost),
                variant: 'info',
                duration: 5000,
              });
            })
            .catch(() => {
              // Model sync failures are non-fatal; the missing-pricing toast is already shown.
            });
        });
        return () => {
          disposed = true;
          controller.abort();
          dispose();
        };
      });
    },
  };
}

export default createModelPricesPlugin() satisfies Plugin.Definition;
