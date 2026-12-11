import { describe, expect, test } from 'bun:test';
import {
  connectStatus,
  createFeedbackLoader,
  createLiveStatus,
  createProbeCooldown,
  isRpcUnavailable,
  loadFeedback,
  probeForgekeeper,
  type ForgeRpcClient,
} from './client-core';
import { deferred, flush } from './testing';
import type { InboxState } from './feedback-inbox';

function fakeRpc() {
  const calls: { method: string; input: unknown; directory: string }[] = [];
  const listeners = new Map<string, (event: { data: unknown }) => void>();
  const stopped: string[] = [];
  const method =
    (name: string, result: unknown) =>
    async (input: unknown, options: { location: { directory: string } }) => {
      calls.push({ method: name, input, directory: options.location.directory });
      return result;
    };

  const rpc = {
    watch: method('watch', { enabled: true, statuses: {} }),
    refresh: method('refresh', { enabled: true, snapshot: { loading: false } }),
    release: method('release', {}),
    feedback: method('feedback', { items: [], paused: true }),
    events: {
      on: (name: string, listener: (event: { data: unknown }) => void) => {
        listeners.set(name, listener);
        return () => void stopped.push(name);
      },
    },
  } as unknown as ForgeRpcClient;

  return { rpc, calls, listeners, stopped };
}

describe('client connection', () => {
  test('restores leases and accepts reset revisions after replacing the server client', async () => {
    const first = fakeRpc();
    const second = fakeRpc();
    const live = createLiveStatus({ clientID: 'gui', onChange: () => {} });
    const place = { directory: '/repo', key: 'one' };

    live.show(place);
    live.connect(first.rpc);
    await flush();
    first.listeners.get('status')!({
      data: { ...place, snapshot: { loading: false, revision: 100 } },
    });
    expect(live.client!.snapshot(place).revision).toBe(100);
    live.connect(second.rpc);
    await flush();
    expect(first.stopped).toEqual(['status']);
    expect(first.calls.at(-1)?.method).toBe('release');
    expect(second.calls[0]).toMatchObject({
      method: 'watch',
      input: { keys: ['one'], visible: 'one' },
    });
    second.listeners.get('status')!({
      data: { ...place, snapshot: { loading: false, revision: 1 } },
    });
    expect(live.client!.snapshot(place).revision).toBe(1);
    await live.client!.refresh(place);
    expect(second.calls.at(-1)?.method).toBe('refresh');
    live.dispose();
  });

  test('restores hidden leases without making them visible', async () => {
    const { rpc, calls } = fakeRpc();
    const live = createLiveStatus({ clientID: 'gui', onChange: () => {} });

    live.show({ directory: '/old', key: 'one' });
    live.show({ directory: '/new', key: 'one' });
    live.hide({ directory: '/new', key: 'one' });
    live.connect(rpc);
    await flush();
    expect(calls).toEqual([
      { method: 'watch', directory: '/new', input: { clientID: 'gui:1', keys: ['one'] } },
    ]);
    live.dispose();
  });

  test('transfers shown leases across directories via move() and preserves them across reconnects', async () => {
    const first = fakeRpc();
    const second = fakeRpc();
    const live = createLiveStatus({ clientID: 'gui', onChange: () => {} });

    live.show({ directory: '/main', key: 'bg' });
    live.show({ directory: '/main', key: 'fg' });
    live.connect(first.rpc);
    await flush();
    first.calls.length = 0;

    // Move background session and foreground session, plus no-op moves.
    live.move('bg', '/wt-bg');
    live.move('fg', '/wt-fg');
    live.move('fg', '/wt-fg');
    live.move('unknown', '/wt-other');
    live.move('', '/wt-other');
    await flush();
    expect(first.calls).toEqual([
      { method: 'watch', directory: '/main', input: { clientID: 'gui:1', keys: [] } },
      { method: 'watch', directory: '/wt-bg', input: { clientID: 'gui:1', keys: ['bg'] } },
      {
        method: 'watch',
        directory: '/wt-fg',
        input: { clientID: 'gui:1', keys: ['fg'], visible: 'fg' },
      },
    ]);

    // Reconnecting restores each moved session in its new directory with original visibility.
    live.connect(second.rpc);
    await flush();
    expect(second.calls).toEqual([
      { method: 'watch', directory: '/wt-bg', input: { clientID: 'gui:2', keys: ['bg'] } },
      {
        method: 'watch',
        directory: '/wt-fg',
        input: { clientID: 'gui:2', keys: ['fg'], visible: 'fg' },
      },
    ]);
    live.dispose();
  });
  test('leases shown places in their directory and applies status events', async () => {
    const { rpc, calls, listeners, stopped } = fakeRpc();
    let changes = 0;
    const connection = connectStatus(rpc, { clientID: 'gui', onChange: () => changes++ });

    connection.client.show({ directory: '/repo', key: 'one' });
    await flush();
    expect(calls[0]).toEqual({
      method: 'watch',
      input: { clientID: 'gui', keys: ['one'], visible: 'one' },
      directory: '/repo',
    });
    listeners.get('status')!({
      data: { directory: '/repo', key: 'one', snapshot: { loading: false, revision: 1 } },
    });
    expect(connection.client.snapshot({ directory: '/repo', key: 'one' }).revision).toBe(1);
    expect(changes).toBeGreaterThan(0);

    connection.dispose();
    await flush();
    expect(stopped).toEqual(['status']);
    expect(calls.at(-1)).toMatchObject({ method: 'release', directory: '/repo' });
  });

  test("reads a checkout's inbox from its own server instance", async () => {
    const { rpc, calls } = fakeRpc();

    expect(await loadFeedback(rpc, '/repo')).toEqual({ items: [], paused: true });
    expect(calls).toEqual([{ method: 'feedback', input: {}, directory: '/repo' }]);
  });
});

describe('feedback loading', () => {
  test('retries a directory whose first load failed', async () => {
    let attempts = 0;
    const states: InboxState[] = [];
    const errors: string[] = [];
    const state = { items: [], paused: true };
    const loader = createFeedbackLoader({
      load: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        if (++attempts === 1) throw { type: 'rpc.internal', message: 'offline' };
        return state;
      },
      changed: (_directory, value) => states.push(value),
      failed: (_directory, error) => errors.push(error),
    });

    expect(await loader.reload('/repo')).toBeUndefined();
    expect(loader.has('/repo')).toBe(true);
    expect(errors).toEqual(['offline']);
    expect(await loader.refresh()).toEqual([state]);
    expect(states).toEqual([state]);
  });

  test('retries quietly while the server RPC is not registered yet', async () => {
    const unavailable = { type: 'rpc.unavailable', message: 'RPC is unavailable: forgekeeper' };
    let attempts = 0;
    const errors: string[] = [];
    const states: InboxState[] = [];
    const state = { items: [], paused: false };
    const loader = createFeedbackLoader({
      load: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        if (++attempts <= 2) throw unavailable;
        return state;
      },
      changed: (_directory, value) => states.push(value),
      failed: (_directory, error) => errors.push(error),
      wait: async () => {},
    });

    expect(await loader.reload('/repo')).toEqual(state);
    expect(attempts).toBe(3);
    expect(states).toEqual([state]);
    expect(errors).toEqual([]);
  });

  test('reports the RPC as unavailable when it stays unavailable', async () => {
    let attempts = 0;
    const errors: string[] = [];
    const loader = createFeedbackLoader({
      load: async () => {
        attempts++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw { type: 'rpc.unavailable', message: 'RPC is unavailable: forgekeeper' };
      },
      changed: () => {},
      failed: (_directory, error) => errors.push(error),
      wait: async () => {},
    });

    expect(await loader.reload('/repo')).toBeUndefined();
    expect(attempts).toBe(11);
    expect(errors).toEqual(['RPC is unavailable: forgekeeper']);
  });

  test('retries transport failures such as ECONNRESET before reporting them', async () => {
    const reset = new Error(
      'Transport: ECONNRESET: The socket connection was closed unexpectedly.',
    );
    let attempts = 0;
    const errors: string[] = [];
    const states: InboxState[] = [];
    const state = { items: [], paused: false };
    const loader = createFeedbackLoader({
      load: async () => {
        if (++attempts <= 2) throw reset;

        return state;
      },
      changed: (_directory, value) => states.push(value),
      failed: (_directory, error) => errors.push(error),
      wait: async () => {},
    });

    expect(await loader.reload('/repo')).toEqual(state);
    expect(attempts).toBe(3);
    expect(states).toEqual([state]);
    expect(errors).toEqual([]);
  });

  test('reports transport failures once the retry budget is spent', async () => {
    let attempts = 0;
    const errors: string[] = [];
    const loader = createFeedbackLoader({
      load: async () => {
        attempts++;
        throw new Error('Transport: ECONNRESET: The socket connection was closed unexpectedly.');
      },
      changed: () => {},
      failed: (_directory, error) => errors.push(error),
      wait: async () => {},
    });

    expect(await loader.reload('/repo')).toBeUndefined();
    expect(attempts).toBe(11);
    expect(errors).toEqual([
      'Transport: ECONNRESET: The socket connection was closed unexpectedly.',
    ]);
  });

  test('ignores late responses from a previous connection or request', async () => {
    const pending = Array.from({ length: 3 }, () => deferred<InboxState>());
    let index = 0;
    const states: InboxState[] = [];
    const loader = createFeedbackLoader({
      load: () => pending[index++].promise,
      changed: (_directory, state) => states.push(state),
      failed: () => {
        throw new Error('stale failure');
      },
    });
    const first = loader.reload('/repo');

    loader.invalidate();
    const second = loader.refresh();
    const third = loader.reload('/repo');

    pending[2].resolve({ items: [], paused: true });
    await third;
    pending[1].resolve({ items: [], paused: false });
    pending[0].reject(new Error('old connection'));
    await Promise.all([first, second]);
    expect(states).toEqual([{ items: [], paused: true }]);
  });

  test('detects rpc.unavailable error shapes', () => {
    expect(isRpcUnavailable({ type: 'rpc.unavailable', message: 'missing' })).toBe(true);
    expect(isRpcUnavailable({ type: 'rpc.internal', message: 'boom' })).toBe(false);
    expect(isRpcUnavailable(null)).toBe(false);
    expect(isRpcUnavailable('rpc.unavailable')).toBe(false);
  });

  test('stops quietly on initial rpc.unavailable when optional and recovers on forced reload or invalidate', async () => {
    let available = false;
    let attempts = 0;
    let missingEvents = 0;
    const errors: string[] = [];
    const states: InboxState[] = [];
    const state = { items: [], paused: false };
    const loader = createFeedbackLoader({
      optional: true,
      onMissing: () => missingEvents++,
      load: async () => {
        attempts++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        if (!available) throw { type: 'rpc.unavailable', message: 'RPC is unavailable' };
        return state;
      },
      changed: (_directory, value) => states.push(value),
      failed: (_directory, error) => errors.push(error),
      wait: async () => {},
    });

    expect(await loader.reload('/repo')).toBeUndefined();
    expect(attempts).toBe(1);
    expect(loader.missing()).toBe(true);
    expect(missingEvents).toBe(1);
    expect(errors).toEqual([]);

    // Heartbeat refresh and non-forced reloads skip RPC calls while missing.
    expect(await loader.refresh()).toEqual([]);
    expect(await loader.reload('/other')).toBeUndefined();
    expect(attempts).toBe(1);

    // Forced reload re-probes and clears missing once available.
    available = true;
    expect(await loader.reload('/repo', { force: true })).toEqual(state);
    expect(loader.missing()).toBe(false);
    expect(states).toEqual([state]);

    // After a prior success, transient rpc.unavailable retries as usual.
    available = false;
    expect(await loader.reload('/repo')).toBeUndefined();
    expect(loader.missing()).toBe(false);
    expect(errors).toEqual(['RPC is unavailable']);

    // Invalidate resets responded and missing for a fresh connection.
    loader.invalidate();
    expect(loader.missing()).toBe(false);
    attempts = 0;
    expect(await loader.reload('/repo')).toBeUndefined();
    expect(attempts).toBe(1);
    expect(loader.missing()).toBe(true);
  });

  test('createLiveStatus forwards optional and resets missing state on reconnect', async () => {
    const unavailableRpc = {
      ...fakeRpc().rpc,
      watch: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw { type: 'rpc.unavailable', message: 'missing' };
      },
    } as unknown as ForgeRpcClient;
    const healthy = fakeRpc();
    const live = createLiveStatus({ clientID: 'gui', optional: true, onChange: () => {} });

    live.show({ directory: '/repo', key: 'ses_1' });
    live.connect(unavailableRpc);
    await flush();
    expect(live.client!.missing()).toBe(true);

    live.connect(healthy.rpc);
    await flush();
    expect(live.client!.missing()).toBe(false);
    expect(healthy.calls[0]).toMatchObject({ method: 'watch', directory: '/repo' });
    live.dispose();
  });
});

describe('probeForgekeeper', () => {
  test('resolves true when watch succeeds with empty keys, with or without directory', async () => {
    const received: { input: unknown; options: unknown }[] = [];
    const rpc = {
      watch: async (input: unknown, options?: unknown) => {
        received.push({ input, options });
        return { enabled: true, statuses: {} };
      },
    } as unknown as Pick<ForgeRpcClient, 'watch'>;

    expect(await probeForgekeeper(rpc)).toBe(true);
    expect(await probeForgekeeper(rpc, { directory: '/repo' })).toBe(true);
    expect(received).toEqual([
      { input: { clientID: 'probe', keys: [] }, options: undefined },
      { input: { clientID: 'probe', keys: [] }, options: { location: { directory: '/repo' } } },
    ]);
  });

  test('returns false after rpc.unavailable exhausts the retry window', async () => {
    let attempts = 0;
    const waits: number[] = [];
    const rpc = {
      watch: async () => {
        attempts++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw { type: 'rpc.unavailable', message: 'RPC is unavailable: opencode-forgekeeper' };
      },
    } as unknown as Pick<ForgeRpcClient, 'watch'>;

    expect(
      await probeForgekeeper(rpc, {
        wait: async (ms) => {
          waits.push(ms);
        },
      }),
    ).toBe(false);
    expect(attempts).toBe(11);
    expect(waits).toEqual(Array.from({ length: 10 }, () => 1000));
  });

  test('returns true when rpc.unavailable or a transport failure recovers inside the window', async () => {
    let attempts = 0;
    const rpc = {
      watch: async () => {
        attempts++;
        if (attempts === 1) {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
          throw { type: 'rpc.unavailable', message: 'starting' };
        }

        if (attempts === 2) {
          throw new Error('Transport: ECONNRESET: The socket connection was closed unexpectedly.');
        }

        return { enabled: true, statuses: {} };
      },
    } as unknown as Pick<ForgeRpcClient, 'watch'>;

    expect(await probeForgekeeper(rpc, { wait: async () => {} })).toBe(true);
    expect(attempts).toBe(3);
  });

  test('returns false immediately on non-retryable errors', async () => {
    let attempts = 0;
    const rpc = {
      watch: async () => {
        attempts++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
        throw { type: 'rpc.internal', message: 'boom' };
      },
    } as unknown as Pick<ForgeRpcClient, 'watch'>;

    expect(await probeForgekeeper(rpc, { wait: async () => {} })).toBe(false);
    expect(attempts).toBe(1);
  });

  test('stops probing when aborted before start, during watch, or during wait', async () => {
    // Pre-aborted signal never invokes watch.
    let calls = 0;
    const preAborted = new AbortController();

    preAborted.abort();
    expect(
      await probeForgekeeper(
        {
          watch: async () => {
            calls++;
            return { enabled: true, statuses: {} };
          },
        },
        { signal: preAborted.signal },
      ),
    ).toBe(false);
    expect(calls).toBe(0);

    // Aborted while watch is in flight returns false even if watch resolves or rejects.
    const inFlightResolve = deferred<unknown>();
    const resolveController = new AbortController();
    const resolvePromise = probeForgekeeper(
      { watch: () => inFlightResolve.promise },
      { signal: resolveController.signal },
    );

    resolveController.abort();
    inFlightResolve.resolve({ enabled: true, statuses: {} });
    expect(await resolvePromise).toBe(false);

    const inFlightReject = deferred<unknown>();
    const rejectController = new AbortController();
    const rejectPromise = probeForgekeeper(
      { watch: () => inFlightReject.promise },
      { signal: rejectController.signal },
    );

    rejectController.abort();
    inFlightReject.reject({ type: 'rpc.unavailable', message: 'aborted' });
    expect(await rejectPromise).toBe(false);

    // Aborted during the default abortable wait resolves immediately without leaking timers.
    let waitAttempts = 0;
    const waitController = new AbortController();
    const waitPromise = probeForgekeeper(
      {
        watch: async () => {
          waitAttempts++;
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
          throw { type: 'rpc.unavailable', message: 'missing' };
        },
      },
      { signal: waitController.signal, delayMs: 60_000, retries: 5 },
    );

    await flush();
    expect(waitAttempts).toBe(1);
    waitController.abort();
    expect(await waitPromise).toBe(false);
    expect(waitAttempts).toBe(1);

    // Default wait completes normally when not aborted.
    let defaultWaitAttempts = 0;

    expect(
      await probeForgekeeper(
        {
          watch: async () => {
            defaultWaitAttempts++;
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- simulates OpenCode RPC failure object
            if (defaultWaitAttempts === 1) throw { type: 'rpc.unavailable', message: 'booting' };
            return { enabled: true, statuses: {} };
          },
        },
        { delayMs: 1, retries: 2 },
      ),
    ).toBe(true);
    expect(defaultWaitAttempts).toBe(2);
  });

  test('waits initialDelayMs before probing and cancels cleanly when aborted during the delay', async () => {
    const waits: number[] = [];
    let calls = 0;

    expect(
      await probeForgekeeper(
        {
          watch: async () => {
            calls++;
            return { enabled: true, statuses: {} };
          },
        },
        {
          initialDelayMs: 5000,
          wait: async (ms) => {
            waits.push(ms);
          },
        },
      ),
    ).toBe(true);
    expect(waits).toEqual([5000]);
    expect(calls).toBe(1);

    // Pre-aborted with initialDelayMs skips both wait and watch.
    const preAborted = new AbortController();

    preAborted.abort();
    expect(
      await probeForgekeeper(
        {
          watch: async () => {
            calls++;
            return { enabled: true, statuses: {} };
          },
        },
        {
          initialDelayMs: 5000,
          signal: preAborted.signal,
          wait: async (ms) => {
            waits.push(ms);
          },
        },
      ),
    ).toBe(false);
    expect(waits).toEqual([5000]);
    expect(calls).toBe(1);

    // Aborted while waiting for initialDelayMs never invokes watch.
    const delayController = new AbortController();
    const delayed = probeForgekeeper(
      {
        watch: async () => {
          calls++;
          return { enabled: true, statuses: {} };
        },
      },
      { initialDelayMs: 60_000, signal: delayController.signal },
    );

    delayController.abort();
    expect(await delayed).toBe(false);
    expect(calls).toBe(1);
  });
});

describe('createProbeCooldown', () => {
  test('blocks re-probes during cooldown, reports remaining time, and resets per key or globally', () => {
    let time = 1000;
    const cooldown = createProbeCooldown({ cooldownMs: 5000, now: () => time });

    expect(cooldown.canProbe('http://a:4096')).toBe(true);
    expect(cooldown.remaining('http://a:4096')).toBe(0);
    cooldown.record('http://a:4096');
    expect(cooldown.canProbe('http://a:4096')).toBe(false);
    expect(cooldown.remaining('http://a:4096')).toBe(5000);
    expect(cooldown.canProbe('http://b:4096')).toBe(true);
    expect(cooldown.remaining('http://b:4096')).toBe(0);

    time += 4999;
    expect(cooldown.canProbe('http://a:4096')).toBe(false);
    expect(cooldown.remaining('http://a:4096')).toBe(1);
    time += 1;
    expect(cooldown.canProbe('http://a:4096')).toBe(true);
    expect(cooldown.remaining('http://a:4096')).toBe(0);

    cooldown.record('http://a:4096');
    cooldown.record('http://b:4096');
    cooldown.reset('http://a:4096');
    expect(cooldown.canProbe('http://a:4096')).toBe(true);
    expect(cooldown.remaining('http://a:4096')).toBe(0);
    expect(cooldown.canProbe('http://b:4096')).toBe(false);

    cooldown.clear();
    expect(cooldown.canProbe('http://b:4096')).toBe(true);
  });

  test('uses default cooldown and clock when options are omitted', () => {
    const cooldown = createProbeCooldown();

    expect(cooldown.canProbe('http://a:4096')).toBe(true);
    cooldown.record('http://a:4096');
    expect(cooldown.canProbe('http://a:4096')).toBe(false);
  });
});
