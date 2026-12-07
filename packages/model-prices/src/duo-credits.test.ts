import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CACHE_TTL_MS,
  createDuoCreditsStore,
  FALLBACK_RATES,
  formatCredits,
  formatDuoCreditsToast,
  normalizeDuoModelKey,
  parseGitLabCreditsMarkdown,
} from './duo-credits.ts';

const SAMPLE_DOCS = `
## Credit multipliers

### Basic models

| Model | Calls with one credit |
|-------|-----------------------|
| \`codestral-2501\` | 8.0 |
| \`gpt-5-4-nano\` | 8.0 |

### Premium models

| Model | Calls with one credit |
|-------|-----------------------|
| \`claude-4.5-haiku\` | 6.7 |
| \`gemini-3.6-flash\`[^promotional-pricing-through] | 6.7 |
| \`gemini-4-argon\`[^promotional-pricing-argon] | 2.86 |
| \`kimi-k3.1-pro\` | 2.86 |
| \`claude-opus-5.5\` | 1.35 |
| \`gpt-5.6-sol\`[^promotional-pricing-gpt], [^short-context-window] | 1.33 |
| \`gpt-5.6-sol\`[^long-context-window] | 0.76 |
| \`gpt-6-luna\`[^short-context-window] | 8.0 |
| \`gpt-6-luna\`[^long-context-window] | 8.0 |
| \`gpt-6.2-astra\`[^short-context-window] | 0.67 |
| \`gpt-6.2-astra\`[^long-context-window] | 0.38 |

[^promotional-pricing-through]: Promotional pricing through December 31, 2026.
    Afterwards, the rate changes to approximately 3.3 calls per credit.
[^promotional-pricing-argon]: Promotional pricing for Gemini 4 Argon through November 30, 2026.
    Afterwards, the rate changes to approximately 1.33 calls per credit.
[^promotional-pricing-gpt]: Promotional pricing for GPT-5.6 Sol through November 21, 2026.
    Afterwards, the rates change to approximately 1.0 calls per credit
    for the short context window and 0.57 for the long context window.
[^short-context-window]: Short context window of up to 272,000 tokens.
[^long-context-window]: Long context window of more than 272,000 tokens.

### Feature-specific

| Feature | Executions with one credit |
|---------|----------------------------|
| \`should-be-ignored\` | 4 |
`;

describe('normalizeDuoModelKey', () => {
  test('maps OpenCode and GitLab Docs model identifiers to the same key', () => {
    expect(normalizeDuoModelKey('duo-chat-opus-5-5')).toBe('opus-5-5');
    expect(normalizeDuoModelKey('gitlab/duo-chat-opus-5-5')).toBe('opus-5-5');
    expect(normalizeDuoModelKey('duo-workflow-opus-5-5')).toBe('opus-5-5');
    expect(normalizeDuoModelKey('claude-opus-5-5')).toBe('opus-5-5');
    expect(normalizeDuoModelKey('claude-opus-5.5')).toBe('opus-5-5');

    expect(normalizeDuoModelKey('duo-chat-haiku-4-5')).toBe('haiku-4-5');
    expect(normalizeDuoModelKey('claude-haiku-4-5-20251001')).toBe('haiku-4-5');
    expect(normalizeDuoModelKey('claude-4.5-haiku')).toBe('haiku-4-5');
    expect(normalizeDuoModelKey('claude-haiku-4-5-2025-10-01-v1:0')).toBe('haiku-4-5');

    expect(normalizeDuoModelKey('duo-chat-gpt-6-2-astra')).toBe('gpt-6-2-astra');
    expect(normalizeDuoModelKey('gpt-6.2-astra')).toBe('gpt-6-2-astra');

    expect(normalizeDuoModelKey('duo-chat-kimi-k3-1-pro')).toBe('kimi-k3-1-pro');
    expect(normalizeDuoModelKey('kimi-k3.1-pro')).toBe('kimi-k3-1-pro');

    expect(normalizeDuoModelKey('')).toBeUndefined();
    expect(normalizeDuoModelKey('   ')).toBeUndefined();
    expect(normalizeDuoModelKey('self-hosted-model')).toBeUndefined();
    expect(normalizeDuoModelKey('text-embedding-005')).toBeUndefined();
  });

  test('every enabled Duo model exists in FALLBACK_RATES', () => {
    const enabled = [
      'duo-chat-fable-5-2',
      'duo-chat-gemini-4-argon',
      'duo-chat-gemini-4-carbon',
      'duo-chat-gemini-4-hydrogen',
      'duo-chat-gpt-5-4-mini',
      'duo-chat-gpt-6-2-astra',
      'duo-chat-gpt-6-2-sol',
      'duo-chat-gpt-6-luna',
      'duo-chat-haiku-5-5',
      'duo-chat-kimi-k3-1-pro',
      'duo-chat-opus-5-5',
      'duo-chat-sonnet-5-5',
    ];

    for (const modelID of enabled) {
      const key = normalizeDuoModelKey(modelID);

      expect(key).toBeDefined();
      expect(FALLBACK_RATES[key!]).toBeDefined();
    }
  });
});

describe('parseGitLabCreditsMarkdown', () => {
  test('parses basic/premium tables, tiers, equal-tier collapse, and promo footnotes while ignoring feature-specific rows', () => {
    const rates = parseGitLabCreditsMarkdown(SAMPLE_DOCS, '2026-12-04');

    expect(rates['codestral-2501']).toEqual({ type: 'flat', credits: 0.125 });
    expect(rates['haiku-4-5']).toEqual({ type: 'flat', credits: 0.149 });
    expect(rates['kimi-k3-1-pro']).toEqual({ type: 'flat', credits: 0.35 });
    expect(rates['opus-5-5']).toEqual({ type: 'flat', credits: 0.741 });
    expect(rates['gpt-6-luna']).toEqual({ type: 'flat', credits: 0.125 });
    // Dec 31 promo still active; Nov 30 promo expired -> post-promo 1/1.33 = 0.752.
    expect(rates['gemini-3-6-flash']).toEqual({ type: 'flat', credits: 0.149 });
    expect(rates['gemini-4-argon']).toEqual({ type: 'flat', credits: 0.752 });
    // Nov 21 tiered promo expired -> both short (1/1.0 = 1) and long (1/0.57 = 1.754) update.
    expect(rates['gpt-5-6-sol']).toEqual({
      type: 'tiered',
      tiers: [
        { tokenLimit: 272_000, credits: 1 },
        { tokenLimit: null, credits: 1.754 },
      ],
    });
    expect(rates['gpt-6-2-astra']).toEqual({
      type: 'tiered',
      tiers: [
        { tokenLimit: 272_000, credits: 1.493 },
        { tokenLimit: null, credits: 2.632 },
      ],
    });
    expect(rates['should-be-ignored']).toBeUndefined();

    // On Nov 30 itself, promo is still active (inclusive end date).
    const nov = parseGitLabCreditsMarkdown(SAMPLE_DOCS, '2026-11-30');

    expect(nov['gemini-4-argon']).toEqual({ type: 'flat', credits: 0.35 });

    // On Jan 1, Dec 31 promo has expired.
    const jan = parseGitLabCreditsMarkdown(SAMPLE_DOCS, '2027-01-01');

    expect(jan['gemini-3-6-flash']).toEqual({ type: 'flat', credits: 0.303 });
  });

  test('returns empty object when the credit multipliers section is missing', () => {
    expect(parseGitLabCreditsMarkdown('# Unrelated doc', '2026-12-04')).toEqual({});
  });
});

describe('formatDuoCreditsToast', () => {
  test('formats flat, tiered, unbounded-only, and missing rates', () => {
    expect(formatCredits(0.125)).toBe('0.125 cr');
    expect(formatCredits(1.5)).toBe('1.5 cr');
    expect(formatCredits(1)).toBe('1 cr');

    expect(
      formatDuoCreditsToast('Agentic Chat (Claude Opus 5.5)', { type: 'flat', credits: 0.741 }),
    ).toEqual({
      title: 'Agentic Chat (Claude Opus 5.5) · Duo credits/call',
      message: 'per call    0.741 cr',
    });

    expect(
      formatDuoCreditsToast('Agentic Chat (GPT-6.2 Astra)', {
        type: 'tiered',
        tiers: [
          { tokenLimit: 272_000, credits: 1.493 },
          { tokenLimit: null, credits: 2.632 },
        ],
      }),
    ).toEqual({
      title: 'Agentic Chat (GPT-6.2 Astra) · Duo credits/call',
      message: '≤272k       1.493 cr\n>272k       2.632 cr',
    });

    expect(
      formatDuoCreditsToast('Agentic Chat (Large)', {
        type: 'tiered',
        tiers: [
          { tokenLimit: 1_000_000, credits: 2 },
          { tokenLimit: null, credits: 4 },
        ],
      }),
    ).toEqual({
      title: 'Agentic Chat (Large) · Duo credits/call',
      message: '≤1M         2 cr\n>1M         4 cr',
    });

    expect(
      formatDuoCreditsToast('Agentic Chat (Long)', {
        type: 'tiered',
        tiers: [{ tokenLimit: null, credits: 3 }],
      }),
    ).toEqual({
      title: 'Agentic Chat (Long) · Duo credits/call',
      message: 'long ctx    3 cr',
    });

    expect(formatDuoCreditsToast('Agentic Chat (Unknown)', undefined)).toEqual({
      title: 'Agentic Chat (Unknown)',
      message: 'No Duo credit data available',
    });
  });
});

describe('createDuoCreditsStore', () => {
  test('fetches public GitLab Docs, caches to disk, deduplicates inflight refreshes, and invalidates on day change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duo-credits-test-'));
    const cachePath = join(dir, 'duo-credits.json');

    try {
      let currentNow = Date.parse('2026-12-04T10:00:00Z');
      let fetchCalls = 0;
      const store = createDuoCreditsStore({
        cachePath,
        now: () => currentNow,
        fetchDocs: async () => {
          fetchCalls += 1;
          return SAMPLE_DOCS;
        },
      });

      expect(store.catalog().source).toBe('fallback');
      expect(store.isFresh()).toBe(false);

      const [first, second] = await Promise.all([store.refresh(), store.refresh()]);

      expect(first).toBe(true);
      expect(second).toBe(true);
      expect(fetchCalls).toBe(1);
      expect(store.catalog().source).toBe('gitlab-docs');
      expect(store.isFresh()).toBe(true);
      expect(store.lookup('duo-chat-opus-5-5')).toEqual({ type: 'flat', credits: 0.741 });
      expect(store.lookup('self-hosted-model')).toBeUndefined();

      // Reload from disk cache on the same day -> fresh immediately.
      const reloaded = createDuoCreditsStore({
        cachePath,
        now: () => currentNow + 60_000,
        fetchDocs: async () => undefined,
      });

      expect(reloaded.catalog().source).toBe('gitlab-docs');
      expect(reloaded.isFresh()).toBe(true);
      expect(JSON.parse(readFileSync(cachePath, 'utf8')).resolvedFor).toBe('2026-12-04');

      // Next calendar day (even within 24h) -> stale so promo cutoffs re-evaluate.
      currentNow = Date.parse('2026-12-05T01:00:00Z');
      expect(store.isFresh()).toBe(false);
      expect(CACHE_TTL_MS).toBe(24 * 60 * 60 * 1000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('keeps fallback offline, ignores corrupt cache files, and respects abort signals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'duo-credits-fallback-'));
    const corruptPath = join(dir, 'corrupt.json');

    try {
      writeFileSync(corruptPath, JSON.stringify({ version: 2, source: 'unknown' }), 'utf8');
      const now = () => Date.parse('2026-12-04T10:00:00Z');

      const offlineStore = createDuoCreditsStore({
        cachePath: corruptPath,
        now,
        fetchDocs: async () => undefined,
      });

      expect(offlineStore.catalog().source).toBe('fallback');
      expect(await offlineStore.refresh()).toBe(false);
      expect(offlineStore.lookup('duo-chat-opus-5-5')).toEqual({ type: 'flat', credits: 0.741 });

      const controller = new AbortController();

      controller.abort();
      let called = false;
      const abortedStore = createDuoCreditsStore({
        cachePath: join(dir, 'aborted.json'),
        now,
        signal: controller.signal,
        fetchDocs: async () => {
          called = true;
          return SAMPLE_DOCS;
        },
      });

      expect(await abortedStore.refresh()).toBe(false);
      expect(called).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
