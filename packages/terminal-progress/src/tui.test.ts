import { describe, expect, test } from 'bun:test';
import type { Plugin } from '@opencode/plugin/tui';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';
import type { KittyDeps } from './kitty.ts';
import type { TtyWriter } from './osc.ts';
import plugin, { detectTerminal, setupTerminalProgress } from './tui.ts';

type Listener = (input: { details: OpenCodeEvent }) => void;

async function flush(): Promise<void> {
  await Bun.sleep(5);
}

async function eventually(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50 && !check(); attempt += 1) {
    await Bun.sleep(5);
  }
}

interface MockContextOptions {
  route?: { type: 'home' } | { type: 'session'; sessionID: string };
  initialTabs?: string[];
  location?: { directory: string };
  sessionLocations?: Record<string, { directory: string }>;
  permissions?: Record<string, Record<string, unknown>[]>;
  forms?: Record<string, Record<string, unknown>[]>;
  shells?: Record<string, unknown>[];
  shellsByLocation?: Record<string, Record<string, unknown>[]>;
  syncShells?: (location?: { directory: string }) => Promise<void>;
  invalidateShells?: (location?: { directory: string }) => void;
  omitShellApi?: boolean;
}

interface MockToast {
  title?: string;
  message: string;
  variant?: string;
}

function createMockContext(options: MockContextOptions = {}) {
  let route = options.route ?? { type: 'home' };
  let tabList = [...(options.initialTabs ?? [])];
  const listeners = new Set<Listener>();
  const effects = new Set<() => void>();
  const runEffects = () => {
    for (const effect of effects) effect();
  };

  const registerEffect = (fn: () => void) => {
    effects.add(fn);
    fn();
  };

  const toasts: MockToast[] = [];

  const shellApi = options.omitShellApi
    ? undefined
    : {
        list: (location?: { directory: string }) => {
          if (location && options.shellsByLocation) {
            return options.shellsByLocation[location.directory] ?? [];
          }

          return options.shellsByLocation?.[''] ?? options.shells ?? [];
        },
        ...(options.syncShells ? { sync: options.syncShells } : {}),
        ...(options.invalidateShells ? { invalidate: options.invalidateShells } : {}),
      };

  const context = {
    ...(options.location ? { location: options.location } : {}),
    data: {
      listen: (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ...(shellApi ? { shell: shellApi } : {}),
      session: {
        get: (sessionID: string) => {
          const location = options.sessionLocations?.[sessionID];

          return location ? { location } : undefined;
        },
        root: (sessionID: string) => sessionID,
        family: (rootID: string) => [rootID],
        permission: {
          list: (sessionID: string) => options.permissions?.[sessionID] ?? [],
          sync: async () => {},
        },
        form: {
          list: (sessionID: string) => options.forms?.[sessionID] ?? [],
          sync: async () => {},
        },
      },
    },
    ui: {
      tabs: {
        enabled: () => true,
        list: () => tabList.map((sessionID) => ({ sessionID })),
      },
      router: {
        current: () => route,
      },
      toast: {
        show: (toast: MockToast) => {
          toasts.push(toast);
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
    registerEffect,
    toasts,
    emit(type: string, data: Record<string, unknown>) {
      for (const listener of listeners) {
        listener({ details: { type, data } as OpenCodeEvent });
      }
    },
    addTab(sessionID: string) {
      if (!tabList.includes(sessionID)) tabList = [...tabList, sessionID];
      runEffects();
    },
    removeTab(sessionID: string) {
      tabList = tabList.filter((item) => item !== sessionID);
      runEffects();
    },
    setRoute(next: { type: 'home' } | { type: 'session'; sessionID: string }) {
      route = next;
      runEffects();
    },
  };
}

function createMockTty() {
  const writes: string[] = [];
  let closed = false;
  const writer: TtyWriter = {
    write(data) {
      writes.push(data);
    },
    close() {
      closed = true;
    },
  };

  return {
    writer,
    writes,
    isClosed: () => closed,
    openTty: () => writer,
  };
}

const kittyOkDeps: KittyDeps = {
  readlink: () => {
    throw new Error('ENOENT');
  },
  version: async () => 'kitty 0.49.0 created by Kovid Goyal\n',
};

const kittyOldDeps: KittyDeps = {
  readlink: () => {
    throw new Error('ENOENT');
  },
  version: async () => 'kitty 0.45.0 created by Kovid Goyal\n',
};

describe('detectTerminal', () => {
  test('detects supported OSC 9;4 terminals and skips herdr-core', async () => {
    expect(await detectTerminal({ TERM_PROGRAM: 'ghostty' })).toBe('ghostty');
    expect(await detectTerminal({ TERM_PROGRAM: 'ghostty', HC_TERMINAL_ID: 't1' })).toBeUndefined();
    expect(await detectTerminal({ TERM_PROGRAM: 'iTerm.app' })).toBe('iterm2');
    expect(await detectTerminal({ LC_TERMINAL: 'iTerm2' })).toBe('iterm2');
    expect(await detectTerminal({ ITERM_SESSION_ID: 'w0t0p0:123' })).toBe('iterm2');
    expect(await detectTerminal({ TERM_PROGRAM: 'WezTerm' })).toBe('wezterm');
    expect(await detectTerminal({ WEZTERM_EXECUTABLE: '/usr/bin/wezterm' })).toBe('wezterm');
    expect(await detectTerminal({ WT_SESSION: 'abc' })).toBe('windows-terminal');
    expect(
      await detectTerminal({ TERM_PROGRAM: 'kitty', TERM_PROGRAM_VERSION: '0.47.0' }, kittyOkDeps),
    ).toBe('kitty');
    expect(
      await detectTerminal({ KITTY_WINDOW_ID: '1', KITTY_INSTALLATION_DIR: '/x' }, kittyOldDeps),
    ).toBeUndefined();
    expect(await detectTerminal({ TERM_PROGRAM: 'rex' })).toBeUndefined();
  });
});

describe('setupTerminalProgress', () => {
  test('emits OSC 7501 only in an unknown terminal outside tmux', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    expect(cleanup).toBeDefined();

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('permission.asked', {
      id: 'per_1',
      sessionID: 'ses_1',
      action: 'bash',
      resources: ['git status'],
    });
    mock.emit('permission.replied', { sessionID: 'ses_1', requestID: 'per_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    mock.emit('session.idle', { sessionID: 'ses_1' });
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.interrupted', { sessionID: 'ses_1' });
    await flush();

    const expectedMsg = Buffer.from('bash: git status', 'utf8').toString('base64');

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${expectedMsg}\x1b\\`,
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=done:app=opencode\x1b\\',
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=error:app=opencode\x1b\\',
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=idle:app=opencode\x1b\\',
    ]);

    cleanup!();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=clear\x1b\\');
    expect(tty.isClosed()).toBe(true);
  });

  test('keeps reporting working while a visible session has a running shell', async () => {
    const running = {
      id: 'sh_0',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_1' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    mock.emit('shell.created', {
      info: { id: 'sh_1', status: 'running', command: 'x', metadata: { sessionID: 'other' } },
    });
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.emit('shell.exited', { id: 'sh_0', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=done:app=opencode\x1b\\');

    cleanup!();
  });

  test('does not overwrite an error when an unrelated shell event arrives', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    mock.emit('shell.created', {
      info: { id: 'sh_1', status: 'running', command: 'x', metadata: { sessionID: 'other' } },
    });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=error:app=opencode\x1b\\');

    cleanup!();
  });

  test('reports working when a tab with a running shell opens', async () => {
    const running = {
      id: 'sh_0',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_2' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    expect(tty.writes).toEqual([]);

    mock.addTab('ses_2');
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=working:app=opencode\x1b\\');

    cleanup!();
  });

  test('keeps event-tracked shells across tab changes when shell.list omits them', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('shell.created', {
      info: {
        id: 'sh_wt',
        status: 'running',
        command: 'sleep 1',
        metadata: { sessionID: 'ses_1' },
      },
    });
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.addTab('ses_2');
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.emit('shell.exited', { id: 'sh_wt', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=idle:app=opencode\x1b\\');

    cleanup!();
  });

  test('emits idle rather than done when closing a tab with a running shell after its turn succeeded', async () => {
    const running = {
      id: 'sh_0',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_1' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.removeTab('ses_1');
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=idle:app=opencode\x1b\\',
    ]);

    mock.addTab('ses_1');
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=working:app=opencode\x1b\\');

    cleanup!();
  });

  test('transitions from error to working when a new visible shell starts or a tab with a running shell opens', async () => {
    const running = {
      id: 'sh_2',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_2' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=error:app=opencode\x1b\\');

    mock.emit('shell.created', {
      info: { id: 'sh_1', status: 'running', command: 'sleep 1', metadata: { sessionID: 'ses_1' } },
    });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=working:app=opencode\x1b\\');

    mock.emit('shell.exited', { id: 'sh_1', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=idle:app=opencode\x1b\\');

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=error:app=opencode\x1b\\');

    mock.addTab('ses_2');
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=working:app=opencode\x1b\\');

    cleanup!();
  });

  test('preserves error when a turn fails while a visible shell is already running', async () => {
    const running = {
      id: 'sh_0',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_1' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=error:app=opencode\x1b\\',
    ]);

    mock.emit('shell.exited', { id: 'sh_0', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=error:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('preserves error on a visible tab when another tab with a running shell closes', async () => {
    const running = {
      id: 'sh_2',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_2' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1', 'ses_2'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.failed', { sessionID: 'ses_1', error: {} });
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=error:app=opencode\x1b\\',
    ]);

    mock.removeTab('ses_2');
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=error:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('emits idle rather than stale done when a closed tab succeeded while another tab had a running shell', async () => {
    const running = {
      id: 'sh_1',
      status: 'running',
      command: 'sleep 1',
      metadata: { sessionID: 'ses_1' },
    };
    const mock = createMockContext({ initialTabs: ['ses_1', 'ses_2'], shells: [running] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    mock.emit('session.execution.started', { sessionID: 'ses_2' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_2' });
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.removeTab('ses_2');
    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.emit('shell.exited', { id: 'sh_1', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=idle:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('preserves blocked when a visible shell starts and exits', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('permission.asked', {
      id: 'per_1',
      sessionID: 'ses_1',
      action: 'shell',
      resources: ['sleep 1'],
    });
    await flush();
    const blockedWrite = tty.writes.at(-1);

    expect(blockedWrite).toContain('state=blocked');

    mock.emit('shell.created', {
      info: { id: 'sh_1', status: 'running', command: 'sleep 1', metadata: { sessionID: 'ses_1' } },
    });
    mock.emit('shell.exited', { id: 'sh_1', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes.at(-1)).toBe(blockedWrite);
    expect(tty.writes).toHaveLength(2);

    cleanup!();
  });

  test('syncs pre-existing shells on cold start and for worktree tabs', async () => {
    const shellsByLocation: Record<string, Record<string, unknown>[]> = {
      '': [],
      '/wt/feature': [],
    };
    const mock = createMockContext({
      initialTabs: ['ses_1'],
      location: { directory: '/repo' },
      sessionLocations: {
        ses_1: { directory: '/repo' },
        ses_wt: { directory: '/wt/feature' },
      },
      shellsByLocation,
      syncShells: async (location) => {
        if (!location) {
          shellsByLocation[''] = [
            {
              id: 'sh_default',
              status: 'running',
              command: 'sleep 5',
              metadata: { sessionID: 'ses_1' },
            },
          ];
          return;
        }

        if (location.directory === '/wt/feature') {
          shellsByLocation['/wt/feature'] = [
            {
              id: 'sh_wt',
              status: 'running',
              command: 'sleep 5',
              metadata: { sessionID: 'ses_wt' },
            },
          ];
        }
      },
    });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    mock.emit('shell.exited', { id: 'sh_default', status: 'exited', exit: 0 });
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=idle:app=opencode\x1b\\');

    mock.addTab('ses_wt');
    await flush();
    expect(tty.writes.at(-1)).toBe('\x1b]7501;state=working:app=opencode\x1b\\');

    cleanup!();
  });

  test('re-syncs shells on server.connected to clear shells that exited while disconnected', async () => {
    const shellsByLocation: Record<string, Record<string, unknown>[]> = {
      '': [{ id: 'sh_0', status: 'running', command: 'sleep 5', metadata: { sessionID: 'ses_1' } }],
    };
    const invalidated: (string | undefined)[] = [];
    const mock = createMockContext({
      initialTabs: ['ses_1'],
      shellsByLocation,
      invalidateShells: (location) => invalidated.push(location?.directory),
      syncShells: async () => {},
    });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    await flush();
    expect(tty.writes).toEqual(['\x1b]7501;state=working:app=opencode\x1b\\']);

    shellsByLocation[''] = [];
    mock.emit('server.connected', {});
    await flush();
    expect(invalidated).toEqual([undefined]);
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=idle:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('runs cleanly when context.data.shell is unavailable', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'], omitShellApi: true });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();
    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=done:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('skips OSC 9;4 in herdr-core when HC_TERMINAL_ID is set alongside TERM_PROGRAM=ghostty', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty', HC_TERMINAL_ID: 't1' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();
    cleanup!();

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]7501;state=done:app=opencode\x1b\\',
      '\x1b]7501;state=clear\x1b\\',
    ]);
  });

  test.each([
    ['iTerm2', { TERM_PROGRAM: 'iTerm.app' }],
    ['Ghostty', { TERM_PROGRAM: 'ghostty' }],
    ['kitty', { TERM_PROGRAM: 'kitty', TERM_PROGRAM_VERSION: '0.49.0' }],
    ['WezTerm', { TERM_PROGRAM: 'WezTerm' }],
    ['Windows Terminal', { WT_SESSION: 'win-1' }],
  ])('emits both OSC 7501 and OSC 9;4 in %s outside tmux', async (_name, env) => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env,
      kittyDeps: kittyOkDeps,
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();
    cleanup!();

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]9;4;3\x07',
      '\x1b]7501;state=done:app=opencode\x1b\\',
      '\x1b]9;4;0\x07',
      '\x1b]9;4;0\x07',
      '\x1b]7501;state=clear\x1b\\',
    ]);
  });

  test('emits tmux-wrapped OSC 7501 and OSC 9;4 inside tmux', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TMUX: '/tmp/tmux-1000/default,1,0', TERM_PROGRAM: 'iTerm.app' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('permission.asked', {
      id: 'per_1',
      sessionID: 'ses_1',
      action: 'bash',
      resources: ['ls'],
    });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();
    cleanup!();

    const permMsg = Buffer.from('bash: ls', 'utf8').toString('base64');

    expect(tty.writes).toEqual([
      '\x1bPtmux;\x1b\x1b]7501;state=working:app=opencode\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]9;4;3\x07\x1b\\',
      `\x1bPtmux;\x1b\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${permMsg}\x07\x1b\\`,
      '\x1bPtmux;\x1b\x1b]9;4;4;50\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]7501;state=done:app=opencode\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]9;4;0\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]9;4;0\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]7501;state=clear\x07\x1b\\',
    ]);
  });

  test('emits wrapped OSC 7501 inside tmux for terminals without OSC 9;4 support', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TMUX: '/tmp/tmux-1000/default,1,0', TERM_PROGRAM: 'Apple_Terminal' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    expect(cleanup).toBeDefined();

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    await flush();
    cleanup!();

    expect(tty.writes).toEqual([
      '\x1bPtmux;\x1b\x1b]7501;state=working:app=opencode\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]7501;state=clear\x07\x1b\\',
    ]);
  });

  test('aggregates multiple visible sessions by priority and deduplicates consecutive payloads', async () => {
    const mock = createMockContext({ initialTabs: ['ses_a', 'ses_b'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_a' });
    mock.emit('permission.asked', {
      id: 'per_a',
      sessionID: 'ses_a',
      action: 'bash',
      resources: ['rm -rf build'],
    });

    // Sibling session starting and finishing must not clobber ses_a's blocked state
    mock.emit('session.execution.started', { sessionID: 'ses_b' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_b' });
    await flush();

    const blockedMsg = Buffer.from('bash: rm -rf build', 'utf8').toString('base64');

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]9;4;3\x07',
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${blockedMsg}\x1b\\`,
      '\x1b]9;4;4;50\x07',
    ]);

    // Resolving ses_a transitions back to working, then done
    mock.emit('permission.replied', { sessionID: 'ses_a', requestID: 'per_a' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_a' });
    await flush();

    expect(tty.writes.slice(4)).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]9;4;3\x07',
      '\x1b]7501;state=done:app=opencode\x1b\\',
      '\x1b]9;4;0\x07',
    ]);

    // Unrelated session not in tabs or route is ignored
    mock.emit('session.execution.started', { sessionID: 'ses_hidden' });
    await flush();
    expect(tty.writes).toHaveLength(8);

    cleanup!();
  });

  test('hydrates pre-existing permissions on attach and forms on tab switch', async () => {
    const mock = createMockContext({
      initialTabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: ['git diff'] }],
      },
      forms: {
        ses_2: [{ id: 'frm_2', sessionID: 'ses_2', title: 'Choose branch', fields: [] }],
      },
    });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    const permMsg = Buffer.from('bash: git diff', 'utf8').toString('base64');

    await eventually(() => tty.writes.length >= 2);
    expect(tty.writes).toEqual([
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${permMsg}\x1b\\`,
      '\x1b]9;4;4;50\x07',
    ]);

    // Opening a tab with a pending form emits the updated OSC 7501 message without duplicating OSC 9;4;4;50
    mock.addTab('ses_2');
    const formMsg = Buffer.from('Choose branch', 'utf8').toString('base64');

    await eventually(() => tty.writes.length >= 3);
    expect(tty.writes[2]).toBe(
      `\x1b]7501;state=blocked:kind=question:app=opencode:msg=${formMsg}\x1b\\`,
    );
    expect(tty.writes).toHaveLength(3);

    cleanup!();
  });

  test('re-reports OSC 9;4 periodically in kitty without re-sending OSC 7501 and stops on disposal', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'kitty', TERM_PROGRAM_VERSION: '0.49.0' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
      kittyKeepaliveMs: 15,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    await eventually(() => tty.writes.filter((entry) => entry === '\x1b]9;4;3\x07').length >= 3);

    expect(tty.writes.filter((entry) => entry.includes('7501'))).toHaveLength(1);
    cleanup!();

    const countAfterCleanup = tty.writes.length;

    await Bun.sleep(40);
    expect(tty.writes).toHaveLength(countAfterCleanup);
  });

  test('disables everything when OPENCODE_TERMINAL_PROGRESS is 0, false, or no', async () => {
    for (const value of ['0', 'false', 'NO']) {
      const mock = createMockContext({ initialTabs: ['ses_1'] });
      let opened = false;
      const cleanup = await setupTerminalProgress(mock.context, {
        env: { OPENCODE_TERMINAL_PROGRESS: value, TERM_PROGRAM: 'ghostty' },
        openTty: () => {
          opened = true;
          return undefined;
        },
        runEffect: mock.registerEffect,
      });

      expect(cleanup).toBeUndefined();
      expect(opened).toBe(false);
      expect(mock.toasts).toEqual([]);
    }
  });

  test('returns undefined and warns when opening TTY fails', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty' },
      openTty: () => undefined,
      runEffect: mock.registerEffect,
    });

    expect(cleanup).toBeUndefined();
    expect(mock.toasts).toEqual([
      {
        title: 'Terminal progress disabled',
        message: 'Could not open /dev/tty for status reports.',
        variant: 'warning',
      },
    ]);
  });

  test('does not keep stale error or done across turns in other tabs', async () => {
    const mock = createMockContext({ initialTabs: ['ses_a', 'ses_b'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    // ses_b fails while ses_a is running; ses_a succeeding reports done, not stale error
    mock.emit('session.execution.started', { sessionID: 'ses_a' });
    mock.emit('session.execution.started', { sessionID: 'ses_b' });
    mock.emit('session.execution.failed', { sessionID: 'ses_b', error: {} });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_a' });

    // Later ses_b starts and is interrupted; reports idle, not stale done
    mock.emit('session.execution.started', { sessionID: 'ses_b' });
    mock.emit('session.execution.interrupted', { sessionID: 'ses_b' });
    await flush();

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]9;4;3\x07',
      '\x1b]7501;state=done:app=opencode\x1b\\',
      '\x1b]9;4;0\x07',
      '\x1b]7501;state=working:app=opencode\x1b\\',
      '\x1b]9;4;3\x07',
      '\x1b]7501;state=idle:app=opencode\x1b\\',
      '\x1b]9;4;0\x07',
    ]);

    cleanup!();
  });

  test('clears blocked state when its tab closes and re-hydrates if reopened', async () => {
    const mock = createMockContext({
      initialTabs: ['ses_1'],
      permissions: {
        ses_1: [{ id: 'per_1', sessionID: 'ses_1', action: 'bash', resources: ['git push'] }],
      },
    });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'ghostty' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    const msg = Buffer.from('bash: git push', 'utf8').toString('base64');

    await eventually(() => tty.writes.length >= 2);
    expect(tty.writes).toEqual([
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${msg}\x1b\\`,
      '\x1b]9;4;4;50\x07',
    ]);

    // Closing the blocked tab clears the terminal state
    mock.removeTab('ses_1');
    await eventually(() => tty.writes.length >= 4);
    expect(tty.writes.slice(2)).toEqual([
      '\x1b]7501;state=idle:app=opencode\x1b\\',
      '\x1b]9;4;0\x07',
    ]);

    // Events for the closed tab are ignored once forgotten
    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    await flush();
    expect(tty.writes).toHaveLength(4);

    // Reopening the tab re-hydrates the still-pending permission
    mock.addTab('ses_1');
    await eventually(() => tty.writes.length >= 6);
    expect(tty.writes.slice(4)).toEqual([
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${msg}\x1b\\`,
      '\x1b]9;4;4;50\x07',
    ]);

    cleanup!();
  });

  test('falls back to remaining wait detail when the newer wait on one session resolves', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const tty = createMockTty();
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: tty.openTty,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('permission.asked', {
      id: 'per_1',
      sessionID: 'ses_1',
      action: 'bash',
      resources: ['git status'],
    });
    mock.emit('permission.asked', {
      id: 'per_2',
      sessionID: 'ses_1',
      action: 'bash',
      resources: ['git diff'],
    });
    mock.emit('permission.replied', { sessionID: 'ses_1', requestID: 'per_2' });
    mock.emit('permission.replied', { sessionID: 'ses_1', requestID: 'per_1' });
    await flush();

    const firstMsg = Buffer.from('bash: git status', 'utf8').toString('base64');
    const secondMsg = Buffer.from('bash: git diff', 'utf8').toString('base64');

    expect(tty.writes).toEqual([
      '\x1b]7501;state=working:app=opencode\x1b\\',
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${firstMsg}\x1b\\`,
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${secondMsg}\x1b\\`,
      `\x1b]7501;state=blocked:kind=permission:app=opencode:msg=${firstMsg}\x1b\\`,
      '\x1b]7501;state=working:app=opencode\x1b\\',
    ]);

    cleanup!();
  });

  test('recovers the event queue after a callback failure', async () => {
    const mock = createMockContext({ initialTabs: ['ses_1'] });
    const writes: string[] = [];
    let shouldThrow = true;
    const writer: TtyWriter = {
      write(data) {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error('transient write failure');
        }

        writes.push(data);
      },
      close() {},
    };
    const cleanup = await setupTerminalProgress(mock.context, {
      env: { TERM_PROGRAM: 'rex' },
      openTty: () => writer,
      runEffect: mock.registerEffect,
    });

    mock.emit('session.execution.started', { sessionID: 'ses_1' });
    mock.emit('session.execution.succeeded', { sessionID: 'ses_1' });
    await flush();

    expect(writes).toEqual(['\x1b]7501;state=done:app=opencode\x1b\\']);
    cleanup!();
  });

  test('default export delegates to setupTerminalProgress', async () => {
    const previous = process.env['OPENCODE_TERMINAL_PROGRESS'];

    process.env['OPENCODE_TERMINAL_PROGRESS'] = '0';
    try {
      const mock = createMockContext();

      expect(plugin.id).toBe('opencode-terminal-progress');
      expect(await plugin.setup(mock.context)).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env['OPENCODE_TERMINAL_PROGRESS'];
      else process.env['OPENCODE_TERMINAL_PROGRESS'] = previous;
    }
  });
});
