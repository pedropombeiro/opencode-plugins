import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenCodeEvent } from '../../_shared/src/index.ts';
import plugin from './index.ts';

const originalCacheHome = process.env['XDG_CACHE_HOME'];
let cacheHome = '';

function event(type: string, data: Record<string, unknown>): OpenCodeEvent {
  return { type, data } as unknown as OpenCodeEvent;
}

const started = (sessionID: string) => event('session.execution.started', { sessionID });
const succeeded = (sessionID: string) => event('session.execution.succeeded', { sessionID });
const failed = (sessionID: string) => event('session.execution.failed', { sessionID });
const idle = (sessionID: string) => event('session.idle', { sessionID });
const step = (sessionID: string) => event('session.step.started', { sessionID });
const permissionAsked = (sessionID: string, id: string) =>
  event('permission.asked', { id, sessionID, action: 'shell', resources: ['command'] });
const permissionReplied = (sessionID: string, requestID: string) =>
  event('permission.replied', { sessionID, requestID });

interface FakeStream {
  emit: (event: OpenCodeEvent) => void;
  subscribe: (input: { signal: AbortSignal }) => AsyncIterable<OpenCodeEvent>;
}

function createFakeStream(): FakeStream {
  const queue: OpenCodeEvent[] = [];
  const waiting: (() => void)[] = [];

  const notify = () => {
    for (const resolve of waiting.splice(0)) resolve();
  };

  return {
    emit(event) {
      queue.push(event);
      notify();
    },
    subscribe({ signal }) {
      return {
        async *[Symbol.asyncIterator]() {
          while (true) {
            while (queue.length > 0) {
              yield queue.shift() as OpenCodeEvent;
            }

            if (signal.aborted) return;

            await new Promise<void>((resolve) => {
              waiting.push(resolve);
              signal.addEventListener('abort', () => resolve(), { once: true });
            });

            if (signal.aborted) return;
          }
        },
      };
    },
  };
}

const cachePath = (name: string) => join(cacheHome, 'opencode', name);
const busyContent = () => readFileSync(cachePath('agent-count-busy'), 'utf8');
const waitingContent = () => readFileSync(cachePath('agent-count-waiting'), 'utf8');

async function settle(): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function createContext(stream: FakeStream): Parameters<typeof plugin.setup>[0] {
  return { event: { subscribe: stream.subscribe } } as unknown as Parameters<
    typeof plugin.setup
  >[0];
}

beforeEach(() => {
  cacheHome = mkdtempSync(join(tmpdir(), 'agent-count-'));
  process.env['XDG_CACHE_HOME'] = cacheHome;
});

afterEach(() => {
  if (originalCacheHome === undefined) {
    delete process.env['XDG_CACHE_HOME'];
  } else {
    process.env['XDG_CACHE_HOME'] = originalCacheHome;
  }

  rmSync(cacheHome, { recursive: true, force: true });
});

test('publishes bare counts and empties them at zero', async () => {
  const stream = createFakeStream();
  const dispose = await plugin.setup(createContext(stream));

  // Startup clears counts left behind by a previous run.
  expect(busyContent()).toBe('');
  expect(waitingContent()).toBe('');

  stream.emit(started('ses_1'));
  stream.emit(started('ses_2'));
  await settle();
  expect(busyContent()).toBe('2');
  expect(waitingContent()).toBe('');

  stream.emit(permissionAsked('ses_1', 'req_1'));
  await settle();
  expect(busyContent()).toBe('1');
  expect(waitingContent()).toBe('1');

  // A resolved wait returns the session to busy.
  stream.emit(permissionReplied('ses_1', 'req_1'));
  await settle();
  expect(busyContent()).toBe('2');
  expect(waitingContent()).toBe('');

  stream.emit(started('ses_3'));
  stream.emit(failed('ses_3'));
  await settle();
  expect(busyContent()).toBe('2');
  expect(waitingContent()).toBe('');

  // A wait for a session the plugin never saw busy still counts.
  stream.emit(permissionAsked('ses_4', 'req_4'));
  await settle();
  expect(busyContent()).toBe('2');
  expect(waitingContent()).toBe('1');

  stream.emit(permissionReplied('ses_4', 'req_4'));
  await settle();
  expect(busyContent()).toBe('3');
  expect(waitingContent()).toBe('');

  stream.emit(succeeded('ses_1'));
  stream.emit(idle('ses_2'));
  await settle();
  expect(busyContent()).toBe('1');
  expect(waitingContent()).toBe('');

  stream.emit(idle('ses_4'));
  await settle();
  expect(busyContent()).toBe('');
  expect(waitingContent()).toBe('');

  dispose();
  expect(busyContent()).toBe('');
  expect(waitingContent()).toBe('');
});

test('recounts agents that were already running across a reload', async () => {
  // A reload disposes the previous instance, which clears the counts, and
  // the fresh instance subscribes after the running turns began. Their
  // execution.started never arrives again, so their next step must re-seed
  // them as busy.
  const stream = createFakeStream();
  const dispose = await plugin.setup(createContext(stream));

  stream.emit(started('ses_1'));
  await settle();
  expect(busyContent()).toBe('1');

  dispose();
  expect(busyContent()).toBe('');

  const replacement = await plugin.setup(createContext(stream));

  stream.emit(step('ses_1'));
  await settle();
  expect(busyContent()).toBe('1');

  stream.emit(succeeded('ses_1'));
  await settle();
  expect(busyContent()).toBe('');

  replacement();
});

test('survives a failing event subscription', async () => {
  const ctx = {
    event: {
      subscribe: () => {
        throw new Error('stream failed');
      },
    },
  } as unknown as Parameters<typeof plugin.setup>[0];
  const dispose = await plugin.setup(ctx);

  await settle();
  expect(busyContent()).toBe('');
  expect(waitingContent()).toBe('');
  dispose();
});

test('ignores cache write failures', async () => {
  const blocker = join(cacheHome, 'blocked');

  writeFileSync(blocker, 'not a directory');
  process.env['XDG_CACHE_HOME'] = blocker;

  const stream = createFakeStream();
  const dispose = await plugin.setup(createContext(stream));

  // mkdirSync throws ENOTDIR, writeCacheFile swallows it, setup keeps running.
  stream.emit(started('ses_1'));
  await settle();
  expect(readFileSync(blocker, 'utf8')).toBe('not a directory');
  dispose();
});
