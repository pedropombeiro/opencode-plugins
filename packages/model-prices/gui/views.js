var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true
    });
};

// packages/model-prices/src/gui-views.ts
var exports_gui_views = {};
__export(exports_gui_views, {
  FALLBACK_RATES: () => FALLBACK_RATES,
  findModel: () => findModel,
  flattenModels: () => flattenModels,
  formatCostToast: () => formatCostToast,
  formatDuoCreditsToast: () => formatDuoCreditsToast,
  lookupDuoRate: () => lookupDuoRate
});
module.exports = __toCommonJS(exports_gui_views);

// packages/model-prices/src/pricing.ts
function flat(credits) {
  return { type: "flat", credits };
}
function tiered(shortLimit, shortCredits, longCredits) {
  return {
    type: "tiered",
    tiers: [
      { tokenLimit: shortLimit, credits: shortCredits },
      { tokenLimit: null, credits: longCredits }
    ]
  };
}
var FALLBACK_RATES = {
  "codestral-2501": flat(0.125),
  "fable-5": flat(1.667),
  "fable-5-1": flat(1.667),
  "fable-5-2": flat(1.333),
  "gemini-2-5-flash": flat(0.125),
  "gemini-3-5-flash": flat(0.303),
  "gemini-3-6-flash": flat(0.149),
  "gemini-3-7-flash": flat(0.149),
  "gemini-3-8-flash": flat(0.149),
  "gemini-4-argon": flat(0.752),
  "gemini-4-carbon": flat(0.752),
  "gemini-4-hydrogen": flat(0.3),
  "gemini-4-neon": flat(0.549),
  "glm-5-3": flat(0.2),
  "gpt-5": flat(0.303),
  "gpt-5-2": flat(0.4),
  "gpt-5-2-codex": flat(0.4),
  "gpt-5-3-codex": flat(0.4),
  "gpt-5-4": tiered(272000, 0.5, 0.901),
  "gpt-5-4-mini": flat(0.149),
  "gpt-5-4-nano": flat(0.125),
  "gpt-5-5": tiered(272000, 1, 1.754),
  "gpt-5-6-luna": flat(0.125),
  "gpt-5-6-sol": tiered(272000, 1, 1.754),
  "gpt-5-6-terra": tiered(272000, 0.4, 0.699),
  "gpt-5-codex": flat(0.303),
  "gpt-6-1-sol": tiered(272000, 0.35, 0.649),
  "gpt-6-1-terra": tiered(272000, 0.2, 0.3),
  "gpt-6-2-astra": tiered(272000, 1.493, 2.632),
  "gpt-6-2-sol": tiered(272000, 0.35, 0.649),
  "gpt-6-astra": tiered(272000, 1.852, 3.226),
  "gpt-6-luna": flat(0.125),
  "gpt-6-sol": tiered(272000, 0.35, 0.649),
  "haiku-4-5": flat(0.149),
  "haiku-5-5": flat(0.125),
  "kimi-k3": flat(0.549),
  "kimi-k3-1-pro": flat(0.35),
  "minimax-m3": flat(0.125),
  "mythos-5-1": flat(1.667),
  "mythos-5-2": flat(1.333),
  "opus-4-5": flat(0.833),
  "opus-4-6": flat(0.909),
  "opus-4-7": flat(0.909),
  "opus-4-8": flat(0.909),
  "opus-5": flat(0.909),
  "opus-5-5": flat(0.741),
  "sonnet-4-5": flat(0.5),
  "sonnet-4-6": flat(0.5),
  "sonnet-5": flat(0.313),
  "sonnet-5-5": flat(0.313)
};
function normalizeDuoModelKey(raw) {
  let key = raw.trim().toLowerCase();
  if (!key)
    return;
  if (key === "self-hosted-model" || key.startsWith("text-embedding")) {
    return;
  }
  for (const prefix of ["gitlab/", "duo-chat-", "duo-workflow-"]) {
    if (key.startsWith(prefix))
      key = key.slice(prefix.length);
  }
  let previous;
  do {
    previous = key;
    key = key.replace(/-v\d+(?::\d+)?$/, "").replace(/-\d{4}-\d{2}-\d{2}$/, "").replace(/-\d{8}$/, "");
  } while (key !== previous);
  key = key.replace(/\./g, "-");
  if (key.startsWith("claude-"))
    key = key.slice("claude-".length);
  const reordered = key.match(/^(\d+(?:-\d+)*)-(haiku|sonnet|opus|fable|mythos)$/);
  if (reordered)
    key = `${reordered[2]}-${reordered[1]}`;
  return key || undefined;
}
function lookupDuoRate(rates, modelID) {
  const key = normalizeDuoModelKey(modelID);
  if (!key)
    return;
  return rates[key];
}
function formatPrice(value) {
  if (value === undefined || value === null)
    return "$0";
  if (value >= 10)
    return `$${value.toFixed(0)}`;
  return `$${value.toFixed(2).replace(/\.?0+$/, "")}`;
}
function formatCredits(value) {
  return `${value.toFixed(3).replace(/\.?0+$/, "")} cr`;
}
function formatTokenLimit(limit) {
  if (limit >= 1e6 && limit % 1e6 === 0)
    return `${limit / 1e6}M`;
  if (limit >= 1000 && limit % 1000 === 0)
    return `${limit / 1000}k`;
  return String(limit);
}
function findModel(models, providerID, modelID) {
  if (!models)
    return;
  return models.find((m) => m.providerID === providerID && m.id === modelID) ?? models.find((m) => m.providerID === providerID && m.modelID === modelID);
}
function formatCostToast(name, cost, layout = "multiline") {
  const rows = [
    ["input", cost.input],
    ["output", cost.output],
    ["cache read", cost.cache?.read],
    ["cache write", cost.cache?.write]
  ];
  const visible = rows.filter(([label, value]) => !label.startsWith("cache") || Boolean(value));
  const message = layout === "inline" ? visible.map(([label, value]) => `${label} ${formatPrice(value)}`).join(" · ") : visible.map(([label, value]) => `${label.padEnd(12)}${formatPrice(value)}`).join(`
`);
  return {
    title: `${name} · $/1M tokens`,
    message
  };
}
function formatDuoCreditsToast(name, rate, layout = "multiline") {
  if (!rate) {
    return { title: name, message: "No Duo credit data available" };
  }
  const title = `${name} · Duo credits/call`;
  if (rate.type === "flat") {
    const message = layout === "inline" ? `per call ${formatCredits(rate.credits)}` : `${"per call".padEnd(12)}${formatCredits(rate.credits)}`;
    return { title, message };
  }
  let previousLimit;
  const parts = rate.tiers.map((tier) => {
    let label;
    if (tier.tokenLimit !== null) {
      label = `≤${formatTokenLimit(tier.tokenLimit)}`;
      previousLimit = tier.tokenLimit;
    } else if (previousLimit !== undefined) {
      label = `>${formatTokenLimit(previousLimit)}`;
    } else {
      label = "long ctx";
    }
    return [label, formatCredits(tier.credits)];
  });
  const message = layout === "inline" ? parts.map(([label, value]) => `${label} ${value}`).join(" · ") : parts.map(([label, value]) => `${label.padEnd(12)}${value}`).join(`
`);
  return { title, message };
}

// packages/model-prices/src/gui-views.ts
function flattenModels(response) {
  const models = [];
  for (const model of response?.data ?? []) {
    if (!model.providerID)
      continue;
    models.push({
      providerID: model.providerID,
      modelID: model.modelID ?? model.id,
      id: model.id,
      name: model.name,
      cost: model.cost ? [model.cost] : undefined
    });
  }
  return models;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = { FALLBACK_RATES: null, findModel: null, flattenModels: null, formatCostToast: null, formatDuoCreditsToast: null, lookupDuoRate: null });
