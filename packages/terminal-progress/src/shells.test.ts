import { describe, expect, test } from 'bun:test';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';
import {
  createShellSync,
  createShellTracker,
  isShellEvent,
  visibleShellLocations,
  type ShellInfo,
  type ShellLocation,
} from './shells.ts';

function shell(id: string, sessionID?: string, status = 'running'): ShellInfo {
  return { id, status, metadata: sessionID ? { sessionID } : {} } as unknown as ShellInfo;
}

function event(type: string, data: Record<string, unknown>): OpenCodeEvent {
  return { type, data } as unknown as OpenCodeEvent;
}

function createQueue() {
  let pending = Promise.resolve();

  return {
    runQueued(action: () => Promise<void>): void {
      const next = pending.then(action);

      pending = next.catch(() => {});
    },
    async flush(): Promise<void> {
      await Bun.sleep(5);
      await pending;
    },
  };
}

describe('isShellEvent', () => {
  test('matches only shell lifecycle events', () => {
    expect(isShellEvent(event('shell.created', {}))).toBe(true);
    expect(isShellEvent(event('shell.exited', {}))).toBe(true);
    expect(isShellEvent(event('shell.deleted', {}))).toBe(true);
    expect(isShellEvent(event('session.idle', {}))).toBe(false);
  });
});

describe('visibleShellLocations', () => {
  test('deduplicates default and worktree session locations', () => {
    const context = {
      data: {
        location: { default: () => ({ directory: '/repo' }) },
        session: {
          get: (sessionID: string) => {
            switch (sessionID) {
              case 'ses_default':
                return { location: { directory: '/repo' } };
              case 'ses_wt_a':
              case 'ses_wt_a2':
                return { location: { directory: '/wt/a' } };
              case 'ses_wt_b':
                return { location: { directory: '/wt/b' } };
              default:
                return undefined;
            }
          },
        },
      },
    } as unknown as Parameters<typeof visibleShellLocations>[0];

    expect(
      visibleShellLocations(
        context,
        new Set(['ses_default', 'ses_wt_a', 'ses_wt_a2', 'ses_wt_b', 'ses_missing']),
      ),
    ).toEqual([undefined, { directory: '/wt/a' }, { directory: '/wt/b' }]);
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
    expect(tracker.active(new Set(['ses_b']))).toBe(true);
    expect(tracker.active(new Set(['ses_c']))).toBe(false);
  });

  test('ignores shells without an owner or that are not running', () => {
    const tracker = createShellTracker(() => new Set(['ses_a']));

    expect(tracker.handle(event('shell.created', { info: shell('sh_1') }))).toBe(false);
    expect(tracker.handle(event('shell.created', { info: shell('sh_2', 'ses_a', 'exited') }))).toBe(
      false,
    );
    expect(tracker.active()).toBe(false);
  });

  test('merges running shells without clearing existing ones and respects ignore set', () => {
    const tracker = createShellTracker(() => new Set(['ses_a', 'ses_b']));

    tracker.seed([shell('sh_1', 'ses_a')]);
    expect(tracker.merge([shell('sh_2', 'ses_b'), shell('sh_3', 'ses_b')], new Set(['sh_3']))).toBe(
      true,
    );
    expect(tracker.merge([shell('sh_4', 'ses_b', 'exited')])).toBe(false);
    expect(tracker.active(new Set(['ses_a']))).toBe(true);
    expect(tracker.active(new Set(['ses_b']))).toBe(true);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_2' }))).toBe(true);
    expect(tracker.active(new Set(['ses_b']))).toBe(false);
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

describe('createShellSync', () => {
  test('ignores shells that exit or are deleted while sync is in flight', async () => {
    let resolveSync!: () => void;
    const queue = createQueue();
    let changes = 0;
    const visible = new Set(['ses_a']);
    const tracker = createShellTracker(() => visible);
    const context = {
      data: {
        shell: {
          list: () => [
            shell('sh_exited', 'ses_a'),
            shell('sh_deleted', 'ses_a'),
            shell('sh_alive', 'ses_a'),
          ],
          sync: () =>
            new Promise<void>((resolve) => {
              resolveSync = resolve;
            }),
        },
        session: { get: () => undefined },
      },
    } as unknown as Parameters<typeof createShellSync>[0]['context'];

    const shellSync = createShellSync({
      context,
      tracker,
      visible: () => visible,
      runQueued: queue.runQueued,
      onChange: () => {
        changes += 1;
      },
    });

    shellSync.syncLocations([undefined, undefined]);
    shellSync.handleEvent(event('shell.exited', { id: 'sh_alive', status: 'running' }));
    shellSync.handleEvent(event('shell.exited', { id: 'sh_exited', status: 'exited' }));
    shellSync.handleEvent(event('shell.deleted', { id: 'sh_deleted' }));
    shellSync.handleEvent(event('session.idle', {}));
    resolveSync();
    await queue.flush();

    expect(changes).toBe(1);
    expect(tracker.active()).toBe(true);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_alive' }))).toBe(true);
    expect(tracker.active()).toBe(false);
  });

  test('retries a location after a failed sync', async () => {
    let attempts = 0;
    const queue = createQueue();
    const visible = new Set(['ses_a']);
    const tracker = createShellTracker(() => visible);
    const context = {
      data: {
        shell: {
          list: () => [shell('sh_1', 'ses_a')],
          sync: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('offline');
          },
        },
        session: { get: () => undefined },
      },
    } as unknown as Parameters<typeof createShellSync>[0]['context'];

    const shellSync = createShellSync({
      context,
      tracker,
      visible: () => visible,
      runQueued: queue.runQueued,
      onChange: () => {},
    });

    shellSync.syncLocations([undefined]);
    await queue.flush();
    expect(tracker.active()).toBe(false);

    shellSync.syncLocations([undefined]);
    await queue.flush();
    expect(tracker.active()).toBe(true);
  });

  test('refresh replays in-flight events, discards stale syncs, and syncs newly visible locations', async () => {
    let resolveStale!: () => void;
    let resolveRefresh!: () => void;
    const queue = createQueue();
    const visible = new Set(['ses_a']);
    const invalidated: (ShellLocation | undefined)[] = [];
    const syncedDirs: string[] = [];
    const shellsByDir: Record<string, ShellInfo[]> = {
      '': [shell('sh_old', 'ses_a')],
      '/wt/new': [shell('sh_wt', 'ses_b')],
    };
    const tracker = createShellTracker(() => visible);
    const context = {
      data: {
        shell: {
          list: (loc?: ShellLocation) => shellsByDir[loc?.directory ?? ''] ?? [],
          invalidate: (loc?: ShellLocation) => invalidated.push(loc),
          sync: (loc?: ShellLocation) => {
            const dir = loc?.directory ?? '';

            syncedDirs.push(dir);
            if (dir === '' && syncedDirs.length === 1) {
              return new Promise<void>((resolve) => {
                resolveStale = resolve;
              });
            }

            if (dir === '' && syncedDirs.length === 2) {
              return new Promise<void>((resolve) => {
                resolveRefresh = resolve;
              });
            }

            return Promise.resolve();
          },
        },
        session: {
          get: (sessionID: string) =>
            sessionID === 'ses_b' ? { location: { directory: '/wt/new' } } : undefined,
        },
      },
    } as unknown as Parameters<typeof createShellSync>[0]['context'];

    const shellSync = createShellSync({
      context,
      tracker,
      visible: () => visible,
      runQueued: queue.runQueued,
      onChange: () => {},
    });

    tracker.seed([shell('sh_stale', 'ses_a')]);
    shellSync.syncLocations([undefined]);
    shellsByDir[''] = [];
    shellSync.refresh([undefined]);
    shellSync.handleEvent(event('shell.created', { info: shell('sh_live', 'ses_a') }));
    visible.add('ses_b');

    resolveStale();
    await queue.flush();
    resolveRefresh();
    await queue.flush();
    await queue.flush();

    expect(invalidated).toEqual([undefined]);
    expect(syncedDirs).toEqual(['', '', '/wt/new']);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_stale' }))).toBe(false);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_live' }))).toBe(true);
    expect(tracker.handle(event('shell.deleted', { id: 'sh_wt' }))).toBe(true);
    expect(tracker.active()).toBe(false);
  });

  test('refresh keeps tracked shells when a location sync rejects and no-ops without shell api or after stop', async () => {
    const queue = createQueue();
    const visible = new Set(['ses_a']);
    const tracker = createShellTracker(() => visible);
    const failingContext = {
      data: {
        shell: {
          list: () => [],
          sync: async () => {
            throw new Error('boom');
          },
        },
        session: { get: () => undefined },
      },
    } as unknown as Parameters<typeof createShellSync>[0]['context'];

    tracker.seed([shell('sh_keep', 'ses_a')]);
    const failingSync = createShellSync({
      context: failingContext,
      tracker,
      visible: () => visible,
      runQueued: queue.runQueued,
      onChange: () => {},
    });

    failingSync.refresh([undefined]);
    await queue.flush();
    expect(tracker.active()).toBe(true);

    failingSync.stop();
    failingSync.syncLocations([undefined]);
    failingSync.refresh([undefined]);

    const missingApiContext = {
      data: { session: { get: () => undefined } },
    } as unknown as Parameters<typeof createShellSync>[0]['context'];

    const noopSync = createShellSync({
      context: missingApiContext,
      tracker,
      visible: () => visible,
      runQueued: queue.runQueued,
      onChange: () => {},
    });

    noopSync.syncLocations([undefined]);
    noopSync.refresh([undefined]);
    expect(tracker.active()).toBe(true);
  });
});
