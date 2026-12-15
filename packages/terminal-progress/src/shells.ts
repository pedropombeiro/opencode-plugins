import type { Plugin } from '@opencode/plugin/tui';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';

export type ShellInfo = ReturnType<Plugin.Context['data']['shell']['list']>[number];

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

  function active(): boolean {
    const sessions = visible();

    for (const owner of owners.values()) {
      if (sessions.has(owner)) return true;
    }

    return false;
  }

  return { seed, handle, active };
}
