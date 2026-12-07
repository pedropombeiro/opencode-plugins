import { createHash } from 'node:crypto';
import type { Diagnosis } from './diagnosis';

// A request's prefix, as hashes and tool names only: the order the provider
// sees, tools first, then system parts, then messages.
export interface Fingerprint {
  model: string;
  tools: readonly (readonly [name: string, hash: string])[];
  system: readonly { hash: string; sources?: Readonly<Record<string, string>> }[];
  messages: readonly { role?: string; hash: string }[];
}

export interface RequestLike {
  model: { providerID: string; id: string; variant?: string };
  system: readonly { text: string; metadata?: Readonly<Record<string, unknown>> }[];
  tools: Readonly<Record<string, unknown>>;
  messages: readonly unknown[];
}

const hash = (value: string) => createHash('sha256').update(value).digest('base64url').slice(0, 16);

// `metadata` is never sent to the model, and cache hints move between
// requests without changing the prefix.
const IGNORED = new Set(['metadata', 'cache']);

const without = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;

  return Object.fromEntries(Object.entries(value).filter(([key]) => !IGNORED.has(key)));
};

function messageHash(message: unknown): { role?: string; hash: string } {
  const stripped = without(message) as Record<string, unknown> | undefined;
  const content = stripped?.['content'];
  const normalized =
    stripped && Array.isArray(content) ? { ...stripped, content: content.map(without) } : stripped;
  const role = stripped?.['role'];

  return {
    ...(typeof role === 'string' ? { role } : {}),
    hash: hash(JSON.stringify(normalized) ?? ''),
  };
}

function instructionSources(metadata: unknown): Record<string, string> | undefined {
  const experimental = (metadata as { experimental?: { instructions?: unknown } } | undefined)
    ?.experimental;
  const instructions = experimental?.instructions;

  if (!Array.isArray(instructions)) return undefined;

  const sources: Record<string, string> = {};

  for (const entry of instructions as { key?: unknown; text?: unknown }[]) {
    if (typeof entry?.key !== 'string') continue;
    sources[entry.key] = hash(typeof entry.text === 'string' ? entry.text : '');
  }

  return sources;
}

export const modelKey = (model: RequestLike['model']) =>
  `${model.providerID}/${model.id}${model.variant ? ` (${model.variant})` : ''}`;

export function fingerprint(request: RequestLike): Fingerprint {
  return {
    model: modelKey(request.model),
    tools: Object.entries(request.tools).map(
      ([name, definition]) => [name, hash(JSON.stringify(definition) ?? '')] as const,
    ),
    system: request.system.map((part) => {
      const sources = instructionSources(part.metadata);

      return { hash: hash(part.text), ...(sources ? { sources } : {}) };
    }),
    messages: request.messages.map(messageHash),
  };
}

function diffTools(
  previous: Fingerprint['tools'],
  next: Fingerprint['tools'],
): Diagnosis | undefined {
  const before = new Map(previous);
  const after = new Map(next);
  const added = next.flatMap(([name]) => (before.has(name) ? [] : [name]));
  const removed = previous.flatMap(([name]) => (after.has(name) ? [] : [name]));
  const changed = next.flatMap(([name, value]) => {
    const old = before.get(name);

    return old !== undefined && old !== value ? [name] : [];
  });
  const reordered = previous.some(([name], index) => next[index]?.[0] !== name);

  if (added.length || removed.length || changed.length || reordered)
    return { kind: 'tools', added, removed, changed, reordered };

  return undefined;
}

function changedSources(
  previous: Readonly<Record<string, string>> | undefined,
  next: Readonly<Record<string, string>> | undefined,
): string[] {
  const keys = new Set([...Object.keys(previous ?? {}), ...Object.keys(next ?? {})]);

  return [...keys].filter((key) => previous?.[key] !== next?.[key]);
}

function diffSystem(
  previous: Fingerprint['system'],
  next: Fingerprint['system'],
): Diagnosis | undefined {
  const length = Math.max(previous.length, next.length);

  for (let index = 0; index < length; index += 1) {
    const before = previous[index];
    const after = next[index];

    if (before && after && before.hash === after.hash) continue;

    const sources = changedSources(before?.sources, after?.sources);

    if (!before) return { kind: 'system', change: 'added', index, sources };
    if (!after) return { kind: 'system', change: 'removed', index, sources };

    return { kind: 'system', change: 'changed', index, sources };
  }

  return undefined;
}

function diffMessages(
  previous: Fingerprint['messages'],
  next: Fingerprint['messages'],
): Diagnosis | undefined {
  for (let index = 0; index < previous.length; index += 1) {
    const after = next[index];

    if (!after) return { kind: 'message', change: 'removed', index, count: next.length };

    if (after.hash === previous[index].hash) continue;

    return {
      kind: 'message',
      change: 'changed',
      index,
      count: next.length,
      ...(after.role ? { role: after.role } : {}),
    };
  }

  return undefined;
}

// The first place where `previous` stops being a prefix of `next`.
export function diagnose(previous: Fingerprint, next: Fingerprint): Diagnosis {
  if (previous.model !== next.model) return { kind: 'model', from: previous.model, to: next.model };

  return (
    diffTools(previous.tools, next.tools) ??
    diffSystem(previous.system, next.system) ??
    diffMessages(previous.messages, next.messages) ?? { kind: 'none' }
  );
}

interface Entry {
  at: number;
  // No diagnosis for the first request the server saw, such as after a restart.
  diagnosis?: Diagnosis;
}

interface SessionRecord {
  last: Fingerprint;
  history: Entry[];
}

const HISTORY = 4;
const SESSIONS = 100;
// How far a request's recorded time can be from the time a client asks about.
// The `context` hook and the client's step start don't happen at the same time.
const MATCH_WINDOW = 60_000;
// The hooks don't identify the request, so matching uses time only. When
// another request is less than this much farther from the asked time than the
// nearest one, the match is ambiguous and returns nothing.
const MATCH_MARGIN = 5000;

const distance = (entry: Entry, target: number) => Math.abs(entry.at - target);

// Keeps each session's last fingerprint and the diagnoses of its last few
// requests, in memory.
export function createRecorder(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const sessions = new Map<string, SessionRecord>();

  return {
    record(sessionID: string, request: RequestLike) {
      const next = fingerprint(request);
      const record = sessions.get(sessionID);

      const entry: Entry = record
        ? { at: now(), diagnosis: diagnose(record.last, next) }
        : { at: now() };
      const history = [...(record?.history ?? []), entry].slice(-HISTORY);

      sessions.delete(sessionID);
      sessions.set(sessionID, { last: next, history });

      while (sessions.size > SESSIONS) {
        const oldest = sessions.keys().next().value;

        if (oldest === undefined) break;
        sessions.delete(oldest);
      }
    },
    // The diagnosis of the request that started about `age` ms ago, or of the
    // latest request. A relative age avoids comparing clocks across machines.
    diagnosis(sessionID: string, age?: number): Diagnosis | undefined {
      const history = sessions.get(sessionID)?.history ?? [];

      if (age === undefined) return history.at(-1)?.diagnosis;

      const target = now() - age;
      const [best, second] = history
        .filter((entry) => distance(entry, target) <= MATCH_WINDOW)
        .sort((a, b) => distance(a, target) - distance(b, target));

      if (!best) return undefined;

      if (second && distance(second, target) - distance(best, target) < MATCH_MARGIN)
        return undefined;

      return best.diagnosis;
    },
  };
}
