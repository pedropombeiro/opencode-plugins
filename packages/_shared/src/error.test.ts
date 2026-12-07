import { describe, expect, test } from 'bun:test';
import { errorMessage } from './error.ts';

describe('errorMessage', () => {
  test('extracts message from Error instances and RPC failure objects', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(
      errorMessage({
        type: 'rpc.internal',
        message: 'Feedback work is already queued or running',
      }),
    ).toBe('Feedback work is already queued or running');
  });

  test('formats objects without message and primitives without producing [object Object]', () => {
    expect(errorMessage({ status: 503 })).toBe('{"status":503}');
    expect(errorMessage({ toString: () => 'custom error' })).toBe('custom error');
    expect(errorMessage('plain failure')).toBe('plain failure');
    expect(errorMessage(undefined)).toBe('undefined');
  });

  test('handles null-prototype, undefined JSON, and circular objects safely', () => {
    const nullProto = Object.assign(Object.create(null), { status: 503 });

    expect(errorMessage(nullProto)).toBe('{"status":503}');
    expect(errorMessage(Object.create(null))).toBe('{}');
    expect(errorMessage({ toJSON: () => undefined })).toBe('Unknown error');

    const circular: Record<string, unknown> = {};

    circular.self = circular;
    expect(errorMessage(circular)).toBe('Unknown error');

    const nullProtoCircular = Object.create(null) as Record<string, unknown>;

    nullProtoCircular.self = nullProtoCircular;
    expect(errorMessage(nullProtoCircular)).toBe('Unknown error');
  });
});
