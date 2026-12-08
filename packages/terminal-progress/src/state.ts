import type { Osc7501Status } from './osc7501.ts';

export type PaneSessionState = Exclude<Osc7501Status, { state: 'clear' }>;

const PRIORITY: Record<PaneSessionState['state'], number> = {
  idle: 0,
  done: 1,
  error: 2,
  working: 3,
  blocked: 4,
};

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
  const sessions = new Map<string, PaneSessionState>();

  function current(): PaneSessionState {
    let best: PaneSessionState = { state: 'idle' };

    for (const candidate of sessions.values()) {
      if (PRIORITY[candidate.state] >= PRIORITY[best.state]) {
        best = candidate;
      }
    }

    return best;
  }

  function set(sessionID: string, state: PaneSessionState): PaneSessionState {
    sessions.delete(sessionID);
    if (state.state !== 'idle') {
      sessions.set(sessionID, state);
    }

    return current();
  }

  return { set, current };
}
