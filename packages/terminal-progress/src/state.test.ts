import { describe, expect, test } from 'bun:test';
import { createPaneState, osc94Code } from './state.ts';

describe('osc94Code', () => {
  test('maps pane session states to OSC 9;4 progress codes', () => {
    expect(osc94Code('blocked')).toBe('4;50');
    expect(osc94Code('working')).toBe('3');
    expect(osc94Code('error')).toBe('2');
    expect(osc94Code('done')).toBe('0');
    expect(osc94Code('idle')).toBe('0');
  });
});

describe('createPaneState', () => {
  test('aggregates multiple sessions by priority blocked > working > error > done > idle', () => {
    const pane = createPaneState();

    expect(pane.current()).toEqual({ state: 'idle' });
    expect(pane.set('ses_a', { state: 'done' })).toEqual({ state: 'done' });
    expect(pane.set('ses_b', { state: 'error' })).toEqual({ state: 'error' });
    expect(pane.set('ses_c', { state: 'working' })).toEqual({ state: 'working' });
    expect(pane.set('ses_d', { state: 'blocked', kind: 'permission', msg: 'bash: ls' })).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'bash: ls',
    });

    // Lower-priority updates do not override higher-priority active sessions
    expect(pane.set('ses_c', { state: 'done' })).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'bash: ls',
    });

    // Clearing blocked falls back to error, then done, then idle
    expect(pane.set('ses_d', { state: 'idle' })).toEqual({ state: 'error' });
    expect(pane.set('ses_b', { state: 'idle' })).toEqual({ state: 'done' });
    expect(pane.set('ses_a', { state: 'idle' })).toEqual({ state: 'done' });
    expect(pane.set('ses_c', { state: 'idle' })).toEqual({ state: 'idle' });
  });

  test('prefers the most recently updated blocked session and falls back when it resolves', () => {
    const pane = createPaneState();

    expect(pane.set('ses_a', { state: 'blocked', kind: 'permission', msg: 'First' })).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });
    expect(pane.set('ses_b', { state: 'blocked', kind: 'question', msg: 'Second' })).toEqual({
      state: 'blocked',
      kind: 'question',
      msg: 'Second',
    });
    expect(pane.set('ses_b', { state: 'working' })).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });
  });
});
