import { describe, expect, test } from 'bun:test';
import {
  createModelSwitchWatcher,
  FALLBACK_RATES,
  findModel,
  formatCostToast,
  formatCredits,
  formatDuoCreditsToast,
  formatPrice,
  lookupDuoRate,
  normalizeDuoModelKey,
} from './pricing.ts';

describe('pricing helpers', () => {
  test('findModel prefers exact id over modelID fallback', () => {
    const models = [
      { providerID: 'p', id: 'alias', modelID: 'target', name: 'By modelID' },
      { providerID: 'p', id: 'target', modelID: 'other', name: 'By id' },
    ];

    expect(findModel(models, 'p', 'target')?.name).toBe('By id');
    expect(findModel([models[0]], 'p', 'target')?.name).toBe('By modelID');
    expect(findModel(undefined, 'p', 'target')).toBeUndefined();
  });

  test('formatCostToast supports multiline and inline layouts', () => {
    const cost = { input: 2, output: 10, cache: { read: 0.1, write: 0 } };

    expect(formatCostToast('Neon', cost, 'multiline')).toEqual({
      title: 'Neon · $/1M tokens',
      message: 'input       $2\noutput      $10\ncache read  $0.1',
    });
    expect(formatCostToast('Neon', cost, 'inline')).toEqual({
      title: 'Neon · $/1M tokens',
      message: 'input $2 · output $10 · cache read $0.1',
    });
  });

  test('formatDuoCreditsToast supports inline and tiered formats', () => {
    expect(formatDuoCreditsToast('Opus', { type: 'flat', credits: 0.741 }, 'inline')).toEqual({
      title: 'Opus · Duo credits/call',
      message: 'per call 0.741 cr',
    });
    expect(
      formatDuoCreditsToast(
        'Astra',
        {
          type: 'tiered',
          tiers: [
            { tokenLimit: 1_000_000, credits: 1.5 },
            { tokenLimit: null, credits: 2.5 },
          ],
        },
        'inline',
      ),
    ).toEqual({
      title: 'Astra · Duo credits/call',
      message: '≤1M 1.5 cr · >1M 2.5 cr',
    });
    expect(
      formatDuoCreditsToast(
        'Custom',
        {
          type: 'tiered',
          tiers: [
            { tokenLimit: 1234, credits: 1 },
            { tokenLimit: null, credits: 2 },
          ],
        },
        'inline',
      ).message,
    ).toBe('≤1234 1 cr · >1234 2 cr');
    expect(
      formatDuoCreditsToast(
        'OpenEnded',
        { type: 'tiered', tiers: [{ tokenLimit: null, credits: 2 }] },
        'inline',
      ).message,
    ).toBe('long ctx 2 cr');
    expect(formatDuoCreditsToast('Unknown', undefined, 'inline')).toEqual({
      title: 'Unknown',
      message: 'No Duo credit data available',
    });
  });

  test('lookupDuoRate normalizes model IDs and handles invalid keys', () => {
    expect(lookupDuoRate(FALLBACK_RATES, 'duo-chat-gpt-6-2-astra')).toEqual(
      FALLBACK_RATES['gpt-6-2-astra'],
    );
    expect(lookupDuoRate(FALLBACK_RATES, 'self-hosted-model')).toBeUndefined();
    expect(normalizeDuoModelKey('')).toBeUndefined();
    expect(formatPrice(0.125)).toBe('$0.13');
    expect(formatCredits(0.5)).toBe('0.5 cr');
  });

  test('createModelSwitchWatcher ignores initial selection, session changes, and same-model updates', () => {
    const calls: string[] = [];
    const watch = createModelSwitchWatcher((sessionKey, model) => {
      calls.push(`${sessionKey}:${model.providerID}/${model.modelID}`);
    });

    watch('s1', { providerID: 'p', modelID: 'a' });
    watch('s1', { providerID: 'p', modelID: 'a' });
    watch('s2', { providerID: 'p', modelID: 'b' });
    watch('s2', { providerID: 'p', modelID: 'c' });
    watch(undefined, undefined);
    watch('s2', { providerID: 'p', modelID: 'd' });

    expect(calls).toEqual(['s2:p/c']);
  });
});
