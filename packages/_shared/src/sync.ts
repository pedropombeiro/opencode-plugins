import type { Plugin } from '@opencode/plugin/tui';
import type { OpenCodeEvent } from './opencode.ts';

type SyncContext = Pick<Plugin.Context, 'data' | 'ui'>;

export type EffectRunner = (fn: () => void) => void;

export interface WaitSyncOptions {
  context: SyncContext;
  handle: (event: OpenCodeEvent) => Promise<void> | void;
  runEffect?: EffectRunner;
  enqueue?: (action: () => Promise<void>) => Promise<void>;
  onVisibleChange?: (visible: Set<string>) => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface WaitSync {
  syncVisible(): void;
  stop(): void;
}

export function visibleSessions(context: SyncContext): Set<string> {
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

export function createWaitSync(options: WaitSyncOptions): WaitSync {
  const {
    context,
    handle,
    runEffect,
    enqueue,
    onVisibleChange,
    baseDelayMs = 200,
    maxDelayMs = 2000,
  } = options;
  const syncedSessions = new Set<string>();
  const inFlightSyncs = new Set<string>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  const isVisible = (sessionID: string): boolean => visibleSessions(context).has(sessionID);

  const syncSession = async (sessionID: string): Promise<boolean> => {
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

    const replay = async (): Promise<void> => {
      if (disposed || !isVisible(sessionID)) return;

      for (const permission of permissionApi?.list(sessionID) ?? []) {
        if (disposed || !isVisible(sessionID)) return;

        await handle({ type: 'permission.asked', data: permission } as OpenCodeEvent);
      }

      for (const form of formApi?.list(sessionID) ?? []) {
        if (disposed || !isVisible(sessionID)) return;

        await handle({ type: 'form.created', data: { form } } as OpenCodeEvent);
      }
    };

    if (enqueue) {
      await enqueue(replay);
    } else {
      await replay();
    }

    return succeeded;
  };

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
        if (disposed || !isVisible(sessionID)) return;

        if (ok) {
          syncedSessions.add(sessionID);
          return;
        }

        const delay = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
        const retry = setTimeout(() => {
          retryTimers.delete(sessionID);
          if (!disposed && isVisible(sessionID)) {
            scheduleSync(sessionID, attempt + 1);
          }
        }, delay);

        retry.unref();
        retryTimers.set(sessionID, retry);
      });
  };

  const syncVisible = (): void => {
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

    onVisibleChange?.(current);

    for (const sessionID of current) {
      scheduleSync(sessionID);
    }
  };

  syncVisible();

  const stopSlot = runEffect
    ? context.ui.slot?.({
        append: 'app',
        render: () => {
          runEffect(() => {
            syncVisible();
          });
          return null;
        },
      })
    : undefined;

  const stop = (): void => {
    disposed = true;
    stopSlot?.();
    for (const retry of retryTimers.values()) clearTimeout(retry);
    retryTimers.clear();
  };

  return { syncVisible, stop };
}
