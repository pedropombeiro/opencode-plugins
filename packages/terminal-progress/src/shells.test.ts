import { describe, expect, test } from 'bun:test';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';
import { createShellTracker, isShellEvent, type ShellInfo } from './shells.ts';

function shell(id: string, sessionID?: string, status = 'running'): ShellInfo {
  return { id, status, metadata: sessionID ? { sessionID } : {} } as unknown as ShellInfo;
}

function event(type: string, data: Record<string, unknown>): OpenCodeEvent {
  return { type, data } as unknown as OpenCodeEvent;
}

describe('isShellEvent', () => {
  test('matches only shell lifecycle events', () => {
    expect(isShellEvent(event('shell.created', {}))).toBe(true);
    expect(isShellEvent(event('shell.exited', {}))).toBe(true);
    expect(isShellEvent(event('shell.deleted', {}))).toBe(true);
    expect(isShellEvent(event('session.idle', {}))).toBe(false);
  });
});

describe('createShellTracker', () => {
  test('counts only running shells owned by a visible session', () => {
    const tracker = createShellTracker(() => new Set(['ses_a']));

    expect(tracker.active()).toBe(false);
    expect(tracker.handle(event('shell.created', { info: shell('sh_1', 'ses_b') }))).toBe(true);
    expect(tracker.active()).toBe(false);
    expect(tracker.handle(event('shell.created', { info: shell('sh_2', 'ses_a') }))).toBe(true);
    expect(tracker.active()).toBe(true);
  });

  test('ignores shells without an owner or that are not running', () => {
    const tracker = createShellTracker(() => new Set(['ses_a']));

    expect(tracker.handle(event('shell.created', { info: shell('sh_1') }))).toBe(false);
    expect(tracker.handle(event('shell.created', { info: shell('sh_2', 'ses_a', 'exited') }))).toBe(
      false,
    );
    expect(tracker.active()).toBe(false);
  });

  test('forgets a shell once it exits or is deleted', () => {
    const tracker = createShellTracker(() => new Set(['ses_a']));

    tracker.seed([shell('sh_1', 'ses_a'), shell('sh_2', 'ses_a')]);
    expect(tracker.handle(event('shell.exited', { id: 'sh_1', status: 'running' }))).toBe(false);
    expect(tracker.handle(event('shell.exited', { id: 'sh_1', status: 'killed' }))).toBe(true);
    expect(tracker.active()).toBe(true);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_2' }))).toBe(true);
    expect(tracker.active()).toBe(false);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_2' }))).toBe(false);
    expect(tracker.handle(event('session.idle', {}))).toBe(false);
  });
});
