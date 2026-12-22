import type { Plugin } from '@opencode/plugin';
import { hostname, release } from 'node:os';
import { closeGitHubVent } from './destinations/github.ts';
import { closeGitLabVent } from './destinations/gitlab.ts';
import { exec } from './exec.ts';
import { resolveOptions } from './options.ts';
import { buildResolveVentSkill, RESOLVE_VENT_SKILL_ID } from './skill.ts';
import {
  buildCloseGitHubVentInputSchema,
  buildCloseGitLabVentInputSchema,
  buildSessionTitleInputSchema,
  buildVentInputSchema,
  CLOSE_GITHUB_VENT_DESCRIPTION,
  CLOSE_GITHUB_VENT_TOOL_NAME,
  CLOSE_GITLAB_VENT_DESCRIPTION,
  CLOSE_GITLAB_VENT_TOOL_NAME,
  executeVent,
  formatVentResult,
  parseCloseVentInput,
  resolveSpawnDirectory,
  SESSION_TITLE_DESCRIPTION,
  SESSION_TITLE_TOOL_NAME,
  VENT_DESCRIPTION,
  VENT_GUIDANCE,
  VENT_TOOL_NAME,
} from './tool.ts';
import { resolvePluginVersion } from './version.ts';

export { resolveOptions, sanitizeRemote, selectDestination } from './options.ts';
export { buildResolveVentSkill, RESOLVE_VENT_SKILL_ID } from './skill.ts';
export {
  buildSessionTitleInputSchema,
  buildVentInputSchema,
  executeVent,
  formatVentResult,
  parseVentInput,
  SESSION_TITLE_DESCRIPTION,
  SESSION_TITLE_TOOL_NAME,
} from './tool.ts';

export default {
  id: 'opencode-vent',
  async setup(ctx) {
    const options = resolveOptions(ctx.options);

    if (Object.keys(options.destinations).length === 0) {
      return;
    }

    const pluginVersion = resolvePluginVersion(new URL('../package.json', import.meta.url));
    const host = `${hostname()} (${process.platform} ${release()})`;

    async function ownsSession(sessionID: string): Promise<boolean> {
      const session = await ctx.session.get({ sessionID });

      return session.location.directory === ctx.location.directory;
    }

    const resolveVentSkill = buildResolveVentSkill(options);
    const skills = await ctx.skill.transform((editor) => {
      if (!editor.get(RESOLVE_VENT_SKILL_ID)) {
        editor.add(resolveVentSkill);
      }
    });

    const tools = await ctx.tool.transform((editor) => {
      if (Object.values(options.destinations).some((config) => config.type === 'gitlab')) {
        editor.add({
          name: CLOSE_GITLAB_VENT_TOOL_NAME,
          options: { codemode: false },
          description: CLOSE_GITLAB_VENT_DESCRIPTION,
          input: buildCloseGitLabVentInputSchema(),
          execute: async (input, { sessionID, signal }) => {
            const parsed = parseCloseVentInput(input);
            const session = await ctx.session.get({ sessionID });
            const spawn = resolveSpawnDirectory(session.location.directory);
            const url = await closeGitLabVent(parsed, options.destinations, {
              exec,
              cwd: spawn.cwd,
              signal,
            });

            return {
              content: spawn.fellBack
                ? `GitLab confirmed closure of ${url}. The session directory ${session.location.directory} no longer exists; spawns ran from ${spawn.cwd} instead.`
                : `GitLab confirmed closure of ${url}.`,
            };
          },
        });
      }

      if (Object.values(options.destinations).some((config) => config.type === 'github')) {
        editor.add({
          name: CLOSE_GITHUB_VENT_TOOL_NAME,
          options: { codemode: false },
          description: CLOSE_GITHUB_VENT_DESCRIPTION,
          input: buildCloseGitHubVentInputSchema(),
          execute: async (input, { sessionID, signal }) => {
            const parsed = parseCloseVentInput(input);
            const session = await ctx.session.get({ sessionID });
            const spawn = resolveSpawnDirectory(session.location.directory);
            const url = await closeGitHubVent(parsed, options.destinations, {
              exec,
              cwd: spawn.cwd,
              signal,
            });

            return {
              content: spawn.fellBack
                ? `GitHub confirmed closure of ${url}. The session directory ${session.location.directory} no longer exists; spawns ran from ${spawn.cwd} instead.`
                : `GitHub confirmed closure of ${url}.`,
            };
          },
        });
      }

      editor.add({
        name: VENT_TOOL_NAME,
        options: { codemode: false },
        description: VENT_DESCRIPTION,
        input: buildVentInputSchema(options),
        execute: async (input, { sessionID, signal }) => {
          const session = await ctx.session.get({ sessionID });
          const directory = session.location.directory;

          let branch: string | undefined;

          try {
            const vcs = await ctx.vcs.get({ location: session.location });
            const current = vcs.data?.branch?.current;

            branch = current && current !== 'HEAD' ? current : undefined;
          } catch {
            branch = undefined;
          }

          const result = await executeVent(input, options, {
            sessionID,
            directory,
            branch,
            exec,
            signal,
            pluginVersion,
            appVersion: ctx.app.version,
            host,
          });

          return { content: formatVentResult(result) };
        },
      });
      editor.add({
        name: SESSION_TITLE_TOOL_NAME,
        options: { codemode: false },
        description: SESSION_TITLE_DESCRIPTION,
        input: buildSessionTitleInputSchema(),
        execute: async (input, { sessionID }) => {
          const raw = (input as { title?: unknown }).title;

          if (typeof raw !== 'string' || !raw.trim()) {
            throw new Error('Provide a `title` string for the session.');
          }

          const title = raw.replace(/\s+/g, ' ').trim();

          await ctx.session.update({ sessionID, title });
          return { content: `Session title: ${title}` };
        },
      });
    });

    const contextHook = await ctx.session.hook('context', async (event) => {
      try {
        if (!(await ownsSession(event.sessionID))) return;

        event.system.push({ type: 'text', text: VENT_GUIDANCE });
      } catch {
        // Ignore session lookup errors during context assembly
      }
    });

    return async () => {
      await Promise.all([tools.dispose(), skills.dispose(), contextHook.dispose()]);
    };
  },
} satisfies Plugin.Plugin;
