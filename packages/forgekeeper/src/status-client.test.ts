import { describe, expect, test } from 'bun:test';
import { HOME, type Output } from './rpc';
import { createStatusClient } from './status-client';
import type { Snapshot } from './store';
import { deferred, flush } from './testing';

const found = (iid: string): Snapshot => ({
  loading: false,
  lookup: { kind: 'found', requests: [{ iid } as never] },
});

function harness() {
  const watches: { directory: string; keys: string[]; visible?: string }[] = [];
  const enabled = new Map<string, boolean>();
  const statuses = new Map<string, Record<string, Snapshot>>();
  const released: string[] = [];
  let failing = false;
  const timers: (() => void)[] = [];
  const client = createStatusClient({
    clientID: 'cli',
    watch: async (directory, input) => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
      if (failing) throw { type: 'rpc.internal', message: 'plugin reloading' };
      watches.push({
        directory,
        keys: input.keys,
        ...(input.visible === undefined ? {} : { visible: input.visible }),
      });
      return { enabled: enabled.get(directory) ?? true, statuses: statuses.get(directory) ?? {} };
    },
    refresh: async (directory, key) => ({
      enabled: enabled.get(directory) ?? true,
      snapshot: statuses.get(directory)?.[key] ?? { loading: false },
    }),
    release: async (directory) => void released.push(directory),
    onChange: () => {},
    setTimer: (callback) => timers.push(callback),
    clearTimer: () => {},
  });

  return {
    client,
    watches,
    enabled,
    statuses,
    released,
    timers,
    fail: (value: boolean) => void (failing = value),
    settle: () => flush(),
  };
}

describe('createStatusClient', () => {
  test('does not retry or publish an in-flight failure after disposal', async () => {
    const pending = deferred<Output<'watch'>>();
    let changes = 0;
    const timers: (() => void)[] = [];
    const client = createStatusClient({
      clientID: 'old',
      watch: () => pending.promise,
      refresh: async () => ({ enabled: true, snapshot: { loading: false } }),
      release: async () => {},
      onChange: () => changes++,
      setTimer: (callback) => timers.push(callback),
    });

    client.show({ directory: '/repo', key: 'one' });
    await flush();
    client.dispose();
    pending.reject(new Error('server stopped'));
    await flush();
    expect(changes).toBe(0);
    expect(timers).toEqual([]);
  });

  test("moves a session's lease when the session moves to another directory", async () => {
    const app = harness();

    app.statuses.set('/a', { ses_1: found('1') });
    app.client.show({ directory: '/a', key: 'ses_1' });
    await app.settle();
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual(found('1'));

    // The footer hides the old place and shows the new one in one change.
    app.client.hide({ directory: '/a', key: 'ses_1' });
    app.client.show({ directory: '/b', key: 'ses_1' });
    await app.settle();
    expect(app.watches.slice(1)).toEqual([
      { directory: '/a', keys: [] },
      { directory: '/b', keys: ['ses_1'], visible: 'ses_1' },
    ]);
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual({ loading: false });
    expect(app.client.hasShown('ses_1')).toBe(true);

    // Later heartbeats renew only the new directory's lease.
    app.watches.length = 0;
    app.client.heartbeat();
    await app.settle();
    expect(app.watches).toEqual([
      { directory: '/a', keys: [] },
      { directory: '/b', keys: ['ses_1'], visible: 'ses_1' },
    ]);
  });

  test('transfers visible and hidden session leases via move() and ignores unshown or unchanged moves', async () => {
    const app = harness();

    app.statuses.set('/a', { ses_1: found('1'), ses_2: found('2') });
    app.client.show({ directory: '/a', key: 'ses_1' });
    app.client.show({ directory: '/a', key: 'ses_2' });
    await app.settle();
    app.watches.length = 0;

    // Moving a hidden (background) session transfers its lease while keeping ses_2 visible.
    app.client.move('ses_1', '/worktree-1');
    await app.settle();
    expect(app.watches).toEqual([
      { directory: '/a', keys: ['ses_2'], visible: 'ses_2' },
      { directory: '/worktree-1', keys: ['ses_1'] },
    ]);
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual({ loading: false });
    expect(app.client.hasShown('ses_1')).toBe(true);

    // Moving the visible session preserves its visibility in the new directory.
    app.watches.length = 0;
    app.client.move('ses_2', '/worktree-2');
    await app.settle();
    expect(app.watches).toEqual([
      { directory: '/a', keys: [] },
      { directory: '/worktree-2', keys: ['ses_2'], visible: 'ses_2' },
    ]);

    // No-op moves: same directory, unshown session, or HOME.
    app.watches.length = 0;
    app.client.move('ses_2', '/worktree-2');
    app.client.move('ses_unshown', '/worktree-3');
    app.client.move(HOME, '/worktree-3');
    await app.settle();
    expect(app.watches).toEqual([]);
  });

  test("keeps each directory's home status, which is not a session", async () => {
    const app = harness();

    app.client.show({ directory: '/a', key: HOME });
    app.client.show({ directory: '/b', key: HOME });
    await app.settle();
    app.watches.length = 0;
    app.client.heartbeat();
    await app.settle();
    expect(app.watches).toEqual([
      { directory: '/a', keys: [HOME] },
      { directory: '/b', keys: [HOME], visible: HOME },
    ]);
  });

  test("follows each directory's own status setting", async () => {
    const app = harness();

    app.enabled.set('/off', false);
    app.client.show({ directory: '/off', key: 'ses_1' });
    app.client.show({ directory: '/on', key: 'ses_2' });
    await app.settle();
    expect(app.client.enabled('/off')).toBe(false);
    expect(app.client.enabled('/on')).toBe(true);
    // The last answer from another directory doesn't change it.
    app.client.heartbeat();
    await app.settle();
    expect(app.client.enabled('/off')).toBe(false);
    await app.client.refresh({ directory: '/on', key: 'ses_2' });
    expect(app.client.enabled('/off')).toBe(false);
  });

  test('keeps the last status, marked stale, while the server is unavailable, and retries', async () => {
    const app = harness();

    app.statuses.set('/a', { ses_1: found('1') });
    app.client.show({ directory: '/a', key: 'ses_1' });
    await app.settle();
    app.fail(true);
    app.client.heartbeat();
    await app.settle();
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toMatchObject({
      lookup: found('1').lookup,
      error: { kind: 'request', message: 'PR/MR status service unavailable: plugin reloading' },
    });
    expect(app.timers).toHaveLength(1);
    app.fail(false);
    app.timers[0]();
    await app.settle();
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual(found('1'));
  });

  test('uses the directory forge in unavailable errors', async () => {
    let fail = false;
    const client = createStatusClient({
      clientID: 'cli',
      watch: async () => {
        if (fail) throw new Error('offline');
        return { enabled: true, forge: 'github', statuses: { ses_1: found('1') } };
      },
      refresh: async () => {
        if (fail) throw new Error('offline');
        return { enabled: true, forge: 'github', snapshot: found('1') };
      },
      release: async () => {},
      onChange: () => {},
    });

    client.show({ directory: '/gh', key: 'ses_1' });
    await flush();
    expect(client.forge('/gh')).toBe('github');
    fail = true;
    await client.refresh({ directory: '/gh', key: 'ses_1' });
    expect(client.snapshot({ directory: '/gh', key: 'ses_1' }).error?.message).toBe(
      'PR status service unavailable: offline',
    );
    client.dispose();
  });

  test('keeps whether a failure concerns explicit targets while the server is unavailable', async () => {
    const app = harness();
    const error = { kind: 'auth' as const, message: 'GitLab authentication failed', at: 0 };

    app.statuses.set('/a', {
      ses_1: { loading: false, error, targeted: true },
      ses_2: { loading: false, error },
    });
    app.client.show({ directory: '/a', key: 'ses_1' });
    app.client.show({ directory: '/a', key: 'ses_2' });
    await app.settle();
    app.fail(true);
    app.client.heartbeat();
    await app.settle();
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' }).targeted).toBe(true);
    expect(app.client.snapshot({ directory: '/a', key: 'ses_2' }).targeted).toBeUndefined();
  });

  test('keeps the newest snapshot when an older RPC response arrives after an event', async () => {
    let answer = (_value: Output<'watch'>) => {};
    const client = createStatusClient({
      clientID: 'cli',
      watch: () => new Promise((resolve) => (answer = resolve)),
      refresh: async () => ({ enabled: true, snapshot: { loading: false } }),
      release: async () => {},
      onChange: () => {},
    });
    const place = { directory: '/a', key: 'ses_1' };

    client.show(place);
    await flush();
    const done = { ...found('1'), revision: 12 };

    client.receive('/a', 'ses_1', done);
    answer({ enabled: true, statuses: { ses_1: { loading: true, revision: 11 } } });
    await flush();
    expect(client.snapshot(place)).toEqual(done);
    // A newer response replaces it, and one without a revision never does.
    client.receive('/a', 'ses_1', { loading: false });
    expect(client.snapshot(place)).toEqual(done);
    client.receive('/a', 'ses_1', { ...found('2'), revision: 13 });
    expect(client.snapshot(place).revision).toBe(13);
  });

  test("ignores status events for keys it hasn't shown, and releases its leases", async () => {
    const app = harness();

    app.client.show({ directory: '/a', key: 'ses_1' });
    await app.settle();
    app.client.receive('/a', 'ses_2', found('2'));
    app.client.receive('/b', 'ses_1', found('3'));
    app.client.receive('/a', 'ses_1', found('1'));
    expect(app.client.snapshot({ directory: '/a', key: 'ses_2' })).toEqual({ loading: false });
    expect(app.client.snapshot({ directory: '/b', key: 'ses_1' })).toEqual({ loading: false });
    expect(app.client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual(found('1'));
    app.client.dispose();
    expect(app.released).toEqual(['/a']);
  });

  test('degrades silently on initial rpc.unavailable when optional, skipping retries, heartbeats, and release', async () => {
    const unavailable = {
      type: 'rpc.unavailable',
      message: 'RPC is unavailable: opencode-forgekeeper',
    };
    let watchCalls = 0;
    const released: string[] = [];
    const timers: (() => void)[] = [];
    let changes = 0;
    const client = createStatusClient({
      clientID: 'gui',
      optional: true,
      watch: async () => {
        watchCalls++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw unavailable;
      },
      refresh: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw unavailable;
      },
      release: async (directory) => void released.push(directory),
      onChange: () => changes++,
      setTimer: (callback) => timers.push(callback),
      clearTimer: () => {},
    });

    client.show({ directory: '/a', key: 'ses_1' });
    await flush();
    expect(watchCalls).toBe(1);
    expect(client.missing()).toBe(true);
    expect(client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual({ loading: false });
    expect(timers).toEqual([]);
    expect(changes).toBe(1);

    // Subsequent show() and heartbeat() do not poll while missing.
    client.show({ directory: '/b', key: 'ses_2' });
    client.heartbeat();
    await flush();
    expect(watchCalls).toBe(1);

    // Explicit refresh re-probes and stays missing without setting snapshot.error.
    await client.refresh({ directory: '/a', key: 'ses_1' });
    expect(client.missing()).toBe(true);
    expect(client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual({ loading: false });

    // Disposal does not send a doomed release RPC to a server without Forgekeeper.
    client.dispose();
    expect(released).toEqual([]);
  });

  test('re-probes on explicit refresh() when optional and resumes watching once available', async () => {
    let available = false;
    const watches: string[] = [];
    const client = createStatusClient({
      clientID: 'gui',
      optional: true,
      watch: async (directory) => {
        watches.push(directory);
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        if (!available) throw { type: 'rpc.unavailable', message: 'unavailable' };
        return { enabled: true, forge: 'gitlab', statuses: { ses_1: found('42') } };
      },
      refresh: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        if (!available) throw { type: 'rpc.unavailable', message: 'unavailable' };
        return { enabled: true, forge: 'gitlab', snapshot: found('42') };
      },
      release: async () => {},
      onChange: () => {},
    });

    client.show({ directory: '/a', key: 'ses_1' });
    await flush();
    expect(client.missing()).toBe(true);
    expect(watches).toEqual(['/a']);

    available = true;
    await client.refresh({ directory: '/a', key: 'ses_1' });
    await flush();
    expect(client.missing()).toBe(false);
    expect(client.snapshot({ directory: '/a', key: 'ses_1' })).toEqual(found('42'));
    expect(watches).toEqual(['/a', '/a']);

    // Once the server has responded, a later rpc.unavailable (plugin reload) retries normally.
    available = false;
    client.heartbeat();
    await flush();
    expect(client.missing()).toBe(false);
    expect(client.snapshot({ directory: '/a', key: 'ses_1' }).error?.message).toBe(
      'MR status service unavailable: unavailable',
    );
    client.dispose();
  });
});
