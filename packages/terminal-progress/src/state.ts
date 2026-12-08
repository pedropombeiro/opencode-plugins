import type { Osc7501Status } from './osc7501.ts';

export type PaneSessionState = Exclude<Osc7501Status, { state: 'clear' }>;
export type BlockedSessionState = Extract<PaneSessionState, { state: 'blocked' }>;
export type TerminalSessionState = Extract<PaneSessionState, { state: 'done' | 'error' | 'idle' }>;

interface ActiveSession {
  waits: Map<string, BlockedSessionState>;
  order: number;
}

export function osc94Code(state: PaneSessionState['state']): string {
  switch (state) {
    case 'blocked':
      return '4;50';
    case 'working':
      return '3';
    case 'error':
      return '2';
    case 'done':
    case 'idle':
      return '0';
  }
}

export function createPaneState() {
  const active = new Map<string, ActiveSession>();
  let seq = 0;

  function activeStatus(): PaneSessionState | undefined {
    let bestBlocked: { order: number; status: BlockedSessionState } | undefined;
    let hasWorking = false;

    for (const entry of active.values()) {
      if (entry.waits.size > 0) {
        let latestWait!: BlockedSessionState;

        for (const wait of entry.waits.values()) latestWait = wait;
        if (!bestBlocked || entry.order > bestBlocked.order) {
          bestBlocked = { order: entry.order, status: latestWait };
        }
      } else {
        hasWorking = true;
      }
    }

    if (bestBlocked) return bestBlocked.status;
    if (hasWorking) return { state: 'working' };

    return undefined;
  }

  function setWorking(sessionID: string): PaneSessionState {
    const existing = active.get(sessionID);

    if (existing) {
      existing.waits.clear();
      existing.order = ++seq;
    } else {
      active.set(sessionID, { waits: new Map(), order: ++seq });
    }

    return activeStatus()!;
  }

  function addWait(
    sessionID: string,
    requestID: string,
    status: BlockedSessionState,
  ): PaneSessionState {
    const existing = active.get(sessionID);
    const waits = existing ? existing.waits : new Map<string, BlockedSessionState>();

    waits.delete(requestID);
    waits.set(requestID, status);
    active.set(sessionID, { waits, order: ++seq });
    return activeStatus()!;
  }

  function resolveWait(sessionID: string, requestID: string): PaneSessionState | undefined {
    const existing = active.get(sessionID);

    if (!existing || !existing.waits.delete(requestID)) return undefined;

    return activeStatus()!;
  }

  function finish(sessionID: string, state: TerminalSessionState): PaneSessionState {
    active.delete(sessionID);
    return activeStatus() ?? state;
  }

  function prune(visible: ReadonlySet<string>): {
    removed: string[];
    status: PaneSessionState | undefined;
  } {
    const removed: string[] = [];

    for (const sessionID of [...active.keys()]) {
      if (!visible.has(sessionID)) {
        active.delete(sessionID);
        removed.push(sessionID);
      }
    }

    return {
      removed,
      status: removed.length > 0 ? (activeStatus() ?? { state: 'idle' }) : undefined,
    };
  }

  return { activeStatus, setWorking, addWait, resolveWait, finish, prune };
}
