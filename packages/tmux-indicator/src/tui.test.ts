import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin/tui';
import { exec, type OpenCodeEvent } from '../../_shared/src/index.ts';
import plugin, { setupTmuxIndicator } from './tui.ts';

type Listener = (input: { details: OpenCodeEvent }) => void;

interface MockSessionRecord {
  id: string;
  directory: string;
  parentID?: string;
}

async function eventually<T>(read: () => Promise<T>, check: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let attempt = 0; attempt < 50 && !check(value); attempt += 1) {
    await Bun.sleep(20);
    value = await read();
  }
  return value;
}

function callSocket(socketPath: string, path: string, method = 'GET') {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = request({ socketPath, path, method }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });
}

const listeners = new Set<Listener>();

function broadcast(type: string, data: Record<string, unknown>): void {
  for (const listener of listeners) listener({ details: { type, data } as OpenCodeEvent });
}

interface MockOptions {
  directory?: string;
  initialTabs?: string[];
  sessions?: Record<string, MockSessionRecord>;
  remoteSessions?: Record<string, MockSessionRecord>;
  permissions?: Record<string, Array<Record<string, unknown>>>;
  forms?: Record<string, Array<Record<string, unknown>>>;
  remotePermissions?: Record<string, Array<Record<string, unknown>>>;
  remoteForms?: Record<string, Array<Record<string, unknown>>>;
  permissionSyncFailures?: Record<string, number>;
  formSyncFailures?: Record<string, number>;
}

function createContext(options: MockOptions = {}) {
  let tabList = [...(options.initialTabs ?? [])];
  let route: { type: 'home' } | { type: 'session'; sessionID: string } = { type: 'home' };
  const effects = new Set<() => void>();
  const runEffects = () => {
    for (const effect of effects) effect();
  };
  const sessions = new Map<string, MockSessionRecord>(Object.entries(options.sessions ?? {}));
  const remoteSessions = new Map<string, MockSessionRecord>(
    Object.entries(options.remoteSessions ?? {}),
  );
  const permissions = new Map<string, Array<Record<string, unknown>>>(
    Object.entries(options.permissions ?? {}),
  );
  const forms = new Map<string, Array<Record<string, unknown>>>(
    Object.entries(options.forms ?? {}),
  );
  const remotePermissions = new Map<string, Array<Record<string, unknown>>>(
    Object.entries(options.remotePermissions ?? {}),
  );
  const remoteForms = new Map<string, Array<Record<string, unknown>>>(
    Object.entries(options.remoteForms ?? {}),
  );
  const permissionSyncFailures = new Map<string, number>(
    Object.entries(options.permissionSyncFailures ?? {}),
  );
  const formSyncFailures = new Map<string, number>(Object.entries(options.formSyncFailures ?? {}));
  const focused: string[] = [];
  const navigated: string[] = [];
  const syncedSessions: string[] = [];

  const rootOf = (sessionID: string): string => {
    const record = sessions.get(sessionID);
    return record?.parentID ? rootOf(record.parentID) : sessionID;
  };

  const familyOf = (rootID: string): string[] => {
    const members = [rootID];
    for (const record of sessions.values()) {
      if (record.id !== rootID && rootOf(record.id) === rootID) members.push(record.id);
    }
    return members;
  };

  const setRoute = (next: { type: 'home' } | { type: 'session'; sessionID: string }) => {
    route = next;
    runEffects();
  };

  const tabs = {
    add(sessionID: string) {
      if (!tabList.includes(sessionID)) tabList = [...tabList, sessionID];
      runEffects();
    },
    delete(sessionID: string) {
      tabList = tabList.filter((item) => item !== sessionID);
      runEffects();
    },
  };

  const registerEffect = (fn: () => void) => {
    effects.add(fn);
    fn();
  };

  const context = {
    location: options.directory ? { directory: options.directory } : undefined,
    data: {
      listen: (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      location: {
        default: () => ({ directory: options.directory ?? '/default' }),
      },
      session: {
        root: rootOf,
        family: familyOf,
        get: (sessionID: string) => {
          const record = sessions.get(sessionID);
          return record ? { id: record.id, location: { directory: record.directory } } : undefined;
        },
        sync: async (sessionID: string) => {
          syncedSessions.push(sessionID);
          const remote = remoteSessions.get(sessionID);
          if (remote) sessions.set(sessionID, remote);
        },
        permission: {
          list: (sessionID: string) => permissions.get(sessionID),
          sync: async (sessionID: string) => {
            const remaining = permissionSyncFailures.get(sessionID) ?? 0;
            if (remaining > 0) {
              permissionSyncFailures.set(sessionID, remaining - 1);
              throw new Error('Permission sync failed');
            }
            const remote = remotePermissions.get(sessionID);
            if (remote) permissions.set(sessionID, remote);
          },
        },
        form: {
          list: (sessionID: string) => forms.get(sessionID),
          sync: async (sessionID: string) => {
            const remaining = formSyncFailures.get(sessionID) ?? 0;
            if (remaining > 0) {
              formSyncFailures.set(sessionID, remaining - 1);
              throw new Error('Form sync failed');
            }
            const remote = remoteForms.get(sessionID);
            if (remote) forms.set(sessionID, remote);
          },
        },
      },
    },
    ui: {
      tabs: {
        enabled: () => true,
        list: () => tabList.map((sessionID) => ({ sessionID })),
        focus: (sessionID: string) => {
          focused.push(sessionID);
          tabs.add(sessionID);
          setRoute({ type: 'session', sessionID });
          return true;
        },
      },
      router: {
        current: () => route,
        navigate: (destination: { type: 'session'; sessionID: string }) => {
          navigated.push(destination.sessionID);
          setRoute(destination);
        },
      },
      slot: (claim: { render: () => unknown }) => {
        claim.render();
        return () => effects.clear();
      },
    },
  } as unknown as Plugin.Context;

  return {
    context,
    tabs,
    setRoute,
    registerEffect,
    permissions,
    forms,
    focused,
    navigated,
    syncedSessions,
  };
}

test('keeps waiting sessions across unrelated activity, startup grace, and multiple instances', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oc-test-'));
  const socket = join(folder, 'tmux');
  const previous = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
  const cleanups: Array<() => Promise<void> | void> = [];
  const tmux = async (...args: string[]) => (await exec('tmux', ['-S', socket, ...args])).stdout;
  try {
    await tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'test', 'sleep 60');
    process.env.TMUX = `${socket},0,0`;
    process.env.TMUX_PANE = '%0';

    const instances = [createContext(), createContext()];
    for (const { context } of instances) {
      const cleanup = await plugin.setup(context);
      if (cleanup) cleanups.push(cleanup);
    }
    const busy = (index: number, sessionID: string) => {
      instances[index]!.tabs.add(sessionID);
      broadcast('session.execution.started', { sessionID });
    };
    const wait = (sessionID: string) =>
      broadcast('permission.asked', { sessionID, id: sessionID, action: 'shell', resources: [] });
    const idle = (sessionID: string) => broadcast('session.execution.succeeded', { sessionID });
    const targets = async () =>
      ((await tmux('show-options', '-p', '-t', '%0')).match(/@opencode-waiting-target-/g) ?? [])
        .length;
    const tuiTargets = async () =>
      ((await tmux('show-options', '-p', '-t', '%0')).match(/@opencode-tui-target-/g) ?? []).length;
    const flag = async () =>
      (await tmux('show-option', '-wqv', '-t', '%0', '@opencode-waiting')).trim();
    const expectState = async (expectedFlag: string, expectedTargets: number) => {
      const state = async () => ({ flag: await flag(), targets: await targets() });
      expect(
        await eventually(
          state,
          (value) => value.flag === expectedFlag && value.targets === expectedTargets,
        ),
      ).toEqual({ flag: expectedFlag, targets: expectedTargets });
    };

    expect(await tuiTargets()).toBe(2);

    busy(0, 'ses_a');
    wait('ses_a');
    busy(0, 'ses_b');
    wait('ses_b');
    busy(1, 'ses_c');
    wait('ses_c');
    expect(await flag()).toBe('');
    await Bun.sleep(3200);
    await expectState('1', 2);

    busy(0, 'ses_unrelated');
    idle('ses_unrelated');
    broadcast('permission.replied', { sessionID: 'ses_a', requestID: 'ses_a' });
    await expectState('1', 2);
    idle('ses_b');
    await expectState('1', 1);
    idle('ses_c');
    await expectState('', 0);

    broadcast('permission.asked', { sessionID: 'ses_elsewhere', id: 'per_x', action: 'shell' });
    await Bun.sleep(200);
    await expectState('', 0);
    expect(await tuiTargets()).toBe(2);
  } finally {
    for (const cleanup of cleanups) await cleanup();
    expect(
      ((await tmux('show-options', '-p', '-t', '%0')).match(/@opencode-tui-target-/g) ?? []).length,
    ).toBe(0);
    await tmux('kill-server');
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(folder, { recursive: true, force: true });
  }
}, 15000);

test('syncs pre-existing waits on startup and tab open, and opens sessions via TUI socket', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oc-test-'));
  const socket = join(folder, 'tmux');
  const previous = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
  let cleanup: (() => Promise<void> | void) | undefined;
  const tmux = async (...args: string[]) => (await exec('tmux', ['-S', socket, ...args])).stdout;
  try {
    await tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'test', 'sleep 60');
    process.env.TMUX = `${socket},0,0`;
    process.env.TMUX_PANE = '%0';

    const realRepo = join(realpathSync(folder), 'repo');
    mkdirSync(realRepo);
    const symlinkRepo = join(folder, 'repo-symlink');
    symlinkSync(realRepo, symlinkRepo);

    const mock = createContext({
      directory: symlinkRepo,
      initialTabs: ['ses_startup'],
      sessions: {
        ses_startup: { id: 'ses_startup', directory: realRepo },
      },
      remoteSessions: {
        ses_orphaned: { id: 'ses_orphaned', directory: realRepo },
        ses_child: {
          id: 'ses_child',
          directory: `${realRepo}/`,
          parentID: 'ses_orphaned',
        },
        ses_foreign: { id: 'ses_foreign', directory: '/Users/example/other' },
      },
      permissionSyncFailures: {
        ses_startup: 1,
      },
      remotePermissions: {
        ses_startup: [
          {
            id: 'per_startup',
            sessionID: 'ses_startup',
            action: 'shell',
            resources: ['git status'],
          },
        ],
      },
      forms: {
        ses_orphaned: [
          {
            id: 'frm_orphaned',
            sessionID: 'ses_orphaned',
            title: 'Question',
            fields: [],
          },
        ],
        ses_late_tab: [
          {
            id: 'frm_late_tab',
            sessionID: 'ses_late_tab',
            title: 'Late question',
            fields: [],
          },
        ],
      },
    });

    cleanup = await setupTmuxIndicator(mock.context, mock.registerEffect);

    const tuiLine = (await tmux('show-options', '-p', '-t', '%0'))
      .split('\n')
      .find((line) => line.startsWith('@opencode-tui-target-'));
    expect(tuiLine).toBeDefined();
    const bridgeSocket = tuiLine!.slice(tuiLine!.indexOf(' ') + 1).trim();

    expect(
      await eventually(
        () => callSocket(bridgeSocket, '/info'),
        (res) =>
          Array.isArray((res.body as { waiting?: string[] }).waiting) &&
          (res.body as { waiting: string[] }).waiting.includes('ses_startup'),
      ),
    ).toEqual({
      status: 200,
      body: { directory: realRepo, waiting: ['ses_startup'] },
    });

    const flag = async () =>
      (await tmux('show-option', '-wqv', '-t', '%0', '@opencode-waiting')).trim();
    expect(await flag()).toBe('');
    await Bun.sleep(3200);
    expect(await eventually(flag, (value) => value === '1')).toBe('1');

    // Resolve startup wait and verify flag clears
    broadcast('permission.replied', { sessionID: 'ses_startup', requestID: 'per_startup' });
    expect(await eventually(flag, (value) => value === '')).toBe('');

    // Foreign-directory and missing sessions return 422 / 404 on /open
    expect(await callSocket(bridgeSocket, '/open/ses_foreign', 'POST')).toEqual({
      status: 422,
      body: false,
    });
    expect(await callSocket(bridgeSocket, '/open/ses_nonexistent', 'POST')).toEqual({
      status: 404,
      body: false,
    });

    // Opening an orphaned session syncs metadata, focuses its tab, and reactive sync picks up its pending form
    expect(await callSocket(bridgeSocket, '/open/ses_orphaned', 'POST')).toEqual({
      status: 200,
      body: true,
    });
    expect(mock.syncedSessions).toContain('ses_orphaned');
    expect(mock.focused).toEqual(['ses_orphaned']);
    expect(await eventually(flag, (value) => value === '1')).toBe('1');
    expect(await callSocket(bridgeSocket, '/waiting')).toEqual({
      status: 200,
      body: ['ses_orphaned'],
    });

    // Opening a child session navigates directly instead of calling tabs.focus
    expect(await callSocket(bridgeSocket, '/open/ses_child', 'POST')).toEqual({
      status: 200,
      body: true,
    });
    expect(mock.navigated).toEqual(['ses_child']);

    // Resolving orphaned form clears the flag; manually opening a tab with an existing form syncs via effect
    broadcast('form.replied', { sessionID: 'ses_orphaned', id: 'frm_orphaned' });
    expect(await eventually(flag, (value) => value === '')).toBe('');

    mock.tabs.add('ses_late_tab');
    expect(await eventually(flag, (value) => value === '1')).toBe('1');
    expect(await callSocket(bridgeSocket, '/waiting')).toEqual({
      status: 200,
      body: ['ses_late_tab'],
    });
  } finally {
    if (cleanup) await cleanup();
    await tmux('kill-server');
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(folder, { recursive: true, force: true });
  }
}, 15000);
