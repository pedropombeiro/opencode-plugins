import { expect, test } from 'bun:test';
import type { Plugin } from '@opencode/plugin/tui';
import type { FeedbackItem } from './feedback-inbox';
import plugin from './tui';

type Context = Parameters<Plugin.Definition['setup']>[0];
type DialogOptions = Parameters<Context['ui']['dialog']['select']>[0];

test.each([
  { ids: ['a', 'b', 'c'], acknowledge: 'b', next: 'c' },
  { ids: ['a', 'b', 'c'], acknowledge: 'c', next: 'b' },
  { ids: ['a'], acknowledge: 'a', next: undefined },
])('restores the feedback selection after acknowledging $acknowledge in $ids', async (scenario) => {
  let items: FeedbackItem[] = scenario.ids.map((id) => ({
    id,
    sessionID: 'session',
    url: 'https://github.com/org/repo/pull/1',
    title: id,
    links: [],
    at: 0,
  }));
  const dialogs: DialogOptions[] = [];
  const reopened = Promise.withResolvers<DialogOptions>();
  let openFeedback: (() => Promise<void>) | undefined;
  const context = {
    location: { directory: '/repo' },
    data: { session: { get: () => undefined } },
    client: {
      rpc: () => ({
        feedback: async () => ({ items, paused: false }),
        acknowledgeFeedback: async ({ id }: { id: string }) => {
          items = items.filter((item) => item.id !== id);
        },
        events: { on: () => () => {} },
      }),
    },
    ui: {
      router: { current: () => ({ type: 'session', sessionID: 'session' }) },
      slot: (slot: { append: string; render: () => void }) => {
        if (slot.append === 'app') slot.render();
      },
      dialog: {
        select: async (options: DialogOptions) => {
          dialogs.push(options);
          if (dialogs.length === 2) reopened.resolve(options);
        },
        clear: () => {},
      },
    },
    keymap: {
      layer: (layer: () => { commands: { id: string; run: () => Promise<void> }[] }) => {
        openFeedback = layer().commands.find(
          (command) => command.id === 'forge.review.feedback',
        )?.run;
      },
    },
  };
  const dispose = await plugin.setup(context as unknown as Context);

  try {
    expect(openFeedback).toBeDefined();
    await openFeedback?.();
    dialogs[0].actions?.find((action) => action.bind === 'ctrl+d')?.onTrigger(scenario.acknowledge);
    const dialog = await reopened.promise;

    expect(dialog.options.map(({ value }) => value)).toEqual(
      scenario.ids.filter((id) => id !== scenario.acknowledge),
    );
    expect(dialog.current).toBe(scenario.next);
  } finally {
    dispose();
  }
});
