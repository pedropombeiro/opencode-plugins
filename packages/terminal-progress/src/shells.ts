import type { Plugin } from '@opencode/plugin/tui';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';

export type ShellInfo = ReturnType<Plugin.Context['data']['shell']['list']>[number];
export type ShellLocation = Parameters<Plugin.Context['data']['shell']['list']>[0];
export type ShellTracker = ReturnType<typeof createShellTracker>;

type ShellSyncContext = Pick<Plugin.Context, 'data'> & Partial<Pick<Plugin.Context, 'location'>>;

export interface ShellSyncOptions {
  context: ShellSyncContext;
  tracker: ShellTracker;
  visible: () => ReadonlySet<string>;
  runQueued: (action: () => Promise<void>) => void;
  onChange: () => void;
}

export function isShellEvent(event: OpenCodeEvent): boolean {
  switch (event.type) {
    case 'shell.created':
    case 'shell.exited':
    case 'shell.deleted':
      return true;
    default:
      return false;
  }
}

function removedShellID(event: OpenCodeEvent): string | undefined {
  switch (event.type) {
    case 'shell.exited':
      return event.data.status === 'running' ? undefined : event.data.id;
    case 'shell.deleted':
      return event.data.id;
    default:
      return undefined;
  }
}

function locationKey(location: ShellLocation): string {
  return location?.directory ?? '';
}

export function visibleShellLocations(
  context: ShellSyncContext,
  sessions: ReadonlySet<string>,
): ShellLocation[] {
  const defaultDir = context.location?.directory ?? context.data.location?.default?.().directory;
  const seen = new Set<string>(['']);
  const locations: ShellLocation[] = [undefined];

  if (defaultDir) seen.add(defaultDir);

  for (const sessionID of sessions) {
    const location = context.data.session.get?.(sessionID)?.location;

    if (!location || seen.has(location.directory)) continue;

    seen.add(location.directory);
    locations.push(location);
  }

  return locations;
}

export function createShellTracker(visible: () => ReadonlySet<string>) {
  const owners = new Map<string, string>();

  function add(info: ShellInfo): boolean {
    const owner: unknown = info.metadata['sessionID'];

    if (info.status !== 'running' || typeof owner !== 'string') return false;

    owners.set(info.id, owner);
    return true;
  }

  function seed(shells: readonly ShellInfo[]): void {
    owners.clear();

    for (const info of shells) add(info);
  }

  function merge(shells: readonly ShellInfo[], ignore?: ReadonlySet<string>): boolean {
    let changed = false;

    for (const info of shells) {
      if (ignore?.has(info.id)) continue;
      if (add(info)) changed = true;
    }

    return changed;
  }

  function handle(event: OpenCodeEvent): boolean {
    switch (event.type) {
      case 'shell.created':
        return add(event.data.info);
      case 'shell.exited':
        return event.data.status === 'running' ? false : owners.delete(event.data.id);
      case 'shell.deleted':
        return owners.delete(event.data.id);
      default:
        return false;
    }
  }

  function active(sessions: ReadonlySet<string> = visible()): boolean {
    for (const owner of owners.values()) {
      if (sessions.has(owner)) return true;
    }

    return false;
  }

  return { seed, merge, handle, active };
}

export function createShellSync(options: ShellSyncOptions) {
  const { context, tracker, visible, runQueued, onChange } = options;
  const synced = new Set<string>();
  const inFlight = new Set<string>();
  const removedTrackers = new Set<Set<string>>();
  const eventBuffers = new Set<OpenCodeEvent[]>();
  let refreshSeq = 0;
  let disposed = false;

  const syncLocation = (location: ShellLocation): void => {
    const shellApi = context.data.shell;

    if (disposed || !shellApi) return;

    const key = locationKey(location);

    if (synced.has(key) || inFlight.has(key)) return;

    if (!shellApi.sync) {
      synced.add(key);
      if (tracker.merge(shellApi.list(location))) onChange();
      return;
    }

    const seq = refreshSeq;
    const removed = new Set<string>();

    inFlight.add(key);
    removedTrackers.add(removed);

    void (async () => {
      let ok = true;

      try {
        await shellApi.sync(location);
      } catch {
        ok = false;
      }

      runQueued(async () => {
        inFlight.delete(key);
        removedTrackers.delete(removed);
        if (disposed || !ok || seq !== refreshSeq) return;

        synced.add(key);
        if (tracker.merge(shellApi.list(location), removed)) onChange();
      });
    })();
  };

  const syncLocations = (locations: readonly ShellLocation[]): void => {
    for (const location of locations) syncLocation(location);
  };

  const handleEvent = (event: OpenCodeEvent): void => {
    for (const buffer of eventBuffers) buffer.push(event);

    const removedID = removedShellID(event);

    if (removedID) {
      for (const removed of removedTrackers) removed.add(removedID);
    }

    if (tracker.handle(event)) onChange();
  };

  const refresh = (locations: readonly ShellLocation[]): void => {
    const shellApi = context.data.shell;

    if (disposed || !shellApi) return;

    const seq = ++refreshSeq;
    const buffer: OpenCodeEvent[] = [];

    synced.clear();
    eventBuffers.add(buffer);

    const tasks = locations.map(async (location) => {
      shellApi.invalidate?.(location);
      if (shellApi.sync) await shellApi.sync(location);
    });

    void Promise.allSettled(tasks).then((results) => {
      runQueued(async () => {
        eventBuffers.delete(buffer);
        if (disposed || seq !== refreshSeq) return;

        const allSucceeded = results.every((result) => result.status === 'fulfilled');

        if (!allSucceeded) return;

        const fresh: ShellInfo[] = [];

        synced.clear();

        for (const location of locations) {
          synced.add(locationKey(location));
          fresh.push(...shellApi.list(location));
        }

        tracker.seed(fresh);
        for (const event of buffer) tracker.handle(event);
        onChange();
        syncLocations(visibleShellLocations(context, visible()));
      });
    });
  };

  const stop = (): void => {
    disposed = true;
    removedTrackers.clear();
    eventBuffers.clear();
  };

  return { syncLocations, handleEvent, refresh, stop };
}
