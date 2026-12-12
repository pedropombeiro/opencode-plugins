import type { Plugin } from '@opencode/plugin';
import type { ReviewRef } from './forge';
import { createKeyedQueue } from './keyed-queue';

export const targetStateKey = (issue: boolean, ref: ReviewRef) =>
  JSON.stringify([issue, ref.forge, ref.host.toLowerCase(), ref.project.toLowerCase(), ref.iid]);

export type TargetState = { key: string; state: 'opened' | 'closed' | 'merged'; at: number };
type Observation = TargetState & { changedAt?: number; openedAt?: number };
type Listener = (
  changes: readonly Observation[],
  source: { directory: string; sessionID?: string; cached?: boolean },
) => void;

export function targetState(state: string): TargetState['state'] | undefined {
  if (state === 'opened' || state === 'closed' || state === 'merged') return state;

  return undefined;
}

// Plugin instances share the signal, not forge response data. Storage retains
// the transition for a later lookup in a moved or reloaded session.
const listeners = new Map<string, Set<Listener>>();
const writes = createKeyedQueue();

export function createObservedTargets(storage: Plugin.Context['storage'], scope: string) {
  const prefix = `status/observed-targets/${encodeURIComponent(scope)}/`;
  const storageKey = (key: string) => `${prefix}${encodeURIComponent(key)}`;
  const read = async (key: string) =>
    (await storage.get(storageKey(key))) as Observation | undefined;

  return {
    read,
    subscribe(listener: Listener) {
      const group = listeners.get(scope) ?? new Set<Listener>();

      group.add(listener);
      listeners.set(scope, group);
      return () => {
        group.delete(listener);
        if (!group.size) listeners.delete(scope);
      };
    },
    async observe(states: readonly TargetState[], source: Parameters<Listener>[1]) {
      const records = await Promise.all(
        states.map((state) =>
          writes.run(storageKey(state.key), async () => {
            const previous = await read(state.key);

            if (previous && state.at < previous.at) return;

            const previousOpenedAt =
              previous?.openedAt ?? (previous?.state === 'opened' ? previous.at : undefined);
            const openedAt = state.state === 'opened' ? state.at : previousOpenedAt;

            if (previous?.state === state.state) {
              if (state.at > previous.at || openedAt !== previous.openedAt) {
                await storage.set(storageKey(state.key), {
                  ...previous,
                  at: state.at,
                  ...(openedAt === undefined ? {} : { openedAt }),
                });
              }

              return;
            }

            const record: Observation = {
              ...state,
              ...(previous ? { changedAt: state.at } : {}),
              ...(openedAt === undefined ? {} : { openedAt }),
            };

            await storage.set(storageKey(state.key), record);
            return record;
          }),
        ),
      );
      const changes = records.filter((record) => record !== undefined);

      if (changes.length)
        for (const listener of listeners.get(scope) ?? []) listener(changes, source);
    },
  };
}
