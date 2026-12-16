import type { Plugin } from '@opencode/plugin/tui';
import { createEffect } from 'solid-js';
import {
  createAgentStateTracker,
  createViewFilter,
  createWaitSync,
  visibleSessions,
  type EffectRunner,
} from '../../_shared/src/index.ts';
import { detectKitty, isKittyHost, type KittyDeps } from './kitty.ts';
import { createOscTransport, defaultTtyPath, openTtyWriter, type TtyWriter } from './osc.ts';
import { blockedStatus, formatOsc7501Pairs } from './osc7501.ts';
import {
  createShellSync,
  createShellTracker,
  isShellEvent,
  visibleShellLocations,
} from './shells.ts';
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

  const writer = (deps.openTty ?? openTtyWriter)();

  if (!writer) {
    // The TUI plugin API has no logger. Without this warning, a plugin that
    // cannot report anything looks the same as a working one.
    context.ui.toast.show({
      title: 'Terminal progress disabled',
      message: `Could not open ${defaultTtyPath()} for status reports.`,
      variant: 'warning',
    });

    return;
  }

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
    const next = pending.then(action);

    pending = next.catch(() => {});
    return next;
  };

  const runQueued = (action: () => Promise<void>): void => {
    void enqueue(action).catch(() => {});
  };

  const clearStateTimer = (): void => {
    if (stateTimer) {
      clearInterval(stateTimer);
      stateTimer = undefined;
    }
  };

  const shells = createShellTracker(() => visibleSessions(context));
  let lastReported: PaneSessionState = { state: 'idle' };
  let lastReportedSession: string | undefined;
  let shellsShown = false;

  const emitStatus = (reported: PaneSessionState, ownerSessionID?: string): void => {
    if (disposed) return;

    lastReported = reported;
    lastReportedSession =
      reported.state === 'done' || reported.state === 'error' ? ownerSessionID : undefined;
    shellsShown = shells.active();

    const status: PaneSessionState =
      shellsShown && (reported.state === 'idle' || reported.state === 'done')
        ? { state: 'working' }
        : reported;

    // OSC 7501 needs no terminal allowlist. Unknown terminals ignore it, and
    // inside tmux tmux drops the wrapped report when passthrough is off.
    const pairs = formatOsc7501Pairs(status);

    if (pairs !== lastOsc7501) {
      lastOsc7501 = pairs;
      osc.writeOsc7501(pairs);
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

  const tracker = createAgentStateTracker({
    onWaiting: (sessionID, detail) =>
      emitStatus(pane.addWait(sessionID, detail.id ?? '', blockedStatus(detail))),
    onResolved: (sessionID, requestID) => {
      const next = pane.resolveWait(sessionID, requestID);

      if (next) emitStatus(next);
    },
    onBusy: (sessionID) => emitStatus(pane.setWorking(sessionID)),
    onDone: (sessionID) => emitStatus(pane.finish(sessionID, { state: 'done' }), sessionID),
    onIdle: (sessionID) => emitStatus(pane.finish(sessionID, { state: 'idle' })),
    onError: (sessionID) => emitStatus(pane.finish(sessionID, { state: 'error' }), sessionID),
  });

  const restingStatus = (visible: ReadonlySet<string>): PaneSessionState => {
    const active = pane.activeStatus();

    if (active) return active;

    if (lastReportedSession && visible.has(lastReportedSession)) {
      return lastReported;
    }

    return { state: 'idle' };
  };

  const reconcileShells = (visible: ReadonlySet<string> = visibleSessions(context)): void => {
    const nextActive = shells.active(visible);

    if (nextActive === shellsShown) return;

    if (nextActive) {
      emitStatus(pane.activeStatus() ?? { state: 'idle' });
      return;
    }

    emitStatus(restingStatus(visible), lastReportedSession);
  };

  const shellSync = createShellSync({
    context,
    tracker: shells,
    visible: () => visibleSessions(context),
    runQueued,
    onChange: () => reconcileShells(),
  });

  const shows = createViewFilter(context, tracker.tracks);
  const stop = context.data.listen(({ details }) => {
    if (details.type === 'server.connected') {
      runQueued(async () => {
        shellSync.refresh(visibleShellLocations(context, visibleSessions(context)));
      });
      return;
    }

    if (isShellEvent(details)) {
      runQueued(async () => {
        shellSync.handleEvent(details);
      });
      return;
    }

    if (shows(details)) runQueued(() => tracker.handle(details));
  });

  shells.seed(context.data.shell?.list() ?? []);

  const waitSync = createWaitSync({
    context,
    runEffect: deps.runEffect ?? createEffect,
    enqueue,
    onVisibleChange: (visible) => {
      const locations = visibleShellLocations(context, visible);

      runQueued(async () => {
        const current = visibleSessions(context);
        const { removed, status } = pane.prune(current);

        for (const sessionID of removed) tracker.forget(sessionID);

        if (status) {
          emitStatus(status);
        } else {
          reconcileShells(current);
        }

        shellSync.syncLocations(locations);
      });
    },
    handle: (event) => tracker.handle(event),
    baseDelayMs: deps.syncBaseDelayMs,
    maxDelayMs: deps.syncMaxDelayMs,
  });

  return () => {
    disposed = true;
    stop();
    waitSync.stop();
    shellSync.stop();
    clearStateTimer();
    if (emitOsc94) osc.writeOsc94('0');
    osc.writeOsc7501(formatOsc7501Pairs({ state: 'clear' }));
    osc.close();
  };
}

export default {
  id: 'opencode-terminal-progress',
  setup: (context) => setupTerminalProgress(context),
} satisfies Plugin.Definition;
