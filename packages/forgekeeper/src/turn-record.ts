import type { Plugin } from '@opencode/plugin';
import { turnInput } from './review-summary';

// The input of a session's current turn, as the context showed it when a
// compaction began. A compaction can drop that input from the context, so
// this record is what tells an ordinary turn from one of Forgekeeper's
// messages afterwards. Only the compaction hook writes it, so a record never
// predates the input it names.
export interface TurnRecord {
  // The input's message ID. A turn started by a message other than a user
  // prompt or one of Forgekeeper's, such as a background result, has none.
  id?: string;
  forgekeeper: boolean;
  at: number;
}

export type CompactedTurn = Omit<TurnRecord, 'at'>;

interface ContextMessage {
  type: string;
  id: string;
  metadata?: unknown;
  time?: { created: number };
}

const TURN_STORE = 'status/turns/';
const TURN_RETENTION = 7 * 24 * 60 * 60_000;
const turnKey = (sessionID: string) => `${TURN_STORE}${encodeURIComponent(sessionID)}`;

// The newest compaction in the context, or undefined without one, or when
// one has no time, which leaves the turn unknown.
function newestCompaction(messages: readonly ContextMessage[]): number | undefined {
  let newest: number | undefined;
  for (const message of messages) {
    if (message.type !== 'compaction') continue;
    const created = message.time?.created;
    if (created === undefined) return undefined;
    newest = Math.max(newest ?? 0, created);
  }
  return newest;
}

// The input of the current turn when the context doesn't show one because a
// compaction removed it. Undefined when that can't be told, which callers
// treat as a Forgekeeper step.
export async function compactedTurn(
  ctx: Plugin.Context,
  sessionID: string,
  messages: readonly ContextMessage[],
): Promise<CompactedTurn | undefined> {
  const compacted = newestCompaction(messages);
  if (compacted === undefined) return undefined;
  const session = await ctx.session.get({ sessionID }).catch(() => undefined);
  if (!session) return undefined;
  const idle = (session.time as { idle?: number }).idle;
  // The compaction ran in an earlier turn. A delivered message joins the
  // context after it, so a Forgekeeper message that started this turn would
  // still show: the turn started with another message, such as a background
  // result or a reminder.
  if (idle !== undefined && compacted <= idle) return { forgekeeper: false };
  const record = (await ctx.storage.get(turnKey(sessionID)).catch(() => undefined)) as
    TurnRecord | undefined;
  // A record from before the session was last idle names an earlier turn.
  if (!record || (idle !== undefined && record.at <= idle)) return undefined;
  return record.id === undefined
    ? { forgekeeper: record.forgekeeper }
    : { id: record.id, forgekeeper: record.forgekeeper };
}

// Records the current turn's input before a compaction can remove it from the
// context. When the turn can't be told, the record goes, so later requests of
// the turn keep the restrictions of a Forgekeeper step. Storage failures
// propagate, which fails the compaction rather than leaving an older record
// to stand in for this turn.
export async function recordTurn(
  ctx: Plugin.Context,
  sessionID: string,
  now: () => number = Date.now,
): Promise<void> {
  const key = turnKey(sessionID);
  let turn: CompactedTurn | undefined;
  try {
    const messages = (await ctx.session.context({ sessionID })) as ContextMessage[];
    const input = turnInput(messages);
    turn = input
      ? { id: input.id, forgekeeper: input.type !== 'user' }
      : await compactedTurn(ctx, sessionID, messages);
  } catch {
    turn = undefined;
  }
  if (!turn) {
    await ctx.storage.remove(key);
    return;
  }
  const record: TurnRecord = { ...turn, at: now() };
  await ctx.storage.set(key, record as never);
}

// The recorded turn, for retiring the Forgekeeper message it names once a
// later user prompt supersedes it.
export async function recordedTurn(
  ctx: Plugin.Context,
  sessionID: string,
): Promise<TurnRecord | undefined> {
  return (await ctx.storage.get(turnKey(sessionID)).catch(() => undefined)) as
    TurnRecord | undefined;
}

// Removes the record once the summary it names is retired, unless a later
// compaction already replaced it.
export async function forgetTurn(
  ctx: Plugin.Context,
  sessionID: string,
  messageID: string,
): Promise<void> {
  const record = await recordedTurn(ctx, sessionID);
  if (record?.id === messageID) await ctx.storage.remove(turnKey(sessionID));
}

export async function pruneTurns(
  ctx: Plugin.Context,
  scan: (prefix: string) => Promise<{ key: string; value: unknown }[]>,
  now: number,
): Promise<void> {
  for (const { key, value } of await scan(TURN_STORE)) {
    if (now - (value as unknown as TurnRecord).at >= TURN_RETENTION) await ctx.storage.remove(key);
  }
}
