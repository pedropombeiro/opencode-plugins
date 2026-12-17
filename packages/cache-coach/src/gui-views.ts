// The desktop view model: the adapter that maps host snapshots and server
// reads onto the shapes coach.ts expects, so coach.ts and its modules stay
// unmodified. setup.js wires the adapter to the host.
import {
  createCoach,
  createNotices,
  createTipGate,
  type CoachData,
  type CoachOptions,
  type ConfigClient,
} from './coach.ts';
import { aboutUsd, shortName, type ModelRef } from './cache.ts';
import { parseOptions, type Settings } from './options.ts';

export { aboutUsd, createNotices, createTipGate, parseOptions, shortName };

// Types derived from coach.ts's own contracts, so this file names no client
// types directly.
type SessionInfo = NonNullable<ReturnType<CoachData['session']['get']>>;
type SessionMessages = ReturnType<CoachData['session']['message']['list']>;
type CatalogModels = ReturnType<CoachData['location']['model']['list']>;
type CatalogProviders = ReturnType<CoachData['location']['provider']['list']>;
type ConfigGetInput = Parameters<ConfigClient['config']['get']>[0];
type ConfigEntries = Awaited<ReturnType<ConfigClient['config']['get']>>;

export type { ConfigEntries, SessionInfo };

// The host `Sessions.Get` snapshot the adapter maps from.
export interface SessionSnapshot {
  id: string;
  parentId?: string;
  projectId?: string;
  directory: string;
  cost: number;
  providerId?: string;
  modelId?: string;
  busy: boolean;
}

// Maps a host session snapshot to the SessionInfo shape coach.ts reads. The
// host knows less than the server's SessionInfo, so unknown fields get
// neutral values; coach.ts only reads parentID, the model, and the directory.
export function mapSession(session: SessionSnapshot | undefined): SessionInfo | undefined {
  if (!session) return undefined;

  const { providerId, modelId } = session;

  return {
    id: session.id,
    ...(session.parentId ? { parentID: session.parentId } : {}),
    projectID: session.projectId ?? '',
    cost: session.cost ?? 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
    location: { directory: session.directory },
    ...(providerId && modelId ? { model: { providerID: providerId, id: modelId } } : {}),
  };
}

// Flattens an `/api/model` response body into the coach's model list.
export function mapModels(body: unknown): CatalogModels {
  const data = (body as { data?: unknown } | undefined)?.data;

  return Array.isArray(data) ? (data as CatalogModels) : undefined;
}

// Flattens an `/api/provider` response body into the coach's provider list.
export function mapProviders(body: unknown): CatalogProviders {
  const data = (body as { data?: unknown } | undefined)?.data;

  return Array.isArray(data) ? (data as CatalogProviders) : undefined;
}

// Flattens a message list page into oldest-first order, the order lastStep
// walks from the end of.
export function mapMessages(body: unknown): SessionMessages {
  const data = (body as { data?: unknown } | undefined)?.data;

  if (!Array.isArray(data)) return [];

  return (data as SessionMessages).slice().reverse();
}

export interface CoachDataInput {
  session: (sessionID: string) => SessionInfo | undefined;
  status: (sessionID: string) => 'idle' | 'running';
  cost: (sessionID: string) => number;
  messages: (sessionID: string) => SessionMessages;
  models: (location?: { directory: string }) => CatalogModels;
  providers: (location?: { directory: string }) => CatalogProviders;
  sync: (location?: { directory: string }) => Promise<void>;
  config: (location?: { directory?: string }) => Promise<ConfigEntries>;
}

// Builds the data half and config client of CoachOptions from raw accessors.
// `messages` serves cached reads synchronously, as renders need; the refetch
// happens outside. The coach's `sync` calls become refetches of the catalog.
export function createCoachData(input: CoachDataInput): Pick<CoachOptions, 'data' | 'client'> {
  return {
    data: {
      session: {
        get: input.session,
        status: input.status,
        cost: input.cost,
        message: {
          list: input.messages,
          get: (sessionID, messageID) =>
            input.messages(sessionID).find((message) => message.id === messageID),
        },
      },
      location: {
        model: { list: input.models, sync: input.sync },
        provider: { list: input.providers, sync: input.sync },
      },
    },
    client: () => ({
      config: {
        get: (request?: ConfigGetInput) => input.config(request?.location),
        // Unused by the coach; the full config client keeps its shape.
        shells: async () => [],
        update: async () => {},
      },
    }),
  };
}

// Builds a full desktop coach: the adapter plus the step hooks setup.js
// supplies. The coach keeps no step-start record of its own, so `startedAt`
// maps the host's busy-flip time the setup wires in.
export function createDesktopCoach(
  input: CoachDataInput & {
    settings: Settings;
    selectedModel: (sessionID: string) => ModelRef | undefined;
    startedAt: (sessionID: string, id: string) => number | undefined;
  },
) {
  const adapter = createCoachData(input);

  return createCoach({
    ...adapter,
    settings: input.settings,
    selectedModel: input.selectedModel,
    startedAt: input.startedAt,
  });
}

// The desktop pill label: the host shows the icon separately, so the
// indicator's glyph prefix goes.
export const pillLabel = (text: string) => text.replace(/^[●◐○]\s*/, '');
