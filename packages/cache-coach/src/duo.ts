import { aboutCredits, promptTokens, type ModelRef, type Tokens } from './cache';

export type DuoPricing = 'banded' | 'flat';

export const isDuo = (ref?: ModelRef) =>
  ref?.providerID === 'gitlab' && ref.id.startsWith('duo-chat-');

export const DUO_TIER = 272_000;

const BASE_MULTIPLIER = 0.5;

// Graduated token-band factors from GitLab's `agent_llm_request` rate card
// (`pricing_multipliers.yml`). Evaluated on new/billable tokens after netting out
// cache reads; upper bounds are inclusive.
const TOKEN_BANDS: readonly (readonly [limit: number, factor: number])[] = [
  [250, 0.0691],
  [1_000, 0.1446],
  [2_000, 0.1797],
  [3_000, 0.1976],
  [5_000, 0.2309],
  [10_000, 0.2694],
  [20_000, 0.3667],
  [50_000, 0.6186],
  [100_000, 1.4572],
  [200_000, 2.8912],
  [300_000, 5.0214],
  [400_000, 6.9676],
  [500_000, 9.5817],
];

const TOP_BAND_FACTOR = 14.2806;

type Multiplier = number | readonly [standard: number, long: number];

// Resource multipliers from GitLab's `agent_llm_request` rate card
// (`base_multiplier = 0.5`, so full-request credits = 0.5 * multiplier).
// Tuple entries are [standard (<= 272K), long (> 272K)] for legacy flat pricing.
const multipliers: Readonly<Record<string, Multiplier | undefined>> = {
  'haiku-5-5': 0.25,
  'sonnet-5-5': 0.63,
  'sonnet-5': 0.63,
  'sonnet-4-5': 1.0,
  'sonnet-4-6': 1.0,
  'opus-5-5': 1.48,
  'opus-5': 1.78,
  'opus-4-6': 1.78,
  'opus-4-7': 1.78,
  'opus-4-8': 1.78,
  'fable-5-2': 2.67,
  'gpt-5-4-mini': 0.3,
  'gpt-6-luna': 0.25,
  'gpt-6-sol': [0.7, 1.3],
  'gpt-6-1-sol': [0.7, 1.3],
  'gpt-6-2-sol': [0.7, 1.3],
  'gpt-6-2-astra': [3.0, 5.2],
  'gemini-4-hydrogen': 0.6,
  'gemini-4-neon': 1.1,
  'glm-5-3': 0.4,
  'kimi-k3': 1.1,
  'kimi-k3-1-pro': 0.7,
  'minimax-m3': 0.25,
};

// Minimum credits per banded request for models with a non-zero floor.
const floors: Readonly<Record<string, number | undefined>> = {
  'opus-4-6': 0.0672,
  'sonnet-5': 0.0259,
  'gpt-6-sol': 0.1707,
};

export function bandFactor(tokens: number): number {
  const clamped = Math.max(0, tokens);

  for (const [limit, factor] of TOKEN_BANDS) {
    if (clamped <= limit) return factor;
  }

  return TOP_BAND_FACTOR;
}

function multiplierFor(ref: ModelRef, at: number): Multiplier | undefined {
  const name = ref.id.slice('duo-chat-'.length);

  if (name === 'gemini-4-argon' || name === 'gemini-4-carbon')
    return at < Date.UTC(2026, 11, 1) ? 0.7 : 1.5;

  return Object.hasOwn(multipliers, name) ? multipliers[name] : undefined;
}

function floorFor(ref: ModelRef): number {
  const name = ref.id.slice('duo-chat-'.length);

  return Object.hasOwn(floors, name) ? (floors[name] ?? 0) : 0;
}

const shortMultiplier = (multiplier: Multiplier) =>
  typeof multiplier === 'number' ? multiplier : multiplier[0];

export function duoBandCredits(
  ref: ModelRef,
  billableTokens: number,
  at = Date.now(),
): number | undefined {
  if (!isDuo(ref)) return undefined;

  const multiplier = multiplierFor(ref, at);

  if (multiplier === undefined) return undefined;

  const credits = BASE_MULTIPLIER * shortMultiplier(multiplier) * bandFactor(billableTokens);

  return Math.max(credits, floorFor(ref));
}

export const duoTier = (ref: ModelRef, pricing: DuoPricing = 'banded') =>
  pricing === 'flat' && isDuo(ref) && Array.isArray(multiplierFor(ref, Date.now()))
    ? DUO_TIER
    : undefined;

interface Message {
  id: string;
  type: string;
  model?: ModelRef;
  tokens?: Tokens;
  time: { created: number; completed?: number };
  error?: unknown;
  finish?: string;
}

interface Usage {
  calls: number;
  credits?: number;
}

function observed(message: Message) {
  return message.type === 'assistant' &&
    message.model &&
    isDuo(message.model) &&
    message.time.completed !== undefined &&
    !message.error &&
    message.finish !== 'error'
    ? message.model
    : undefined;
}

function flatMultiplier(
  multiplier: Multiplier | undefined,
  prompt: number | undefined,
): number | undefined {
  if (typeof multiplier === 'number') return multiplier;
  if (!prompt) return undefined;

  return multiplier?.[prompt > DUO_TIER ? 1 : 0];
}

export function duoStepCredits(
  model: ModelRef,
  tokens: Tokens | undefined,
  at: number,
  pricing: DuoPricing = 'banded',
): number | undefined {
  if (!isDuo(model)) return undefined;

  const multiplier = multiplierFor(model, at);

  if (multiplier === undefined) return undefined;

  if (pricing === 'flat') {
    const prompt = tokens && promptTokens(tokens);
    const rate = flatMultiplier(multiplier, prompt);

    return rate === undefined ? undefined : BASE_MULTIPLIER * rate;
  }

  const measured = tokens ? promptTokens(tokens) + tokens.output + tokens.reasoning : 0;

  // Unmeasured steps skip the band table and fall back to the model's declared rate.
  if (measured === 0) {
    const rate = flatMultiplier(multiplier, undefined);

    return rate === undefined ? undefined : BASE_MULTIPLIER * rate;
  }

  const billable =
    Math.max(promptTokens(tokens!) - tokens!.cache.read, 0) + tokens!.output + tokens!.reasoning;

  return Math.max(
    BASE_MULTIPLIER * shortMultiplier(multiplier) * bandFactor(billable),
    floorFor(model),
  );
}

function add(usage: Usage, model: ModelRef, message: Message, pricing: DuoPricing) {
  const step = duoStepCredits(model, message.tokens, message.time.created, pricing);

  usage.calls++;
  usage.credits =
    step === undefined || usage.credits === undefined ? undefined : usage.credits + step;
}

export function duoTurn(messages: readonly Message[], pricing: DuoPricing = 'banded') {
  const usage: Usage = { calls: 0, credits: 0 };
  let lastCall: string | undefined;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];

    if (message.type === 'user') {
      if (!usage.calls) return undefined;

      const credits = usage.credits === undefined ? undefined : aboutCredits(usage.credits);

      return {
        id: message.id,
        lastCall,
        calls: usage.calls,
        credits,
        text: `Duo this turn: ${usage.calls} ${usage.calls === 1 ? 'call' : 'calls'}${credits ? ` · ${credits}` : ''}`,
      };
    }

    const model = observed(message);

    if (model) {
      lastCall ??= message.id;
      add(usage, model, message, pricing);
    }
  }
}

export function duoUsage(messages: readonly Message[], pricing: DuoPricing = 'banded'): string[] {
  const models = new Map<string, Usage>();

  for (const message of messages) {
    const model = observed(message);

    if (!model) continue;
    const usage = models.get(model.id) ?? { calls: 0, credits: 0 };

    add(usage, model, message, pricing);
    models.set(model.id, usage);
  }

  return Array.from(
    models,
    ([id, { calls, credits }]) =>
      `${id}: ${calls} observed ${calls === 1 ? 'call' : 'calls'}${credits === undefined ? '' : ` · ~${credits.toFixed(2)} GitLab Credits`}`,
  );
}
