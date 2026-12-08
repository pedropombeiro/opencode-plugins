import { describe, expect, test } from 'bun:test';
import {
  blockedStatus,
  formatOsc7501,
  formatOsc7501Pairs,
  OSC_7501_MAX_MSG_BYTES,
  sanitizeOsc7501Message,
  waitingDetailMessage,
} from './osc7501.ts';

function decodeBase64(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

describe('sanitizeOsc7501Message', () => {
  test('strips and collapses C0, DEL, and C1 control characters into single spaces', () => {
    expect(sanitizeOsc7501Message('  hello\n\r\t  world\u0000\u001b\u007f\u0085\u009f!  ')).toBe(
      'hello world !',
    );
  });

  test('returns undefined when only whitespace and control characters are present', () => {
    expect(sanitizeOsc7501Message('  \n\t\u0000\u0007\u007f\u009f  ')).toBeUndefined();
    expect(sanitizeOsc7501Message('')).toBeUndefined();
  });

  test('truncates on UTF-8 code-point boundaries without trailing spaces', () => {
    expect(sanitizeOsc7501Message('ééé', 5)).toBe('éé');
    expect(Buffer.byteLength(sanitizeOsc7501Message('ééé', 5)!, 'utf8')).toBe(4);
    expect(sanitizeOsc7501Message('a 🚀 b', 5)).toBe('a');
    expect(sanitizeOsc7501Message('a 🚀 b', 6)).toBe('a 🚀');
    expect(sanitizeOsc7501Message('hello world', 6)).toBe('hello');
  });

  test('caps default length at 200 UTF-8 bytes and hard-caps at 2048 bytes', () => {
    const longAscii = 'a'.repeat(3000);
    const defaultResult = sanitizeOsc7501Message(longAscii)!;
    const maxResult = sanitizeOsc7501Message(longAscii, 5000)!;

    expect(Buffer.byteLength(defaultResult, 'utf8')).toBe(OSC_7501_MAX_MSG_BYTES);
    expect(Buffer.byteLength(maxResult, 'utf8')).toBe(2048);
  });
});

describe('waitingDetailMessage & blockedStatus', () => {
  test('uses permission title and maps reason to kind=permission', () => {
    expect(
      blockedStatus({
        reason: 'permission',
        id: 'per_1',
        type: 'bash',
        title: 'bash: git status',
      }),
    ).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'bash: git status',
    });
  });

  test('falls back to first question header or prompt when title is empty', () => {
    expect(
      waitingDetailMessage({
        reason: 'question',
        title: '   \n',
        questions: [{ header: 'Deploy target', question: 'Which region?', options: [] }],
      }),
    ).toBe('Deploy target');

    expect(
      waitingDetailMessage({
        reason: 'question',
        title: '',
        questions: [{ header: '', question: 'Which region?', options: [] }],
      }),
    ).toBe('Which region?');
  });

  test('omits msg when all candidate fields are empty or control characters', () => {
    expect(
      blockedStatus({
        reason: 'question',
        title: '\t\n',
        questions: [{ header: '', question: '\u0007', options: [] }],
      }),
    ).toEqual({
      state: 'blocked',
      kind: 'question',
    });
  });
});

describe('formatOsc7501', () => {
  test('formats simple states with ST terminator and app=opencode', () => {
    expect(formatOsc7501({ state: 'working' })).toBe('\x1b]7501;state=working:app=opencode\x1b\\');
    expect(formatOsc7501({ state: 'done' })).toBe('\x1b]7501;state=done:app=opencode\x1b\\');
    expect(formatOsc7501({ state: 'error' })).toBe('\x1b]7501;state=error:app=opencode\x1b\\');
    expect(formatOsc7501({ state: 'idle' })).toBe('\x1b]7501;state=idle:app=opencode\x1b\\');
    expect(formatOsc7501({ state: 'clear' })).toBe('\x1b]7501;state=clear\x1b\\');
  });

  test('formats blocked status with base64 UTF-8 msg and omits empty msg', () => {
    const seq = formatOsc7501({
      state: 'blocked',
      kind: 'permission',
      msg: 'Run café 🚀\nnow',
    });
    const prefix = '\x1b]7501;state=blocked:kind=permission:app=opencode:msg=';
    const suffix = '\x1b\\';

    expect(seq.startsWith(prefix)).toBe(true);
    expect(seq.endsWith(suffix)).toBe(true);
    const encoded = seq.slice(prefix.length, -suffix.length);

    expect(encoded).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(decodeBase64(encoded)).toBe('Run café 🚀 now');
    expect(Buffer.byteLength(seq, 'utf8')).toBeLessThan(4096);

    expect(formatOsc7501Pairs({ state: 'blocked', kind: 'question' })).toBe(
      'state=blocked:kind=question:app=opencode',
    );
    expect(formatOsc7501Pairs({ state: 'blocked', kind: 'question', msg: '\n\t' })).toBe(
      'state=blocked:kind=question:app=opencode',
    );
  });
});
