import type { Plugin } from '@opencode/plugin/tui';
import { createEffect } from 'solid-js';
import {
  createAgentStateTracker,
  createViewFilter,
  createWaitSync,
  type EffectRunner,
} from '../../_shared/src/index.ts';
import { detectKitty, isKittyHost, type KittyDeps } from './kitty.ts';
import { createOscTransport, openTtyWriter, type TtyWriter } from './osc.ts';
import { blockedStatus, formatOsc7501Pairs } from './osc7501.ts';
import { createPaneState, osc94Code, type PaneSessionState } from './state.ts';

export type Terminal = 'iterm2' | 'wezterm' | 'windows-terminal' | 'ghostty' | 'kitty';

export interface TerminalProgressDeps {
  env?: Record<string, string | undefined>;
  kittyDeps?: KittyDeps;
  openTty?: () => TtyWriter | undefined;
  runEffect?: EffectRunner;
  kittyKeepaliveMs?: number;
  syncBaseDelayMs?: number;
  syncMaxDelayMs?: number;
}

export async function detectTerminal(
  env: Record<string, string | undefined> = process.env,
  kittyDeps?: KittyDeps,
): Promise<Terminal | undefined> {
  if (env['HC_TERMINAL_ID']) {
    return undefined;
  }

  if (isKittyHost(env)) {
    return (await detectKitty(env, kittyDeps)) ? 'kitty' : undefined;
  }

  if (env['TERM_PROGRAM'] === 'ghostty') {
    return 'ghostty';
  }

  if (
    env['TERM_PROGRAM'] === 'iTerm.app' ||
    env['LC_TERMINAL'] === 'iTerm2' ||
    env['ITERM_SESSION_ID']
  ) {
    return 'iterm2';
  }

  if (env['TERM_PROGRAM'] === 'WezTerm' || env['WEZTERM_EXECUTABLE']) {
    return 'wezterm';
  }

  if (env['WT_SESSION']) {
    return 'windows-terminal';
  }

  return undefined;
}

export async function setupTerminalProgress(
  context: Plugin.Context,
  deps: TerminalProgressDeps = {},
) {
  const env = deps.env ?? process.env;
  const progressEnv = env['OPENCODE_TERMINAL_PROGRESS'];

  if (progressEnv && /^(0|false|no)$/i.test(progressEnv)) return;

  const inTmux = Boolean(env['TMUX']);
  const terminal = await detectTerminal(env, deps.kittyDeps);
  const emitOsc94 = terminal !== undefined;
  const emitOsc7501 = !inTmux;

  if (!emitOsc94 && !emitOsc7501) return;

  const writer = (deps.openTty ?? openTtyWriter)();

  if (!writer) return;

  const osc = createOscTransport(writer, { inTmux });
  const isKitty = terminal === 'kitty';
  const kittyKeepaliveMs = deps.kittyKeepaliveMs ?? 30_000;
  const pane = createPaneState();
  let stateTimer: ReturnType<typeof setInterval> | undefined;
  let lastOsc7501: string | undefined;
  let lastOsc94: string | undefined;
  let disposed = false;
  let pending = Promise.resolve();

  const enqueue = (action: () => Promise<void>): Promise<void> => {
    pending = pending.then(action);
    return pending;
  };

  const clearStateTimer = (): void => {
    if (stateTimer) {
      clearInterval(stateTimer);
      stateTimer = undefined;
    }
  };

  const emitStatus = (status: PaneSessionState): void => {
    if (disposed) return;

    if (emitOsc7501) {
      const pairs = formatOsc7501Pairs(status);

      if (pairs !== lastOsc7501) {
        lastOsc7501 = pairs;
        osc.writeOsc7501(pairs);
      }
    }

    if (emitOsc94) {
      const code = osc94Code(status.state);

      if (code !== lastOsc94) {
        lastOsc94 = code;
        clearStateTimer();
        osc.writeOsc94(code);
        // kitty clears any progress ~60 s after the last OSC 9;4 report, so while a
        // state is active we re-report it periodically to keep the indicator alive.
        // Other terminals keep the progress state until told otherwise.
        if (isKitty && code !== '0') {
          stateTimer = setInterval(() => osc.writeOsc94(code), kittyKeepaliveMs);
          stateTimer.unref();
        }
      }
    }
  };

  const updateSession = (sessionID: string, state: PaneSessionState): void => {
    emitStatus(pane.set(sessionID, state));
  };

  const tracker = createAgentStateTracker({
    onWaiting: (sessionID, detail) => updateSession(sessionID, blockedStatus(detail)),
    onBusy: (sessionID) => updateSession(sessionID, { state: 'working' }),
    onDone: (sessionID) => updateSession(sessionID, { state: 'done' }),
    onIdle: (sessionID) => updateSession(sessionID, { state: 'idle' }),
    onError: (sessionID) => updateSession(sessionID, { state: 'error' }),
  });

  const shows = createViewFilter(context, tracker.tracks);
  const stop = context.data.listen(({ details }) => {
    if (shows(details)) void enqueue(() => tracker.handle(details));
  });

  const waitSync = createWaitSync({
    context,
    runEffect: deps.runEffect ?? createEffect,
    enqueue,
    handle: (event) => tracker.handle(event),
    baseDelayMs: deps.syncBaseDelayMs,
    maxDelayMs: deps.syncMaxDelayMs,
  });

  return () => {
    disposed = true;
    stop();
    waitSync.stop();
    clearStateTimer();
    if (emitOsc94) osc.writeOsc94('0');
    if (emitOsc7501) osc.writeOsc7501(formatOsc7501Pairs({ state: 'clear' }));
    osc.close();
  };
}

export default {
  id: 'opencode-terminal-progress',
  setup: (context) => setupTerminalProgress(context),
} satisfies Plugin.Definition;
