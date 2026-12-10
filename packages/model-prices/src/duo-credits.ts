import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  FALLBACK_RATES,
  formatCredits,
  formatDuoCreditsToast,
  lookupDuoRate,
  normalizeDuoModelKey,
  type DuoCreditCatalog,
  type DuoCreditRate,
  type DuoCreditSource,
  type DuoCreditTier,
} from './pricing.ts';

export {
  FALLBACK_RATES,
  formatCredits,
  formatDuoCreditsToast,
  normalizeDuoModelKey,
  type DuoCreditCatalog,
  type DuoCreditRate,
  type DuoCreditSource,
  type DuoCreditTier,
};

interface CacheFile {
  version: 1;
  source: Exclude<DuoCreditSource, 'fallback'>;
  fetchedAt: number;
  resolvedFor: string;
  rates: Record<string, DuoCreditRate>;
}

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5_000;

export const GITLAB_CREDITS_DOCS_URL =
  'https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/subscriptions/gitlab_credits.md';

export function todayIsoDate(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function roundCredits(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function collapseTiers(tiers: readonly DuoCreditTier[]): DuoCreditRate | undefined {
  const valid = tiers.filter((tier) => Number.isFinite(tier.credits) && tier.credits > 0);

  if (valid.length === 0) return undefined;

  const sorted = [...valid].sort((a, b) => {
    if (a.tokenLimit === null && b.tokenLimit === null) return 0;
    if (a.tokenLimit === null) return 1;
    if (b.tokenLimit === null) return -1;

    return a.tokenLimit - b.tokenLimit;
  });

  if (sorted.length === 1 || sorted.every((tier) => tier.credits === sorted[0].credits)) {
    return { type: 'flat', credits: sorted[0].credits };
  }

  return { type: 'tiered', tiers: sorted };
}

const MONTHS: Readonly<Record<string, string>> = {
  january: '01',
  february: '02',
  march: '03',
  april: '04',
  may: '05',
  june: '06',
  july: '07',
  august: '08',
  september: '09',
  october: '10',
  november: '11',
  december: '12',
};

function parseEnglishDate(text: string): string | undefined {
  const match = text.match(/\b([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\b/);

  if (!match) return undefined;

  const month = MONTHS[match[1].toLowerCase()];

  if (!month) return undefined;

  return `${match[3]}-${month}-${match[2].padStart(2, '0')}`;
}

interface PromoFootnote {
  readonly expiresOn: string;
  readonly afterCalls: number;
  readonly afterLongCalls?: number;
}

function parseFootnotes(section: string): Map<string, PromoFootnote> {
  const rawFootnotes = new Map<string, string>();
  let active: string | undefined;

  for (const line of section.split(/\r?\n/)) {
    const def = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);

    if (def) {
      active = def[1];
      rawFootnotes.set(active, def[2].trim());
    } else if (active && /^\s+\S/.test(line)) {
      rawFootnotes.set(active, `${rawFootnotes.get(active)} ${line.trim()}`);
    } else {
      active = undefined;
    }
  }

  const promos = new Map<string, PromoFootnote>();

  for (const [id, text] of rawFootnotes) {
    const through = text.match(/through\s+([A-Za-z]+\s+\d{1,2},\s*\d{4})/i);

    if (!through) continue;
    const expiresOn = parseEnglishDate(through[1]);

    if (!expiresOn) continue;
    const after = text.match(/approximately\s+(\d+(?:\.\d+)?)\s+calls per credit/i);

    if (!after) continue;
    const afterCalls = Number(after[1]);

    if (!Number.isFinite(afterCalls) || afterCalls <= 0) continue;
    const longMatch = text.match(/and\s+(\d+(?:\.\d+)?)\s+for the long context window/i);
    const afterLongCalls = longMatch ? Number(longMatch[1]) : undefined;

    promos.set(id, {
      expiresOn,
      afterCalls,
      afterLongCalls:
        afterLongCalls && Number.isFinite(afterLongCalls) && afterLongCalls > 0
          ? afterLongCalls
          : undefined,
    });
  }

  return promos;
}

interface GroupedRates {
  flat?: number;
  short?: number;
  long?: number;
  expiredLongOverride?: number;
}

export function parseGitLabCreditsMarkdown(
  markdown: string,
  today = todayIsoDate(),
): Record<string, DuoCreditRate> {
  const start = markdown.indexOf('## Credit multipliers');

  if (start === -1) return {};

  let section = markdown.slice(start);
  const featureStart = section.indexOf('### Feature-specific');

  if (featureStart !== -1) section = section.slice(0, featureStart);

  const promos = parseFootnotes(section);
  const grouped = new Map<string, GroupedRates>();

  for (const line of section.split(/\r?\n/)) {
    const row = line.match(/^\|\s*`([^`]+)`([^|]*)\|\s*(\d+(?:\.\d+)?)\s*\|/);

    if (!row) continue;
    const key = normalizeDuoModelKey(row[1]);

    if (!key) continue;
    const refs = [...row[2].matchAll(/\[\^([^\]]+)\]/g)].map((m) => m[1]);
    let callsPerCredit = Number(row[3]);

    if (!Number.isFinite(callsPerCredit) || callsPerCredit <= 0) continue;

    const isShort = refs.includes('short-context-window');
    const isLong = refs.includes('long-context-window');
    const entry = grouped.get(key) ?? {};

    for (const ref of refs) {
      const promo = promos.get(ref);

      if (promo && today > promo.expiresOn) {
        callsPerCredit = isLong && promo.afterLongCalls ? promo.afterLongCalls : promo.afterCalls;
        if (isShort && promo.afterLongCalls) {
          entry.expiredLongOverride = roundCredits(1 / promo.afterLongCalls);
        }
      }
    }

    const credits = roundCredits(1 / callsPerCredit);

    if (isShort) entry.short = credits;
    else if (isLong) entry.long = credits;
    else entry.flat = credits;
    grouped.set(key, entry);
  }

  const rates: Record<string, DuoCreditRate> = {};

  for (const [key, entry] of grouped) {
    if (entry.short !== undefined || entry.long !== undefined) {
      const tiers: DuoCreditTier[] = [];

      if (entry.short !== undefined) tiers.push({ tokenLimit: 272_000, credits: entry.short });
      const longCredits = entry.expiredLongOverride ?? entry.long;

      if (longCredits !== undefined) tiers.push({ tokenLimit: null, credits: longCredits });
      const rate = collapseTiers(tiers);

      if (rate) rates[key] = rate;
    } else if (entry.flat !== undefined) {
      rates[key] = { type: 'flat', credits: entry.flat };
    }
  }

  return rates;
}

function defaultCachePath(): string {
  const base = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');

  return join(base, 'opencode', 'duo-credits.json');
}

function withTimeout(signal: AbortSignal | undefined, ms: number): AbortSignal | undefined {
  if (typeof AbortSignal.timeout !== 'function') return signal;

  const timeout = AbortSignal.timeout(ms);

  if (!signal) return timeout;
  if (typeof AbortSignal.any !== 'function') return timeout;

  return AbortSignal.any([signal, timeout]);
}

async function defaultFetchDocs(signal?: AbortSignal): Promise<string | undefined> {
  try {
    const response = await fetch(GITLAB_CREDITS_DOCS_URL, {
      signal: withTimeout(signal, FETCH_TIMEOUT_MS),
    });

    if (!response.ok) return undefined;

    return await response.text();
  } catch {
    return undefined;
  }
}

function isValidRate(value: unknown): value is DuoCreditRate {
  if (!value || typeof value !== 'object') return false;

  const record = value as Record<string, unknown>;

  if (record.type === 'flat') {
    return (
      typeof record.credits === 'number' && Number.isFinite(record.credits) && record.credits > 0
    );
  }

  if (record.type === 'tiered' && Array.isArray(record.tiers) && record.tiers.length > 0) {
    return record.tiers.every((tier: unknown) => {
      if (!tier || typeof tier !== 'object') return false;

      const item = tier as Record<string, unknown>;

      return (
        (item.tokenLimit === null ||
          (typeof item.tokenLimit === 'number' && Number.isFinite(item.tokenLimit))) &&
        typeof item.credits === 'number' &&
        Number.isFinite(item.credits) &&
        item.credits > 0
      );
    });
  }

  return false;
}

function readCacheFile(path: string): CacheFile | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<CacheFile>;

    if (
      parsed.version !== 1 ||
      parsed.source !== 'gitlab-docs' ||
      typeof parsed.fetchedAt !== 'number' ||
      !Number.isFinite(parsed.fetchedAt) ||
      typeof parsed.resolvedFor !== 'string' ||
      !parsed.rates ||
      typeof parsed.rates !== 'object'
    ) {
      return undefined;
    }

    const rates: Record<string, DuoCreditRate> = {};

    for (const [key, value] of Object.entries(parsed.rates)) {
      if (isValidRate(value)) rates[key] = value;
    }

    if (Object.keys(rates).length === 0) return undefined;

    return {
      version: 1,
      source: parsed.source,
      fetchedAt: parsed.fetchedAt,
      resolvedFor: parsed.resolvedFor,
      rates,
    };
  } catch {
    return undefined;
  }
}

function writeCacheFile(path: string, data: CacheFile): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;

    writeFileSync(tmp, JSON.stringify(data), 'utf8');
    renameSync(tmp, path);
  } catch {
    // Cache writes are best-effort; ignore filesystem errors.
  }
}

export interface DuoCreditsStoreOptions {
  readonly cachePath?: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
  readonly fetchDocs?: (signal?: AbortSignal) => Promise<string | undefined>;
}

export interface DuoCreditsStore {
  readonly lookup: (modelID: string) => DuoCreditRate | undefined;
  readonly catalog: () => DuoCreditCatalog;
  readonly isFresh: () => boolean;
  readonly refresh: () => Promise<boolean>;
}

export function createDuoCreditsStore(options: DuoCreditsStoreOptions = {}): DuoCreditsStore {
  const cachePath = options.cachePath ?? defaultCachePath();
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const fetchDocs = options.fetchDocs ?? defaultFetchDocs;

  const cached = readCacheFile(cachePath);
  let current: DuoCreditCatalog = cached
    ? {
        source: cached.source,
        fetchedAt: cached.fetchedAt,
        resolvedFor: cached.resolvedFor,
        rates: cached.rates,
      }
    : {
        source: 'fallback',
        fetchedAt: 0,
        resolvedFor: todayIsoDate(now()),
        rates: FALLBACK_RATES,
      };

  let inflight: Promise<boolean> | undefined;

  const isFresh = () => {
    if (current.source === 'fallback') return false;

    const timestamp = now();

    return timestamp - current.fetchedAt < ttlMs && current.resolvedFor === todayIsoDate(timestamp);
  };

  const refresh = (): Promise<boolean> => {
    if (inflight) return inflight;

    inflight = (async () => {
      if (options.signal?.aborted) return false;

      const timestamp = now();
      const today = todayIsoDate(timestamp);
      const docs = await fetchDocs(options.signal);

      if (!docs) return false;

      const rates = parseGitLabCreditsMarkdown(docs, today);

      if (Object.keys(rates).length === 0) return false;

      const source: Exclude<DuoCreditSource, 'fallback'> = 'gitlab-docs';

      current = { source, fetchedAt: timestamp, resolvedFor: today, rates };
      writeCacheFile(cachePath, {
        version: 1,
        source,
        fetchedAt: timestamp,
        resolvedFor: today,
        rates,
      });
      return true;
    })().finally(() => {
      inflight = undefined;
    });
    return inflight;
  };

  const lookup = (modelID: string): DuoCreditRate | undefined =>
    lookupDuoRate(current.rates, modelID);

  return {
    lookup,
    catalog: () => current,
    isFresh,
    refresh,
  };
}
