import { describe, expect, test } from 'bun:test';
import { missingSession } from './status-server-helpers';

describe('missingSession', () => {
  test('matches SessionNotFoundError tags, Error messages, strings, and RPC failure messages', () => {
    expect(missingSession({ _tag: 'SessionNotFoundError' })).toBe(true);
    expect(missingSession(new Error('Session not found: ses_123'))).toBe(true);
    expect(missingSession('Session not found')).toBe(true);
    expect(missingSession({ type: 'rpc.internal', message: 'Session not found' })).toBe(true);
  });

  test('ignores unrelated objects even when nested fields mention session not found', () => {
    expect(missingSession({ status: 503, request: { title: 'Session not found' } })).toBe(false);
    expect(missingSession(Object.create(null))).toBe(false);
    expect(missingSession(undefined)).toBe(false);
  });
});
