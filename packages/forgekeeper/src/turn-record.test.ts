import type { Plugin } from '@opencode/plugin';
import { expect, test } from 'bun:test';
import { compactedTurn, forgetTurn, pruneTurns, recordTurn } from './turn-record';

const checkpoint = { id: 'compaction', type: 'compaction', time: { created: 30 } };

function fixture() {
  const state = {
    messages: [{ id: 'user', type: 'user', time: { created: 20 } }],
    idle: 10,
    sessionUnavailable: false,
    storageUnavailable: false,
  };
  const records = new Map<string, unknown>();
  const ctx = {
    session: {
      context: async () => state.messages,
      get: async () => {
        if (state.sessionUnavailable) throw new Error('session unavailable');
        return { time: { idle: state.idle } };
      },
    },
    storage: {
      get: async (key: string) => {
        if (state.storageUnavailable) throw new Error('storage unavailable');
        return records.get(key);
      },
      set: async (key: string, value: unknown) => void records.set(key, value),
      remove: async (key: string) => void records.delete(key),
    },
  } as unknown as Plugin.Context;

  return { ctx, state, records };
}

test('cannot confirm an ordinary compacted turn if session or storage lookup fails', async () => {
  const { ctx, state } = fixture();

  await recordTurn(ctx, 'one', () => 29);
  expect(await compactedTurn(ctx, 'one', [checkpoint])).toEqual({ id: 'user', forgekeeper: false });
  state.sessionUnavailable = true;
  expect(await compactedTurn(ctx, 'one', [checkpoint])).toBeUndefined();
  state.sessionUnavailable = false;
  state.storageUnavailable = true;
  expect(await compactedTurn(ctx, 'one', [checkpoint])).toBeUndefined();
});

test('rejects a turn record that predates the last idle boundary', async () => {
  const { ctx, state } = fixture();

  await recordTurn(ctx, 'one', () => 21);
  state.idle = 25;
  expect(await compactedTurn(ctx, 'one', [checkpoint])).toBeUndefined();
});

test('carries a delivered summary across repeated compactions', async () => {
  const { ctx, state } = fixture();
  const id = 'msg_forgekeeper_summary_test';

  state.messages.push({ id, type: 'synthetic', time: { created: 25 } });
  await recordTurn(ctx, 'one', () => 29);
  state.messages = [checkpoint];
  await recordTurn(ctx, 'one', () => 35);
  const second = { ...checkpoint, id: 'second', time: { created: 36 } };

  expect(await compactedTurn(ctx, 'one', [second])).toEqual({ id, forgekeeper: true });
});

test('retiring a summary does not delete a newer turn record', async () => {
  const { ctx } = fixture();

  await recordTurn(ctx, 'one', () => 29);
  await forgetTurn(ctx, 'one', 'msg_forgekeeper_summary_previous');
  expect(await compactedTurn(ctx, 'one', [checkpoint])).toEqual({ id: 'user', forgekeeper: false });
});

test('prunes expired turn records and keeps recent ones', async () => {
  const { ctx, records } = fixture();
  const now = 10 * 24 * 60 * 60_000;

  await recordTurn(ctx, 'expired', () => 29);
  await recordTurn(ctx, 'recent', () => now - 1);
  await pruneTurns(
    ctx,
    async (prefix) => {
      expect(prefix).toBe('status/turns/');
      return [...records].map(([key, value]) => ({ key, value }));
    },
    now,
  );
  expect([...records.keys()]).toEqual(['status/turns/recent']);
});
