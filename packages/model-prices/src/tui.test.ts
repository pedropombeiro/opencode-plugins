import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin/tui';
import { createDuoCreditsStore } from './duo-credits.ts';
import defaultPlugin, { createModelPricesPlugin, formatPrice } from './tui.ts';

const TEST_DOCS = `
## Credit multipliers

### Premium models

| Model | Calls with one credit |
|-------|-----------------------|
| \`claude-opus-5.5\` | 1.35 |
| \`gpt-6.2-astra\`[^short-context-window] | 0.67 |
| \`gpt-6.2-astra\`[^long-context-window] | 0.38 |
| \`brand-new-model\` | 2.0 |

[^short-context-window]: Short context window of up to 272,000 tokens.
[^long-context-window]: Long context window of more than 272,000 tokens.
`;

describe('formatPrice', () => {
  test('formats nullish, fractional, and large USD values', () => {
    expect(formatPrice(undefined)).toBe('$0');
    expect(formatPrice(null)).toBe('$0');
    expect(formatPrice(0.1)).toBe('$0.1');
    expect(formatPrice(2.5)).toBe('$2.5');
    expect(formatPrice(2)).toBe('$2');
    expect(formatPrice(10)).toBe('$10');
    expect(formatPrice(15.75)).toBe('$16');
  });
});

describe('createModelPricesPlugin', () => {
  test('exports plugin definition with opencode-model-prices id', () => {
    expect(defaultPlugin.id).toBe('opencode-model-prices');
  });

  test('shows Duo credits for gitlab/* models and USD token prices for non-Duo models', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'model-prices-tui-'));
    const cachePath = join(dir, 'duo-credits.json');
    try {
      let resolveDocs!: (value: string | undefined) => void;
      const docsPromise = new Promise<string | undefined>((resolve) => {
        resolveDocs = resolve;
      });

      let effect: (() => void) | undefined;
      let disposed = false;
      let aborted = false;

      const plugin = createModelPricesPlugin({
        createRoot: ((fn: (dispose: () => void) => () => void) =>
          fn(() => {
            disposed = true;
          })) as never,
        createEffect: ((run: () => void) => {
          effect = run;
          run();
        }) as never,
        createStore: ({ signal } = {}) => {
          signal?.addEventListener('abort', () => {
            aborted = true;
          });
          return createDuoCreditsStore({
            cachePath,
            signal,
            now: () => Date.parse('2026-12-04T12:00:00Z'),
            fetchDocs: () => docsPromise,
          });
        },
      });

      let current: { providerID?: string; modelID?: string } | undefined = {
        providerID: 'google-vertex',
        modelID: 'gemini-4-neon',
      };
      const toasts: Array<{
        title?: string;
        message: string;
        variant?: string;
        duration?: number;
      }> = [];
      let syncCalls = 0;
      const models = [
        {
          providerID: 'google-vertex',
          modelID: 'gemini-4-neon',
          name: 'Gemini 4 Neon',
          cost: [{ input: 2, output: 10, cache: { read: 0.1 } }],
        },
        {
          providerID: 'openai',
          modelID: 'unknown-cost-model',
          name: 'Unknown Cost Model',
        },
        {
          providerID: 'gitlab',
          modelID: 'duo-chat-opus-5-5',
          name: 'Agentic Chat (Claude Opus 5.5)',
          cost: [{ input: 4, output: 20, cache: { read: 0.2, write: 5 } }],
        },
        {
          providerID: 'gitlab',
          modelID: 'duo-chat-gpt-6-2-astra',
          name: 'Agentic Chat (GPT-6.2 Astra)',
          cost: [{ input: 8, output: 40, cache: { read: 0.4, write: 10 } }],
        },
        {
          providerID: 'gitlab',
          modelID: 'duo-chat-brand-new-model',
          name: 'Agentic Chat (Brand New)',
          cost: [{ input: 1, output: 5 }],
        },
      ];

      const cleanup = (await plugin.setup({
        location: { directory: '/repo' },
        ui: {
          model: { current: () => current },
          toast: { show: (toast: (typeof toasts)[number]) => toasts.push(toast) },
        },
        data: {
          location: {
            default: () => ({ directory: '/repo' }),
            model: {
              list: () => models,
              sync: async () => {
                syncCalls += 1;
              },
            },
          },
        },
      } as unknown as Plugin.Context)) as () => void;

      // Initial non-Duo model shows $/1M tokens.
      expect(toasts.at(-1)).toEqual({
        title: 'Gemini 4 Neon · $/1M tokens',
        message: 'input       $2\noutput      $10\ncache read  $0.1',
        variant: 'info',
        duration: 5000,
      });

      // Missing model/provider does nothing.
      const countBeforeEmpty = toasts.length;
      current = undefined;
      effect!();
      expect(toasts.length).toBe(countBeforeEmpty);

      // Non-Duo model without pricing triggers model sync.
      current = { providerID: 'openai', modelID: 'unknown-cost-model' };
      effect!();
      expect(toasts.at(-1)).toEqual({
        title: 'Unknown Cost Model',
        message: 'No pricing data available',
        variant: 'info',
        duration: 5000,
      });
      expect(syncCalls).toBe(1);

      // Flat Duo model shows only Duo credits (never USD prices) immediately from fallback.
      current = { providerID: 'gitlab', modelID: 'duo-chat-opus-5-5' };
      effect!();
      expect(toasts.at(-1)).toEqual({
        title: 'Agentic Chat (Claude Opus 5.5) · Duo credits/call',
        message: 'per call    0.741 cr',
        variant: 'info',
        duration: 5000,
      });

      // Variant-only change (same providerID/modelID) does not re-toast.
      const countBefore = toasts.length;
      effect!();
      expect(toasts.length).toBe(countBefore);

      // Tiered Duo model shows short and long context credit rates.
      current = { providerID: 'gitlab', modelID: 'duo-chat-gpt-6-2-astra' };
      effect!();
      expect(toasts.at(-1)).toEqual({
        title: 'Agentic Chat (GPT-6.2 Astra) · Duo credits/call',
        message: '≤272k       1.493 cr\n>272k       2.632 cr',
        variant: 'info',
        duration: 5000,
      });

      // Unknown Duo model toasts missing message immediately, then updates once refresh resolves.
      current = { providerID: 'gitlab', modelID: 'duo-chat-brand-new-model' };
      effect!();
      expect(toasts.at(-1)).toEqual({
        title: 'Agentic Chat (Brand New)',
        message: 'No Duo credit data available',
        variant: 'info',
        duration: 5000,
      });

      resolveDocs(TEST_DOCS);
      await Bun.sleep(10);
      expect(toasts.at(-1)).toEqual({
        title: 'Agentic Chat (Brand New) · Duo credits/call',
        message: 'per call    0.5 cr',
        variant: 'info',
        duration: 5000,
      });

      cleanup();
      expect(disposed).toBe(true);
      expect(aborted).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
