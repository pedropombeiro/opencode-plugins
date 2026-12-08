import { describe, expect, test } from 'bun:test';
import type { Plugin } from '@opencode/plugin/tui';
import type { OpenCodeEvent } from './opencode.ts';
import { createWaitSync, visibleSessions } from './sync.ts';

async function eventually(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50 && !check(); attempt += 1) {
    await Bun.sleep(5);
  }
}

interface MockSyncOptions {
  route?: { type: 'home' } | { type: 'session'; sessionID: string };
  tabsEnabled?: boolean;
  tabs?: string[];
  families?: Record<string, string[]>;
  roots?: Record<string, string>;
  permissions?: Record<string, Record<string, unknown>[]>;
  forms?: Record<string, Record<string, unknown>[]>;
  permissionSync?: (sessionID: string) => Promise<void>;
  formSync?: (sessionID: string) => Promise<void>;
}

function createMockContext(options: MockSyncOptions = {}) {
  let route = options.route ?? { type: 'home' };
  let tabList = [...(options.tabs ?? [])];
  const tabsEnabled = options.tabsEnabled ?? true;
  const effects = new Set<() => void>();
  const runEffects = () => {
    for (const effect of effects) effect();
  };

  const registerEffect = (fn: () => void) => {
    effects.add(fn);
    fn();
  };

  const context = {
    data: {
      session: {
        root: (sessionID: string) => options.roots?.[sessionID] ?? sessionID,
        family: options.families ? (rootID: string) => options.families?.[rootID] ?? [] : undefined,
        permission: {
          list: (sessionID: string) => options.permissions?.[sessionID] ?? [],
          sync: (sessionID: string) => options.permissionSync?.(sessionID) ?? Promise.resolve(),
        },
        form: {
          list: (sessionID: string) => options.forms?.[sessionID] ?? [],
          sync: (sessionID: string) => options.formSync?.(sessionID) ?? Promise.resolve(),
        },
      },
    },
    ui: {
      tabs: {
        enabled: () => tabsEnabled,
        list: () => tabList.map((sessionID) => ({ sessionID })),
      },
      router: {
        current: () => route,
      },
      slot: (claim: { render: () => unknown }) => {
        claim.render();
        return () => effects.clear();
      },
    },
  } as unknown as Pick<Plugin.Context, 'data' | 'ui'>;

  return {
    context,
    registerEffect,
    setRoute(next: { type: 'home' } | { type: 'session'; sessionID: string }) {
      route = next;
      runEffects();
    },
    setTabs(next: string[]) {
      tabList = [...next];
      runEffects();
    },
  };
}

describe('visibleSessions', () => {
  test('collects route root, open tabs, and session family members', () => {
    const mock = createMockContext({
      route: { type: 'session', sessionID: 'ses_child' },
      tabs: ['ses_tab'],
      roots: { ses_child: 'ses_root' },
      families: {
        ses_root: ['ses_root', 'ses_child'],
        ses_tab: [],
      },
    });

    expect([...visibleSessions(mock.context)].sort()).toEqual(['ses_child', 'ses_root', 'ses_tab']);
  });

  test('falls back to roots when family helper is absent and tabs are disabled', () => {
    const mock = createMockContext({
      route: { type: 'session', sessionID: 'ses_1' },
      tabsEnabled: false,
      tabs: ['ses_ignored'],
    });

    expect([...visibleSessions(mock.context)]).toEqual(['ses_1']);
  });
});

describe('createWaitSync', () => {
  test('replays pre-existing permissions and forms for visible sessions and tracks tab changes', async () => {
    const events: OpenCodeEvent[] = [];
    const mock = createMockContext({
      tabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: ['ls'] }],
      },
      forms: {
        ses_2: [{ id: 'frm_2', sessionID: 'ses_2', title: 'Confirm', fields: [] }],
      },
    });

    const sync = createWaitSync({
      context: mock.context,
      runEffect: mock.registerEffect,
      handle: (event) => {
        events.push(event);
      },
    });

    await eventually(() => events.length === 1);
    expect(events).toEqual([
      {
        type: 'permission.asked',
        data: { id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: ['ls'] },
      } as unknown as OpenCodeEvent,
    ]);

    mock.setTabs(['ses_1', 'ses_2']);
    await eventually(() => events.length === 2);
    expect(events[1]).toEqual({
      type: 'form.created',
      data: { form: { id: 'frm_2', sessionID: 'ses_2', title: 'Confirm', fields: [] } },
    } as unknown as OpenCodeEvent);

    // Removing a session from tabs drops it from syncedSessions so reopening re-syncs
    mock.setTabs(['ses_1']);
    mock.setTabs(['ses_1', 'ses_2']);
    await eventually(() => events.length === 3);
    expect(events).toHaveLength(3);

    sync.stop();
  });

  test('retries failed permission and form syncs with backoff and cancels when session leaves view', async () => {
    let permissionAttempts = 0;
    let formAttempts = 0;
    const events: OpenCodeEvent[] = [];
    const mock = createMockContext({
      tabs: ['ses_1', 'ses_2'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: [] }],
      },
      permissionSync: async (sessionID) => {
        if (sessionID === 'ses_1') {
          permissionAttempts += 1;
          if (permissionAttempts === 1) throw new Error('temporary failure');
        }

        if (sessionID === 'ses_2') {
          throw new Error('always fails');
        }
      },
      formSync: async (sessionID) => {
        if (sessionID === 'ses_1') {
          formAttempts += 1;
          if (formAttempts === 1) throw new Error('temporary form failure');
        }
      },
    });

    const sync = createWaitSync({
      context: mock.context,
      runEffect: mock.registerEffect,
      baseDelayMs: 10,
      maxDelayMs: 20,
      handle: (event) => {
        events.push(event);
      },
    });

    // Wait for first failures to schedule retry timers, then trigger immediate resync on ses_1 and drop ses_2
    await eventually(() => permissionAttempts === 1 && formAttempts === 1);
    mock.setTabs(['ses_1']);

    await eventually(() => permissionAttempts >= 2 && formAttempts >= 2);
    expect(permissionAttempts).toBe(2);
    expect(formAttempts).toBe(2);
    expect(events.length).toBeGreaterThanOrEqual(1);

    sync.stop();
  });

  test('uses enqueue wrapper and stops replaying after disposal', async () => {
    let releaseSync!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });
    const order: string[] = [];
    const mock = createMockContext({
      tabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: [] }],
      },
      permissionSync: () => gate,
    });

    const sync = createWaitSync({
      context: mock.context,
      enqueue: async (action) => {
        order.push('enqueue');
        await action();
      },
      handle: () => {
        order.push('handle');
      },
    });

    sync.stop();
    releaseSync();
    await Bun.sleep(10);

    expect(order).toEqual(['enqueue']);
  });

  test('retries via scheduled timer when handle throws and cleans up timers on stop', async () => {
    let attempts = 0;
    const mock = createMockContext({
      tabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: [] }],
      },
    });

    const sync = createWaitSync({
      context: mock.context,
      baseDelayMs: 10,
      maxDelayMs: 10,
      handle: () => {
        attempts += 1;
        if (attempts < 2) throw new Error('handler error');
      },
    });

    await eventually(() => attempts === 2);
    expect(attempts).toBe(2);
    sync.stop();
  });

  test('clears pending retry timers when stop is called before retry fires', async () => {
    let attempts = 0;
    const mock = createMockContext({
      tabs: ['ses_1'],
      permissionSync: async () => {
        attempts += 1;
        throw new Error('offline');
      },
    });

    const sync = createWaitSync({
      context: mock.context,
      baseDelayMs: 50,
      maxDelayMs: 50,
      handle: () => {},
    });

    await eventually(() => attempts === 1);
    sync.stop();
    await Bun.sleep(80);
    expect(attempts).toBe(1);
  });

  test('skips replay and does not mark synced when a session leaves the view mid-sync', async () => {
    let releaseFirstSync!: () => void;
    let syncCalls = 0;
    const events: OpenCodeEvent[] = [];
    const seenVisible: string[][] = [];
    const mock = createMockContext({
      tabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: ['ls'] }],
      },
      permissionSync: async () => {
        syncCalls += 1;
        if (syncCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstSync = resolve;
          });
        }
      },
    });

    const sync = createWaitSync({
      context: mock.context,
      runEffect: mock.registerEffect,
      onVisibleChange: (visible) => {
        seenVisible.push([...visible]);
      },
      handle: (event) => {
        events.push(event);
      },
    });

    await eventually(() => syncCalls === 1);

    // Hide ses_1 before the first sync resolves
    mock.setTabs([]);
    releaseFirstSync();
    await Bun.sleep(15);

    expect(events).toEqual([]);

    // Reopening ses_1 must re-sync because the hidden completion was not recorded as synced
    mock.setTabs(['ses_1']);
    await eventually(() => events.length === 1);
    expect(syncCalls).toBe(2);
    expect(events).toHaveLength(1);
    expect(seenVisible.at(-1)).toEqual(['ses_1']);

    sync.stop();
  });
});
