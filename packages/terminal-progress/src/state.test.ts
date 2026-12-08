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
  test('retains only active sessions so error and done do not stick across turns', () => {
    const pane = createPaneState();

    expect(pane.activeStatus()).toBeUndefined();

    // Session B fails while session A is working; A finishing later emits done, not stale error
    expect(pane.setWorking('ses_a')).toEqual({ state: 'working' });
    expect(pane.setWorking('ses_b')).toEqual({ state: 'working' });
    expect(pane.finish('ses_b', { state: 'error' })).toEqual({ state: 'working' });
    expect(pane.finish('ses_a', { state: 'done' })).toEqual({ state: 'done' });
    expect(pane.activeStatus()).toBeUndefined();

    // Starting and interrupting a later session emits idle, not stale done
    expect(pane.setWorking('ses_b')).toEqual({ state: 'working' });
    expect(pane.finish('ses_b', { state: 'idle' })).toEqual({ state: 'idle' });

    // A single session failing emits error and leaves no active sessions behind
    expect(pane.setWorking('ses_c')).toEqual({ state: 'working' });
    expect(pane.finish('ses_c', { state: 'error' })).toEqual({ state: 'error' });
    expect(pane.activeStatus()).toBeUndefined();
  });

  test('prioritizes blocked over working and falls back across multiple sessions', () => {
    const pane = createPaneState();

    expect(pane.setWorking('ses_a')).toEqual({ state: 'working' });
    expect(
      pane.addWait('ses_a', 'per_1', { state: 'blocked', kind: 'permission', msg: 'First' }),
    ).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });

    // Sibling starting and finishing does not override blocked
    expect(pane.setWorking('ses_b')).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });
    expect(pane.finish('ses_b', { state: 'done' })).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });

    // Most recently blocked session wins and falls back when it resumes working
    expect(
      pane.addWait('ses_b', 'frm_2', { state: 'blocked', kind: 'question', msg: 'Second' }),
    ).toEqual({
      state: 'blocked',
      kind: 'question',
      msg: 'Second',
    });
    expect(pane.setWorking('ses_b')).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });
  });

  test('tracks multiple pending waits on one session and falls back when the newest resolves', () => {
    const pane = createPaneState();

    expect(
      pane.addWait('ses_a', 'per_1', { state: 'blocked', kind: 'permission', msg: 'First' }),
    ).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });
    expect(
      pane.addWait('ses_a', 'per_2', { state: 'blocked', kind: 'permission', msg: 'Second' }),
    ).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'Second',
    });

    // Resolving per_2 first falls back to per_1
    expect(pane.resolveWait('ses_a', 'per_2')).toEqual({
      state: 'blocked',
      kind: 'permission',
      msg: 'First',
    });

    // Resolving unknown wait is a no-op
    expect(pane.resolveWait('ses_a', 'per_missing')).toBeUndefined();

    // Resolving the last wait transitions back to working
    expect(pane.resolveWait('ses_a', 'per_1')).toEqual({ state: 'working' });
  });

  test('prunes hidden sessions and clears to idle only when active sessions were removed', () => {
    const pane = createPaneState();

    // Pruning when empty does not emit anything
    expect(pane.prune(new Set(['ses_a']))).toEqual({ removed: [], status: undefined });

    pane.addWait('ses_a', 'per_1', { state: 'blocked', kind: 'permission', msg: 'Hidden' });
    pane.setWorking('ses_b');

    // Removing ses_a falls back to still-visible working session ses_b
    expect(pane.prune(new Set(['ses_b']))).toEqual({
      removed: ['ses_a'],
      status: { state: 'working' },
    });

    // Removing ses_b leaves no active sessions and reports idle
    expect(pane.prune(new Set())).toEqual({
      removed: ['ses_b'],
      status: { state: 'idle' },
    });
  });
});
