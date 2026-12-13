import {
  aboutCost,
  aboutUsd,
  contextTokens,
  formatTokens,
  promptTokens,
  usd,
  type Ceiling,
  type CostUnit,
  type Price,
  type Tokens,
} from './cache';
import { formatClock } from './compaction';
import { diagnosisKey, diagnosisText, type Diagnosis } from './diagnosis';
import type { Finding, IncidentRecord, Status, Summary, Window } from './health';
import type { Warming } from './warming';

export interface Tip {
  key: string;
  title: string;
  message: string;
  variant: 'info' | 'warning';
  attention?: boolean;
}

export interface PricedModel {
  name: string;
  price?: Price;
  readCost?: number;
  writeCost?: number;
  unit?: CostUnit;
}

export function modelSwitchTip(input: {
  tokens: number;
  warm: boolean;
  from: PricedModel;
  to: PricedModel;
  compaction?: { name: string; cost: number; unit?: CostUnit };
  minTokens: number;
  minCost: number;
}): Tip | undefined {
  const { tokens, from, to } = input;

  if (tokens < input.minTokens) return undefined;

  const size = `~${formatTokens(tokens)} tokens`;
  const move = to.writeCost ?? (to.price && usd(tokens, to.price.write));
  const moveUnit = to.unit ?? 'usd';
  const stayUnit = from.unit ?? 'usd';

  if (input.warm) {
    const stay = from.readCost ?? (from.price && usd(tokens, from.price.read));

    if (
      moveUnit === stayUnit &&
      move !== undefined &&
      stay !== undefined &&
      move - stay < input.minCost
    )
      return undefined;

    const costs =
      move !== undefined && stay !== undefined
        ? ` (${aboutCost(move, moveUnit)}). Staying on ${from.name} reads them from its cache (${aboutCost(stay, stayUnit)})`
        : `. Staying on ${from.name} reads them from its cache instead`;

    return {
      key: 'model-switch',
      title: 'This model switch rewrites the cache',
      variant: 'warning',
      message: `Your next message on ${to.name} writes ${size} to a new cache${costs}. To compact, switch back, compact, and then switch.`,
    };
  }

  const stay = from.writeCost ?? (from.price && usd(tokens, from.price.write));

  if (stay === undefined) return undefined;

  const cheaper =
    input.compaction ??
    (move !== undefined && moveUnit === stayUnit && stay - move >= input.minCost
      ? { name: to.name, cost: move, unit: moveUnit }
      : undefined);

  if (!cheaper) return undefined;

  const costs = `${move === undefined ? '' : `${aboutCost(move, moveUnit)} on ${to.name}, `}${aboutCost(stay, stayUnit)} on ${from.name}`;

  return {
    key: 'model-switch-cold',
    title: 'The cache already expired',
    variant: 'info',
    message: `The next message rewrites ${size} on any model: ${costs}. If you plan to compact, compacting on ${cheaper.name} costs less (${aboutCost(cheaper.cost, cheaper.unit)}).`,
  };
}

export function automaticCompactionTip(
  tokens: number,
  threshold: number,
  ratio: number,
): Tip | undefined {
  if (tokens < threshold * ratio) return undefined;

  const remaining = threshold - tokens;
  const estimate =
    remaining > 0
      ? `About ${formatTokens(remaining)} tokens remain before automatic compaction.`
      : 'This session has reached the estimated automatic compaction threshold.';

  return {
    key: 'automatic-compaction',
    title: 'Approaching automatic compaction',
    message: `${estimate} If you need exact details from earlier messages, save them now.`,
    variant: 'info',
  };
}

export function contextCeilingTip(input: {
  tokens: number;
  ceiling: Ceiling;
  duo?: boolean;
  ratio: number;
  price?: Price;
  costs?: { warm: number; cold: number; unit: CostUnit };
}): Tip | undefined {
  const { tokens, ceiling, price } = input;

  if (ceiling.tokens <= 0 || tokens < ceiling.tokens * input.ratio) return undefined;

  const amounts =
    input.costs ??
    (price
      ? { warm: usd(tokens, price.read), cold: usd(tokens, price.write), unit: 'usd' as const }
      : undefined);
  const costs = amounts
    ? ` reads the context from the cache for ${aboutCost(amounts.warm, amounts.unit)}. After the cache expires, the same compaction pays ${aboutCost(amounts.cold, amounts.unit)} to write it again.`
    : ' reads the context from the cache instead of writing it again.';
  const position =
    ceiling.reason === 'price'
      ? `~${formatTokens(tokens)} tokens, and this model charges a higher price for prompts over ${formatTokens(ceiling.tokens)} tokens`
      : `~${formatTokens(tokens)} of ${formatTokens(ceiling.tokens)} tokens`;

  return {
    key: 'context-limit',
    title: ceiling.reason === 'price' ? 'Close to a higher price' : 'Close to the context limit',
    variant: 'info',
    message: `This session's context is at ${position}.${input.duo ? '' : ` Compacting now, while the cache is warm,${costs}`}`,
  };
}

export function largeOutputTip(input: {
  tool: string;
  tokens: number;
  threshold: number;
  price?: Price;
}): Tip | undefined {
  const { tool, tokens, price } = input;

  if (tokens < input.threshold) return undefined;

  const cost = price
    ? `, adding ${aboutUsd(usd(tokens, price.read))} to each request as cache reads`
    : '';

  return {
    key: `large-output:${tool}`,
    title: 'Large tool output',
    variant: 'info',
    message: `${tool} returned ~${formatTokens(tokens)} tokens. They stay in every later request in this session${cost}. Next time, ask for a narrower result, for example with grep, head, or a line range.`,
  };
}

export function warmingTip(input: {
  gap: number;
  ttl: number;
  warming: Warming;
  model: string;
  written: number;
  prompt: number;
  minTokens: number;
  minCost: number;
  price?: Price;
  cost?: number;
  unit?: CostUnit;
}): Tip | undefined {
  const { gap, written, price } = input;

  if (gap <= input.ttl || gap >= input.warming.duration) return undefined;
  if (input.prompt < input.minTokens || written < input.prompt / 2) return undefined;

  const rewrite = input.cost ?? (price && usd(written, price.write));

  if (rewrite !== undefined && rewrite < input.minCost) return undefined;

  const minutes = Math.round(gap / 60_000);
  const away = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const cost = rewrite === undefined ? '' : ` (${aboutCost(rewrite, input.unit)})`;

  return {
    key: 'warming',
    title: "Warming didn't keep the cache",
    variant: 'warning',
    message: `Warming didn't keep the cache this time: this request wrote ~${formatTokens(written)} tokens again${cost} after ${away} away. Warming requests also cost money, so consider turning warming off for ${input.model}.`,
  };
}

// A request that wrote its prompt to the cache again although the previous
// request on the same model should have kept it.
export interface Miss {
  stepID: string;
  // On the client's clock.
  started: number;
  gap: number;
  written: number;
  cost?: number;
  unit?: CostUnit;
}

// A miss is unexpected when the request started within the cache lifetime of
// the previous request on the same model, wrote at least half its prompt to
// the cache, and read less than half of what the previous request left in the
// cache. That baseline is the previous request's cache reads and writes: its
// uncached input was never in the cache, so writing it now is a first write.
// `written` counts only the baseline's tokens that were written again.
//
// `started` and `previous` use the same clock, the server's. `observed` is the
// start on the client's clock, for the age the client asks the server about.
// The caller checks the model, and prices `price` at the prompt's tier.
export function unexpectedMiss(input: {
  stepID: string;
  started: number;
  observed: number;
  previous: { started: number; ended?: number; tokens: Tokens };
  ttl: number;
  tokens: Tokens;
  price?: Price;
  costFor?: (written: number) => number | undefined;
  unit?: CostUnit;
  minTokens: number;
  minCost: number;
}): Miss | undefined {
  const { tokens, previous, price } = input;
  const cached = previous.tokens.cache.read + previous.tokens.cache.write;
  const lost = Math.max(0, cached - tokens.cache.read);
  const written = Math.min(tokens.cache.write, lost);

  if (input.started >= previous.started + input.ttl) return undefined;
  if (tokens.cache.write === 0 || tokens.cache.write < promptTokens(tokens) / 2) return undefined;
  if (written === 0 || tokens.cache.read >= cached / 2) return undefined;
  if (contextTokens(tokens) < input.minTokens) return undefined;

  const cost = input.costFor ? input.costFor(written) : price && usd(written, price.write);

  if (cost !== undefined && cost < input.minCost) return undefined;

  return {
    stepID: input.stepID,
    started: input.observed,
    gap: Math.max(0, input.started - (previous.ended ?? previous.started)),
    written,
    ...(cost === undefined
      ? {}
      : { cost, ...(input.unit === 'cr' ? { unit: 'cr' as const } : {}) }),
  };
}

function formatGap(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));

  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;

  const minutes = Math.round(seconds / 60);

  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

const rewritten = (miss: Miss) =>
  `~${formatTokens(miss.written)} tokens${miss.cost === undefined ? '' : ` (${aboutCost(miss.cost, miss.unit)})`}`;

export function missTip(miss: Miss, diagnosis: Diagnosis): Tip {
  return {
    key: `unexpected-miss:${diagnosisKey(diagnosis)}`,
    title: 'Cache miss',
    variant: 'warning',
    message: `This request wrote ${rewritten(miss)} to the cache again ${formatGap(miss.gap)} after the last one. ${diagnosisText(diagnosis)}`,
  };
}

export function missLine(miss: Miss, diagnosis: Diagnosis): string {
  return `Last unexpected miss: at ${formatClock(miss.started)}, a request wrote ${rewritten(miss)} to the cache again ${formatGap(miss.gap)} after the previous one. ${diagnosisText(diagnosis)}`;
}

export const formatShare = (share: number) =>
  share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`;

const across = (window: Window) =>
  `${formatShare(window.share)} of ${formatTokens(window.input)} input tokens came from the cache across the last ${window.requests} requests`;

const missed = (lost: number, extra?: number) =>
  `an estimated ~${formatTokens(lost)} tokens from earlier prompts weren't read from the cache${extra === undefined ? '' : ` (${aboutUsd(extra)} extra)`}`;

const patternOf = (record: IncidentRecord) =>
  record.pattern === 'partial'
    ? `only about ${formatShare(record.partialShare ?? 0)} of each prompt was read from the cache`
    : 'little or nothing was read from the cache';

export function healthTip(finding: Finding, model: string): Tip | undefined {
  if (finding.type === 'low') return undefined;

  const { record } = finding;

  if (finding.type === 'recovered') {
    if (!finding.notified) return undefined;

    return {
      key: `cache-health-recovered:${finding.key}:${record.opened}`,
      title: 'Cache reuse recovered',
      variant: 'info',
      message: `Cache reuse recovered for ${model}: ${across(finding.window)}. Over ${record.requests} requests, ${missed(record.lost, record.extra)}.`,
      attention: true,
    };
  }

  const earlier =
    finding.baseline === undefined
      ? ''
      : `, down from ${formatShare(finding.baseline)} earlier in this session`;

  return {
    key: `cache-health:${finding.key}:${record.opened}`,
    title: 'Cache reuse still low',
    variant: 'warning',
    message: `Cache reuse is still low for ${model}: ${across(finding.window)}${earlier}. In most of the missed requests, ${patternOf(record)}. Over ${record.requests} requests, ${missed(record.lost, record.extra)}.${record.extra ? ' Each missed request processes the context again, so compacting makes misses cheaper.' : ''} Possible causes include prompt-prefix changes, cache configuration, or provider-side misses. Run /cache for details to include in a report.`,
    attention: true,
  };
}

export function healthLines(status: Status, summary: Summary): string[] {
  const lines: string[] = [];

  switch (status.kind) {
    case 'waiting':
      lines.push('Cache health: waiting for more requests on this model');
      break;
    case 'ok':
      lines.push(
        `Cache health: ${formatShare(status.window.share)} of ${formatTokens(status.window.input)} input tokens read from the cache across the last ${status.window.requests} requests`,
      );
      break;
    case 'low': {
      const earlier =
        status.baseline === undefined ? '' : `, down from ${formatShare(status.baseline)}`;

      lines.push(
        `Cache health: reuse unexpectedly low, ${formatShare(status.window.share)} of ${formatTokens(status.window.input)} input tokens read from the cache across the last ${status.window.requests} requests${earlier}`,
      );
      break;
    }
  }

  const { last } = summary;

  if (!last) return lines;

  const count = (value: number) => `${value} ${value === 1 ? 'incident' : 'incidents'}`;

  if (summary.incidents) {
    const ongoing = summary.open ? `, ${summary.open} ongoing` : '';

    lines.push(
      `Cache misses this session: ${count(summary.incidents)}${ongoing}. In total, ${missed(summary.lost, summary.extra)}.`,
    );
  }

  const assumed = last.assumed ? ', assumed' : '';

  lines.push(
    `Last incident on ${last.key}: ${last.requests} requests, ${last.open ? 'ongoing' : 'ended'}${assumed}. In most of the missed requests, ${patternOf(last)}.`,
  );
  if (summary.assumed)
    lines.push(
      `${count(summary.assumed)} assumed caching from the model's cache prices, because the provider hasn't reported cache use for that model in this session. They may not be real misses, so they aren't in the totals and don't show a warning.`,
    );
  return lines;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
