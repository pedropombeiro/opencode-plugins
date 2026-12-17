import { describe, expect, test } from 'bun:test';
import { errorMessage, errorDetail } from './error.ts';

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

describe('errorDetail', () => {
  test('passes through errors that carry a message', () => {
    expect(errorDetail(new Error('boom'))).toBe('boom');
    expect(
      errorDetail({
        type: 'rpc.internal',
        message: 'Feedback work is already queued or running',
      }),
    ).toBe('Feedback work is already queued or running');
  });

  test('describes an Error without a message by its type name', () => {
    expect(errorDetail(new Error(''))).toBe('Error with no message');
    expect(errorDetail(new TypeError(''))).toBe('TypeError with no message');
  });

  test('describes an empty string', () => {
    expect(errorDetail('')).toBe('empty string');
  });

  test('describes objects with an empty message by shape, tag, and type', () => {
    expect(errorDetail({ message: '' })).toBe('Object with no message');
    expect(errorDetail({ message: '', type: 'rpc.unavailable' })).toBe(
      'Object with no message; type=rpc.unavailable',
    );
    expect(
      errorDetail({ message: '', _tag: 'SessionNotFoundError', url: 'https://example.com/pr/1' }),
    ).toBe('Object with no message; tag=SessionNotFoundError; url');
  });

  test('describes null-prototype objects without a constructor name', () => {
    const nullProto = Object.assign(Object.create(null), { message: '' });

    expect(errorDetail(nullProto)).toBe('object with no message');
  });

  test('describes unserializable objects and other primitives', () => {
    const circular: Record<string, unknown> = { message: '' };

    circular.self = circular;
    expect(errorDetail(circular)).toBe('Object with no message; self');
    expect(errorDetail({ toJSON: () => undefined })).toBe('Object with no message; toJSON');
    expect(errorDetail(42)).toBe('42');
  });
});
