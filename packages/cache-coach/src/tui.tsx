/** @jsxImportSource @opentui/solid */
import type { Plugin } from '@opencode/plugin/tui';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { createViewFilter, isSessionVisible } from '../../_shared/src/index.ts';
import type { Indicator as CacheIndicator, ModelRef, Tone } from './cache';
import {
  createCoach,
  createNotices,
  createSwitchWatcher,
  createTipGate,
  type Miss,
  type Notice,
} from './coach';
import { parseOptions } from './options';
import { CacheCoachRpc, type DiagnoseOutput } from './rpc';
import type { Tip } from './tips';

export default {
  id: 'opencode-cache-coach',
  async setup(context) {
    const settings = parseOptions(context.options);
    const [now, setNow] = createSignal(Date.now());
    const [starts, setStarts] = context.storage.memory<
      Record<string, { id: string; at: number; model?: ModelRef } | undefined>
    >('step-starts', { initial: {} });
    const [shown, setShown] = context.storage.memory<Record<string, boolean | undefined>>(
      'tips-shown',
      { initial: {} },
    );
    const [banners, setBanners] = context.storage.memory<Record<string, Notice | undefined>>(
      'expiry-notices',
      { initial: {} },
    );
    const clearBanner = (sessionID: string) => {
      if (!banners[sessionID]) return;

      setBanners((draft) => {
        delete draft[sessionID];
      });
    };

    const coach = createCoach({
      data: context.data,
      client: () => context.client,
      settings,
      selectedModel(sessionID) {
        const route = context.ui.router.current();

        if (route.type === 'session' && route.sessionID === sessionID) {
          const current = context.ui.model.current();

          if (current) return { providerID: current.providerID, id: current.modelID };
        }

        return context.data.session.get(sessionID)?.model;
      },
      startedAt(sessionID, id) {
        const start = starts[sessionID];

        return start?.id === id ? start.at : undefined;
      },
      startedModel(sessionID, id) {
        const start = starts[sessionID];

        return start?.id === id ? start.model : undefined;
      },
    });

    const notices = createNotices({
      running: (sessionID) => context.data.session.status(sessionID) === 'running',
      deliver: (notice) => {
        if (!isSessionVisible(context, notice.sessionID)) return;

        setBanners((draft) => {
          draft[notice.sessionID] = notice;
        });
        context.ui.toast.show({
          title: 'Prompt cache may expire soon',
          message: notice.description,
          variant: 'warning',
          duration: 12_000,
          sessionID: notice.sessionID,
        });
      },
    });

    const clock = setInterval(() => {
      const time = Date.now();

      setNow(time);
      notices.check(time);
    }, 1000);

    const gate = createTipGate({
      has: (key) => !!shown[key],
      add: (key) =>
        setShown((draft) => {
          draft[key] = true;
        }),
      remove: (key) =>
        setShown((draft) => {
          delete draft[key];
        }),
    });

    const color = (tone: Tone) => {
      if (tone === 'success') return context.theme.text.feedback.success.base;
      if (tone === 'warning') return context.theme.text.feedback.warning.base;

      return context.theme.text.muted;
    };

    function CacheDialog(props: { sessionID: string }) {
      const [height, setHeight] = createSignal(context.renderer.height);
      const onResize = () => setHeight(context.renderer.height);

      context.renderer.on('resize', onResize);
      onCleanup(() => context.renderer.off('resize', onResize));

      const lines = createMemo(() => coach.describe(props.sessionID, now()));
      const close = () => context.ui.dialog.clear();

      context.keymap.layer(() => ({
        mode: 'modal',
        commands: [{ bind: 'return', title: 'Close prompt cache details', run: close }],
      }));

      return (
        <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
          <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
            <text fg={context.theme.text.base}>
              <b>Prompt cache</b>
            </text>
            <text fg={context.theme.text.muted} onMouseUp={close}>
              Close (Esc)
            </text>
          </box>
          <scrollbox
            height={Math.max(1, Math.min(24, Math.floor(height() * 0.6) - 4))}
            flexShrink={0}
            scrollX={false}
            focused
          >
            <For each={lines()}>
              {(line) => {
                if (!line) return <box height={1} />;

                const label = /^([^:]+:)(?: |$)/.exec(line)?.[1];
                let status = context.theme.text.base;

                if (line.startsWith('Cache: ')) {
                  if (line.includes('cold')) status = color('warning');
                  else if (line.includes('likely warm')) status = color('success');
                }

                return (
                  <text fg={status} wrapMode="word">
                    {label ? <b>{label}</b> : line}
                    {label ? line.slice(label.length) : ''}
                  </text>
                );
              }}
            </For>
          </scrollbox>
        </box>
      );
    }

    function showDetails(sessionID?: string) {
      const route = context.ui.router.current();
      const id = sessionID ?? (route.type === 'session' ? route.sessionID : undefined);

      if (!id) {
        context.ui.toast.show({ message: 'Open a session to see its cache', variant: 'info' });
        return;
      }

      context.ui.dialog.set({ size: 'large', centered: true });
      context.ui.dialog.show(() => <CacheDialog sessionID={id} />);
    }

    const rpc = context.client.rpc(CacheCoachRpc);

    // Asks the server what changed in the request, then shows the tip. Skips the
    // tip when the server can't compare the request, such as after a restart.
    // Checks visibility again after the call, because the user can leave the
    // session while it runs. The diagnosis still goes to `/cache`.
    async function explain(sessionID: string, miss: Miss) {
      const directory = context.data.session.get(sessionID)?.location.directory;

      try {
        const output = (await rpc.diagnose(
          { sessionID, age: Math.max(0, Date.now() - miss.started) },
          directory ? { location: { directory } } : undefined,
        )) as DiagnoseOutput;

        if (!output.diagnosis) return;

        const tip = coach.diagnosed(sessionID, miss, output.diagnosis);

        if (isSessionVisible(context, sessionID)) showTip(sessionID, tip);
      } catch {
        // An older or missing server part has no `diagnose` method.
      }
    }

    function showTip(sessionID: string, tip: Tip | undefined) {
      const shown = gate.take(sessionID, tip);

      if (!shown) return;

      context.ui.toast.show({
        title: shown.title,
        message: shown.message,
        variant: shown.variant,
        duration: 12_000,
        sessionID,
      });
    }

    const shows = createViewFilter(context, () => false);

    function Indicator(props: { sessionID?: string }) {
      const current = createMemo(() => {
        if (!props.sessionID) return undefined;

        const value = coach.view(props.sessionID, now());

        return value.indicator;
      });

      return (
        <Show when={current()}>
          {(value: () => CacheIndicator) => (
            <text
              wrapMode="none"
              flexShrink={0}
              fg={color(value().tone)}
              onMouseUp={() => showDetails(props.sessionID)}
            >
              {value().text}
            </text>
          )}
        </Show>
      );
    }

    function ExpiryBanner(props: { sessionID: string }) {
      const banner = () => banners[props.sessionID];

      return (
        <Show when={banner()}>
          {(value: () => Notice) => (
            <box
              flexDirection="row"
              justifyContent="space-between"
              gap={1}
              paddingLeft={1}
              paddingRight={1}
              flexShrink={0}
            >
              <text
                fg={color('warning')}
                wrapMode="word"
                onMouseUp={() => showDetails(props.sessionID)}
              >
                ◈ {value().description}
              </text>
              <text
                fg={context.theme.text.muted}
                wrapMode="none"
                flexShrink={0}
                onMouseUp={() => clearBanner(props.sessionID)}
              >
                ×
              </text>
            </box>
          )}
        </Show>
      );
    }

    context.ui.slot({
      append: 'session.composer.top',
      render: (input) => <ExpiryBanner sessionID={input.sessionID} />,
    });

    context.ui.slot({
      append: 'prompt.footer.status',
      render: (input) => <Indicator sessionID={input.sessionID} />,
    });

    const watchSwitch = createSwitchWatcher((sessionID, selected) =>
      showTip(sessionID, coach.switchTip(sessionID, selected)),
    );

    context.ui.slot({
      append: 'app',
      render: () => {
        createEffect(() => {
          const route = context.ui.router.current();
          const current = context.ui.model.current();
          const sessionID = route.type === 'session' ? route.sessionID : undefined;

          untrack(() => watchSwitch(sessionID, current));
        });
        context.keymap.layer(() => ({
          mode: 'global',
          commands: [
            {
              id: 'cache-coach.details',
              title: 'Show prompt cache status',
              group: 'Cache',
              palette: true,
              slash: { name: 'cache' },
              run: () => showDetails(),
            },
          ],
        }));
        return null;
      },
    });

    const stops = [
      context.data.on('config.updated', coach.configUpdated),
      context.data.on('session.step.started', (event) => {
        const { sessionID, assistantMessageID, model } = event.data;

        coach.prepare(sessionID);
        notices.set(sessionID, undefined);
        clearBanner(sessionID);
        setStarts((draft) => {
          draft[sessionID] = { id: assistantMessageID, at: Date.now(), model };
        });
      }),
      context.data.on('session.step.ended', (event) => {
        const result = coach.stepEnded(event.data, shows(event));

        if (!result) return;

        notices.set(event.data.sessionID, result.notice);
        for (const tip of result.tips) showTip(event.data.sessionID, tip);
        if (result.miss) void explain(event.data.sessionID, result.miss);
      }),
      context.data.on('session.tool.success', (event) => {
        if (shows(event)) showTip(event.data.sessionID, coach.toolOutput(event.data));
      }),
      context.data.on('session.step.failed', (event) => coach.stepFailed(event.data)),
      context.data.on('session.compaction.ended', (event) => {
        notices.set(event.data.sessionID, undefined);
        clearBanner(event.data.sessionID);
        gate.compacted(event.data.sessionID);
        coach.compacted(event.data.sessionID);
      }),
    ];

    return () => {
      clearInterval(clock);
      for (const stop of stops) stop();
    };
  },
} satisfies Plugin.Definition;
