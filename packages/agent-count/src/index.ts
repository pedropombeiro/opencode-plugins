import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Plugin } from '@opencode/plugin';
import { createAgentStateTracker, TRACKED_EVENTS } from '../../_shared/src/index.ts';

// Two display-ready lines that the tmux status bar reads with one `#(cat ...)`
// each, so tmux can colour working and waiting counts with its own theme
// palette. Each file is empty when its count is zero, which hides that part
// of the segment. Per the repo convention, no tmux or TTY code lives here:
// the server can run on another host, so the count is published as data and
// tmux consumes it.
const BUSY_CACHE_FILE = 'agent-count-busy';
const WAITING_CACHE_FILE = 'agent-count-waiting';

function cacheDir(): string {
  const base = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache');

  return join(base, 'opencode');
}

// The bot emoji leads the segment, so it moves to the waiting part when the
// busy part is empty.
function formatBusy(working: number): string {
  return working > 0 ? `🤖 ⚙ ${working} ` : '';
}

function formatWaiting(waiting: number, working: number): string {
  if (waiting === 0) return '';
  if (working > 0) return `⏸ ${waiting} `;

  return `🤖 ⏸ ${waiting} `;
}

function writeCacheFile(dir: string, name: string, content: string): void {
  try {
    mkdirSync(dir, { recursive: true });

    // Write to a temp file and rename, so the status bar never reads a
    // partial line mid-update.
    const tmp = join(dir, `${name}.${process.pid}.tmp`);

    writeFileSync(tmp, content);
    renameSync(tmp, join(dir, name));
  } catch {
    // A cache write must never break the server. Ignore failures.
  }
}

export default {
  id: 'opencode-agent-count',
  async setup(ctx) {
    const controller = new AbortController();

    // Only active sessions appear here: the tracker drops a session once it
    // finishes, so this map holds exactly the busy and waiting agents.
    const states = new Map<string, 'busy' | 'waiting'>();

    const publish = (): void => {
      let working = 0;
      let waiting = 0;

      for (const state of states.values()) {
        if (state === 'busy') {
          working += 1;
        } else {
          waiting += 1;
        }
      }

      const dir = cacheDir();

      writeCacheFile(dir, BUSY_CACHE_FILE, formatBusy(working));
      writeCacheFile(dir, WAITING_CACHE_FILE, formatWaiting(waiting, working));
    };

    // Clear counts left behind by a previous server run.
    publish();

    // Reuse the shared state machine, so busy/waiting transitions match
    // tmux-indicator. A resolved wait returns the session to busy, which the
    // tracker reports through onBusy, so onResolved needs no handling here.
    const tracker = createAgentStateTracker({
      onBusy: (sessionID) => {
        states.set(sessionID, 'busy');
        publish();
      },
      onWaiting: (sessionID) => {
        states.set(sessionID, 'waiting');
        publish();
      },
      onIdle: (sessionID) => {
        states.delete(sessionID);
        publish();
      },
      onDone: (sessionID) => {
        states.delete(sessionID);
        publish();
      },
      onError: (sessionID) => {
        states.delete(sessionID);
        publish();
      },
    });

    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: [...TRACKED_EVENTS],
        signal: controller.signal,
      })) {
        await tracker.handle(event);
      }
    })().catch(() => {
      // A broken event stream must not crash the server; the count then
      // stops updating until the next restart.
    });

    return () => {
      controller.abort();
      states.clear();
      publish();
    };
  },
} satisfies Plugin.Plugin;
