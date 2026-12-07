import type { Plugin } from '@opencode/plugin';
import { withoutNotices } from './notice';
import { createRecorder } from './prefix';
import { CacheCoachRpc, type DiagnoseInput, type DiagnoseOutput } from './rpc';

export default {
  id: 'opencode-cache-coach',
  async setup(ctx) {
    const recorder = createRecorder();

    for (const kind of ['generate', 'compaction', 'title'] as const)
      await ctx.session.hook(kind, (event) => {
        event.messages = withoutNotices(event.messages);
      });

    // Only normal requests are compared: compaction and `generate` requests
    // have their own prefixes.
    await ctx.session.hook('context', (event) => {
      event.messages = withoutNotices(event.messages);
      recorder.record(event.sessionID, event);
    });

    const rpc = await ctx.rpc.register(CacheCoachRpc, {
      // OpenCode checks the input against the schema before it reaches here.
      diagnose: async (input: unknown) => {
        const { sessionID, age } = input as DiagnoseInput;
        const diagnosis = recorder.diagnosis(sessionID, age);
        const output: DiagnoseOutput = diagnosis ? { diagnosis } : {};

        return JSON.parse(JSON.stringify(output)) as Record<string, never>;
      },
    });

    return () => rpc.dispose();
  },
} satisfies Plugin.Plugin;
