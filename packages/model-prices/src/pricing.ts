// Pure pricing lookup and toast formatting shared by TUI and Desktop GUI.
// Keeps Node built-ins out of the Desktop window bundle.

export interface DuoCreditTier {
  readonly tokenLimit: number | null;
  readonly credits: number;
}

export type DuoCreditRate =
  | { readonly type: 'flat'; readonly credits: number }
  | { readonly type: 'tiered'; readonly tiers: readonly DuoCreditTier[] };

export type DuoCreditSource = 'gitlab-docs' | 'fallback';

export interface DuoCreditCatalog {
  readonly source: DuoCreditSource;
  readonly fetchedAt: number;
  readonly resolvedFor: string;
  readonly rates: Readonly<Record<string, DuoCreditRate>>;
}

export interface ModelCostLike {
  readonly input?: number | null;
  readonly output?: number | null;
  readonly cache?: {
    readonly read?: number | null;
    readonly write?: number | null;
  } | null;
}

export interface ModelLike {
  readonly id?: string;
  readonly modelID?: string;
  readonly providerID: string;
  readonly name?: string;
  readonly cost?: readonly ModelCostLike[];
}

export type ToastLayout = 'multiline' | 'inline';

function flat(credits: number): DuoCreditRate {
  return { type: 'flat', credits };
}

function tiered(shortLimit: number, shortCredits: number, longCredits: number): DuoCreditRate {
  return {
    type: 'tiered',
    tiers: [
      { tokenLimit: shortLimit, credits: shortCredits },
      { tokenLimit: null, credits: longCredits },
    ],
  };
}

// Snapshot of the public GitLab Credits documentation (2026-12-04) used when no
// cache exists yet and the remote documentation is unreachable.
export const FALLBACK_RATES: Readonly<Record<string, DuoCreditRate>> = {
  'codestral-2501': flat(0.125),
  'fable-5': flat(1.667),
  'fable-5-1': flat(1.667),
  'fable-5-2': flat(1.333),
  'gemini-2-5-flash': flat(0.125),
  'gemini-3-5-flash': flat(0.303),
  'gemini-3-6-flash': flat(0.149),
  'gemini-3-7-flash': flat(0.149),
  'gemini-3-8-flash': flat(0.149),
  'gemini-4-argon': flat(0.752),
  'gemini-4-carbon': flat(0.752),
  'gemini-4-hydrogen': flat(0.3),
  'gemini-4-neon': flat(0.549),
  'glm-5-3': flat(0.2),
  'gpt-5': flat(0.303),
  'gpt-5-2': flat(0.4),
  'gpt-5-2-codex': flat(0.4),
  'gpt-5-3-codex': flat(0.4),
  'gpt-5-4': tiered(272_000, 0.5, 0.901),
  'gpt-5-4-mini': flat(0.149),
  'gpt-5-4-nano': flat(0.125),
  'gpt-5-5': tiered(272_000, 1, 1.754),
  'gpt-5-6-luna': flat(0.125),
  'gpt-5-6-sol': tiered(272_000, 1, 1.754),
  'gpt-5-6-terra': tiered(272_000, 0.4, 0.699),
  'gpt-5-codex': flat(0.303),
  'gpt-6-1-sol': tiered(272_000, 0.35, 0.649),
  'gpt-6-1-terra': tiered(272_000, 0.2, 0.3),
  'gpt-6-2-astra': tiered(272_000, 1.493, 2.632),
  'gpt-6-2-sol': tiered(272_000, 0.35, 0.649),
  'gpt-6-astra': tiered(272_000, 1.852, 3.226),
  'gpt-6-luna': flat(0.125),
  'gpt-6-sol': tiered(272_000, 0.35, 0.649),
  'haiku-4-5': flat(0.149),
  'haiku-5-5': flat(0.125),
  'kimi-k3': flat(0.549),
  'kimi-k3-1-pro': flat(0.35),
  'minimax-m3': flat(0.125),
  'mythos-5-1': flat(1.667),
  'mythos-5-2': flat(1.333),
  'opus-4-5': flat(0.833),
  'opus-4-6': flat(0.909),
  'opus-4-7': flat(0.909),
  'opus-4-8': flat(0.909),
  'opus-5': flat(0.909),
  'opus-5-5': flat(0.741),
  'sonnet-4-5': flat(0.5),
  'sonnet-4-6': flat(0.5),
  'sonnet-5': flat(0.313),
  'sonnet-5-5': flat(0.313),
};

// Normalizes OpenCode model IDs (e.g. "duo-chat-gpt-6-2-astra") and GitLab Docs
// model names (e.g. "claude-4.5-haiku", "claude-opus-5.5") to a shared canonical
// lookup key.
export function normalizeDuoModelKey(raw: string): string | undefined {
  let key = raw.trim().toLowerCase();

  if (!key) return undefined;

  if (key === 'self-hosted-model' || key.startsWith('text-embedding')) {
    return undefined;
  }

  for (const prefix of ['gitlab/', 'duo-chat-', 'duo-workflow-']) {
    if (key.startsWith(prefix)) key = key.slice(prefix.length);
  }

  // Strip trailing version/date suffixes such as -v1:0, -2025-11-13, -20251001.
  let previous: string;

  do {
    previous = key;
    key = key
      .replace(/-v\d+(?::\d+)?$/, '')
      .replace(/-\d{4}-\d{2}-\d{2}$/, '')
      .replace(/-\d{8}$/, '');
  } while (key !== previous);

  key = key.replace(/\./g, '-');

  if (key.startsWith('claude-')) key = key.slice('claude-'.length);

  // Reorder "<version>-<family>" (e.g. "4-5-haiku" -> "haiku-4-5").
  const reordered = key.match(/^(\d+(?:-\d+)*)-(haiku|sonnet|opus|fable|mythos)$/);

  if (reordered) key = `${reordered[2]}-${reordered[1]}`;

  return key || undefined;
}

export function lookupDuoRate(
  rates: Readonly<Record<string, DuoCreditRate>>,
  modelID: string,
): DuoCreditRate | undefined {
  const key = normalizeDuoModelKey(modelID);

  if (!key) return undefined;

  return rates[key];
}

export function formatPrice(value: number | undefined | null): string {
  if (value === undefined || value === null) return '$0';
  if (value >= 10) return `$${value.toFixed(0)}`;

  return `$${value.toFixed(2).replace(/\.?0+$/, '')}`;
}

export function formatCredits(value: number): string {
  return `${value.toFixed(3).replace(/\.?0+$/, '')} cr`;
}

function formatTokenLimit(limit: number): string {
  if (limit >= 1_000_000 && limit % 1_000_000 === 0) return `${limit / 1_000_000}M`;
  if (limit >= 1_000 && limit % 1_000 === 0) return `${limit / 1_000}k`;

  return String(limit);
}

export function findModel<T extends ModelLike>(
  models: readonly T[] | undefined,
  providerID: string,
  modelID: string,
): T | undefined {
  if (!models) return undefined;

  return (
    models.find((m) => m.providerID === providerID && m.id === modelID) ??
    models.find((m) => m.providerID === providerID && m.modelID === modelID)
  );
}

export function formatCostToast(
  name: string,
  cost: ModelCostLike,
  layout: ToastLayout = 'multiline',
): { title: string; message: string } {
  const rows: [string, number | undefined | null][] = [
    ['input', cost.input],
    ['output', cost.output],
    ['cache read', cost.cache?.read],
    ['cache write', cost.cache?.write],
  ];
  const visible = rows.filter(([label, value]) => !label.startsWith('cache') || Boolean(value));
  const message =
    layout === 'inline'
      ? visible.map(([label, value]) => `${label} ${formatPrice(value)}`).join(' · ')
      : visible.map(([label, value]) => `${label.padEnd(12)}${formatPrice(value)}`).join('\n');

  return {
    title: `${name} · $/1M tokens`,
    message,
  };
}

export function formatDuoCreditsToast(
  name: string,
  rate: DuoCreditRate | undefined,
  layout: ToastLayout = 'multiline',
): { title: string; message: string } {
  if (!rate) {
    return { title: name, message: 'No Duo credit data available' };
  }

  const title = `${name} · Duo credits/call`;

  if (rate.type === 'flat') {
    const message =
      layout === 'inline'
        ? `per call ${formatCredits(rate.credits)}`
        : `${'per call'.padEnd(12)}${formatCredits(rate.credits)}`;

    return { title, message };
  }

  let previousLimit: number | undefined;
  const parts = rate.tiers.map((tier): [string, string] => {
    let label: string;

    if (tier.tokenLimit !== null) {
      label = `≤${formatTokenLimit(tier.tokenLimit)}`;
      previousLimit = tier.tokenLimit;
    } else if (previousLimit !== undefined) {
      label = `>${formatTokenLimit(previousLimit)}`;
    } else {
      label = 'long ctx';
    }

    return [label, formatCredits(tier.credits)];
  });
  const message =
    layout === 'inline'
      ? parts.map(([label, value]) => `${label} ${value}`).join(' · ')
      : parts.map(([label, value]) => `${label.padEnd(12)}${value}`).join('\n');

  return { title, message };
}

export function createModelSwitchWatcher(
  onSwitch: (sessionKey: string, model: { providerID: string; modelID: string }) => void,
) {
  let previous: { sessionKey: string; key: string } | undefined;

  return (
    sessionKey: string | undefined,
    model: { providerID: string; modelID: string } | undefined,
  ) => {
    if (!sessionKey || !model) {
      previous = undefined;
      return;
    }

    const key = `${model.providerID}/${model.modelID}`;
    const last = previous;

    previous = { sessionKey, key };
    if (!last || last.sessionKey !== sessionKey || last.key === key) return;

    onSwitch(sessionKey, model);
  };
}
