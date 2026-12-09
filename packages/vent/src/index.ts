import type { Plugin } from '@opencode/plugin';
import { hostname, release } from 'node:os';
import { closeGitLabVent } from './destinations/gitlab.ts';
import { exec } from './exec.ts';
import { resolveOptions } from './options.ts';
import { buildResolveVentSkill, RESOLVE_VENT_SKILL_ID } from './skill.ts';
import {
  buildSessionTitleInputSchema,
  buildVentInputSchema,
  executeVent,
  formatVentResult,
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
          name: 'close_gitlab_vent',
          options: { codemode: false },
          description:
            'Close an approved GitLab vent. Use only after the user approves closure in the resolve-vent workflow and after posting the approved closing comment.',
          input: {
            type: 'object',
            properties: {
              issueUrl: {
                type: 'string',
                description: 'Full GitLab project issue or work item URL.',
              },
              resolutionLabel: {
                type: 'string',
                description: 'Exact resolution label to add. Omit for duplicates.',
              },
            },
            required: ['issueUrl'],
            additionalProperties: false,
          } as const,
          execute: async (input, { sessionID, signal }) => {
            const { issueUrl, resolutionLabel } = (input ?? {}) as Record<string, unknown>;

            if (
              typeof issueUrl !== 'string' ||
              (resolutionLabel !== undefined && typeof resolutionLabel !== 'string')
            ) {
              throw new Error('Pass an issue URL and, if applicable, a resolution label.');
            }

            const session = await ctx.session.get({ sessionID });
            const url = await closeGitLabVent({ issueUrl, resolutionLabel }, options.destinations, {
              exec,
              cwd: session.location.directory,
              signal,
            });

            return { content: `GitLab confirmed closure of ${url}.` };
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
