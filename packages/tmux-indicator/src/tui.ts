import { realpathSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Plugin } from '@opencode/plugin/tui';
import { createEffect } from 'solid-js';
import {
  createAgentStateTracker,
  createViewFilter,
  exec,
  type OpenCodeEvent,
} from '../../_shared/src/index.ts';
import { createNavigation, type OpenSessionResult } from './navigation.ts';

async function tmux(...args: string[]): Promise<string> {
  const result = await exec('tmux', args);

  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout;
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path.replace(/\/+$/, '');
  }
}

function resolveDirectory(context: Plugin.Context): string | undefined {
  const raw =
    context.location?.directory ?? context.data.location?.default?.().directory ?? undefined;

  return raw ? canonicalPath(raw) : undefined;
}

function visibleSessions(context: Plugin.Context): Set<string> {
  const roots = new Set<string>();
  const route = context.ui.router.current();

  if (route.type === 'session') {
    roots.add(context.data.session.root(route.sessionID));
  }

  if (context.ui.tabs.enabled()) {
    for (const tab of context.ui.tabs.list()) roots.add(tab.sessionID);
  }

  const sessions = new Set<string>();

  for (const root of roots) {
    const family = context.data.session.family?.(root);

    if (family && family.length > 0) {
      for (const member of family) sessions.add(member);
    } else {
      sessions.add(root);
    }
  }

  return sessions;
}

function focusSession(context: Plugin.Context, sessionID: string): boolean {
  const root = context.data.session.root(sessionID);

  if (context.ui.tabs.enabled() && root === sessionID && context.ui.tabs.focus(sessionID)) {
    return true;
  }

  context.ui.router.navigate({ type: 'session', sessionID });
  return true;
}

async function ensureSessionLoaded(context: Plugin.Context, sessionID: string): Promise<void> {
  if (context.data.session.get?.(sessionID)) return;

  try {
    await context.data.session.sync?.(sessionID);
  } catch {
    // Ignore sync errors so callers can handle missing sessions gracefully
  }
}

async function selectSession(context: Plugin.Context, sessionID: string): Promise<boolean> {
  await ensureSessionLoaded(context, sessionID);
  return focusSession(context, sessionID);
}

async function openSession(
  context: Plugin.Context,
  sessionID: string,
  onOpened: () => void,
): Promise<OpenSessionResult> {
  await ensureSessionLoaded(context, sessionID);
  const session = context.data.session.get?.(sessionID);

  if (!session) return 'not-found';

  const currentDirectory = resolveDirectory(context);
  const sessionDirectory = session.location?.directory;

  if (
    currentDirectory &&
    sessionDirectory &&
    currentDirectory !== canonicalPath(sessionDirectory)
  ) {
    return 'wrong-directory';
  }

  focusSession(context, sessionID);
  onOpened();
  return 'ok';
}

export type EffectRunner = (fn: () => void) => void;

export async function setupTmuxIndicator(
  context: Plugin.Context,
  runEffect: EffectRunner = createEffect,
) {
  if (!process.env['TMUX']) return;

  const tmuxPane = process.env['TMUX_PANE'];

  if (!tmuxPane) return;

  let syncVisible: () => void = () => {};
  const waiting = new Set<string>();
  const navigation = await createNavigation(
    (sessionID) => selectSession(context, sessionID),
    waiting,
    {
      directory: () => resolveDirectory(context),
      open: (sessionID) => openSession(context, sessionID, () => syncVisible()),
    },
  );
  const instanceID = randomUUID();
  const waitingOption = `@opencode-waiting-target-${instanceID}`;
  const tuiOption = `@opencode-tui-target-${instanceID}`;
  let startupGrace = true;
  let disposed = false;
  let pending = Promise.resolve();

  const enqueue = (action: () => Promise<void>): Promise<void> => {
    const next = pending.then(action);

    pending = next.catch(() => {});
    return next;
  };

  const refreshWindow = async (): Promise<void> => {
    const panes = (await tmux('list-panes', '-t', tmuxPane, '-F', '#{pane_id}')).trim().split('\n');
    const options = await Promise.all(panes.map((pane) => tmux('show-options', '-p', '-t', pane)));

    if (options.some((value) => /^@opencode-waiting-target-/m.test(value))) {
      await tmux('set-option', '-w', '-t', tmuxPane, '@opencode-waiting', '1');
    } else {
      await exec('tmux', ['set-option', '-w', '-u', '-t', tmuxPane, '@opencode-waiting']);
    }
  };

  const publish = async (): Promise<void> => {
    if (startupGrace || disposed) return;

    if (waiting.size) {
      await tmux('set-option', '-p', '-t', tmuxPane, waitingOption, navigation.socket);
    } else {
      await exec('tmux', ['set-option', '-p', '-u', '-t', tmuxPane, waitingOption]);
    }

    await refreshWindow();
  };

  const ring = async (): Promise<void> => {
    const tty = (await tmux('display-message', '-t', tmuxPane, '-p', '#{pane_tty}')).trim();

    if (!tty) return;

    try {
      writeFileSync(tty, '\x07');
    } catch {
      // Ignore errors when the pane TTY is no longer writable
    }
  };

  const activate = async (sessionID: string): Promise<void> => {
    waiting.add(sessionID);
    await publish();
    if (!startupGrace && !disposed) await ring();
  };

  const deactivate = async (sessionID: string): Promise<void> => {
    if (waiting.delete(sessionID)) await publish();
  };

  await enqueue(async () => {
    if (disposed) return;

    await tmux('set-option', '-p', '-t', tmuxPane, tuiOption, navigation.socket);
  });

  const timer = setTimeout(() => {
    void enqueue(async () => {
      startupGrace = false;
      if (!waiting.size || disposed) return;

      await publish();
      await ring();
    }).catch(() => {});
  }, 3000);

  timer.unref();

  const tracker = createAgentStateTracker({
    onWaiting: activate,
    onBusy: deactivate,
    onIdle: deactivate,
    onError: deactivate,
  });

  const syncSession = async (sessionID: string): Promise<boolean> => {
    if (disposed) return true;

    const permissionApi = context.data.session.permission;
    const formApi = context.data.session.form;
    let succeeded = true;

    if (permissionApi) {
      try {
        await permissionApi.sync(sessionID);
      } catch {
        succeeded = false;
      }
    }

    if (formApi) {
      try {
        await formApi.sync(sessionID);
      } catch {
        succeeded = false;
      }
    }

    await enqueue(async () => {
      if (disposed) return;

      for (const permission of permissionApi?.list(sessionID) ?? []) {
        await tracker.handle({ type: 'permission.asked', data: permission } as OpenCodeEvent);
      }

      for (const form of formApi?.list(sessionID) ?? []) {
        await tracker.handle({ type: 'form.created', data: { form } } as OpenCodeEvent);
      }
    });
    return succeeded;
  };

  const syncedSessions = new Set<string>();
  const inFlightSyncs = new Set<string>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const scheduleSync = (sessionID: string, attempt = 0): void => {
    if (disposed || syncedSessions.has(sessionID) || inFlightSyncs.has(sessionID)) return;

    const existingTimer = retryTimers.get(sessionID);

    if (existingTimer) {
      clearTimeout(existingTimer);
      retryTimers.delete(sessionID);
    }

    inFlightSyncs.add(sessionID);
    void syncSession(sessionID)
      .catch(() => false)
      .then((ok) => {
        inFlightSyncs.delete(sessionID);
        if (disposed) return;

        if (ok) {
          syncedSessions.add(sessionID);
          return;
        }

        if (!visibleSessions(context).has(sessionID)) return;

        const delay = Math.min(200 * 2 ** attempt, 2000);
        const retry = setTimeout(() => {
          retryTimers.delete(sessionID);
          if (!disposed && visibleSessions(context).has(sessionID)) {
            scheduleSync(sessionID, attempt + 1);
          }
        }, delay);

        retry.unref();
        retryTimers.set(sessionID, retry);
      });
  };

  syncVisible = (): void => {
    const current = visibleSessions(context);

    for (const sessionID of [...syncedSessions]) {
      if (!current.has(sessionID)) syncedSessions.delete(sessionID);
    }

    for (const [sessionID, retry] of retryTimers) {
      if (!current.has(sessionID)) {
        clearTimeout(retry);
        retryTimers.delete(sessionID);
      }
    }

    for (const sessionID of current) {
      scheduleSync(sessionID);
    }
  };

  const shows = createViewFilter(context, tracker.tracks);
  const handle = (event: OpenCodeEvent) => enqueue(() => tracker.handle(event));
  const stop = context.data.listen(({ details }) => {
    if (shows(details)) void handle(details).catch(() => {});
  });

  syncVisible();

  const stopSlot = context.ui.slot?.({
    append: 'app',
    render: () => {
      runEffect(() => {
        syncVisible();
      });
      return null;
    },
  });

  return async () => {
    stop();
    stopSlot?.();
    disposed = true;
    clearTimeout(timer);
    for (const retry of retryTimers.values()) clearTimeout(retry);
    retryTimers.clear();
    await pending;
    await navigation.close();
    await exec('tmux', ['set-option', '-p', '-u', '-t', tmuxPane, waitingOption]);
    await exec('tmux', ['set-option', '-p', '-u', '-t', tmuxPane, tuiOption]);
    await refreshWindow().catch(() => {});
  };
}

export default {
  id: 'opencode-tmux-indicator',
  setup: (context) => setupTmuxIndicator(context),
} satisfies Plugin.Definition;
