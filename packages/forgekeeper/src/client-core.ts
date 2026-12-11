// What the terminal and desktop parts share: the status client that leases
// the shown sessions, its heartbeat, and the RPC events that reach it.
import { errorMessage } from '../../_shared/src/index.ts';
import type { InboxState } from './feedback-inbox';
import { HEARTBEAT, HOME, isRpcUnavailable, type EventData, type Output } from './rpc';
import { createStatusClient, samePlace, type StatusClient, type Place } from './status-client';

export { isRpcUnavailable } from './rpc';

type Location = { location: { directory: string } };
type CallOptions = { location?: { directory: string }; signal?: AbortSignal };
type Call = (input: never, options?: CallOptions) => Promise<unknown>;

// The parts of `client.rpc(ForgeSessionRpc)` the clients use. OpenCode types
// results as `unknown`; the server returns what the schemas in rpc.ts describe.
export interface ForgeRpcClient {
  watch: Call;
  refresh: Call;
  release: Call;
  feedback: Call;
  events: {
    on: (
      name: 'status' | 'notice' | 'feedbackChanged' | 'sessionsCleanedUp' | 'cleanupProgress',
      listener: (event: { data: unknown; location?: { directory?: string } }) => void,
    ) => () => void;
  };
}

const at = (directory: string): Location => ({ location: { directory } });

export const loadFeedback = async (rpc: ForgeRpcClient, directory: string) =>
  (await (rpc.feedback as (input: object, options: Location) => Promise<unknown>)(
    {},
    at(directory),
  )) as InboxState;

export interface ForgeConnection {
  client: StatusClient;
  dispose: () => void;
}

export function createLiveStatus(options: {
  clientID: string;
  onChange: () => void;
  heartbeat?: () => void;
  optional?: boolean;
}) {
  let connection: ForgeConnection | undefined;
  let generation = 0;
  const shown = new Map<string, Place>();
  let visible: Place | undefined;

  return {
    get client() {
      return connection?.client;
    },
    connect(rpc: ForgeRpcClient) {
      connection?.dispose();
      connection = connectStatus(rpc, {
        ...options,
        clientID: `${options.clientID}:${++generation}`,
      });
      for (const place of shown.values()) {
        connection.client.show(place);
        connection.client.hide(place);
      }

      if (visible) connection.client.show(visible);
      options.onChange();
    },
    show(place: Place) {
      shown.set(place.key, place);
      visible = place;
      connection?.client.show(place);
    },
    hide(place: Place) {
      if (visible?.key === place.key && visible.directory === place.directory) visible = undefined;
      connection?.client.hide(place);
    },
    move(sessionID: string, directory: string) {
      if (sessionID === HOME) return;

      const current = shown.get(sessionID);

      if (!current || current.directory === directory) return;

      const next: Place = { directory, key: sessionID };

      shown.set(sessionID, next);
      if (visible && samePlace(visible, current)) visible = next;
      connection?.client.move(sessionID, directory);
    },
    dispose() {
      connection?.dispose();
      connection = undefined;
    },
  };
}

// Transport failures from Bun's fetch or the browser's, such as ECONNRESET while the OpenCode
// server restarts or drops its socket. They usually clear on a later attempt.
const transportFailure = (error: unknown) => {
  const message = errorMessage(error).toLowerCase();

  return (
    message.includes('econnreset') ||
    message.includes('econnrefused') ||
    message.includes('epipe') ||
    message.includes('socket connection was closed') ||
    message.includes('socket hang up') ||
    message.includes('failed to fetch') ||
    message.includes('networkerror')
  );
};

const retryable = (error: unknown) => isRpcUnavailable(error) || transportFailure(error);

const UNAVAILABLE_RETRIES = 10;
const UNAVAILABLE_RETRY_DELAY = 1000;

export const PROBE_COOLDOWN = 30_000;

export interface ProbeOptions {
  directory?: string;
  retries?: number;
  delayMs?: number;
  initialDelayMs?: number;
  signal?: AbortSignal;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();

  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Checks whether a server runs Forgekeeper using the existing `watch` RPC with
// no keys so older server plugin versions also pass without creating leases.
export async function probeForgekeeper(
  rpc: Pick<ForgeRpcClient, 'watch'>,
  options?: ProbeOptions,
): Promise<boolean> {
  const watch = rpc.watch as (
    input: { clientID: string; keys: string[] },
    options?: CallOptions,
  ) => Promise<unknown>;
  const retries = options?.retries ?? UNAVAILABLE_RETRIES;
  const delayMs = options?.delayMs ?? UNAVAILABLE_RETRY_DELAY;
  const initialDelayMs = options?.initialDelayMs ?? 0;
  const wait = options?.wait ?? abortableWait;
  const signal = options?.signal;
  const callOptions: CallOptions | undefined =
    options?.directory || signal
      ? {
          ...(options?.directory ? { location: { directory: options.directory } } : {}),
          ...(signal ? { signal } : {}),
        }
      : undefined;

  if (initialDelayMs > 0) {
    if (signal?.aborted) return false;

    await wait(initialDelayMs, signal);
    if (signal?.aborted) return false;
  }

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) return false;

    try {
      await watch({ clientID: 'probe', keys: [] }, callOptions);
      return !signal?.aborted;
    } catch (error) {
      if (signal?.aborted) return false;

      if (retryable(error) && attempt < retries) {
        await wait(delayMs, signal);
        if (signal?.aborted) return false;

        continue;
      }

      return false;
    }
  }
}

export interface ProbeCooldown {
  canProbe: (key: string) => boolean;
  remaining: (key: string) => number;
  record: (key: string) => void;
  reset: (key: string) => void;
  clear: () => void;
}

export function createProbeCooldown(options?: {
  cooldownMs?: number;
  now?: () => number;
}): ProbeCooldown {
  const cooldownMs = options?.cooldownMs ?? PROBE_COOLDOWN;
  const now = options?.now ?? Date.now;
  const lastFailedAt = new Map<string, number>();

  const remaining = (key: string): number => {
    const failedAt = lastFailedAt.get(key);

    if (failedAt === undefined) return 0;

    return Math.max(0, cooldownMs - (now() - failedAt));
  };

  return {
    canProbe: (key: string) => remaining(key) === 0,
    remaining,
    record(key: string) {
      lastFailedAt.set(key, now());
    },
    reset(key: string) {
      lastFailedAt.delete(key);
    },
    clear() {
      lastFailedAt.clear();
    },
  };
}

export function createFeedbackLoader(options: {
  load: (directory: string) => Promise<InboxState>;
  changed: (directory: string, state: InboxState) => void;
  failed: (directory: string, error: string) => void;
  optional?: boolean;
  onMissing?: () => void;
  wait?: (ms: number) => Promise<void>;
}) {
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const requests = new Map<string, number>();
  let generation = 0;
  let responded = false;
  let missing = false;
  const reload = async (
    directory: string,
    reloadOptions?: { force?: boolean },
  ): Promise<InboxState | undefined> => {
    const request = (requests.get(directory) ?? 0) + 1;

    requests.set(directory, request);
    if (missing && !reloadOptions?.force) return undefined;

    const current = generation;
    const latest = () => current === generation && requests.get(directory) === request;

    for (let attempt = 0; ; attempt++) {
      try {
        const state = await options.load(directory);

        if (latest()) {
          responded = true;
          missing = false;
          options.changed(directory, state);
        }

        return state;
      } catch (error) {
        if (options.optional && !responded && isRpcUnavailable(error)) {
          if (latest()) {
            missing = true;
            options.onMissing?.();
          }

          return undefined;
        }

        // While OpenCode starts, the terminal part can call before the server part registers its
        // RPC, and transport failures such as ECONNRESET look the same from here. Retry both for
        // a few seconds before reporting them.
        if (retryable(error) && attempt < UNAVAILABLE_RETRIES && latest()) {
          await wait(UNAVAILABLE_RETRY_DELAY);
          if (latest()) continue;
        }

        if (latest()) options.failed(directory, errorMessage(error));
        return undefined;
      }
    }
  };

  return {
    reload,
    has: (directory: string) => requests.has(directory),
    missing: () => missing,
    refresh: () =>
      missing
        ? Promise.resolve([])
        : Promise.all([...requests.keys()].map((directory) => reload(directory))),
    invalidate() {
      generation++;
      responded = false;
      missing = false;
    },
  };
}

// Connects a status client to the RPC. `onChange` runs after any snapshot or
// setting changes; `heartbeat` runs with each lease renewal, such as to reload
// the inbox.
export function connectStatus(
  rpc: ForgeRpcClient,
  options: { clientID: string; onChange: () => void; heartbeat?: () => void; optional?: boolean },
): ForgeConnection {
  const call = rpc as unknown as Record<
    'watch' | 'refresh' | 'release',
    (input: object, options: Location) => Promise<unknown>
  >;
  const client = createStatusClient({
    clientID: options.clientID,
    watch: async (directory, input) => (await call.watch(input, at(directory))) as Output<'watch'>,
    refresh: async (directory, key) =>
      (await call.refresh({ key }, at(directory))) as Output<'refresh'>,
    release: (directory, clientID) => call.release({ clientID }, at(directory)),
    onChange: options.onChange,
    optional: options.optional,
  });
  const timer = setInterval(() => {
    client.heartbeat();
    options.heartbeat?.();
  }, HEARTBEAT);
  const stop = rpc.events.on('status', (event) => {
    const { directory, key, snapshot } = event.data as EventData<'status'>;

    client.receive(directory, key, snapshot);
  });

  return {
    client,
    dispose() {
      clearInterval(timer);
      stop();
      client.dispose();
    },
  };
}

// A client ID for leases. `crypto.randomUUID` needs a secure context, which a
// browser on a plain-HTTP address lacks.
export const clientID = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
