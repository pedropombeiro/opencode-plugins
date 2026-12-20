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

// packages/cache-coach/src/gui-views.ts
var exports_gui_views = {};
__export(exports_gui_views, {
  aboutUsd: () => aboutUsd,
  createCoachData: () => createCoachData,
  createDesktopCoach: () => createDesktopCoach,
  createNotices: () => createNotices,
  createTipGate: () => createTipGate,
  mapMessages: () => mapMessages,
  mapModels: () => mapModels,
  mapProviders: () => mapProviders,
  mapSession: () => mapSession,
  parseOptions: () => parseOptions,
  pillLabel: () => pillLabel,
  shortName: () => shortName
});
module.exports = __toCommonJS(exports_gui_views);

// packages/cache-coach/src/cache.ts
var DEFAULT_TTL = 5 * 60000;
var EXPIRING = 60000;
var sameModel = (a, b) => !!a && !!b && a.providerID === b.providerID && a.id === b.id;
var promptTokens = (tokens) => tokens.input + tokens.cache.read + tokens.cache.write;
var contextTokens = (tokens) => promptTokens(tokens) + tokens.output;
var reportsCache = (tokens) => tokens.cache.read + tokens.cache.write > 0;
function lastStep(messages, started, skip) {
  for (let index = messages.length - 1;index >= 0; index -= 1) {
    const message = messages[index];
    if (message.type === "compaction" && message.status === "completed")
      return;
    if (message.id === skip)
      continue;
    if (message.type !== "assistant" || !message.tokens || !message.model)
      continue;
    if (promptTokens(message.tokens) === 0)
      continue;
    const start = started?.(message.id) ?? message.time.created;
    return {
      id: message.id,
      model: message.model,
      started: start,
      ...message.time.completed === undefined ? {} : { ended: Math.max(start, message.time.completed) },
      tokens: message.tokens
    };
  }
  return;
}
function priceFor(costs, prompt) {
  let chosen;
  for (const cost of costs ?? []) {
    if (cost.tier && prompt <= cost.tier.size)
      continue;
    if (!chosen || (cost.tier?.size ?? 0) > (chosen.tier?.size ?? 0))
      chosen = cost;
  }
  if (!chosen || chosen.input <= 0)
    return;
  return {
    input: chosen.input,
    output: chosen.output,
    read: chosen.cache.read || chosen.input,
    write: chosen.cache.write || chosen.input
  };
}
var isFree = (costs) => !!costs?.length && costs.every((cost) => cost.input === 0 && cost.output === 0 && cost.cache.read === 0 && cost.cache.write === 0);
var usd = (tokens, perMillion) => tokens * perMillion / 1e6;
function priceTier(costs) {
  const sizes = (costs ?? []).flatMap((cost) => cost.tier?.type === "context" && cost.tier.size > 0 ? [cost.tier.size] : []);
  return sizes.length ? Math.min(...sizes) : undefined;
}
function contextCeiling(input) {
  const cap = (tokens) => input.modelLimit && input.modelLimit > 0 ? Math.min(tokens, input.modelLimit) : tokens;
  if (input.configured)
    return { tokens: cap(input.configured), reason: "limit" };
  const tier = input.tier ?? priceTier(input.costs);
  if (tier && (!input.modelLimit || tier < input.modelLimit))
    return { tokens: tier, reason: "price" };
  return;
}
var UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
function parseTtl(value) {
  if (typeof value !== "string")
    return;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(value.trim());
  if (!match)
    return;
  const ttl = Number(match[1]) * UNITS[match[2]];
  return ttl > 0 ? ttl : undefined;
}
function cacheState(input) {
  const { step } = input;
  if (input.free)
    return { kind: "unknown" };
  if (!step || !reportsCache(step.tokens))
    return { kind: "unknown" };
  if (input.running)
    return { kind: "running", step };
  if (input.selected && !sameModel(input.selected, step.model))
    return { kind: "cold", step, reason: "model" };
  const remaining = step.started + input.ttl - input.now;
  return remaining > 0 ? { kind: "warm", step, remaining, warming: !!input.warming } : { kind: "cold", step, reason: "expired" };
}
function formatTokens(count) {
  if (count >= 1e6)
    return `${Number((count / 1e6).toFixed(1))}M`;
  if (count >= 1000)
    return `${Math.round(count / 1000)}K`;
  return String(Math.round(count));
}
var formatUsd = (amount) => amount < 0.005 ? "<$0.01" : `$${amount.toFixed(2)}`;
var aboutUsd = (amount) => amount < 0.005 ? "under $0.01" : `~$${amount.toFixed(2)}`;
function formatRemaining(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
function formatDuration(ms) {
  if (ms >= 3600000 && ms % 3600000 === 0)
    return `${ms / 3600000}h`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0)
    return `${seconds}s`;
  return seconds % 60 ? `${minutes}m${seconds % 60}s` : `${minutes}m`;
}
var shortName = (name) => /\(([^()]+)\)\s*$/.exec(name)?.[1] ?? name;
function indicator(state, next, alternative) {
  if (state.kind === "unknown")
    return;
  if (state.kind === "running")
    return { text: "● cache", tone: "success" };
  if (state.kind === "warm") {
    const time = `${formatRemaining(state.remaining)}${state.warming ? " · warming?" : ""}`;
    return state.remaining <= EXPIRING ? { text: `◐ cache ${time}`, tone: "warning" } : { text: `● cache ${time}`, tone: "success" };
  }
  const rewrite = next ? ` · rewrite ~${formatTokens(next.tokens)}${next.cost === undefined ? "" : ` (${formatUsd(next.cost)})`}` : "";
  const cheaper = alternative ? ` · ${shortName(alternative.name)} ${formatUsd(alternative.cost)}` : "";
  return { text: `○ cache cold${rewrite}${cheaper}`, tone: "warning" };
}
function nextCost(state, tokens, price) {
  if (!price)
    return { tokens };
  const warm = state.kind === "warm" || state.kind === "running";
  return { tokens, cost: usd(tokens, warm ? price.read : price.write) };
}
function details(input) {
  const { state, warming } = input;
  if (state.kind === "unknown")
    return [
      input.free ? "Cache: not tracked for zero-cost models. Their cache lifetime is an estimate, and rewriting the cache costs nothing." : "No cache data yet. The provider may not report cache tokens for this session."
    ];
  const lines = [];
  if (state.kind === "running")
    lines.push("Cache: request running, cache reuse not yet confirmed");
  else if (state.kind === "warm")
    lines.push(`Cache: likely warm, about ${formatRemaining(state.remaining)} left in the estimate`);
  else if (state.reason === "expired")
    lines.push("Cache: assumed cold, estimated lifetime elapsed");
  else
    lines.push(`Cache: cold, ${input.selectedModel ?? "the selected model"} has no cache for this session`);
  lines.push(`Estimated cache lifetime: ${formatDuration(input.ttl)} from the start of each request`);
  lines.push("Based on plugin or model/provider configuration, or a 5-minute fallback. The provider may ignore the requested lifetime or retain the cache for a different duration. Cache Coach cannot verify the actual expiry, and its ttl option does not change server retention.");
  lines.push(warming ? `Warming: every ${formatDuration(warming.interval)} while idle, until ${formatDuration(warming.duration)} after the last request. Warming requests may not renew the cache, so the countdown doesn't count on them.` : "Warming: off");
  const { tokens } = state.step;
  const prompt = promptTokens(tokens);
  const hit = prompt ? Math.round(tokens.cache.read / prompt * 100) : 0;
  lines.push("", `Last request${input.stepModel ? ` on ${input.stepModel}` : ""}: ${formatTokens(prompt)} prompt tokens, ${hit}% read from the cache`, `Read ${formatTokens(tokens.cache.read)} · written ${formatTokens(tokens.cache.write)} · uncached ${formatTokens(tokens.input)} · output ${formatTokens(tokens.output)}`);
  const cost = input.next.cost === undefined ? "" : ` (${aboutUsd(input.next.cost)})`;
  const warm = state.kind === "warm" || state.kind === "running";
  lines.push(warm ? `Next message estimate: reads ~${formatTokens(input.next.tokens)} tokens from the cache${cost}` : `Next message estimate: writes ~${formatTokens(input.next.tokens)} tokens to a new cache${cost}`);
  if (input.sessionCost !== undefined)
    lines.push(`Session cost so far: ${formatUsd(input.sessionCost)}`);
  return lines;
}

// packages/cache-coach/src/compaction.ts
function compactionThreshold(limit, buffer) {
  const window = limit.input && limit.context ? Math.min(limit.input, limit.context) : limit.input || limit.context;
  if (!window)
    return;
  const reserve = typeof buffer === "string" ? Math.round(window * parseFloat(buffer) / 100) : buffer;
  if (reserve !== undefined && reserve < window)
    return window - reserve;
  return window - Math.max(Math.floor(window * 0.15), window >= 32000 ? 16000 : 0);
}
function compactionChoice(input) {
  if (!input.price)
    return;
  const rewrite = usd(input.tokens, input.price.write);
  for (const candidate of input.candidates) {
    if (sameModel(candidate.ref, input.current))
      continue;
    if (candidate.limit && candidate.limit < input.tokens)
      continue;
    const price = priceFor(candidate.costs, input.tokens);
    if (!price)
      continue;
    const cost = usd(input.tokens, price.write);
    if (rewrite - cost >= input.minCost)
      return { ref: candidate.ref, name: candidate.name, cost };
  }
  return;
}
function formatClock(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function expiryNotice(input) {
  const { tokens, from, choice } = input;
  if (tokens < input.minTokens)
    return;
  const rewrite = from.price && usd(tokens, from.price.write);
  if (rewrite !== undefined && rewrite < input.minCost)
    return;
  const cost = rewrite === undefined ? "" : ` (${aboutUsd(rewrite)} on ${from.name})`;
  const advice = choice ? `To compact, switch to ${choice.name} first (${aboutUsd(choice.cost)}), run /compact, then switch back.` : "Compacting on a cheaper model costs less.";
  return `Estimated prompt cache expiry: ${input.time}. If the cache expires, the next message writes ~${formatTokens(tokens)} tokens to the cache again${cost}. ${advice}`;
}

// packages/cache-coach/src/health.ts
var THRESHOLDS = {
  minPrompt: 8000,
  missRequests: 4,
  missInput: 1e5,
  missShare: 0.05,
  baselineRequests: 5,
  baselineShare: 0.5,
  regressionShare: 0.3,
  regressionDrop: 0.4,
  recoveryRequests: 3,
  recoveryShare: 0.5,
  recoveryMargin: 0.2,
  persistRequests: 3,
  fullShare: 0.05,
  history: 20,
  sessions: 50,
  seen: 200
};
var contextKey = (model, agent) => `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}${agent ? `@${agent}` : ""}`;
function summarize(samples) {
  let read = 0;
  let input = 0;
  let written = 0;
  for (const sample of samples) {
    read += sample.read;
    input += sample.input;
    written += sample.write;
  }
  return { share: input > 0 ? read / input : 0, input, written, requests: samples.length };
}
var valid = (value) => Number.isFinite(value) && value >= 0;
function createHealth(thresholds = THRESHOLDS, trace = () => {}) {
  const sessions = new Map;
  const skip = (reason) => {
    trace(reason);
    return;
  };
  function sessionOf(sessionID) {
    let state = sessions.get(sessionID);
    if (state) {
      sessions.delete(sessionID);
      sessions.set(sessionID, state);
      return state;
    }
    state = {
      reset: false,
      seen: new Set,
      tracks: new Map,
      totals: { incidents: 0, open: 0, lost: 0, assumed: 0 }
    };
    sessions.set(sessionID, state);
    while (sessions.size > thresholds.sessions) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined)
        break;
      sessions.delete(oldest);
    }
    return state;
  }
  function see(state, stepID) {
    if (state.seen.has(stepID))
      return false;
    state.seen.add(stepID);
    if (state.seen.size > thresholds.seen) {
      const oldest = state.seen.values().next().value;
      if (oldest !== undefined)
        state.seen.delete(oldest);
    }
    return true;
  }
  function trackOf(state, key) {
    let track = state.tracks.get(key);
    if (!track) {
      track = { telemetry: false, assumed: false, recent: [], history: [], incidents: 0 };
      state.tracks.set(key, track);
    }
    return track;
  }
  function baselineOf(track) {
    if (track.history.length < thresholds.baselineRequests)
      return;
    const { share } = summarize(track.history);
    return share >= thresholds.baselineShare ? share : undefined;
  }
  function record(track, sample) {
    track.recent.push(sample);
    if (track.recent.length <= thresholds.missRequests)
      return;
    const left = track.recent.shift();
    if (!left || track.incident)
      return;
    track.history.push(left);
    if (track.history.length > thresholds.history)
      track.history.shift();
  }
  function account(incident, sample) {
    const { record, totals } = incident;
    record.requests += 1;
    record.lost += sample.lost;
    if (sample.extra !== undefined)
      record.extra = (record.extra ?? 0) + sample.extra;
    if (!incident.assumed) {
      totals.lost += sample.lost;
      if (sample.extra !== undefined)
        totals.extra = (totals.extra ?? 0) + sample.extra;
    }
    const share = sample.input > 0 ? sample.read / sample.input : 0;
    if (share >= thresholds.regressionShare)
      return;
    if (share < thresholds.fullShare)
      incident.full += 1;
    else {
      incident.partial += 1;
      incident.partialRead += share;
    }
    record.pattern = incident.partial > incident.full ? "partial" : "full";
    if (record.pattern === "partial")
      record.partialShare = incident.partialRead / incident.partial;
    else
      delete record.partialShare;
  }
  function close(incident) {
    if (!incident.record.open)
      return;
    incident.record.open = false;
    if (!incident.assumed)
      incident.totals.open -= 1;
  }
  function detect(key, state, track, opened) {
    if (track.recent.length < thresholds.missRequests)
      return;
    const window = summarize(track.recent);
    if (window.input < thresholds.missInput)
      return;
    const baseline = baselineOf(track);
    const regressed = baseline !== undefined && window.share < thresholds.regressionShare && baseline - window.share >= thresholds.regressionDrop;
    if (!regressed && window.share >= thresholds.missShare)
      return;
    track.incidents += 1;
    const assumed = !track.telemetry;
    const record = {
      key,
      incident: track.incidents,
      opened,
      assumed,
      requests: 0,
      lost: 0,
      pattern: "full",
      open: true,
      notified: false
    };
    const incident = {
      number: track.incidents,
      assumed,
      window,
      since: [],
      after: 0,
      record,
      totals: state.totals,
      full: 0,
      partial: 0,
      partialRead: 0,
      ...regressed ? { baseline } : {}
    };
    if (assumed)
      state.totals.assumed += 1;
    else {
      state.totals.incidents += 1;
      state.totals.open += 1;
    }
    for (const sample of track.recent)
      account(incident, sample);
    track.incident = incident;
    state.last = record;
    return {
      type: "low",
      key,
      incident: track.incident.number,
      reason: regressed ? "regression" : "miss",
      window,
      ...regressed ? { baseline } : {},
      assumed: !track.telemetry
    };
  }
  function recover(key, track, sample) {
    const incident = track.incident;
    if (!incident)
      return;
    account(incident, sample);
    incident.since.push(sample);
    if (incident.since.length > thresholds.recoveryRequests)
      incident.since.shift();
    const window = summarize(incident.since);
    const target = Math.max(thresholds.recoveryShare, (incident.baseline ?? 0) - thresholds.recoveryMargin);
    if (incident.since.length >= thresholds.recoveryRequests && window.share >= target) {
      track.incident = undefined;
      track.recent = [];
      close(incident);
      return {
        type: "recovered",
        key,
        incident: incident.number,
        window,
        notified: incident.record.notified,
        record: { ...incident.record }
      };
    }
    const share = sample.input > 0 ? sample.read / sample.input : 0;
    if (share >= thresholds.regressionShare)
      return;
    incident.after += 1;
    if (incident.assumed || incident.record.notified)
      return;
    if (incident.after < thresholds.persistRequests)
      return;
    incident.record.notified = true;
    return {
      type: "persistent",
      key,
      incident: incident.number,
      window: summarize(track.recent),
      ...incident.baseline === undefined ? {} : { baseline: incident.baseline },
      record: { ...incident.record }
    };
  }
  function sampleOf(track, tokens, price) {
    const read = tokens.cache.read;
    const write = tokens.cache.write;
    const fresh = tokens.input + write;
    const lost = Math.min(fresh, Math.max(0, (track.prompt ?? 0) - read));
    const sample = { read, write, input: read + fresh, lost };
    if (!price || fresh === 0)
      return sample;
    const paid = (write * price.write + tokens.input * price.input) / fresh;
    return { ...sample, extra: usd(lost, Math.max(0, paid - price.read)) };
  }
  function observe(input) {
    const { tokens } = input;
    const parts = [tokens.input, tokens.cache.read, tokens.cache.write];
    if (!parts.every(valid))
      return skip("invalid");
    const state = sessionOf(input.sessionID);
    if (!see(state, input.stepID))
      return skip("duplicate");
    const prompt = promptTokens(tokens);
    if (prompt === 0)
      return skip("empty");
    const key = contextKey(input.model, input.agent);
    const track = trackOf(state, key);
    if (track.last !== undefined && input.started < track.last)
      return skip("late");
    const reported = tokens.cache.read + tokens.cache.write > 0;
    if (reported && !track.telemetry && track.incident?.assumed) {
      close(track.incident);
      track.incident = undefined;
      track.recent = [];
    }
    if (reported)
      track.telemetry = true;
    track.assumed = !track.telemetry && input.cachePriced;
    const previous = track.prompt;
    track.prompt = prompt;
    const switched = state.current !== key;
    const continuous = !switched && !state.reset && track.last !== undefined && input.started - track.last <= input.ttl;
    state.current = key;
    state.reset = false;
    track.last = input.started;
    if (!continuous) {
      track.recent = [];
      if (track.incident)
        track.incident.since = [];
      return skip("reset");
    }
    if (!track.telemetry && !input.cachePriced)
      return skip("telemetry");
    if (prompt < thresholds.minPrompt)
      return skip("small");
    trace("eligible");
    const sample = sampleOf({ ...track, prompt: previous }, tokens, input.price);
    if (track.incident) {
      track.recent.push(sample);
      if (track.recent.length > thresholds.missRequests)
        track.recent.shift();
      return recover(key, track, sample);
    }
    record(track, sample);
    return detect(key, state, track, input.started);
  }
  function compacted(sessionID) {
    const state = sessions.get(sessionID);
    if (!state)
      return;
    state.reset = true;
    for (const track of state.tracks.values()) {
      track.recent = [];
      track.history = [];
      track.prompt = undefined;
      if (track.incident)
        close(track.incident);
      track.incident = undefined;
    }
  }
  function summary(sessionID) {
    const state = sessions.get(sessionID);
    if (!state)
      return { incidents: 0, open: 0, lost: 0, assumed: 0 };
    return { ...state.totals, ...state.last ? { last: { ...state.last } } : {} };
  }
  function status(sessionID, model, agent) {
    const track = sessions.get(sessionID)?.tracks.get(contextKey(model, agent));
    if (!track || !track.telemetry && !track.assumed)
      return { kind: "unknown" };
    if (track.incident)
      return {
        kind: "low",
        window: track.recent.length < thresholds.missRequests ? track.incident.window : summarize(track.recent),
        ...track.incident.baseline === undefined ? {} : { baseline: track.incident.baseline }
      };
    if (track.recent.length < thresholds.missRequests)
      return { kind: "waiting" };
    return { kind: "ok", window: summarize(track.recent) };
  }
  return {
    observe,
    failed: (sessionID, stepID) => void see(sessionOf(sessionID), stepID),
    compacted,
    status,
    summary
  };
}

// packages/cache-coach/src/duo.ts
var isDuo = (ref) => ref?.providerID === "gitlab" && ref.id.startsWith("duo-chat-");
var DUO_TIER = 272000;
var callsPerCredit = {
  "haiku-5-5": 8,
  "sonnet-5-5": 3.2,
  "sonnet-5": 3.2,
  "sonnet-4-5": 2,
  "sonnet-4-6": 2,
  "opus-5-5": 1.35,
  "opus-5": 1.1,
  "opus-4-6": 1.1,
  "opus-4-7": 1.1,
  "opus-4-8": 1.1,
  "fable-5-2": 0.75,
  "gpt-5-4-mini": 6.7,
  "gpt-6-luna": 8,
  "gpt-6-1-sol": [2.86, 1.54],
  "gpt-6-2-sol": [2.86, 1.54],
  "gpt-6-2-astra": [0.67, 0.38],
  "gemini-4-hydrogen": 3.33,
  "kimi-k3-1-pro": 2.86
};
function rateFor(ref, at) {
  const name = ref.id.slice("duo-chat-".length);
  if (name === "gemini-4-argon" || name === "gemini-4-carbon")
    return at < Date.UTC(2026, 11, 1) ? 2.86 : 1.33;
  return Object.hasOwn(callsPerCredit, name) ? callsPerCredit[name] : undefined;
}
var duoTier = (ref) => isDuo(ref) && Array.isArray(rateFor(ref, Date.now())) ? DUO_TIER : undefined;
function observed(message) {
  return message.type === "assistant" && message.model && isDuo(message.model) && message.time.completed !== undefined && !message.error && message.finish !== "error" ? message.model : undefined;
}
function callsFor(rate, prompt) {
  if (typeof rate === "number")
    return rate;
  if (!prompt)
    return;
  return rate?.[prompt > DUO_TIER ? 1 : 0];
}
function add(usage, model, message) {
  const rate = rateFor(model, message.time.created);
  const prompt = message.tokens && promptTokens(message.tokens);
  const calls = callsFor(rate, prompt);
  usage.calls++;
  usage.credits = calls && usage.credits !== undefined ? usage.credits + 1 / calls : undefined;
}
function duoTurn(messages) {
  const usage = { calls: 0, credits: 0 };
  let lastCall;
  for (let i = messages.length - 1;i >= 0; i--) {
    const message = messages[i];
    if (message.type === "user") {
      if (!usage.calls)
        return;
      const credits = usage.credits === undefined ? undefined : `~${Number(usage.credits.toFixed(2))} cr`;
      return {
        id: message.id,
        lastCall,
        calls: usage.calls,
        credits,
        text: `Duo this turn: ${usage.calls} ${usage.calls === 1 ? "call" : "calls"}${credits ? ` · ${credits}` : ""}`
      };
    }
    const model = observed(message);
    if (model) {
      lastCall ??= message.id;
      add(usage, model, message);
    }
  }
}
function duoUsage(messages) {
  const models = new Map;
  for (const message of messages) {
    const model = observed(message);
    if (!model)
      continue;
    const usage = models.get(model.id) ?? { calls: 0, credits: 0 };
    add(usage, model, message);
    models.set(model.id, usage);
  }
  return Array.from(models, ([id, { calls, credits }]) => `${id}: ${calls} observed ${calls === 1 ? "call" : "calls"}${credits === undefined ? "" : ` · ~${Number(credits.toFixed(2))} GitLab Credits`}`);
}

// packages/cache-coach/src/options.ts
var DEFAULTS = {
  tips: true,
  notices: true,
  health: true,
  compactionModels: [],
  ttl: [],
  contextRatio: 0.8,
  minTokens: 50000,
  minCost: 0.1,
  largeOutput: 20000
};
var isPositive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
var positive = (value, fallback) => isPositive(value) ? value : fallback;
function modelRef(value) {
  if (typeof value !== "string")
    return [];
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1)
    return [];
  return [{ providerID: value.slice(0, slash), id: value.slice(slash + 1) }];
}
var modelRefs = (value) => (Array.isArray(value) ? value : [value]).flatMap((entry) => modelRef(entry));
function ttlRules(value) {
  if (typeof value === "string") {
    const ttl = parseTtl(value);
    return ttl ? [{ pattern: "*", ttl }] : [];
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return [];
  return Object.entries(value).flatMap(([pattern, entry]) => {
    const ttl = parseTtl(entry);
    return pattern && ttl ? [{ pattern, ttl }] : [];
  });
}
var literals = (pattern) => pattern.replaceAll("*", "").length;
var matcher = (pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s");
function ttlForModel(rules, ref) {
  if (!ref)
    return;
  const key = `${ref.providerID}/${ref.id}`;
  const exact = rules.find((rule) => !rule.pattern.includes("*") && rule.pattern === key);
  if (exact)
    return exact.ttl;
  let best;
  for (const rule of rules) {
    if (!rule.pattern.includes("*") || !matcher(rule.pattern).test(key))
      continue;
    if (!best || literals(rule.pattern) > literals(best.pattern))
      best = rule;
  }
  return best?.ttl;
}
function parseOptions(options) {
  const value = options ?? {};
  const ratio = positive(value["contextRatio"], DEFAULTS.contextRatio);
  return {
    tips: value["tips"] !== false,
    notices: value["notices"] !== false,
    health: value["health"] !== false,
    compactionModels: modelRefs(value["compactionModel"]),
    ttl: ttlRules(value["ttl"]),
    contextCeiling: isPositive(value["contextCeiling"]) ? value["contextCeiling"] : undefined,
    contextRatio: ratio <= 1 ? ratio : DEFAULTS.contextRatio,
    minTokens: positive(value["minTokens"], DEFAULTS.minTokens),
    minCost: positive(value["minCost"], DEFAULTS.minCost),
    largeOutput: positive(value["largeOutput"], DEFAULTS.largeOutput)
  };
}

// packages/cache-coach/src/diagnosis.ts
var code = (names) => names.map((name) => `\`${name}\``).join(", ");
function toolsText(diagnosis) {
  const parts = [
    diagnosis.added.length ? `added ${code(diagnosis.added)}` : "",
    diagnosis.removed.length ? `removed ${code(diagnosis.removed)}` : "",
    diagnosis.changed.length ? `changed ${code(diagnosis.changed)}` : ""
  ].filter(Boolean);
  return parts.length ? `The tools changed: ${parts.join("; ")}.` : "The tool order changed.";
}
function systemText(diagnosis) {
  const sources = diagnosis.sources.length ? ` (instructions from ${code(diagnosis.sources)})` : "";
  switch (diagnosis.change) {
    case "added":
      return `A system prompt part was added${sources}.`;
    case "removed":
      return `A system prompt part was removed${sources}.`;
    default:
      return `The system prompt changed${sources}.`;
  }
}
function messageText(diagnosis) {
  if (diagnosis.change === "removed")
    return "Earlier messages were removed from the request.";
  const role = diagnosis.role ? ` (${diagnosis.role})` : "";
  return `An earlier message changed: message ${diagnosis.index + 1} of ${diagnosis.count}${role}.`;
}
function diagnosisText(diagnosis) {
  switch (diagnosis.kind) {
    case "model":
      return `The model changed from ${diagnosis.from} to ${diagnosis.to}.`;
    case "tools":
      return toolsText(diagnosis);
    case "system":
      return systemText(diagnosis);
    case "message":
      return messageText(diagnosis);
    default:
      return "OpenCode sent the same prefix, so the provider dropped the cache, or something changed the request after OpenCode's hooks.";
  }
}
function diagnosisKey(diagnosis) {
  switch (diagnosis.kind) {
    case "model":
      return `model:${diagnosis.to}`;
    case "tools":
      return `tools:+${diagnosis.added.join(",")}-${diagnosis.removed.join(",")}~${diagnosis.changed.join(",")}`;
    case "system":
      return `system:${diagnosis.change}:${diagnosis.sources.join(",") || diagnosis.index}`;
    case "message":
      return `message:${diagnosis.change}`;
    default:
      return "none";
  }
}

// packages/cache-coach/src/tips.ts
function modelSwitchTip(input) {
  const { tokens, from, to } = input;
  if (tokens < input.minTokens)
    return;
  const size = `~${formatTokens(tokens)} tokens`;
  const move = to.price && usd(tokens, to.price.write);
  if (input.warm) {
    const stay = from.price && usd(tokens, from.price.read);
    if (move !== undefined && stay !== undefined && move - stay < input.minCost)
      return;
    const costs = move !== undefined && stay !== undefined ? ` (${aboutUsd(move)}). Staying on ${from.name} reads them from its cache (${aboutUsd(stay)})` : `. Staying on ${from.name} reads them from its cache instead`;
    return {
      key: "model-switch",
      title: "This model switch rewrites the cache",
      variant: "warning",
      message: `Your next message on ${to.name} writes ${size} to a new cache${costs}. To compact, switch back, compact, and then switch.`
    };
  }
  const stay = from.price && usd(tokens, from.price.write);
  if (stay === undefined)
    return;
  const cheaper = input.compaction ?? (move !== undefined && stay - move >= input.minCost ? { name: to.name, cost: move } : undefined);
  if (!cheaper)
    return;
  const costs = `${move === undefined ? "" : `${aboutUsd(move)} on ${to.name}, `}${aboutUsd(stay)} on ${from.name}`;
  return {
    key: "model-switch-cold",
    title: "The cache already expired",
    variant: "info",
    message: `The next message rewrites ${size} on any model: ${costs}. If you plan to compact, compacting on ${cheaper.name} costs less (${aboutUsd(cheaper.cost)}).`
  };
}
function automaticCompactionTip(tokens, threshold, ratio) {
  if (tokens < threshold * ratio)
    return;
  const remaining = threshold - tokens;
  const estimate = remaining > 0 ? `About ${formatTokens(remaining)} tokens remain before automatic compaction.` : "This session has reached the estimated automatic compaction threshold.";
  return {
    key: "automatic-compaction",
    title: "Approaching automatic compaction",
    message: `${estimate} If you need exact details from earlier messages, save them now.`,
    variant: "info"
  };
}
function contextCeilingTip(input) {
  const { tokens, ceiling, price } = input;
  if (ceiling.tokens <= 0 || tokens < ceiling.tokens * input.ratio)
    return;
  const costs = price ? ` reads the context from the cache for ${aboutUsd(usd(tokens, price.read))}. After the cache expires, the same compaction pays ${aboutUsd(usd(tokens, price.write))} to write it again.` : " reads the context from the cache instead of writing it again.";
  const position = ceiling.reason === "price" ? `~${formatTokens(tokens)} tokens, and this model charges a higher price for prompts over ${formatTokens(ceiling.tokens)} tokens` : `~${formatTokens(tokens)} of ${formatTokens(ceiling.tokens)} tokens`;
  return {
    key: "context-limit",
    title: ceiling.reason === "price" ? "Close to a higher price" : "Close to the context limit",
    variant: "info",
    message: `This session's context is at ${position}.${input.duo ? "" : ` Compacting now, while the cache is warm,${costs}`}`
  };
}
function largeOutputTip(input) {
  const { tool, tokens, price } = input;
  if (tokens < input.threshold)
    return;
  const cost = price ? `, adding ${aboutUsd(usd(tokens, price.read))} to each request as cache reads` : "";
  return {
    key: `large-output:${tool}`,
    title: "Large tool output",
    variant: "info",
    message: `${tool} returned ~${formatTokens(tokens)} tokens. They stay in every later request in this session${cost}. Next time, ask for a narrower result, for example with grep, head, or a line range.`
  };
}
function warmingTip(input) {
  const { gap, written, price } = input;
  if (gap <= input.ttl || gap >= input.warming.duration)
    return;
  if (input.prompt < input.minTokens || written < input.prompt / 2)
    return;
  const rewrite = price && usd(written, price.write);
  if (rewrite !== undefined && rewrite < input.minCost)
    return;
  const minutes = Math.round(gap / 60000);
  const away = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const cost = rewrite === undefined ? "" : ` (${aboutUsd(rewrite)})`;
  return {
    key: "warming",
    title: "Warming didn't keep the cache",
    variant: "warning",
    message: `Warming didn't keep the cache this time: this request wrote ~${formatTokens(written)} tokens again${cost} after ${away} away. Warming requests also cost money, so consider turning warming off for ${input.model}.`
  };
}
function unexpectedMiss(input) {
  const { tokens, previous, price } = input;
  const cached = previous.tokens.cache.read + previous.tokens.cache.write;
  const lost = Math.max(0, cached - tokens.cache.read);
  const written = Math.min(tokens.cache.write, lost);
  if (input.started >= previous.started + input.ttl)
    return;
  if (tokens.cache.write === 0 || tokens.cache.write < promptTokens(tokens) / 2)
    return;
  if (written === 0 || tokens.cache.read >= cached / 2)
    return;
  if (contextTokens(tokens) < input.minTokens)
    return;
  const cost = price && usd(written, price.write);
  if (cost !== undefined && cost < input.minCost)
    return;
  return {
    stepID: input.stepID,
    started: input.observed,
    gap: Math.max(0, input.started - (previous.ended ?? previous.started)),
    written,
    ...cost === undefined ? {} : { cost }
  };
}
function formatGap(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60)
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}
var rewritten = (miss) => `~${formatTokens(miss.written)} tokens${miss.cost === undefined ? "" : ` (${aboutUsd(miss.cost)})`}`;
function missTip(miss, diagnosis) {
  return {
    key: `unexpected-miss:${diagnosisKey(diagnosis)}`,
    title: "Cache miss",
    variant: "warning",
    message: `This request wrote ${rewritten(miss)} to the cache again ${formatGap(miss.gap)} after the last one. ${diagnosisText(diagnosis)}`
  };
}
function missLine(miss, diagnosis) {
  return `Last unexpected miss: at ${formatClock(miss.started)}, a request wrote ${rewritten(miss)} to the cache again ${formatGap(miss.gap)} after the previous one. ${diagnosisText(diagnosis)}`;
}
var formatShare = (share) => share > 0 && share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`;
var across = (window) => `${formatShare(window.share)} of ${formatTokens(window.input)} input tokens came from the cache across the last ${window.requests} requests`;
var missed = (lost, extra) => `an estimated ~${formatTokens(lost)} tokens from earlier prompts weren't read from the cache${extra === undefined ? "" : ` (${aboutUsd(extra)} extra)`}`;
var patternOf = (record) => record.pattern === "partial" ? `only about ${formatShare(record.partialShare ?? 0)} of each prompt was read from the cache` : "little or nothing was read from the cache";
function healthTip(finding, model) {
  if (finding.type === "low")
    return;
  const { record } = finding;
  if (finding.type === "recovered") {
    if (!finding.notified)
      return;
    return {
      key: `cache-health-recovered:${finding.key}:${record.opened}`,
      title: "Cache reuse recovered",
      variant: "info",
      message: `Cache reuse recovered for ${model}: ${across(finding.window)}. Over ${record.requests} requests, ${missed(record.lost, record.extra)}.`,
      attention: true
    };
  }
  const earlier = finding.baseline === undefined ? "" : `, down from ${formatShare(finding.baseline)} earlier in this session`;
  return {
    key: `cache-health:${finding.key}:${record.opened}`,
    title: "Cache reuse still low",
    variant: "warning",
    message: `Cache reuse is still low for ${model}: ${across(finding.window)}${earlier}. In most of the missed requests, ${patternOf(record)}. Over ${record.requests} requests, ${missed(record.lost, record.extra)}.${record.extra ? " Each missed request processes the context again, so compacting makes misses cheaper." : ""} Possible causes include prompt-prefix changes, cache configuration, or provider-side misses. Run /cache for details to include in a report.`,
    attention: true
  };
}
function healthLines(status, summary) {
  const lines = [];
  switch (status.kind) {
    case "waiting":
      lines.push("Cache health: waiting for more requests on this model");
      break;
    case "ok":
      lines.push(`Cache health: ${formatShare(status.window.share)} of ${formatTokens(status.window.input)} input tokens read from the cache across the last ${status.window.requests} requests`);
      break;
    case "low": {
      const earlier = status.baseline === undefined ? "" : `, down from ${formatShare(status.baseline)}`;
      lines.push(`Cache health: reuse unexpectedly low, ${formatShare(status.window.share)} of ${formatTokens(status.window.input)} input tokens read from the cache across the last ${status.window.requests} requests${earlier}`);
      break;
    }
  }
  const { last } = summary;
  if (!last)
    return lines;
  const count = (value) => `${value} ${value === 1 ? "incident" : "incidents"}`;
  if (summary.incidents) {
    const ongoing = summary.open ? `, ${summary.open} ongoing` : "";
    lines.push(`Cache misses this session: ${count(summary.incidents)}${ongoing}. In total, ${missed(summary.lost, summary.extra)}.`);
  }
  const assumed = last.assumed ? ", assumed" : "";
  lines.push(`Last incident on ${last.key}: ${last.requests} requests, ${last.open ? "ongoing" : "ended"}${assumed}. In most of the missed requests, ${patternOf(last)}.`);
  if (summary.assumed)
    lines.push(`${count(summary.assumed)} assumed caching from the model's cache prices, because the provider hasn't reported cache use for that model in this session. They may not be real misses, so they aren't in the totals and don't show a warning.`);
  return lines;
}
var estimateTokens = (text) => Math.ceil(text.length / 4);

// packages/cache-coach/src/warming.ts
var DEFAULT_WARMING = { interval: 4 * 60000, duration: 30 * 60000 };
var UNITS2 = {
  ms: 1,
  millisecond: 1,
  s: 1000,
  sec: 1000,
  second: 1000,
  m: 60000,
  min: 60000,
  minute: 60000,
  h: 3600000,
  hr: 3600000,
  hour: 3600000,
  d: 86400000,
  day: 86400000
};
function parseDuration(value) {
  if (typeof value !== "string")
    return;
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(value.trim());
  if (!match)
    return;
  const name = match[2].toLowerCase();
  const unit = UNITS2[name] ?? UNITS2[name.replace(/s$/, "")];
  const duration = unit === undefined ? undefined : Number(match[1]) * unit;
  return duration && duration > 0 ? duration : undefined;
}
var fieldsOf = (value) => {
  if (value === true)
    return {};
  return value && typeof value === "object" ? value : undefined;
};
function resolveInterval(rawInterval, ttl) {
  if (rawInterval === "auto")
    return ttl && ttl * 0.9;
  if (rawInterval === undefined)
    return DEFAULT_WARMING.interval;
  return parseDuration(rawInterval);
}
function schedule(fields, top, ttl) {
  const rawInterval = fields.interval ?? top.interval;
  const interval = resolveInterval(rawInterval, ttl);
  const rawDuration = fields.duration ?? top.duration;
  const duration = rawDuration === undefined ? DEFAULT_WARMING.duration : parseDuration(rawDuration);
  if (!interval || !duration || interval >= duration)
    return;
  return { interval, duration };
}
function resolveWarming(input) {
  const top = fieldsOf(input.top);
  const chosen = [input.model, input.provider, input.top].find((value) => value !== undefined);
  if (chosen === undefined || chosen === false)
    return;
  const fields = fieldsOf(chosen);
  if (fields) {
    const resolved = schedule(fields, top ?? {}, input.ttl);
    if (resolved || chosen === input.top)
      return resolved;
  }
  return top ? schedule(top, {}, input.ttl) : undefined;
}

// packages/cache-coach/src/coach.ts
function createCoach(options) {
  const { data, settings } = options;
  const session = (sessionID) => data.session.get(sessionID);
  const locationOf = (sessionID) => {
    const directory = session(sessionID)?.location.directory;
    return directory ? { directory } : undefined;
  };
  const synced = new Set;
  function catalog(sessionID) {
    const location = locationOf(sessionID);
    const models = data.location.model.list(location);
    const providers = data.location.provider.list(location);
    const key = location?.directory ?? "";
    if ((!models || !providers) && !synced.has(key)) {
      synced.add(key);
      data.location.model.sync(location).catch(() => {});
      data.location.provider.sync(location).catch(() => {});
    }
    return { models: models ?? [], providers: providers ?? [] };
  }
  const findModel = (models, ref) => ref ? models.find((model) => model.providerID === ref.providerID && (model.id === ref.id || model.modelID === ref.id)) : undefined;
  const ttlFor = (ref, model, provider) => ttlForModel(settings.ttl, ref) ?? parseTtl(model?.settings?.cache?.ttl) ?? parseTtl(provider?.settings?.cache?.ttl) ?? DEFAULT_TTL;
  const nameOf = (model, ref) => model?.name ?? ref.id;
  const tokenCosts = (model) => isDuo(model) ? undefined : model?.cost;
  function compactionFor(models, current, tokens, price) {
    const candidates = settings.compactionModels.flatMap((ref) => {
      const model = findModel(models, ref);
      if (!model)
        return [];
      const limit = model.limit.input ?? model.limit.context;
      return [{ ref, name: nameOf(model, ref), costs: tokenCosts(model), limit }];
    });
    return compactionChoice({ candidates, current, tokens, price, minCost: settings.minCost });
  }
  let configured = new Map;
  function locationConfig(directory) {
    const key = directory ?? "";
    const cache = configured;
    if (!cache.has(key)) {
      cache.set(key, undefined);
      options.client().config.get(directory ? { location: { directory } } : undefined).then((entries) => {
        const config = {};
        for (const entry of entries) {
          if (entry.type !== "document")
            continue;
          const { warming, compaction } = entry.info;
          if (warming !== undefined)
            config.warming = warming;
          if (compaction?.auto !== undefined)
            config.auto = compaction.auto;
          if (compaction?.buffer !== undefined)
            config.buffer = compaction.buffer;
        }
        cache.set(key, config);
      }).catch(() => cache.delete(key));
    }
    return cache.get(key);
  }
  const cacheSettings = (settings) => settings?.cache;
  function warmingFor(sessionID, model, provider) {
    if (session(sessionID)?.parentID)
      return;
    const fromModel = cacheSettings(model?.settings);
    const fromProvider = cacheSettings(provider?.settings);
    return resolveWarming({
      top: locationConfig(locationOf(sessionID)?.directory)?.warming,
      provider: fromProvider?.warming,
      model: fromModel?.warming,
      ttl: parseTtl(fromModel?.ttl) ?? parseTtl(fromProvider?.ttl)
    });
  }
  const startedAt = (sessionID) => (id) => options.startedAt(sessionID, id);
  const stepOf = (sessionID) => lastStep(data.session.message.list(sessionID), startedAt(sessionID));
  function view(sessionID, time) {
    const step = stepOf(sessionID);
    const { models, providers } = catalog(sessionID);
    const selected = options.selectedModel(sessionID);
    const stepModel = step && findModel(models, step.model);
    const target = selected ? findModel(models, selected) : stepModel;
    const provider = step && providers.find((entry) => entry.id === step.model.providerID);
    const ttl = ttlFor(step?.model, stepModel, provider);
    const warming = warmingFor(sessionID, stepModel, provider);
    const free = isFree(tokenCosts(stepModel)) || (selected ? isFree(tokenCosts(target)) : false);
    const state = cacheState({
      step,
      now: time,
      ttl,
      running: data.session.status(sessionID) === "running",
      selected,
      warming,
      free
    });
    const tokens = step ? contextTokens(step.tokens) : 0;
    const price = priceFor(tokenCosts(target), tokens);
    const next = nextCost(state, tokens, price);
    const alternative = state.kind === "cold" && step ? compactionFor(models, selected ?? step.model, tokens, price) : undefined;
    const cache = indicator(state, next, alternative);
    const turn = duoTurn(data.session.message.list(sessionID));
    const credits = turn?.credits;
    return {
      indicator: credits ? {
        text: cache ? `${cache.text} · ${credits}` : credits,
        tone: cache?.tone ?? "muted"
      } : cache,
      turn,
      state,
      free,
      ttl,
      warming,
      next,
      alternative,
      stepModel: step && nameOf(stepModel, step.model),
      selectedModel: selected && nameOf(target, selected)
    };
  }
  const health = createHealth(options.thresholds);
  const unseen = new Map;
  const cachePriced = (model) => (model?.cost ?? []).some((cost) => cost.cache.read > 0 || cost.cache.write > 0);
  function healthTips(sessionID, finding, name, visible) {
    if (finding && healthTip(finding, name)) {
      const pending = unseen.get(sessionID)?.finding;
      unseen.delete(sessionID);
      const dropped = finding.type === "recovered" && pending?.type === "persistent" && pending.key === finding.key && pending.incident === finding.incident;
      if (dropped)
        return [];
      unseen.set(sessionID, { finding, name });
      while (unseen.size > 50) {
        const oldest = unseen.keys().next().value;
        if (oldest === undefined)
          break;
        unseen.delete(oldest);
      }
    }
    if (!visible)
      return [];
    const pending = unseen.get(sessionID);
    unseen.delete(sessionID);
    const tip = pending && healthTip(pending.finding, pending.name);
    return tip ? [tip] : [];
  }
  function describe(sessionID, time) {
    const usage = duoUsage(data.session.message.list(sessionID));
    const current = view(sessionID, time);
    const lines = details({
      ...current,
      sessionCost: usage.length ? undefined : data.session.cost(sessionID)
    });
    if (current.turn)
      lines.push("", current.turn.text);
    if (usage.length)
      lines.push("", "GitLab Duo usage (GitLab-managed rates):", ...usage);
    const last = diagnoses.get(sessionID);
    if (last)
      lines.push("", missLine(last.miss, last.diagnosis));
    if (!settings.health)
      return lines;
    const step = stepOf(sessionID);
    const message = step && data.session.message.get(sessionID, step.id);
    const agent = message?.type === "assistant" ? message.agent : undefined;
    const status = step ? health.status(sessionID, step.model, agent) : { kind: "unknown" };
    const extra = healthLines(status, health.summary(sessionID));
    return extra.length ? [...lines, "", ...extra] : lines;
  }
  function notice(input) {
    const { ref, model, tokens } = input;
    if (!settings.notices || !ref || isDuo(ref) || isFree(model?.cost))
      return;
    const price = model && priceFor(model.cost, tokens);
    const choice = compactionFor(input.models, ref, tokens, price);
    const description = expiryNotice({
      time: formatClock(input.expires),
      tokens,
      from: { name: shortName(nameOf(model, ref)), price },
      choice: choice && { ...choice, name: shortName(choice.name) },
      minTokens: settings.minTokens,
      minCost: settings.minCost
    });
    if (!description)
      return;
    return {
      sessionID: input.sessionID,
      stepID: input.stepID,
      at: input.expires - EXPIRING,
      expires: input.expires,
      description
    };
  }
  function switchTip(sessionID, selected, now = Date.now()) {
    if (!settings.tips)
      return;
    const step = stepOf(sessionID);
    if (!step || !reportsCache(step.tokens) || sameModel(step.model, selected))
      return;
    if (isDuo(step.model) || isDuo(selected))
      return;
    const { models, providers } = catalog(sessionID);
    const from = findModel(models, step.model);
    const to = findModel(models, selected);
    if (isFree(to?.cost))
      return;
    const provider = providers.find((entry) => entry.id === step.model.providerID);
    const tokens = contextTokens(step.tokens);
    const price = from && priceFor(from.cost, tokens);
    const tip = modelSwitchTip({
      tokens,
      warm: step.started + ttlFor(step.model, from, provider) > now,
      from: { name: nameOf(from, step.model), price },
      to: { name: nameOf(to, selected), price: to && priceFor(to.cost, tokens) },
      compaction: compactionFor(models, step.model, tokens, price),
      minTokens: settings.minTokens,
      minCost: settings.minCost
    });
    return tip && { ...tip, key: `${tip.key}:${step.id}` };
  }
  const coached = (sessionID) => !session(sessionID)?.parentID;
  function stepEnded(event, visible, now = Date.now()) {
    const { sessionID, assistantMessageID, tokens } = event;
    if (!coached(sessionID))
      return;
    const message = data.session.message.get(sessionID, assistantMessageID);
    const ref = (message?.type === "assistant" ? message.model : undefined) ?? options.startedModel?.(sessionID, assistantMessageID) ?? session(sessionID)?.model ?? undefined;
    const { models, providers } = catalog(sessionID);
    const model = findModel(models, ref);
    const total = contextTokens(tokens);
    const provider = ref && providers.find((entry) => entry.id === ref.providerID);
    const started = options.startedAt(sessionID, assistantMessageID) ?? message?.time.created ?? now;
    const costs = tokenCosts(model);
    const price = priceFor(costs, promptTokens(tokens));
    const checked = settings.health && ref ? healthTips(sessionID, health.observe({
      sessionID,
      stepID: assistantMessageID,
      model: ref,
      ...message?.type === "assistant" ? { agent: message.agent } : {},
      started,
      tokens,
      ttl: ttlFor(ref, model, provider),
      cachePriced: cachePriced(model),
      ...price ? { price } : {}
    }), shortName(nameOf(model, ref)), visible) : [];
    const config = locationConfig(locationOf(sessionID)?.directory);
    const threshold = config && config.auto !== false && model ? compactionThreshold(model.limit, config.buffer) : undefined;
    const automatic = visible && settings.tips && threshold ? automaticCompactionTip(total, threshold, settings.contextRatio) : undefined;
    const duo = isDuo(ref);
    if (!reportsCache(tokens) && !duo) {
      if (automatic)
        checked.push(automatic);
      return checked.length ? { tips: checked } : undefined;
    }
    const scheduled = notice({
      sessionID,
      stepID: assistantMessageID,
      expires: started + ttlFor(ref, model, provider),
      tokens: total,
      ref,
      model,
      models
    });
    const previous = lastStep(data.session.message.list(sessionID), startedAt(sessionID), assistantMessageID);
    const ttl = ttlFor(ref, model, provider);
    const serverStarted = message?.time.created;
    const serverPrevious = lastStep(data.session.message.list(sessionID), undefined, assistantMessageID);
    const miss = serverPrevious && serverStarted !== undefined && ref && sameModel(serverPrevious.model, ref) ? unexpectedMiss({
      stepID: assistantMessageID,
      started: serverStarted,
      observed: started,
      previous: serverPrevious,
      ttl,
      tokens,
      ...price ? { price } : {},
      minTokens: settings.minTokens,
      minCost: settings.minCost
    }) : undefined;
    const missing = miss ? { miss } : {};
    if (!visible || !settings.tips)
      return { notice: scheduled, tips: checked, ...missing };
    const tips = [];
    if (duo && event.finish === "tool-calls") {
      const turn = duoTurn(data.session.message.list(sessionID));
      if (turn && turn.calls >= 8 && turn.lastCall === assistantMessageID)
        tips.push({
          key: `duo-loop:${turn.id}`,
          title: turn.text,
          variant: "info",
          message: "Many sequential tool calls in one turn add up. Narrow the scope or ask the agent to batch independent checks."
        });
    }
    const warming = warmingFor(sessionID, model, provider);
    if (!duo && previous && ref && warming && !isFree(model?.cost) && sameModel(previous.model, ref)) {
      tips.push(warmingTip({
        gap: started - (previous.ended ?? previous.started),
        ttl,
        warming,
        model: shortName(nameOf(model, ref)),
        written: tokens.cache.write,
        prompt: promptTokens(tokens),
        minTokens: settings.minTokens,
        minCost: settings.minCost,
        price: model && priceFor(model.cost, total)
      }));
    }
    const ceiling = contextCeiling({
      configured: settings.contextCeiling,
      costs,
      tier: ref && duoTier(ref),
      modelLimit: model ? model.limit.input ?? model.limit.context : undefined
    });
    if (automatic)
      tips.push(automatic);
    else if (ceiling)
      tips.push(contextCeilingTip({
        tokens: total,
        ceiling,
        ratio: settings.contextRatio,
        price: priceFor(costs, total),
        duo
      }));
    return {
      notice: scheduled,
      tips: [...checked, ...tips.filter((tip) => !!tip)],
      ...missing
    };
  }
  const diagnoses = new Map;
  function diagnosed(sessionID, miss, diagnosis) {
    diagnoses.delete(sessionID);
    diagnoses.set(sessionID, { miss, diagnosis });
    while (diagnoses.size > 50) {
      const oldest = diagnoses.keys().next().value;
      if (oldest === undefined)
        break;
      diagnoses.delete(oldest);
    }
    return settings.tips ? missTip(miss, diagnosis) : undefined;
  }
  function toolOutput(event) {
    const { sessionID, assistantMessageID, id, content } = event;
    if (!settings.tips || !coached(sessionID))
      return;
    const text = content.reduce((sum, part) => sum + (part.type === "text" ? part.text ?? "" : ""), "");
    const tokens = estimateTokens(text);
    if (tokens < settings.largeOutput)
      return;
    const message = data.session.message.get(sessionID, assistantMessageID);
    const assistant = message?.type === "assistant" ? message : undefined;
    const tool = assistant?.content.find((part) => part.type === "tool" && part.id === id);
    const model = findModel(catalog(sessionID).models, assistant?.model);
    return largeOutputTip({
      tool: tool?.type === "tool" ? tool.name : "A tool",
      tokens,
      threshold: settings.largeOutput,
      price: priceFor(tokenCosts(model), tokens)
    });
  }
  function stepFailed(event) {
    health.failed(event.sessionID, event.assistantMessageID);
  }
  function compacted(sessionID) {
    health.compacted(sessionID);
    unseen.delete(sessionID);
  }
  const prepare = (sessionID) => {
    if (settings.tips && coached(sessionID))
      locationConfig(locationOf(sessionID)?.directory);
  };
  const configUpdated = () => {
    configured = new Map;
  };
  return {
    view,
    describe,
    switchTip,
    stepEnded,
    diagnosed,
    stepFailed,
    compacted,
    toolOutput,
    coached,
    prepare,
    configUpdated
  };
}
function createNotices(input) {
  const pending = new Map;
  return {
    set(sessionID, notice) {
      if (notice)
        pending.set(sessionID, notice);
      else
        pending.delete(sessionID);
    },
    get: (sessionID) => pending.get(sessionID),
    check(time) {
      for (const [sessionID, notice] of pending) {
        if (time < notice.at)
          continue;
        pending.delete(sessionID);
        if (time >= notice.expires || input.running(sessionID))
          continue;
        input.deliver(notice);
      }
    }
  };
}
function createTipGate(store) {
  return {
    take(sessionID, tip) {
      if (!tip)
        return;
      const key = `${sessionID}:${tip.key}`;
      if (store.has(key))
        return;
      store.add(key);
      return tip;
    },
    compacted: (sessionID) => {
      store.remove(`${sessionID}:context-limit`);
      store.remove(`${sessionID}:automatic-compaction`);
    }
  };
}

// packages/cache-coach/src/gui-views.ts
function mapSession(session) {
  if (!session)
    return;
  const { providerId, modelId } = session;
  return {
    id: session.id,
    ...session.parentId ? { parentID: session.parentId } : {},
    projectID: session.projectId ?? "",
    cost: session.cost ?? 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
    location: { directory: session.directory },
    ...providerId && modelId ? { model: { providerID: providerId, id: modelId } } : {}
  };
}
function mapModels(body) {
  const data = body?.data;
  return Array.isArray(data) ? data : undefined;
}
function mapProviders(body) {
  const data = body?.data;
  return Array.isArray(data) ? data : undefined;
}
function mapMessages(body) {
  const data = body?.data;
  if (!Array.isArray(data))
    return [];
  return data.slice().reverse();
}
function createCoachData(input) {
  return {
    data: {
      session: {
        get: input.session,
        status: input.status,
        cost: input.cost,
        message: {
          list: input.messages,
          get: (sessionID, messageID) => input.messages(sessionID).find((message) => message.id === messageID)
        }
      },
      location: {
        model: { list: input.models, sync: input.sync },
        provider: { list: input.providers, sync: input.sync }
      }
    },
    client: () => ({
      config: {
        get: (request) => input.config(request?.location),
        shells: async () => [],
        update: async () => {}
      }
    })
  };
}
function createDesktopCoach(input) {
  const adapter = createCoachData(input);
  return createCoach({
    ...adapter,
    settings: input.settings,
    selectedModel: input.selectedModel,
    startedAt: input.startedAt
  });
}
var pillLabel = (text) => text.replace(/^[●◐○]\s*/, "");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = { aboutUsd: null, createCoachData: null, createDesktopCoach: null, createNotices: null, createTipGate: null, mapMessages: null, mapModels: null, mapProviders: null, mapSession: null, parseOptions: null, pillLabel: null, shortName: null });
