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
    data: {
      on: () => () => {},
      session: { get: () => undefined },
    },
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

test('updates resolved session directory on session.moved and clears it on session.deleted', async () => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const feedbackDirs: string[] = [];
  let openFeedback: (() => Promise<void>) | undefined;
  let sessionInfo: { location: { directory: string } } | undefined = {
    location: { directory: '/repo' },
  };
  const context = {
    location: { directory: '/repo' },
    data: {
      on: (type: string, handler: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];

        list.push(handler);
        listeners.set(type, list);
        return () => {
          const index = list.indexOf(handler);

          if (index >= 0) list.splice(index, 1);
        };
      },
      session: { get: () => sessionInfo },
      location: { default: () => ({ directory: '/repo' }) },
    },
    client: {
      rpc: () => ({
        feedback: async (_input: unknown, options: { location: { directory: string } }) => {
          feedbackDirs.push(options.location.directory);
          return { items: [], paused: false };
        },
        events: { on: () => () => {} },
      }),
    },
    ui: {
      router: { current: () => ({ type: 'session', sessionID: 'ses_1' }) },
      slot: (slot: { append: string; render: () => void }) => {
        if (slot.append === 'app') slot.render();
      },
      dialog: {
        select: async () => {},
        clear: () => {},
      },
      toast: { show: () => {} },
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
    expect(feedbackDirs).toEqual(['/repo']);

    // Moving ses_1 to a worktree takes precedence even when session.get() still holds the
    // pre-move SessionInfo object.
    feedbackDirs.length = 0;
    for (const handler of listeners.get('session.moved') ?? []) {
      handler({
        type: 'session.moved',
        data: { sessionID: 'ses_1', location: { directory: '/worktree' } },
      });
    }

    await openFeedback?.();
    expect(feedbackDirs).toEqual(['/worktree']);

    // Repeating the same directory move is a no-op; deleting the session clears the entry
    // and falls back to the TUI location when session.get() is empty.
    feedbackDirs.length = 0;
    for (const handler of listeners.get('session.moved') ?? []) {
      handler({
        type: 'session.moved',
        data: { sessionID: 'ses_1', location: { directory: '/worktree' } },
      });
    }

    sessionInfo = undefined;
    for (const handler of listeners.get('session.deleted') ?? []) {
      handler({ type: 'session.deleted', data: { sessionID: 'ses_1' } });
      handler({ type: 'session.deleted', data: { sessionID: 'ses_1' } });
    }

    await openFeedback?.();
    expect(feedbackDirs).toEqual(['/repo']);
  } finally {
    dispose();
  }
});
