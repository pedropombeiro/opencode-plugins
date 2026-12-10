/** @jsxImportSource solid-js */
// Desktop GUI part: toasts model token pricing or GitLab Duo credits on model
// switches within a session and adds /model-price for on-demand lookup.
import { Command, createKeyed, Plugin, type MountedSession } from '@opencode/plugin/gui';
import {
  createModelSwitchWatcher,
  FALLBACK_RATES,
  findModel,
  formatCostToast,
  formatDuoCreditsToast,
  lookupDuoRate,
  type DuoCreditRate,
} from './pricing.ts';
import { ModelPricesRpc, type DuoCreditsSnapshot } from './rpc.ts';

const TOAST_DURATION_MS = 5000;

export default Plugin.define({
  setup(ctx) {
    let disposed = false;
    let duoRates: Readonly<Record<string, DuoCreditRate>> = FALLBACK_RATES;
    let duoFresh = false;
    let activeTarget: { sessionKey: string; modelKey: string } | undefined;

    function applySnapshot(snapshot: DuoCreditsSnapshot | undefined) {
      if (!snapshot || disposed) return;

      duoRates = snapshot.rates;
      duoFresh = snapshot.fresh;
    }

    async function loadDuoCredits() {
      try {
        const snapshot = (await ctx.client
          .rpc(ModelPricesRpc)
          .duoCredits({})) as DuoCreditsSnapshot;

        applySnapshot(snapshot);
      } catch {
        // Built-in fallback rates stay active when the server RPC is unavailable.
      }
    }

    async function refreshDuoCredits(): Promise<boolean> {
      try {
        const snapshot = (await ctx.client
          .rpc(ModelPricesRpc)
          .refreshDuoCredits({})) as DuoCreditsSnapshot;

        applySnapshot(snapshot);
        return true;
      } catch {
        return false;
      }
    }

    void loadDuoCredits();

    function showToast(toast: { title: string; message: string }) {
      ctx.toast.show({
        title: toast.title,
        description: toast.message,
        variant: 'default',
        duration: TOAST_DURATION_MS,
      });
    }

    function stillSelected(sessionKey: string, modelKey: string): boolean {
      if (disposed) return false;

      return activeTarget?.sessionKey === sessionKey && activeTarget?.modelKey === modelKey;
    }

    function showPricing(session: MountedSession, providerID: string, modelID: string) {
      const modelKey = `${providerID}/${modelID}`;
      const sessionKey = session.key;
      const server = ctx.servers.get(session.server.id) ?? session.server;
      const location = session.location ?? server.data.location.default();
      const model = findModel(server.data.location.model.list(location), providerID, modelID);
      const name = model?.name ?? modelKey;

      activeTarget = { sessionKey, modelKey };

      if (providerID === 'gitlab') {
        const rate = lookupDuoRate(duoRates, modelID);

        showToast(formatDuoCreditsToast(name, rate, 'inline'));
        if (!rate && !duoFresh) {
          void refreshDuoCredits().then((updated) => {
            if (!updated || !stillSelected(sessionKey, modelKey)) return;

            const refreshed = lookupDuoRate(duoRates, modelID);

            if (!refreshed) return;

            showToast(formatDuoCreditsToast(name, refreshed, 'inline'));
          });
        }

        return;
      }

      const cost = model?.cost?.[0];

      if (cost) {
        showToast(formatCostToast(name, cost, 'inline'));
        return;
      }

      showToast({ title: name, message: 'No pricing data available' });
      void server.data.location.model
        .sync(location)
        .then(() => {
          if (!stillSelected(sessionKey, modelKey)) return;

          const latestServer = ctx.servers.get(session.server.id) ?? server;
          const synced = findModel(
            latestServer.data.location.model.list(location),
            providerID,
            modelID,
          );
          const syncedCost = synced?.cost?.[0];

          if (!syncedCost) return;

          showToast(formatCostToast(synced?.name ?? name, syncedCost, 'inline'));
        })
        .catch(() => {
          // Model sync failures are non-fatal; the missing-pricing toast is already shown.
        });
    }

    const watchSwitch = createModelSwitchWatcher((sessionKey, selected) => {
      const session = ctx.sessions.current();

      if (session?.key === sessionKey) {
        showPricing(session, selected.providerID, selected.modelID);
      }
    });

    createKeyed(
      () => {
        const session = ctx.sessions.current();
        const model = session && ctx.screen.current()?.composer.model();

        return session && model
          ? JSON.stringify([session.key, model.providerID, model.modelID])
          : undefined;
      },
      (key) => {
        const [sessionKey, providerID, modelID] = JSON.parse(key) as [string, string, string];

        watchSwitch(sessionKey, { providerID, modelID });
      },
      {
        otherwise: () => {
          activeTarget = undefined;
          watchSwitch(undefined, undefined);
        },
      },
    );

    ctx.add(Command, (): Command => {
      const session = ctx.sessions.current();
      const model = session && ctx.screen.current()?.composer.model();

      return {
        id: 'show',
        title: 'Show model pricing',
        description: 'Toast token pricing or GitLab Duo credits for the selected model',
        keywords: 'price cost credits tokens duo rate',
        group: 'Model',
        section: 'model',
        slash: { name: 'model-price' },
        enabled: Boolean(session && model),
        run: () => {
          const currentSession = ctx.sessions.current();
          const currentModel = currentSession && ctx.screen.current()?.composer.model();

          if (!currentSession || !currentModel) return;

          showPricing(currentSession, currentModel.providerID, currentModel.modelID);
        },
      };
    });

    return () => {
      disposed = true;
    };
  },
});
