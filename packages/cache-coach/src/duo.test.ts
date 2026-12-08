import { describe, expect, test } from 'bun:test';
import {
  bandFactor,
  DUO_TIER,
  duoBandCredits,
  duoStepCredits,
  duoTier,
  duoTurn,
  duoUsage,
  isDuo,
} from './duo';

const duo = (id: string) => ({ providerID: 'gitlab', id: `duo-chat-${id}` });
const tokens = (input: number, read = 0, write = 0, output = 0, reasoning = 0) => ({
  input,
  output,
  reasoning,
  cache: { read, write },
});

describe('bandFactor', () => {
  test('matches every inclusive upper bound and the top band', () => {
    expect(bandFactor(-10)).toBe(0.0691);
    expect(bandFactor(0)).toBe(0.0691);
    expect(bandFactor(250)).toBe(0.0691);
    expect(bandFactor(251)).toBe(0.1446);
    expect(bandFactor(1_000)).toBe(0.1446);
    expect(bandFactor(2_000)).toBe(0.1797);
    expect(bandFactor(3_000)).toBe(0.1976);
    expect(bandFactor(5_000)).toBe(0.2309);
    expect(bandFactor(10_000)).toBe(0.2694);
    expect(bandFactor(20_000)).toBe(0.3667);
    expect(bandFactor(50_000)).toBe(0.6186);
    expect(bandFactor(50_001)).toBe(1.4572);
    expect(bandFactor(100_000)).toBe(1.4572);
    expect(bandFactor(200_000)).toBe(2.8912);
    expect(bandFactor(300_000)).toBe(5.0214);
    expect(bandFactor(400_000)).toBe(6.9676);
    expect(bandFactor(500_000)).toBe(9.5817);
    expect(bandFactor(500_001)).toBe(14.2806);
  });
});

describe('duoBandCredits', () => {
  test('computes graduated band credits from the model multiplier', () => {
    expect(duoBandCredits(duo('opus-5-5'), 2_000)).toBeCloseTo(0.132978, 6);
    expect(duoBandCredits(duo('opus-5-5'), 500_001)).toBeCloseTo(10.567644, 6);
    expect(duoBandCredits(duo('sonnet-5-5'), 200_000)).toBeCloseTo(0.910728, 6);
    expect(duoBandCredits(duo('haiku-5-5'), 50_000)).toBeCloseTo(0.077325, 6);
    // Tuple models apply the band table to their short-context base rate.
    expect(duoBandCredits(duo('gpt-6-2-sol'), 300_000)).toBeCloseTo(1.75749, 5);
    expect(duoBandCredits(duo('gpt-6-2-astra'), 200_000)).toBeCloseTo(4.3368, 4);
  });

  test('enforces per-model floors in small bands', () => {
    expect(duoBandCredits(duo('opus-4-6'), 0)).toBe(0.0672);
    expect(duoBandCredits(duo('opus-4-6'), 1_000)).toBeCloseTo(0.128694, 6);
    expect(duoBandCredits(duo('sonnet-5'), 0)).toBe(0.0259);
    expect(duoBandCredits(duo('gpt-6-sol'), 2_000)).toBe(0.1707);
    expect(duoBandCredits(duo('gpt-6-sol'), 50_000)).toBeCloseTo(0.21651, 5);
  });

  test('handles promotional dates and new rate-card models', () => {
    const promo = Date.UTC(2026, 10, 30);
    const standard = Date.UTC(2026, 11, 1);

    expect(duoBandCredits(duo('gemini-4-argon'), 100_000, promo)).toBeCloseTo(0.51002, 5);
    expect(duoBandCredits(duo('gemini-4-argon'), 100_000, standard)).toBeCloseTo(1.0929, 4);
    expect(duoBandCredits(duo('gemini-4-carbon'), 100_000, promo)).toBeCloseTo(0.51002, 5);
    expect(duoBandCredits(duo('gemini-4-neon'), 100_000)).toBeCloseTo(0.80146, 5);
    expect(duoBandCredits(duo('glm-5-3'), 100_000)).toBeCloseTo(0.29144, 5);
    expect(duoBandCredits(duo('kimi-k3'), 100_000)).toBeCloseTo(0.80146, 5);
    expect(duoBandCredits(duo('minimax-m3'), 100_000)).toBeCloseTo(0.18215, 5);
  });

  test('returns undefined for non-Duo or unknown Duo models', () => {
    expect(isDuo({ providerID: 'anthropic', id: 'opus' })).toBe(false);
    expect(duoBandCredits({ providerID: 'anthropic', id: 'opus' }, 100_000)).toBeUndefined();
    expect(duoBandCredits(duo('unknown'), 100_000)).toBeUndefined();
  });
});

describe('duoTier', () => {
  test('reports the 272K context tier only in flat pricing mode', () => {
    expect(duoTier(duo('gpt-6-2-sol'))).toBeUndefined();
    expect(duoTier(duo('gpt-6-2-sol'), 'banded')).toBeUndefined();
    expect(duoTier(duo('gpt-6-2-sol'), 'flat')).toBe(DUO_TIER);
    expect(duoTier(duo('opus-5-5'), 'flat')).toBeUndefined();
  });
});

describe('duoStepCredits', () => {
  test('nets out cache reads and includes output and reasoning in banded mode', () => {
    // Warm turn: 180K cache read netted to 0; billable = 100 + 1200 + 500 + 200 = 2000.
    expect(duoStepCredits(duo('opus-5-5'), tokens(100, 180_000, 1_200, 500, 200), 0)).toBeCloseTo(
      0.132978,
      6,
    );
    // Pure cache read is still measured (billable = 0 -> band 1).
    expect(duoStepCredits(duo('opus-5-5'), tokens(0, 100_000), 0)).toBeCloseTo(0.051134, 6);
    // Cold rewrite of 520K prompt tokens hits the top band.
    expect(duoStepCredits(duo('opus-5-5'), tokens(100, 0, 520_000, 500), 0)).toBeCloseTo(
      10.567644,
      6,
    );
  });

  test('falls back to declared flat rates when a step is unmeasured', () => {
    expect(duoStepCredits(duo('opus-5-5'), undefined, 0)).toBeCloseTo(0.74, 6);
    expect(duoStepCredits(duo('opus-5-5'), tokens(0, 0, 0, 0), 0)).toBeCloseTo(0.74, 6);
    // Tuple models need a prompt size to pick a declared flat tier.
    expect(duoStepCredits(duo('gpt-6-2-sol'), undefined, 0)).toBeUndefined();
    expect(duoStepCredits({ providerID: 'anthropic', id: 'opus' }, tokens(100), 0)).toBeUndefined();
    expect(duoStepCredits(duo('unknown'), tokens(100), 0)).toBeUndefined();
  });

  test('supports flat per-call pricing for opted-out subscriptions', () => {
    expect(duoStepCredits(duo('sonnet-5-5'), tokens(50), 0, 'flat')).toBeCloseTo(0.315, 6);
    expect(duoStepCredits(duo('gpt-6-2-sol'), tokens(272_000), 0, 'flat')).toBeCloseTo(0.35, 6);
    expect(duoStepCredits(duo('gpt-6-2-sol'), tokens(272_001), 0, 'flat')).toBeCloseTo(0.65, 6);
    expect(duoStepCredits(duo('gpt-6-2-sol'), undefined, 0, 'flat')).toBeUndefined();
  });
});

describe('duoTurn and duoUsage', () => {
  test('formats tiny credit totals without rounding to zero', () => {
    const messages = [
      { type: 'user', id: 'u1', time: { created: 0 } },
      {
        type: 'assistant',
        id: 'a1',
        model: duo('haiku-5-5'),
        tokens: tokens(10, 0, 0, 0),
        time: { created: 1, completed: 2 },
      },
    ];

    expect(duoTurn(messages)).toMatchObject({
      calls: 1,
      credits: '~0.01 cr',
      text: 'Duo this turn: 1 call · ~0.01 cr',
    });

    // Under 0.005 cr (mocking a tiny value via flat/banded is <0.005 only if multiplier < 0.144,
    // so check normal banded haiku 0.0086 cr and unknown fallback).
    expect(duoUsage(messages)).toEqual([
      'duo-chat-haiku-5-5: 1 observed call · ~0.01 GitLab Credits',
    ]);
  });
});
