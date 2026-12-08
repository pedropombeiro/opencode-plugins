import type { Plugin } from '@opencode/plugin/tui';
import {
  cacheState,
  contextCeiling,
  contextTokens,
  DEFAULT_TTL,
  details,
  EXPIRING,
  indicator,
  lastStep,
  nextCost,
  parseTtl,
  priceFor,
  promptTokens,
  reportsCache,
  sameModel,
  shortName,
  type ModelRef,
  type Tokens,
} from './cache';
import {
  compactionChoice,
  compactionThreshold,
  expiryNotice,
  formatClock,
  type Candidate,
  type Choice,
} from './compaction';
import { createHealth, type Finding, type Thresholds } from './health';
import { duoBandCredits, duoTier, duoTurn, duoUsage, isDuo } from './duo';
import { ttlForModel, type Settings } from './options';
import {
  automaticCompactionTip,
  contextCeilingTip,
  estimateTokens,
  healthLines,
  healthTip,
  largeOutputTip,
  missLine,
  missTip,
  modelSwitchTip,
  unexpectedMiss,
  warmingTip,
  type Miss,
  type PricedModel,
  type Tip,
} from './tips';
import type { Diagnosis } from './diagnosis';
import { resolveWarming } from './warming';

type Data = Plugin.Context['data'];
type SessionData = Data['session'];
type LocationData = Data['location'];
export type ModelInfo = NonNullable<ReturnType<LocationData['model']['list']>>[number];
export type ProviderInfo = NonNullable<ReturnType<LocationData['provider']['list']>>[number];

export interface CoachData {
  session: Pick<SessionData, 'get' | 'status' | 'cost'> & {
    message: Pick<SessionData['message'], 'list' | 'get'>;
  };
  location: {
    model: Pick<LocationData['model'], 'list' | 'sync'>;
    provider: Pick<LocationData['provider'], 'list' | 'sync'>;
  };
}

export type ConfigClient = Pick<Plugin.Context['client'], 'config'>;

export interface CoachOptions {
  data: CoachData;
  client: () => ConfigClient;
  settings: Settings;
  selectedModel: (sessionID: string) => ModelRef | undefined;
  startedAt: (sessionID: string, id: string) => number | undefined;
  startedModel?: (sessionID: string, id: string) => ModelRef | undefined;
  thresholds?: Thresholds;
}

export interface Notice {
  sessionID: string;
  stepID: string;
  at: number;
  expires: number;
  description: string;
}

export type { Miss };

export interface StepEnded {
  finish?: string;
  sessionID: string;
  assistantMessageID: string;
  tokens: Tokens;
}

export interface ToolOutput {
  sessionID: string;
  assistantMessageID: string;
  id: string;
  content: readonly { type: string; text?: string }[];
}

export type View = ReturnType<Coach['view']>;
export type Coach = ReturnType<typeof createCoach>;

export function createCoach(options: CoachOptions) {
  const { data, settings } = options;
  const session = (sessionID: string) => data.session.get(sessionID);
  const locationOf = (sessionID: string) => {
    const directory = session(sessionID)?.location.directory;

    return directory ? { directory } : undefined;
  };

  const synced = new Set<string>();

  function catalog(sessionID: string) {
    const location = locationOf(sessionID);
    const models = data.location.model.list(location);
    const providers = data.location.provider.list(location);
    const key = location?.directory ?? '';

    if ((!models || !providers) && !synced.has(key)) {
      synced.add(key);
      void data.location.model.sync(location).catch(() => {});
      void data.location.provider.sync(location).catch(() => {});
    }

    return { models: models ?? [], providers: providers ?? [] };
  }

  const findModel = (models: readonly ModelInfo[], ref?: ModelRef) =>
    ref
      ? models.find(
          (model) =>
            model.providerID === ref.providerID &&
            (model.id === ref.id || model.modelID === ref.id),
        )
      : undefined;

  const ttlFor = (ref: ModelRef | undefined, model?: ModelInfo, provider?: ProviderInfo) =>
    ttlForModel(settings.ttl, ref) ??
    parseTtl(model?.settings?.cache?.ttl) ??
    parseTtl(provider?.settings?.cache?.ttl) ??
    DEFAULT_TTL;

  const nameOf = (model: ModelInfo | undefined, ref: ModelRef) => model?.name ?? ref.id;

  const tokenCosts = (model?: ModelInfo) => (isDuo(model) ? undefined : model?.cost);

  const bandedDuo = (ref?: ModelRef) => settings.duoPricing === 'banded' && isDuo(ref);

  const flatDuo = (ref?: ModelRef) => settings.duoPricing === 'flat' && isDuo(ref);

  function pricedModel(
    ref: ModelRef,
    model: ModelInfo | undefined,
    tokens: number,
    at: number,
  ): PricedModel {
    const name = nameOf(model, ref);

    if (bandedDuo(ref)) {
      const readCost = duoBandCredits(ref, 0, at);
      const writeCost = duoBandCredits(ref, tokens, at);

      return readCost === undefined || writeCost === undefined
        ? { name }
        : { name, readCost, writeCost, unit: 'cr' };
    }

    return { name, price: priceFor(tokenCosts(model), tokens) };
  }

  function compactionFor(
    models: readonly ModelInfo[],
    current: ModelRef,
    tokens: number,
    price: ReturnType<typeof priceFor>,
    at: number,
  ): Choice | undefined {
    const duo = bandedDuo(current);
    const currentCost = duo ? duoBandCredits(current, tokens, at) : undefined;
    const candidates = settings.compactionModels.flatMap<Candidate>((ref) => {
      const model = findModel(models, ref);

      if (!model) return [];

      const limit = model.limit.input ?? model.limit.context;

      if (duo) {
        if (!isDuo(ref)) return [];

        const cost = duoBandCredits(ref, tokens, at);

        return cost === undefined
          ? []
          : [{ ref, name: nameOf(model, ref), cost, unit: 'cr' as const, limit }];
      }

      return [{ ref, name: nameOf(model, ref), costs: tokenCosts(model), limit }];
    });

    return compactionChoice({
      candidates,
      current,
      tokens,
      ...(duo ? { cost: currentCost, unit: 'cr' as const } : { price }),
      minCost: settings.minCost,
    });
  }

  type LocationConfig = { warming?: unknown; auto?: boolean; buffer?: number | string };
  let configured = new Map<string, LocationConfig | undefined>();

  function locationConfig(directory: string | undefined) {
    const key = directory ?? '';
    const cache = configured;

    if (!cache.has(key)) {
      cache.set(key, undefined);
      void options
        .client()
        .config.get(directory ? { location: { directory } } : undefined)
        .then((entries) => {
          const config: LocationConfig = {};

          for (const entry of entries) {
            if (entry.type !== 'document') continue;
            const { warming, compaction } = entry.info;

            if (warming !== undefined) config.warming = warming;
            if (compaction?.auto !== undefined) config.auto = compaction.auto;
            if (compaction?.buffer !== undefined) config.buffer = compaction.buffer;
          }

          cache.set(key, config);
        })
        .catch(() => cache.delete(key));
    }

    return cache.get(key);
  }

  const cacheSettings = (settings: unknown) =>
    (settings as { cache?: { ttl?: unknown; warming?: unknown } } | undefined)?.cache;

  function warmingFor(sessionID: string, model?: ModelInfo, provider?: ProviderInfo) {
    if (session(sessionID)?.parentID) return undefined;

    const fromModel = cacheSettings(model?.settings);
    const fromProvider = cacheSettings(provider?.settings);

    return resolveWarming({
      top: locationConfig(locationOf(sessionID)?.directory)?.warming,
      provider: fromProvider?.warming,
      model: fromModel?.warming,
      ttl: parseTtl(fromModel?.ttl) ?? parseTtl(fromProvider?.ttl),
    });
  }

  const startedAt = (sessionID: string) => (id: string) => options.startedAt(sessionID, id);

  const stepOf = (sessionID: string) =>
    lastStep(data.session.message.list(sessionID), startedAt(sessionID));

  function view(sessionID: string, time: number) {
    const step = stepOf(sessionID);
    const { models, providers } = catalog(sessionID);
    const selected = options.selectedModel(sessionID);
    const stepModel = step && findModel(models, step.model);
    const target = selected ? findModel(models, selected) : stepModel;
    const provider = step && providers.find((entry) => entry.id === step.model.providerID);
    const ttl = ttlFor(step?.model, stepModel, provider);
    const warming = warmingFor(sessionID, stepModel, provider);
    const state = cacheState({
      step,
      now: time,
      ttl,
      running: data.session.status(sessionID) === 'running',
      selected,
      warming,
    });
    const tokens = step ? contextTokens(step.tokens) : 0;
    const targetRef = selected ?? step?.model;
    const price = priceFor(tokenCosts(target), tokens);
    let next = nextCost(state, tokens, price);

    if (targetRef && bandedDuo(targetRef)) {
      const warm = state.kind === 'warm' || state.kind === 'running';
      const cost = duoBandCredits(targetRef, warm ? 0 : tokens, time);

      next = cost === undefined ? { tokens } : { tokens, cost, unit: 'cr' };
    }

    const alternative =
      state.kind === 'cold' && step
        ? compactionFor(models, selected ?? step.model, tokens, price, time)
        : undefined;
    const cache = indicator(state, next, alternative);
    const turn = duoTurn(data.session.message.list(sessionID), settings.duoPricing);
    const credits = turn?.credits;

    return {
      indicator: credits
        ? {
            text: cache ? `${cache.text} · ${credits}` : credits,
            tone: cache?.tone ?? ('muted' as const),
          }
        : cache,
      turn,
      state,
      ttl,
      warming,
      next,
      alternative,
      stepModel: step && nameOf(stepModel, step.model),
      selectedModel: selected && nameOf(target, selected),
    };
  }

  const health = createHealth(options.thresholds);
  const unseen = new Map<string, { finding: Finding; name: string }>();

  const cachePriced = (model?: ModelInfo) =>
    (model?.cost ?? []).some((cost) => cost.cache.read > 0 || cost.cache.write > 0);

  function healthTips(
    sessionID: string,
    finding: Finding | undefined,
    name: string,
    visible: boolean,
  ): Tip[] {
    if (finding && healthTip(finding, name)) {
      const pending = unseen.get(sessionID)?.finding;

      unseen.delete(sessionID);
      const dropped =
        finding.type === 'recovered' &&
        pending?.type === 'persistent' &&
        pending.key === finding.key &&
        pending.incident === finding.incident;

      if (dropped) return [];

      unseen.set(sessionID, { finding, name });
      while (unseen.size > 50) {
        const oldest = unseen.keys().next().value;

        if (oldest === undefined) break;
        unseen.delete(oldest);
      }
    }

    if (!visible) return [];

    const pending = unseen.get(sessionID);

    unseen.delete(sessionID);
    const tip = pending && healthTip(pending.finding, pending.name);

    return tip ? [tip] : [];
  }

  function describe(sessionID: string, time: number) {
    const usage = duoUsage(data.session.message.list(sessionID), settings.duoPricing);
    const current = view(sessionID, time);
    const lines = details({
      ...current,
      sessionCost: usage.length ? undefined : data.session.cost(sessionID),
    });

    if (current.turn) lines.push('', current.turn.text);
    if (usage.length) lines.push('', 'GitLab Duo usage (GitLab-managed rates):', ...usage);

    const last = diagnoses.get(sessionID);

    if (last) lines.push('', missLine(last.miss, last.diagnosis));
    if (!settings.health) return lines;

    const step = stepOf(sessionID);
    const message = step && data.session.message.get(sessionID, step.id);
    const agent = message?.type === 'assistant' ? message.agent : undefined;
    const status = step
      ? health.status(sessionID, step.model, agent)
      : ({ kind: 'unknown' } as const);
    const extra = healthLines(status, health.summary(sessionID));

    return extra.length ? [...lines, '', ...extra] : lines;
  }

  function notice(input: {
    sessionID: string;
    stepID: string;
    at: number;
    expires: number;
    tokens: number;
    ref?: ModelRef;
    model?: ModelInfo;
    models: readonly ModelInfo[];
  }): Notice | undefined {
    const { ref, model, tokens } = input;

    if (!settings.notices || !ref || flatDuo(ref)) return undefined;

    const duo = bandedDuo(ref);
    const price = duo ? undefined : model && priceFor(model.cost, tokens);
    const cost = duo ? duoBandCredits(ref, tokens, input.at) : undefined;
    const choice = compactionFor(input.models, ref, tokens, price, input.at);
    const description = expiryNotice({
      time: formatClock(input.expires),
      tokens,
      from: duo
        ? { name: shortName(nameOf(model, ref)), cost, unit: 'cr' }
        : { name: shortName(nameOf(model, ref)), price },
      choice: choice && { ...choice, name: shortName(choice.name) },
      minTokens: settings.minTokens,
      minCost: settings.minCost,
    });

    if (!description) return undefined;

    return {
      sessionID: input.sessionID,
      stepID: input.stepID,
      at: input.expires - EXPIRING,
      expires: input.expires,
      description,
    };
  }

  function switchTip(sessionID: string, selected: ModelRef, now = Date.now()): Tip | undefined {
    if (!settings.tips) return undefined;

    const step = stepOf(sessionID);

    if (!step || !reportsCache(step.tokens) || sameModel(step.model, selected)) return undefined;
    if (flatDuo(step.model) || flatDuo(selected)) return undefined;

    const { models, providers } = catalog(sessionID);
    const from = findModel(models, step.model);
    const to = findModel(models, selected);
    const provider = providers.find((entry) => entry.id === step.model.providerID);
    const tokens = contextTokens(step.tokens);
    const price = from && priceFor(tokenCosts(from), tokens);
    const tip = modelSwitchTip({
      tokens,
      warm: step.started + ttlFor(step.model, from, provider) > now,
      from: pricedModel(step.model, from, tokens, now),
      to: pricedModel(selected, to, tokens, now),
      compaction: compactionFor(models, step.model, tokens, price, now),
      minTokens: settings.minTokens,
      minCost: settings.minCost,
    });

    return tip && { ...tip, key: `${tip.key}:${step.id}` };
  }

  const coached = (sessionID: string) => !session(sessionID)?.parentID;

  function stepEnded(
    event: StepEnded,
    visible: boolean,
    now = Date.now(),
  ): { notice?: Notice; tips: Tip[]; miss?: Miss } | undefined {
    const { sessionID, assistantMessageID, tokens } = event;

    if (!coached(sessionID)) return undefined;

    const message = data.session.message.get(sessionID, assistantMessageID);
    const ref =
      (message?.type === 'assistant' ? message.model : undefined) ??
      options.startedModel?.(sessionID, assistantMessageID) ??
      session(sessionID)?.model ??
      undefined;
    const { models, providers } = catalog(sessionID);
    const model = findModel(models, ref);
    const total = contextTokens(tokens);
    const provider = ref && providers.find((entry) => entry.id === ref.providerID);
    const started =
      options.startedAt(sessionID, assistantMessageID) ?? message?.time.created ?? now;
    const costs = tokenCosts(model);
    const price = priceFor(costs, promptTokens(tokens));
    const checked =
      settings.health && ref
        ? healthTips(
            sessionID,
            health.observe({
              sessionID,
              stepID: assistantMessageID,
              model: ref,
              ...(message?.type === 'assistant' ? { agent: message.agent } : {}),
              started,
              tokens,
              ttl: ttlFor(ref, model, provider),
              cachePriced: cachePriced(model),
              ...(price ? { price } : {}),
            }),
            shortName(nameOf(model, ref)),
            visible,
          )
        : [];
    const config = locationConfig(locationOf(sessionID)?.directory);
    const threshold =
      config && config.auto !== false && model
        ? compactionThreshold(model.limit, config.buffer)
        : undefined;
    const automatic =
      visible && settings.tips && threshold
        ? automaticCompactionTip(total, threshold, settings.contextRatio)
        : undefined;
    const duo = isDuo(ref);
    const flat = flatDuo(ref);
    const banded = bandedDuo(ref);
    const cached = reportsCache(tokens);

    if (!cached && !duo) {
      if (automatic) checked.push(automatic);
      return checked.length ? { tips: checked } : undefined;
    }

    const scheduled = cached
      ? notice({
          sessionID,
          stepID: assistantMessageID,
          at: started,
          expires: started + ttlFor(ref, model, provider),
          tokens: total,
          ref,
          model,
          models,
        })
      : undefined;

    const previous = lastStep(
      data.session.message.list(sessionID),
      startedAt(sessionID),
      assistantMessageID,
    );
    const ttl = ttlFor(ref, model, provider);
    // The client keeps only the current step's start, on its own clock. Compare
    // the server's timestamps of both steps, so a client clock that differs from
    // the server's doesn't change whether the cache was still warm.
    const serverStarted = message?.time.created;
    const serverPrevious = lastStep(
      data.session.message.list(sessionID),
      undefined,
      assistantMessageID,
    );
    let missPricing:
      | { costFor: (written: number) => number | undefined; unit: 'cr' }
      | { price: NonNullable<typeof price> }
      | Record<string, never> = {};

    if (banded && ref) {
      missPricing = {
        costFor: (written: number) => duoBandCredits(ref, written, started),
        unit: 'cr',
      };
    } else if (price) {
      missPricing = { price };
    }

    const miss =
      serverPrevious && serverStarted !== undefined && ref && sameModel(serverPrevious.model, ref)
        ? unexpectedMiss({
            stepID: assistantMessageID,
            started: serverStarted,
            observed: started,
            previous: serverPrevious,
            ttl,
            tokens,
            ...missPricing,
            minTokens: settings.minTokens,
            minCost: settings.minCost,
          })
        : undefined;
    const missing = miss ? { miss } : {};

    if (!visible || !settings.tips) return { notice: scheduled, tips: checked, ...missing };

    const tips: (Tip | undefined)[] = [];

    if (duo && event.finish === 'tool-calls') {
      const turn = duoTurn(data.session.message.list(sessionID), settings.duoPricing);

      if (turn && turn.calls >= 8 && turn.lastCall === assistantMessageID)
        tips.push({
          key: `duo-loop:${turn.id}`,
          title: turn.text,
          variant: 'info',
          message:
            'Many sequential tool calls in one turn add up. Narrow the scope or ask the agent to batch independent checks.',
        });
    }

    const warming = warmingFor(sessionID, model, provider);

    if (!flat && previous && ref && warming && sameModel(previous.model, ref)) {
      tips.push(
        warmingTip({
          gap: started - (previous.ended ?? previous.started),
          ttl,
          warming,
          model: shortName(nameOf(model, ref)),
          written: tokens.cache.write,
          prompt: promptTokens(tokens),
          minTokens: settings.minTokens,
          minCost: settings.minCost,
          ...(banded
            ? { cost: duoBandCredits(ref, tokens.cache.write, started), unit: 'cr' as const }
            : { price: model && priceFor(model.cost, total) }),
        }),
      );
    }

    const ceiling = contextCeiling({
      configured: settings.contextCeiling,
      costs,
      tier: ref && duoTier(ref, settings.duoPricing),
      modelLimit: model ? (model.limit.input ?? model.limit.context) : undefined,
    });

    if (automatic) tips.push(automatic);
    else if (ceiling) {
      const warm = banded && ref ? duoBandCredits(ref, 0, started) : undefined;
      const cold = banded && ref ? duoBandCredits(ref, total, started) : undefined;
      const bandCosts =
        warm !== undefined && cold !== undefined ? { warm, cold, unit: 'cr' as const } : undefined;

      tips.push(
        contextCeilingTip({
          tokens: total,
          ceiling,
          ratio: settings.contextRatio,
          price: priceFor(costs, total),
          costs: bandCosts,
          duo: flat || !cached,
        }),
      );
    }

    return {
      notice: scheduled,
      tips: [...checked, ...tips.filter((tip): tip is Tip => !!tip)],
      ...missing,
    };
  }

  const diagnoses = new Map<string, { miss: Miss; diagnosis: Diagnosis }>();

  // Records what the server found for a miss, and returns its tip when tips
  // are on. Each cause shows its tip once per session, through the tip gate.
  function diagnosed(sessionID: string, miss: Miss, diagnosis: Diagnosis): Tip | undefined {
    diagnoses.delete(sessionID);
    diagnoses.set(sessionID, { miss, diagnosis });
    while (diagnoses.size > 50) {
      const oldest = diagnoses.keys().next().value;

      if (oldest === undefined) break;
      diagnoses.delete(oldest);
    }

    return settings.tips ? missTip(miss, diagnosis) : undefined;
  }

  function toolOutput(event: ToolOutput): Tip | undefined {
    const { sessionID, assistantMessageID, id, content } = event;

    if (!settings.tips || !coached(sessionID)) return undefined;

    const text = content.reduce(
      (sum, part) => sum + (part.type === 'text' ? (part.text ?? '') : ''),
      '',
    );
    const tokens = estimateTokens(text);

    if (tokens < settings.largeOutput) return undefined;

    const message = data.session.message.get(sessionID, assistantMessageID);
    const assistant = message?.type === 'assistant' ? message : undefined;
    const tool = assistant?.content.find((part) => part.type === 'tool' && part.id === id);
    const model = findModel(catalog(sessionID).models, assistant?.model);

    return largeOutputTip({
      tool: tool?.type === 'tool' ? tool.name : 'A tool',
      tokens,
      threshold: settings.largeOutput,
      price: priceFor(tokenCosts(model), tokens),
    });
  }

  function stepFailed(event: { sessionID: string; assistantMessageID: string }) {
    health.failed(event.sessionID, event.assistantMessageID);
  }

  function compacted(sessionID: string) {
    health.compacted(sessionID);
    unseen.delete(sessionID);
  }

  const prepare = (sessionID: string) => {
    if (settings.tips && coached(sessionID)) locationConfig(locationOf(sessionID)?.directory);
  };

  const configUpdated = () => {
    configured = new Map();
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
    configUpdated,
  };
}

export function createNotices(input: {
  deliver: (notice: Notice) => void;
  running: (sessionID: string) => boolean;
}) {
  const pending = new Map<string, Notice>();

  return {
    set(sessionID: string, notice: Notice | undefined) {
      if (notice) pending.set(sessionID, notice);
      else pending.delete(sessionID);
    },
    get: (sessionID: string) => pending.get(sessionID),
    check(time: number) {
      for (const [sessionID, notice] of pending) {
        if (time < notice.at) continue;
        pending.delete(sessionID);
        if (time >= notice.expires || input.running(sessionID)) continue;
        input.deliver(notice);
      }
    },
  };
}

export function createSwitchWatcher(onSwitch: (sessionID: string, selected: ModelRef) => void) {
  let previous: { sessionID: string; key: string } | undefined;

  return (
    sessionID: string | undefined,
    model: { providerID: string; modelID: string } | undefined,
  ) => {
    if (!sessionID || !model) {
      previous = undefined;
      return;
    }

    const key = `${model.providerID}/${model.modelID}`;
    const last = previous;

    previous = { sessionID, key };
    if (!last || last.sessionID !== sessionID || last.key === key) return;

    onSwitch(sessionID, { providerID: model.providerID, id: model.modelID });
  };
}

export function createTipGate(store: {
  has: (key: string) => boolean;
  add: (key: string) => void;
  remove: (key: string) => void;
}) {
  return {
    take(sessionID: string, tip: Tip | undefined): Tip | undefined {
      if (!tip) return undefined;

      const key = `${sessionID}:${tip.key}`;

      if (store.has(key)) return undefined;

      store.add(key);
      return tip;
    },
    compacted: (sessionID: string) => {
      store.remove(`${sessionID}:context-limit`);
      store.remove(`${sessionID}:automatic-compaction`);
    },
  };
}
