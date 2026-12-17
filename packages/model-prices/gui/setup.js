// The desktop part for OpenCode Rune: toasts token pricing or GitLab Duo
// credits on model switches within the routed session, and adds /model-price
// for on-demand lookup. The view model bundles from src/gui-views.ts into
// gui/views.js.
const {
  FALLBACK_RATES,
  findModel,
  flattenProviders,
  formatCostToast,
  formatDuoCreditsToast,
  lookupDuoRate,
} = require('./views.js');

// The server part's RPC id.
const RPC_ID = 'opencode-model-prices';

function setup(ctx) {
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');
  const Composer = ctx.GetService('Composer');
  const Models = ctx.GetService('Models');
  const Toast = ctx.GetService('Toast');

  let disposed = false;
  let duoRates = FALLBACK_RATES;
  let duoFresh = false;
  // The provider catalog from GET /config/providers, loaded on first use and
  // dropped when the host catalog changes.
  let catalog;
  // The routed session and composer model the switch watcher last saw.
  let lastSeen;

  // The RPC contract wraps results in `{ output: ... }`; the typed TUI client
  // unwraps it, this raw call must too.
  const unwrap = (res) => res.json?.output ?? res.json;

  function applySnapshot(snapshot) {
    if (!snapshot || disposed) return;

    duoRates = snapshot.rates ?? duoRates;
    duoFresh = Boolean(snapshot.fresh);
  }

  async function loadDuoCredits(method) {
    const res = await Server.RpcAsync(RPC_ID, method, {});

    if (!res.ok) return false;

    applySnapshot(unwrap(res));

    return true;
  }

  task.spawn(() => loadDuoCredits('duoCredits'));

  async function loadCatalog() {
    const res = await Server.RequestAsync('GET', '/config/providers');

    if (res.ok) catalog = flattenProviders(res.json);
  }

  function showToast(toast) {
    Toast.Show({
      title: toast.title,
      description: toast.message,
    });
  }

  function selectedKey() {
    const model = Composer.Model();

    return model ? `${model.providerId}/${model.modelId}` : undefined;
  }

  async function showPricing(providerID, modelID) {
    const modelKey = `${providerID}/${modelID}`;

    if (!catalog) await loadCatalog();

    const model = findModel(catalog, providerID, modelID);
    const name = model?.name ?? modelKey;

    if (providerID === 'gitlab') {
      const rate = lookupDuoRate(duoRates, modelID);

      showToast(formatDuoCreditsToast(name, rate, 'inline'));
      if (rate || duoFresh) return;

      const updated = await loadDuoCredits('refreshDuoCredits');

      // The user may have switched models again while the refresh ran.
      if (!updated || disposed || selectedKey() !== modelKey) return;

      const refreshed = lookupDuoRate(duoRates, modelID);

      if (refreshed) showToast(formatDuoCreditsToast(name, refreshed, 'inline'));
      return;
    }

    const cost = model?.cost?.[0];

    if (cost) {
      showToast(formatCostToast(name, cost, 'inline'));
      return;
    }

    showToast({ title: name, message: 'No pricing data available' });
  }

  // The composer has no model-changed signal: the picker signal fires when it
  // opens or closes, and session signals fire when the window routes or a
  // session changes. Re-read the selection then. A changed model within the
  // same session toasts; routing another session only re-baselines, like the
  // legacy watcher.
  function checkModel() {
    if (disposed) return;

    const session = Sessions.Routed();

    if (!session) {
      lastSeen = undefined;
      return;
    }

    const model = Composer.Model();
    const key = model ? `${model.providerId}/${model.modelId}` : undefined;

    if (!key) {
      lastSeen = undefined;
      return;
    }

    const previous = lastSeen;

    lastSeen = { sessionID: session.id, key };
    if (!previous || previous.sessionID !== session.id || previous.key === key) return;

    task.spawn(() => showPricing(model.providerId, model.modelId));
  }

  Composer.PickerChanged.Connect(() => checkModel());
  Sessions.Changed.Connect(() => checkModel());
  Sessions.RoutedChanged.Connect(() => checkModel());

  // Baseline the initial selection, so the first real switch toasts and the
  // first observation stays quiet, like the legacy watcher.
  checkModel();

  ctx.AddCommand({
    id: 'show',
    title: 'Show model pricing',
    description: 'Toast token pricing or GitLab Duo credits for the selected model',
    keywords: 'price cost credits tokens duo rate',
    group: 'Model',
    section: 'model',
    slash: { name: 'model-price' },
    enabled: () => Boolean(Sessions.Routed() && Composer.Model()),
    run: () => {
      const model = Composer.Model();

      if (!model) return;

      task.spawn(() => showPricing(model.providerId, model.modelId));
    },
  });

  Models.Changed.Connect(() => {
    catalog = undefined;
  });

  ctx.Disposing.Connect(() => {
    disposed = true;
  });
}

module.exports = { setup };
