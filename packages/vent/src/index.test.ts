import { describe, expect, mock, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Plugin, Skill } from '@opencode/plugin';
import { ventToGitHub } from './destinations/github.ts';
import { ventToGitLab } from './destinations/gitlab.ts';
import type { Exec, ExecOptions, ExecResult } from './exec.ts';
import plugin, {
  buildResolveVentSkill,
  buildVentInputSchema,
  executeVent,
  formatVentResult,
  parseVentInput,
  RESOLVE_VENT_SKILL_ID,
  resolveOptions,
  sanitizeRemote,
  selectDestination,
} from './index.ts';
import { makeTempDir, sampleInput, sampleMetadata } from './testing.ts';
import {
  SESSION_TITLE_DESCRIPTION,
  VENT_DESCRIPTION,
  VENT_GUIDANCE,
  collectGitContext,
  formatCloseResultContent,
  resolveSpawnDirectory,
} from './tool.ts';

describe('vent tool trigger text', () => {
  test('treats very wrong assumptions as friction', () => {
    expect(VENT_DESCRIPTION).toContain(
      'surprising, unexpected fact that showed an assumption was very wrong',
    );
    expect(VENT_GUIDANCE).toContain(
      'surprising, unexpected fact that showed an assumption was very wrong',
    );
    expect(VENT_GUIDANCE).toContain('mere surprises that cost no effort');
    expect(buildVentInputSchema().properties.friction.description).toContain(
      'contradicted an assumption',
    );
  });

  test('treats recurring undocumented-data discovery as friction', () => {
    expect(VENT_GUIDANCE).toContain('operation you expect to repeat required finding information');
    expect(buildVentInputSchema().properties.friction.description).toContain(
      'information the documentation should contain',
    );
  });

  test('treats unenforced instructions agents do not reliably follow as friction', () => {
    expect(VENT_DESCRIPTION).toContain('instruction or repository standard that agents do not');
    expect(VENT_DESCRIPTION).toContain('enforce it mechanically');
    expect(VENT_GUIDANCE).toContain('not reliably followed by agents');
    expect(buildVentInputSchema().properties.friction.description).toContain(
      'not reliably followed by agents',
    );
    expect(buildVentInputSchema().properties.category.enum).toContain('instruction');
  });

  test('gates the session title rename to explicit asks and the resolve-vent workflow', () => {
    expect(SESSION_TITLE_DESCRIPTION).toContain('only when the user explicitly asks');
    expect(SESSION_TITLE_DESCRIPTION).toContain("`resolve-vent` skill's workflow");
    expect(SESSION_TITLE_DESCRIPTION).toContain('without a bracketed reference prefix');
  });
});

describe('executeVent and input parsing', () => {
  test('validates input and executes through selected destination', async () => {
    expect(() => parseVentInput({ title: 'x', friction: 'missing context' })).toThrow('`context`');
    expect(() =>
      parseVentInput({
        title: 'Vent without a category',
        friction: 'The tool accepted a vent without a category.',
        context: 'Recording friction during a triage session.',
      }),
    ).toThrow('`category` is required');
    expect(() => parseVentInput({ ...sampleInput, category: 'bogus' })).toThrow(
      'Invalid `category`',
    );

    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });

    const mockExec: Exec = async (_file, args): Promise<ExecResult> => {
      if (args.includes('remote')) {
        return {
          stdout: 'origin\tgit@github.com:example/repo.git (fetch)\n',
          stderr: '',
          code: 0,
        };
      }

      return { stdout: 'main\n', stderr: '', code: 0 };
    };

    const result = await executeVent(sampleInput, options, {
      sessionID: 'ses_999',
      directory: dir,
      exec: mockExec,
      now: () => new Date('2026-11-20T15:30:00.000Z'),
    });

    expect(result.action).toBe('created');
    expect(formatVentResult(result)).toContain('Created new file vent');

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain('- **Repository**: `github.com/example/repo`');
    expect(saved).toContain('- **Branch**: `main`');
  });

  test('resolveSpawnDirectory falls back to the home directory only when the directory is gone', async () => {
    const dir = await makeTempDir();

    expect(resolveSpawnDirectory(dir, dir)).toEqual({ cwd: dir, fellBack: false });

    const missing = join(dir, 'missing-session-directory');

    expect(resolveSpawnDirectory(missing)).toEqual({ cwd: homedir(), fellBack: true });
    expect(resolveSpawnDirectory(missing, dir)).toEqual({ cwd: dir, fellBack: true });
  });

  test('formatCloseResultContent notes the cwd fallback', () => {
    const url = 'https://github.com/owner/repo/issues/1';

    expect(
      formatCloseResultContent('GitHub', url, '/gone', { cwd: homedir(), fellBack: false }),
    ).toBe(`GitHub confirmed closure of ${url}.`);
    expect(
      formatCloseResultContent('GitLab', url, '/gone', { cwd: homedir(), fellBack: true }),
    ).toBe(
      `GitLab confirmed closure of ${url}. The session directory /gone no longer exists; spawns ran from ${homedir()} instead.`,
    );
  });

  test('executeVent notes the cwd fallback and keeps the deleted directory in metadata', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });
    const deletedDirectory = join(dir, 'deleted-session-worktree');
    const execCalls: string[] = [];
    const mockExec: Exec = async (file, _args, execOptions) => {
      execCalls.push(`${file} cwd=${execOptions?.cwd ?? '(unset)'}`);

      return { stdout: '', stderr: '', code: 1 };
    };

    const result = await executeVent(sampleInput, options, {
      sessionID: 'ses_999',
      directory: deletedDirectory,
      home: dir,
      exec: mockExec,
      now: () => new Date('2026-11-20T15:30:00.000Z'),
    });

    expect(result.note).toContain(`The session directory ${deletedDirectory} no longer exists`);
    expect(result.note).toContain(`spawns ran from ${dir} instead`);
    // Git context is skipped: running it from the fallback would mislabel that
    // fallback's repository (such as the dotfiles) as the session's checkout.
    expect(execCalls).toEqual([]);

    // Metadata stays truthful: it still names the deleted session directory.
    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain(deletedDirectory);
    expect(saved).not.toContain(`spawns ran from`);
  });

  test('strips credentials from HTTPS and SSH remote URLs before recording metadata', async () => {
    expect(
      sanitizeRemote('https://oauth2:glpat-secret-token-123@gitlab.com/example/project.git'),
    ).toBe('gitlab.com/example/project');
    expect(
      sanitizeRemote(
        'https://oauth2:secret token with space@gitlab.com:8443/example/project.git?private_token=leak#frag',
      ),
    ).toBe('gitlab.com/example/project');
    expect(sanitizeRemote('ssh://git@gitlab.com:2222/example/project.git')).toBe(
      'gitlab.com/example/project',
    );
    expect(sanitizeRemote('git@github.com:owner/repo.git')).toBe('github.com/owner/repo');
    expect(sanitizeRemote('git@gitlab.com:/group/work.git')).toBe('gitlab.com/group/work');
    expect(sanitizeRemote('gitlab.com:group/work.git')).toBe('gitlab.com/group/work');

    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });

    const mockExec: Exec = async (_file, args): Promise<ExecResult> => {
      if (args.includes('remote')) {
        return {
          stdout:
            'origin\thttps://oauth2:glpat-dummy-token-xyz@gitlab.com/example/repo.git (fetch)\n',
          stderr: '',
          code: 0,
        };
      }

      return { stdout: 'main\n', stderr: '', code: 0 };
    };

    await executeVent(sampleInput, options, {
      sessionID: 'ses_token',
      directory: dir,
      exec: mockExec,
    });

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain('- **Repository**: `gitlab.com/example/repo`');
    expect(saved).not.toContain('glpat-dummy-token-xyz');
    expect(saved).not.toContain('oauth2');
  });

  test('records environmental provenance and unrelated reason in the saved metadata block', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });
    const mockExec: Exec = async (): Promise<ExecResult> => ({
      stdout: '',
      stderr: 'fatal: not a git repository',
      code: 128,
    });

    await executeVent(sampleInput, options, {
      sessionID: 'ses_provenance',
      directory: dir,
      exec: mockExec,
      pluginVersion: 'opencode-vent@0.8.0',
      appVersion: '2.4.2',
      host: 'nas (linux 6.12.1)',
    });

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain('- **Plugin**: `opencode-vent@0.8.0`');
    expect(saved).toContain('- **OpenCode**: `2.4.2`');
    expect(saved).toContain('- **Host**: `nas (linux 6.12.1)`');
    expect(saved).not.toContain('**Unrelated**');
  });

  test('marks checkout metadata as unrelated instead of leaving it absent silently', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath, acceptsUnrelated: true } },
    });
    const mockExec: Exec = async (): Promise<ExecResult> => ({
      stdout: 'origin\thttps://github.com/example/repo.git (fetch)\n',
      stderr: '',
      code: 0,
    });

    await executeVent(
      {
        ...sampleInput,
        destination: 'local',
        unrelatedReason: 'The friction concerns the NAS shell, not this checkout.',
      },
      options,
      {
        sessionID: 'ses_unrelated',
        directory: dir,
        exec: mockExec,
      },
    );

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain(
      '- **Unrelated**: The friction concerns the NAS shell, not this checkout.',
    );
    expect(saved).not.toContain('**Directory**');
    expect(saved).not.toContain('**Repository**');
    expect(saved).toContain('- **Session**: `ses_unrelated`');
  });

  test('rejects an unrelated override for a destination without acceptsUnrelated', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });
    const mockExec: Exec = async (): Promise<ExecResult> => ({
      stdout: '',
      stderr: '',
      code: 0,
    });

    await expect(
      executeVent(
        {
          ...sampleInput,
          destination: 'local',
          unrelatedReason: 'The friction concerns the NAS shell, not this checkout.',
        },
        options,
        {
          sessionID: 'ses_rejected',
          directory: dir,
          exec: mockExec,
        },
      ),
    ).rejects.toThrow('Destination "local" does not accept unrelated friction');
    expect(await Bun.file(targetPath).exists()).toBe(false);
  });

  test('falls back to yadm for repository and branch in the home directory', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });

    const mockExec: Exec = async (file, args): Promise<ExecResult> => {
      if (file === 'yadm') {
        return {
          code: 0,
          stderr: '',
          stdout: args.includes('remote')
            ? 'origin\tgit@github.com:owner/dotfiles.git (fetch)\n'
            : 'master\n',
        };
      }

      return {
        code: 128,
        stdout: '',
        stderr: 'fatal: not a git repository (or any of the parent directories): .git',
      };
    };

    await executeVent(sampleInput, options, {
      sessionID: 'ses_yadm',
      directory: homedir(),
      exec: mockExec,
    });

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).toContain(
      '- **Repository**: `github.com/owner/dotfiles` (<https://github.com/owner/dotfiles>)',
    );
    expect(saved).toContain('- **Branch**: `master`');
  });

  test('does not fall back to yadm outside the home directory', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: { local: { type: 'file', path: targetPath } },
    });

    const invokedFiles: string[] = [];
    const mockExec: Exec = async (file): Promise<ExecResult> => {
      invokedFiles.push(file);
      return { code: 128, stdout: '', stderr: 'fatal: not a git repository' };
    };

    await executeVent(sampleInput, options, {
      sessionID: 'ses_nongit',
      directory: dir,
      exec: mockExec,
    });

    const saved = await readFile(targetPath, 'utf8');

    expect(saved).not.toContain('**Repository**');
    expect(invokedFiles).not.toContain('yadm');
  });

  test('matches enforced remoteContains route against SSH SCP-style fetch remote while sanitizing metadata', async () => {
    const dir = await makeTempDir();
    const options = resolveOptions({
      defaultDestination: 'other',
      destinations: {
        work: { type: 'gitlab', project: 'group/work' },
        other: { type: 'github', repo: 'owner/other' },
      },
      routes: [
        {
          remoteContains: 'gitlab.com:group/',
          destination: 'work',
          enforced: true,
        },
      ],
    });

    const invokedTools: string[] = [];
    const payloads: Record<string, unknown>[] = [];
    const mockExec: Exec = async (file, args, execOptions): Promise<ExecResult> => {
      invokedTools.push(file);
      if (file === 'git') {
        return {
          code: 0,
          stderr: '',
          stdout: args.includes('remote')
            ? 'origin\tgit@gitlab.com:group/work.git (fetch)\n'
            : 'main\n',
        };
      }

      if (!args.includes('--method')) {
        return { code: 0, stderr: '', stdout: '[]' };
      }

      if (execOptions?.stdin) {
        payloads.push(JSON.parse(execOptions.stdin) as Record<string, unknown>);
      }

      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          id: 1,
          iid: 1,
          project_id: 10,
          title: sampleInput.title,
          web_url: 'https://gitlab.com/group/work/-/issues/1',
        }),
      };
    };

    const result = await executeVent(sampleInput, options, {
      sessionID: 'ses_scp',
      directory: dir,
      exec: mockExec,
    });

    expect(result.destination).toBe('work');
    expect(result.destinationType).toBe('gitlab');
    expect(invokedTools).not.toContain('gh');
    expect(String(payloads[0]?.description)).toContain('- **Repository**: `gitlab.com/group/work`');
  });

  test('matches partial-clone remotes with [blob:none] filter and fails closed when git remote discovery fails', async () => {
    const options = resolveOptions({
      defaultDestination: 'public',
      destinations: {
        work: { type: 'gitlab', project: 'group/work' },
        public: { type: 'github', repo: 'owner/public', acceptsUnrelated: true },
      },
      routes: [
        {
          remoteRepository: 'gitlab.com/group/work',
          destination: 'work',
          enforced: true,
        },
      ],
    });

    const dir = await makeTempDir();

    const partialCloneExec: Exec = async (file, args): Promise<ExecResult> => {
      if (file === 'git') {
        return {
          code: 0,
          stderr: '',
          stdout: args.includes('remote')
            ? 'origin\thttps://gitlab.com/group/work.git (fetch) [blob:none]\r\n'
            : 'main\r\n',
        };
      }

      if (!args.includes('--method')) return { code: 0, stderr: '', stdout: '[]' };

      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          id: 1,
          iid: 2,
          project_id: 10,
          title: sampleInput.title,
          web_url: 'https://gitlab.com/group/work/-/issues/2',
        }),
      };
    };

    const partialResult = await executeVent(sampleInput, options, {
      sessionID: 'ses_partial',
      directory: dir,
      exec: partialCloneExec,
    });

    expect(partialResult.destination).toBe('work');
    expect(
      selectDestination(options, {
        fetchRemotes: ['git@gitlab.com:/group/work.git'],
      }).name,
    ).toBe('work');
    expect(
      selectDestination(options, {
        fetchRemotes: ['gitlab.com:group/work.git'],
      }).name,
    ).toBe('work');

    const failedGitTools: string[] = [];
    const failedGitExec: Exec = async (file): Promise<ExecResult> => {
      failedGitTools.push(file);
      return {
        code: 128,
        stdout: '',
        stderr: 'fatal: detected dubious ownership in repository at /workspace',
      };
    };

    await expect(
      executeVent(sampleInput, options, {
        sessionID: 'ses_fail_closed',
        directory: dir,
        exec: failedGitExec,
      }),
    ).rejects.toThrow('Cannot evaluate enforced vent route for "work"');
    expect(failedGitTools).toEqual(['git', 'git', 'git']);
  });

  test('omits checkout-identifying metadata on unrelated overrides by default', async () => {
    const options = resolveOptions({
      defaultDestination: 'work',
      destinations: {
        work: { type: 'gitlab', project: 'group/work' },
        public: { type: 'github', repo: 'owner/public', acceptsUnrelated: true },
      },
      routes: [{ directoryPrefix: '/secret/work', destination: 'work', enforced: true }],
    });

    const payloads: Record<string, unknown>[] = [];
    const mockExec: Exec = async (_file, args, execOptions): Promise<ExecResult> => {
      if (!args.includes('--method')) return { code: 0, stderr: '', stdout: '[]' };

      if (execOptions?.stdin) {
        payloads.push(JSON.parse(execOptions.stdin) as Record<string, unknown>);
      }

      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ html_url: 'https://github.com/owner/public/issues/1' }),
      };
    };

    await executeVent(
      {
        ...sampleInput,
        destination: 'public',
        unrelatedReason: 'Personal global plugin issue unrelated to the work repository.',
      },
      options,
      {
        sessionID: 'ses_secret_123',
        directory: '/secret/work/confidential-repo',
        remote: 'git@gitlab.com:group/confidential-repo.git',
        branch: 'secret-feature',
        exec: mockExec,
      },
    );

    const body = typeof payloads[0]?.body === 'string' ? payloads[0].body : '';

    expect(body).not.toContain('/secret/work');
    expect(body).not.toContain('confidential-repo');
    expect(body).not.toContain('secret-feature');
    expect(body).toContain('- **Session**: `ses_secret_123`');
  });

  test('routes a fork with a matching fetch remote and leaves the log untouched on GitLab failure', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'vents.md');
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: {
        local: { type: 'file', path: targetPath, acceptsUnrelated: true },
        gitlab: { type: 'gitlab', project: 'dev/friction', epic: 'org&42' },
      },
      routes: [
        {
          remoteRepository: 'gitlab.com/org/project',
          destination: 'gitlab',
          enforced: true,
        },
      ],
    });
    const mockExec: Exec = async (file, args) => {
      if (file === 'glab') return { code: 1, stdout: '', stderr: 'authorization failed' };

      return {
        code: 0,
        stdout: args.includes('remote')
          ? 'origin\thttps://gitlab.com/dev/fork.git (fetch)\nupstream\thttps://gitlab.com/org/project.git (fetch)\n'
          : 'main\n',
        stderr: '',
      };
    };

    const runtime = { sessionID: 'ses_999', directory: dir, exec: mockExec };

    await expect(
      executeVent({ ...sampleInput, destination: 'local' }, options, runtime),
    ).rejects.toThrow('unrelatedReason');
    await expect(executeVent(sampleInput, options, runtime)).rejects.toThrow(
      'authorization failed',
    );
    expect(await Bun.file(targetPath).exists()).toBe(false);
    const personal = await executeVent(
      {
        ...sampleInput,
        destination: 'local',
        unrelatedReason: 'An unrelated user-wide tool failed.',
      },
      options,
      runtime,
    );

    expect(personal.destinationType).toBe('file');
    expect(await Bun.file(targetPath).exists()).toBe(true);
    const legacy = await executeVent(
      {
        ...sampleInput,
        destination: 'local',
        localReason: 'The deprecated alias still works.',
      },
      options,
      runtime,
    );

    expect(legacy.destinationType).toBe('file');
  });
});

describe('closed matches', () => {
  const closedIssue = (labels: string[]) => ({
    number: 5,
    title: sampleInput.title,
    body: sampleInput.friction,
    html_url: 'https://github.com/owner/repo/issues/5',
    labels: labels.map((name) => ({ name })),
  });
  const githubDestination = {
    type: 'github' as const,
    repo: 'owner/repo',
    host: 'github.com',
    labels: ['agent-friction'],
    reopenLabels: ['resolution::cannot-reproduce', 'resolution::mitigated'],
    resolutionLabelPrefix: 'resolution::',
  };

  const githubExec = (closed: unknown[]) => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (_file, args, options?: ExecOptions) => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        const list = args.at(-1)!.includes('state=closed') ? closed : [];

        return { stdout: JSON.stringify(list), stderr: '', code: 0 };
      }

      return {
        stdout: JSON.stringify({
          html_url: 'https://github.com/owner/repo/issues/6',
        }),
        stderr: '',
        code: 0,
      };
    };

    return { exec, calls };
  };

  test('reports a closed match without writing, and advises reopening when it had no fix', async () => {
    const { exec, calls } = githubExec([
      closedIssue(['agent-friction', 'resolution::cannot-reproduce']),
    ]);
    const result = await ventToGitHub('github', githubDestination, sampleInput, sampleMetadata, {
      exec,
      threshold: 0.45,
    });

    expect(result.action).toBe('closed-match');
    expect(result.closedLabels).toEqual(['agent-friction', 'resolution::cannot-reproduce']);
    expect(result.note).toContain('onClosedMatch: "reopen"');
    expect(calls.some((call) => call.args.includes('--method'))).toBe(false);
  });

  test('advises a new linked issue when the closed match was fixed', async () => {
    const { exec } = githubExec([closedIssue(['agent-friction', 'resolution::fixed'])]);
    const result = await ventToGitHub('github', githubDestination, sampleInput, sampleMetadata, {
      exec,
      threshold: 0.45,
    });

    expect(result.action).toBe('closed-match');
    expect(result.note).toContain('onClosedMatch: "create"');
    expect(result.note).toContain('regression');
  });

  test('reopens a closed GitHub issue, drops its resolution label, and comments', async () => {
    const { exec, calls } = githubExec([
      closedIssue(['agent-friction', 'resolution::cannot-reproduce']),
    ]);
    const result = await ventToGitHub(
      'github',
      githubDestination,
      { ...sampleInput, onClosedMatch: 'reopen' },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );

    expect(result.action).toBe('reopened');
    const writes = calls.filter((call) => call.args.includes('--method'));

    expect(writes).toHaveLength(2);
    expect(writes[0].args).toContain('PATCH');
    expect(writes[0].args).toContain('repos/owner/repo/issues/5');
    expect(JSON.parse(writes[0].stdin!)).toEqual({
      state: 'open',
      state_reason: 'reopened',
      labels: ['agent-friction'],
    });
    expect(writes[1].args).toContain('repos/owner/repo/issues/5/comments');
    expect(formatVentResult(result)).toContain('Reopened closed github issue');
  });

  test('files a new GitHub issue that links the closed match', async () => {
    const { exec, calls } = githubExec([closedIssue(['agent-friction', 'resolution::fixed'])]);
    const result = await ventToGitHub(
      'github',
      githubDestination,
      { ...sampleInput, onClosedMatch: 'create' },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );

    expect(result.action).toBe('created');
    expect(result.note).toContain('https://github.com/owner/repo/issues/5');
    const writes = calls.filter((call) => call.args.includes('--method'));

    expect(writes).toHaveLength(1);
    const payload = JSON.parse(writes[0].stdin!) as { body: string };

    expect(payload.body).toContain(
      'Related to the closed issue https://github.com/owner/repo/issues/5.',
    );
  });

  test('reopens a closed GitLab issue and removes its resolution label', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (_file, args, options?: ExecOptions) => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        const closed = args.at(-1)!.includes('state=closed');

        return {
          stdout: JSON.stringify(
            closed
              ? [
                  {
                    id: 1,
                    iid: 7,
                    project_id: 99,
                    title: sampleInput.title,
                    description: sampleInput.friction,
                    state: 'closed',
                    confidential: true,
                    labels: ['agent-friction', 'resolution::cannot-reproduce'],
                    web_url: 'https://gitlab.com/dev/friction/-/issues/7',
                  },
                ]
              : [],
          ),
          stderr: '',
          code: 0,
        };
      }

      return { stdout: JSON.stringify({ id: 55 }), stderr: '', code: 0 };
    };

    const result = await ventToGitLab(
      'gitlab',
      {
        type: 'gitlab',
        project: 'dev/friction',
        host: 'gitlab.com',
        confidential: true,
        labels: [],
        resolutionLabelPrefix: 'resolution::',
      },
      { ...sampleInput, onClosedMatch: 'reopen' },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );

    expect(result.action).toBe('reopened');
    expect(result.url).toBe('https://gitlab.com/dev/friction/-/issues/7#note_55');
    const writes = calls.filter((call) => call.args.includes('--method'));

    expect(writes[0].args).toContain('PUT');
    expect(writes[0].args).toContain('projects/99/issues/7');
    expect(JSON.parse(writes[0].stdin!)).toEqual({
      state_event: 'reopen',
      remove_labels: 'resolution::cannot-reproduce',
    });
    expect(writes[1].args).toContain('projects/99/issues/7/notes');
  });

  test('validates onClosedMatch and closedMatchUrl target pinning', async () => {
    expect(parseVentInput({ ...sampleInput, onClosedMatch: 'reopen' }).onClosedMatch).toBe(
      'reopen',
    );
    expect(() => parseVentInput({ ...sampleInput, onClosedMatch: 'delete' })).toThrow(
      'Invalid `onClosedMatch`',
    );
    expect(() =>
      parseVentInput({
        ...sampleInput,
        closedMatchUrl: 'https://github.com/owner/repo/issues/5',
      }),
    ).toThrow('`closedMatchUrl` requires `onClosedMatch`.');

    const { exec, calls } = githubExec([closedIssue(['agent-friction'])]);

    await expect(
      ventToGitHub(
        'github',
        { ...githubDestination, resolutionLabelPrefix: undefined },
        {
          ...sampleInput,
          onClosedMatch: 'reopen',
          closedMatchUrl: 'https://github.com/owner/repo/issues/999',
        },
        sampleMetadata,
        { exec, threshold: 0.45 },
      ),
    ).rejects.toThrow('does not match approved closedMatchUrl');

    await ventToGitHub(
      'github',
      { ...githubDestination, resolutionLabelPrefix: undefined },
      {
        ...sampleInput,
        onClosedMatch: 'reopen',
        closedMatchUrl: 'https://github.com/owner/repo/issues/5',
      },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );
    const patchCall = calls.find((call) => call.args.includes('PATCH'));

    expect(JSON.parse(patchCall!.stdin!)).toEqual({
      state: 'open',
      state_reason: 'reopened',
    });
  });
});

describe('label schemes', () => {
  const schemeDestination = {
    type: 'github' as const,
    repo: 'owner/repo',
    host: 'github.com',
    labels: ['agent-friction'],
    categoryLabelPrefix: 'type::',
    allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['nas'] },
  };

  const githubExec = () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (_file, args, options?: ExecOptions) => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        return { stdout: JSON.stringify([]), stderr: '', code: 0 };
      }

      return {
        stdout: JSON.stringify({ html_url: 'https://github.com/owner/repo/issues/7' }),
        stderr: '',
        code: 0,
      };
    };

    return { exec, calls };
  };

  test('scopes the category and validates caller labels at creation', async () => {
    const { exec, calls } = githubExec();
    const result = await ventToGitHub(
      'github',
      schemeDestination,
      { ...sampleInput, labels: ['repo::nas'] },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );

    expect(result.action).toBe('created');
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string[] };

    expect(payload.labels).toEqual(['agent-friction', 'type::permissions', 'repo::nas']);
  });

  test('rejects caller labels outside the scheme and creates no issue', async () => {
    const { exec, calls } = githubExec();

    await expect(
      ventToGitHub(
        'github',
        schemeDestination,
        { ...sampleInput, labels: ['nas'] },
        sampleMetadata,
        { exec, threshold: 0.45 },
      ),
    ).rejects.toThrow(
      'Label "nas" is outside the label scheme of destination "github". Allowed prefixes: type::, repo::<nas>.',
    );
    expect(calls.filter((call) => call.args.includes('--method'))).toHaveLength(0);
  });

  test('derives a repo:: label from the checkout remote at creation', async () => {
    const { exec, calls } = githubExec();
    const result = await executeVent(
      sampleInput,
      resolveOptions({
        defaultDestination: 'github',
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            host: 'github.com',
            labels: {
              always: ['agent-friction'],
              category: 'type::',
              allowed: { 'type::': ['*'], 'repo::': ['*'] },
            },
          },
        },
      }),
      {
        sessionID: 'ses_scope',
        directory: '/tmp/checkout',
        remote: 'git@github.com:pedropombeiro/opencode-plugins.git',
        branch: 'main',
        exec,
      },
    );

    expect(result.action).toBe('created');
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string[] };

    expect(payload.labels).toEqual([
      'agent-friction',
      'type::permissions',
      'repo::opencode-plugins',
    ]);
  });

  test('keeps the caller repo:: label instead of the derived one', async () => {
    const { exec, calls } = githubExec();

    await executeVent(
      { ...sampleInput, labels: ['repo::nas'] },
      resolveOptions({
        defaultDestination: 'github',
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            host: 'github.com',
            labels: {
              always: ['agent-friction'],
              category: 'type::',
              allowed: { 'type::': ['*'], 'repo::': ['*'] },
            },
          },
        },
      }),
      {
        sessionID: 'ses_scope',
        directory: '/tmp/checkout',
        remote: 'git@github.com:pedropombeiro/opencode-plugins.git',
        branch: 'main',
        exec,
      },
    );
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string[] };

    expect(payload.labels).toEqual(['agent-friction', 'type::permissions', 'repo::nas']);
    // Caller-supplied labels are explicit: never auto-created behind their back.
    expect(calls.some((call) => (call.args.at(-1) ?? '').includes('/labels/'))).toBe(false);
  });

  test('does not derive a repo:: label when the destination has no scheme', async () => {
    const { exec, calls } = githubExec();

    await executeVent(
      sampleInput,
      resolveOptions({
        defaultDestination: 'github',
        destinations: { github: { type: 'github', repo: 'owner/repo', host: 'github.com' } },
      }),
      {
        sessionID: 'ses_scope',
        directory: '/tmp/checkout',
        remote: 'git@github.com:pedropombeiro/opencode-plugins.git',
        branch: 'main',
        exec,
      },
    );
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels?: string[] };

    expect(payload.labels).toEqual(['permissions', 'agent-friction']);
  });

  const scopedOptions = resolveOptions({
    defaultDestination: 'github',
    destinations: {
      github: {
        type: 'github',
        repo: 'owner/repo',
        host: 'github.com',
        labels: {
          always: ['agent-friction'],
          category: 'type::',
          allowed: { 'type::': ['*'], 'repo::': ['*'] },
        },
      },
    },
  });

  const checkoutExec = (behavior?: {
    notGitRepo?: boolean;
    labelMissing?: boolean;
    commonDir?: string;
  }) => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (file, args, execOptions?: ExecOptions) => {
      calls.push({ args, stdin: execOptions?.stdin });

      if (file === 'git') {
        if (behavior?.notGitRepo) {
          return { code: 128, stderr: 'fatal: not a git repository', stdout: '' };
        }

        if (args.includes('--git-common-dir')) {
          return {
            code: 0,
            stderr: '',
            stdout: `${behavior?.commonDir ?? '/tmp/family-finance/.git'}\n`,
          };
        }

        return { code: 0, stderr: '', stdout: '' };
      }

      const endpoint = args.at(-1) ?? '';

      if (endpoint.includes('/labels/')) {
        return behavior?.labelMissing
          ? { code: 1, stderr: 'gh: HTTP 404: Not found', stdout: '' }
          : { code: 0, stderr: '', stdout: JSON.stringify({ name: 'repo::family-finance' }) };
      }

      if (!args.includes('--method')) {
        return { code: 0, stderr: '', stdout: '[]' };
      }

      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ html_url: 'https://github.com/owner/repo/issues/7' }),
      };
    };

    return { exec, calls };
  };

  test('derives a repo:: label from the checkout directory without a remote', async () => {
    const dir = await makeTempDir();
    const { exec, calls } = checkoutExec();
    const result = await executeVent(sampleInput, scopedOptions, {
      sessionID: 'ses_scope',
      directory: dir,
      exec,
    });

    expect(result.action).toBe('created');
    expect(calls.some((call) => (call.args.at(-1) ?? '').includes('/labels/'))).toBe(true);
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string[] };

    expect(payload.labels).toEqual(['agent-friction', 'type::permissions', 'repo::family-finance']);
  });

  test('creates a missing derived repo:: label before the issue', async () => {
    const dir = await makeTempDir();
    const { exec, calls } = checkoutExec({ labelMissing: true });
    const result = await executeVent(sampleInput, scopedOptions, {
      sessionID: 'ses_scope',
      directory: dir,
      exec,
    });

    expect(result.action).toBe('created');
    const labelCall = calls.find(
      (call) => call.args.includes('--method') && (call.args.at(-1) ?? '').endsWith('/labels'),
    );

    expect(labelCall).toBeDefined();
    expect(JSON.parse(labelCall!.stdin!)).toEqual({
      name: 'repo::family-finance',
      color: 'ededed',
    });
    expect(calls.indexOf(labelCall!)).toBeLessThan(calls.indexOf(calls.at(-1)!));
  });

  test('notes when no repo:: label could be derived', async () => {
    const dir = await makeTempDir();
    const { exec } = checkoutExec({ notGitRepo: true });
    const result = await executeVent(sampleInput, scopedOptions, {
      sessionID: 'ses_scope',
      directory: dir,
      exec,
    });

    expect(result.action).toBe('created');
    expect(result.note).toContain('No repo:: label derived from the checkout');
  });

  test('stays silent when the remote name is outside the known values', async () => {
    const options = resolveOptions({
      defaultDestination: 'github',
      destinations: {
        github: {
          type: 'github',
          repo: 'owner/repo',
          host: 'github.com',
          labels: {
            always: ['agent-friction'],
            category: 'type::',
            allowed: { 'type::': ['*'], 'repo::': ['nas'] },
          },
        },
      },
    });
    const { exec, calls } = checkoutExec();
    const dir = await makeTempDir();
    const result = await executeVent(sampleInput, options, {
      sessionID: 'ses_scope',
      directory: dir,
      remote: 'git@github.com:owner/r.git',
      branch: 'main',
      exec,
    });

    expect(result.action).toBe('created');
    expect(result.note).toBeUndefined();
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string[] };

    expect(payload.labels).not.toContain('repo::r');
  });

  test('scopes the category and validates caller labels on GitLab', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (_file, args, options?: ExecOptions) => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        return { stdout: JSON.stringify([]), stderr: '', code: 0 };
      }

      return {
        stdout: JSON.stringify({ web_url: 'https://gitlab.com/org/repo/-/issues/7', id: 7 }),
        stderr: '',
        code: 0,
      };
    };

    const result = await ventToGitLab(
      'gitlab',
      {
        type: 'gitlab',
        project: 'org/repo',
        host: 'gitlab.com',
        confidential: true,
        labels: ['agent-friction'],
        categoryLabelPrefix: 'type::',
        allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['nas'] },
      },
      { ...sampleInput, labels: ['repo::nas'] },
      sampleMetadata,
      { exec, threshold: 0.45 },
    );

    expect(result.action).toBe('created');
    const payload = JSON.parse(calls.at(-1)!.stdin!) as { labels: string };

    expect(payload.labels).toBe('agent-friction,type::permissions,repo::nas');
  });

  test('rejects caller labels outside the GitLab scheme', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const exec: Exec = async (_file, args, options?: ExecOptions) => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        return { stdout: JSON.stringify([]), stderr: '', code: 0 };
      }

      return {
        stdout: JSON.stringify({ web_url: 'https://gitlab.com/org/repo/-/issues/7', id: 7 }),
        stderr: '',
        code: 0,
      };
    };

    await expect(
      ventToGitLab(
        'gitlab',
        {
          type: 'gitlab',
          project: 'org/repo',
          host: 'gitlab.com',
          confidential: true,
          labels: ['agent-friction'],
          categoryLabelPrefix: 'type::',
          allowedLabelPrefixes: { 'type::': ['*'] },
        },
        { ...sampleInput, labels: ['repo::nas'] },
        sampleMetadata,
        { exec, threshold: 0.45 },
      ),
    ).rejects.toThrow('Label "repo::nas" is outside the label scheme of destination "gitlab"');
    expect(calls.filter((call) => call.args.includes('--method'))).toHaveLength(0);
  });
});

describe('collectGitContext directory name', () => {
  const gitExec =
    (commonDir: string): Exec =>
    async (_file, args) => {
      if (args.includes('--git-common-dir')) {
        return { code: 0, stderr: '', stdout: `${commonDir}\n` };
      }

      if (args.includes('remote')) return { code: 0, stderr: '', stdout: '' };

      return { code: 0, stderr: '', stdout: 'main\n' };
    };

  test('maps a linked worktree to the main checkout name', async () => {
    const git = await collectGitContext(gitExec('../repo/.git'), '/main/repo-feature', undefined);

    expect(git.directoryName).toBe('repo');
  });

  test('maps a regular checkout to its own name', async () => {
    const git = await collectGitContext(
      gitExec('/srv/family-finance/.git'),
      '/srv/family-finance',
      undefined,
    );

    expect(git.directoryName).toBe('family-finance');
  });

  test('maps a bare checkout to its own name', async () => {
    const git = await collectGitContext(gitExec('/srv/repo.git'), '/srv/repo.git', undefined);

    expect(git.directoryName).toBe('repo');
  });

  test('returns undefined when the common dir lookup fails', async () => {
    const exec: Exec = async () => ({
      code: 128,
      stderr: 'fatal: not a git repository',
      stdout: '',
    });
    const git = await collectGitContext(exec, '/tmp/nowhere', undefined);

    expect(git.directoryName).toBeUndefined();
  });
});

describe('resolve-vent skill registration', () => {
  test('builds a resolve-vent skill tailored to configured destinations', () => {
    const options = resolveOptions({
      destinations: {
        gitlab: {
          type: 'gitlab',
          project: 'org/work-friction',
          epic: 'https://gitlab.com/groups/org/-/epics/42',
          labels: ['agent-friction'],
          resolutionLabelPrefix: 'status::',
          reopenLabels: ['status::needs-info', 'status::mitigated'],
        },
        github: {
          type: 'github',
          repo: 'owner/agent-friction',
          labels: ['agent-friction'],
        },
      },
    });

    const skill = buildResolveVentSkill(options);

    expect(skill.id).toBe(RESOLVE_VENT_SKILL_ID as Skill.ID);
    expect(skill.path).toBe('skill://resolve-vent/SKILL.md' as Skill.Info['path']);
    expect(skill.description).toContain('`org/work-friction` GitLab issues/work items');
    expect(skill.description).toContain('`owner/agent-friction` GitHub issues');
    expect(skill.description).toContain('prioritize');
    expect(skill.description).toContain('implement');
    expect(skill.description).toContain('batch-resolve');
    expect(skill.description).toContain('mentions a vent destination');
    expect(skill.content).toContain('**Skill-first gate.**');
    expect(skill.content).toContain('reload `resolve-vent`');
    expect(skill.content).toContain('**gitlab** (GitLab `gitlab.com`)');
    expect(skill.content).toContain('**github** (GitHub `github.com`)');
    expect(skill.content).toContain(
      '**gitlab**: `status::needs-info` or `status::mitigated` marks an item closed without a confirmed fix',
    );
    expect(skill.content).toContain(
      '**github**: no `reopenLabels` are configured. Ask the user whether to reopen the closed item and add the new evidence (`vent` with `onClosedMatch: "reopen"` and `closedMatchUrl`, keeping its existing labels) or to file a new item that links the closed one (`onClosedMatch: "create"` and `closedMatchUrl`).',
    );
    expect(skill.content).toContain('`status::cannot-reproduce`');
    expect(skill.content).toContain('**Assign the user.**');
    expect(skill.content).toContain('**Name the session.**');
    expect(skill.content).toContain('call `set_session_title` with the item title');
    expect(skill.content).toContain('glab issue update <issue-url> --assignee +<username>');
    expect(skill.content).toContain('gh issue edit <issue-url> --add-assignee @me');
    expect(skill.content).toContain('Read all comments and notes, not just the description');
    expect(skill.content).toContain('gh issue view <issue-url> --json body,comments');
    expect(skill.content).toContain('`--comments` prints only the comments');
    expect(skill.content).toContain('investigation findings there');
    expect(skill.content).toContain('glab api --hostname <host>');
    expect(skill.content).toContain('gh issue comment <issue-url> --body <text>');
    expect(skill.content).toContain('Then call `close_gitlab_vent`');
    expect(skill.content).toContain('call `close_github_vent`');
    expect(skill.content).toContain('gh issue close <issue-url>');
    expect(skill.content).toContain('--reason duplicate --duplicate-of <primary>');
    expect(skill.content).toContain('**Upstream reports**');
    expect(skill.content).toContain('attribute the failing tool or component to its provider');
    expect(skill.content).toContain('repository that owns the code');

    const fileOnlySkill = buildResolveVentSkill(
      resolveOptions({
        destinations: {
          local: { type: 'file', path: '~/.agents/docs/vents.md' },
        },
      }),
    );

    expect(fileOnlySkill.content).toContain('append a `### Resolution`');
    expect(fileOnlySkill.content).toContain('`~/.agents/docs/vents.md`');
    expect(fileOnlySkill.content).toContain('**Name the session.**');
    expect(fileOnlySkill.content).not.toContain('gh issue close');
  });

  test('describes label schemes and caller guidance in the skill content', () => {
    const skill = buildResolveVentSkill(
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: {
              always: ['agent-friction'],
              category: 'type::',
              allowed: { 'type::': ['*'], 'repo::': ['nas'] },
            },
          },
        },
      }),
    );

    expect(skill.content).toContain('`agent-friction`');
    expect(skill.content).toContain(', category labels `type::*`');
    expect(skill.content).toContain(', allowed label prefixes `type::`, `repo::`');
    expect(skill.content).toContain('`labels.category` prefix automatically');
    expect(skill.content).toContain('a label outside the scheme fails the call');
  });

  test('prefers a mechanical check for unenforced instructions in the skill content', () => {
    const skill = buildResolveVentSkill(
      resolveOptions({ destinations: { local: { type: 'file', path: '~/vents.md' } } }),
    );

    expect(skill.content).toContain('**Unenforced instruction**');
    expect(skill.content).toContain('prefer a mechanical check');
  });

  test('requires a PR/MR for destinations with changeRequest.mode "required"', () => {
    const options = resolveOptions({
      destinations: {
        gitlab: {
          type: 'gitlab',
          project: 'org/work-friction',
          changeRequest: { mode: 'required' },
        },
        github: {
          type: 'github',
          repo: 'owner/agent-friction',
          changeRequest: { mode: 'required', approval: 'auto' },
        },
        local: { type: 'file', path: '~/.agents/docs/vents.md', changeRequest: { mode: 'off' } },
      },
    });

    expect(options.destinations.gitlab?.changeRequest).toEqual({
      mode: 'required',
      approval: 'ask',
    });
    expect(options.destinations.github?.changeRequest).toEqual({
      mode: 'required',
      approval: 'auto',
    });
    expect(options.destinations.local).not.toHaveProperty('changeRequest');

    const skill = buildResolveVentSkill(options);

    expect(skill.content).toContain(
      '`org/work-friction`. Fixes must land through a PR/MR, opened after the user approves.',
    );
    expect(skill.content).toContain(
      '`owner/agent-friction`. Fixes must land through a PR/MR, opened without asking.',
    );
    expect(skill.content).toContain(
      '1. **Open a PR or MR.** For vent items in **gitlab**, **github**, a resolution',
    );
    expect(skill.content).toContain(
      'If `git worktree list` shows linked\n     worktrees, create the branch in a dedicated worktree',
    );
    expect(skill.content).toContain(
      'If not, ask\n     with the `question` tool whether to create a worktree or create the\n     branch in the current checkout.',
    );
    expect(skill.content).toContain(
      'do not run `git stash` or\n     `git reset` in a checkout where another session may be active.',
    );
    expect(skill.content).toContain('Do not use a closing keyword such as `Closes`');
    expect(skill.content).toContain('   - For **gitlab**: draft the branch name');
    expect(skill.content).toContain(
      '   - For **github**: push the branch, open the PR/MR, and post the',
    );
    expect(skill.content).toContain('`Fix proposed in <PR/MR URL>`');
    expect(skill.content).toContain('append a `### Change request` subsection');
    expect(skill.content).toContain(
      '   1. For **gitlab**, **github**, when the resolution opened a PR/MR, wait until it merges',
    );
    expect(skill.content).toContain('merged PR/MR URL in the resolution');
    expect(skill.content).toContain('Report which files are uncommitted outside a PR/MR.');

    const allRequired = buildResolveVentSkill(
      resolveOptions({
        destinations: {
          local: { type: 'file', path: '~/vents.md', changeRequest: { mode: 'required' } },
        },
      }),
    );

    expect(allRequired.content).toContain('1. **Open a PR or MR.** For every vent item,');
    expect(allRequired.content).toContain(
      'ask once with the `question` tool before\n     pushing the branch, opening the PR/MR, and posting the comment.',
    );
    expect(allRequired.content).toContain(
      '   1. When the resolution opened a PR/MR, wait until it merges',
    );
    expect(allRequired.content).toContain('Report the merged PR/MR URL');
    expect(allRequired.content).not.toContain('Do not commit unless the user asks.');

    const none = buildResolveVentSkill(
      resolveOptions({ destinations: { github: { type: 'github', repo: 'owner/repo' } } }),
    );

    expect(none.content).not.toContain('Open a PR or MR');
    expect(none.content).not.toContain('PR/MR');
  });

  test('explains how to detect and report missing GitHub Projects access', () => {
    const skill = buildResolveVentSkill(
      resolveOptions({
        destinations: { github: { type: 'github', repo: 'owner/agent-friction' } },
      }),
    );

    expect(skill.content).toContain('empty `projectItems` array can mean');
    expect(skill.content).toContain('verify access to the');
    expect(skill.content).toContain('report that the status was not updated');
    expect(skill.content).toContain('`read:project` allows reads and `project` allows writes');
    expect(skill.content).toContain('gh project item-edit --id "$ITEM_ID"');
    expect(skill.content).toContain('--single-select-option-id "$STATUS_OPTION_ID"');
  });

  test('builds vent input schema with configured destination enum and target summary', () => {
    const defaultSchema = buildVentInputSchema();

    expect(defaultSchema.properties.destination).toEqual({
      type: 'string',
      minLength: 1,
      description: 'Optional configured destination name. An enforced route restricts overrides.',
    });

    const configuredSchema = buildVentInputSchema(
      resolveOptions({
        destinations: {
          gitlab: { type: 'gitlab', project: 'org/work-friction' },
          github: { type: 'github', repo: 'owner/agent-friction' },
          local: { type: 'file', path: '~/.agents/docs/vents.md' },
        },
      }),
    );

    expect(configuredSchema.properties.destination).toEqual({
      type: 'string',
      enum: ['gitlab', 'github', 'local'],
      minLength: 1,
      description:
        'Optional configured destination name (`gitlab` (`org/work-friction` on GitLab), `github` (`owner/agent-friction` on GitHub), `local` (`~/.agents/docs/vents.md`)). An enforced route restricts overrides.',
    });
  });

  test('registers the skill via ctx.skill.transform unless a local override exists', async () => {
    const registeredSkills = new Map<string, Skill.Info>();
    const registeredTools = new Map<string, { name: string; input: unknown }>();
    let skillsDisposed = false;
    let toolsDisposed = false;
    let contextHookDisposed = false;

    const makeCtx = () =>
      ({
        options: {
          destinations: {
            github: { type: 'github', repo: 'owner/agent-friction' },
          },
        },
        location: { directory: '/workspace' },
        session: {
          get: async () => ({ location: { directory: '/workspace' } }),
          hook: async () => ({
            dispose: async () => {
              contextHookDisposed = true;
            },
          }),
        },
        skill: {
          transform: async (
            cb: (editor: {
              get: (id: string) => Skill.Info | undefined;
              add: (s: Skill.Info) => void;
            }) => void,
          ) => {
            cb({
              get: (id) => registeredSkills.get(id),
              add: (s) => registeredSkills.set(s.id, s),
            });
            return {
              dispose: async () => {
                skillsDisposed = true;
              },
            };
          },
        },
        tool: {
          transform: async (
            cb: (editor: { add: (t: { name: string; input: unknown }) => void }) => void,
          ) => {
            cb({
              add: (tool) => {
                registeredTools.set(tool.name, tool);
              },
            });
            return {
              dispose: async () => {
                toolsDisposed = true;
              },
            };
          },
        },
      }) as unknown as Plugin.Context;

    const cleanup = await plugin.setup(makeCtx());

    expect(registeredSkills.get(RESOLVE_VENT_SKILL_ID)?.description).toContain(
      '`owner/agent-friction` GitHub issues',
    );
    expect(registeredTools.has('set_session_title')).toBe(true);
    expect(registeredTools.has('close_gitlab_vent')).toBe(false);
    expect(registeredTools.has('close_github_vent')).toBe(true);
    expect(
      (registeredTools.get('vent') as { input: ReturnType<typeof buildVentInputSchema> })?.input
        .properties.destination,
    ).toEqual({
      type: 'string',
      enum: ['github'],
      minLength: 1,
      description:
        'Optional configured destination name (`github` (`owner/agent-friction` on GitHub)). An enforced route restricts overrides.',
    });

    const customSkill = {
      id: RESOLVE_VENT_SKILL_ID as Skill.ID,
      name: RESOLVE_VENT_SKILL_ID as Skill.Name,
      description: 'Custom local skill override',
      path: '/Users/dev/.agents/skills/resolve-vent/SKILL.md' as Skill.Info['path'],
      content: '# Custom',
    };

    registeredSkills.set(RESOLVE_VENT_SKILL_ID, customSkill);
    await plugin.setup(makeCtx());
    expect(registeredSkills.get(RESOLVE_VENT_SKILL_ID)?.description).toBe(
      'Custom local skill override',
    );

    await cleanup?.();
    expect(skillsDisposed).toBe(true);
    expect(toolsDisposed).toBe(true);
    expect(contextHookDisposed).toBe(true);
  });

  test('registers set_session_title and renames the current session through it', async () => {
    const registeredTools = new Map<string, unknown>();
    const sessionUpdates: { sessionID: string; title: string }[] = [];

    const makeCtx = () =>
      ({
        options: {
          destinations: {
            github: { type: 'github', repo: 'owner/agent-friction' },
          },
        },
        location: { directory: '/workspace' },
        session: {
          get: async () => ({ location: { directory: '/workspace' } }),
          update: async (input: { sessionID: string; title: string }) => {
            sessionUpdates.push(input);
            return input;
          },
          hook: async () => ({ dispose: async () => {} }),
        },
        skill: { transform: async () => ({ dispose: async () => {} }) },
        tool: {
          transform: async (cb: (editor: { add: (t: unknown) => void }) => void) => {
            cb({
              add: (tool) => registeredTools.set((tool as { name: string }).name, tool),
            });
            return { dispose: async () => {} };
          },
        },
      }) as unknown as Plugin.Context;

    await plugin.setup(makeCtx());
    const tool = registeredTools.get('set_session_title') as {
      execute: (input: unknown, context: { sessionID: string }) => Promise<{ content: string }>;
    };

    expect(tool).toBeDefined();

    const result = await tool.execute(
      { title: '  Harness  plannotator   patch reviews ' },
      { sessionID: 'ses_1' },
    );

    expect(result).toEqual({ content: 'Session title: Harness plannotator patch reviews' });
    expect(sessionUpdates).toEqual([
      { sessionID: 'ses_1', title: 'Harness plannotator patch reviews' },
    ]);

    await expect(tool.execute({ title: '   ' }, { sessionID: 'ses_1' })).rejects.toThrow('`title`');
    expect(sessionUpdates).toHaveLength(1);
  });

  test('registers close_gitlab_vent when a GitLab destination is configured', async () => {
    const registeredTools = new Map<string, unknown>();

    const ctx = {
      options: {
        destinations: {
          gitlab: { type: 'gitlab', project: 'group/project' },
        },
      },
      location: { directory: '/workspace' },
      session: {
        get: async () => ({ location: { directory: '/workspace' } }),
        hook: async () => ({ dispose: async () => {} }),
      },
      skill: { transform: async () => ({ dispose: async () => {} }) },
      tool: {
        transform: async (cb: (editor: { add: (t: unknown) => void }) => void) => {
          cb({
            add: (tool) => registeredTools.set((tool as { name: string }).name, tool),
          });
          return { dispose: async () => {} };
        },
      },
    } as unknown as Plugin.Context;

    await plugin.setup(ctx);
    const tool = registeredTools.get('close_gitlab_vent') as {
      input: { required: readonly string[] };
      execute: (
        input: unknown,
        context: { sessionID: string; signal?: AbortSignal },
      ) => Promise<{ content: string }>;
    };

    expect(tool).toBeDefined();
    expect(tool.input.required).toEqual(['issueUrl']);
    await expect(tool.execute({}, { sessionID: 'ses_1' })).rejects.toThrow('Pass an issue URL');
    await expect(
      tool.execute(
        { issueUrl: 'https://gitlab.com/group/project/-/issues/1', resolutionLabel: 123 },
        { sessionID: 'ses_1' },
      ),
    ).rejects.toThrow('Pass an issue URL');
    await expect(
      tool.execute(
        { issueUrl: 'https://gitlab.com/other/project/-/issues/1' },
        { sessionID: 'ses_1' },
      ),
    ).rejects.toThrow('configured vent destination');
    await expect(
      tool.execute(
        {
          issueUrl: 'https://gitlab.com/other/project/-/issues/1',
          resolutionLabel: 'resolution::fixed',
        },
        { sessionID: 'ses_1' },
      ),
    ).rejects.toThrow('configured vent destination');
  });

  test('registers close_github_vent when a GitHub destination is configured', async () => {
    const registeredTools = new Map<string, unknown>();

    const ctx = {
      options: {
        destinations: {
          github: { type: 'github', repo: 'owner/agent-friction' },
        },
      },
      location: { directory: '/workspace' },
      session: {
        get: async () => ({ location: { directory: '/workspace' } }),
        hook: async () => ({ dispose: async () => {} }),
      },
      skill: { transform: async () => ({ dispose: async () => {} }) },
      tool: {
        transform: async (cb: (editor: { add: (t: unknown) => void }) => void) => {
          cb({
            add: (tool) => registeredTools.set((tool as { name: string }).name, tool),
          });
          return { dispose: async () => {} };
        },
      },
    } as unknown as Plugin.Context;

    await plugin.setup(ctx);
    const tool = registeredTools.get('close_github_vent') as {
      input: { required: readonly string[] };
      execute: (
        input: unknown,
        context: { sessionID: string; signal?: AbortSignal },
      ) => Promise<{ content: string }>;
    };

    expect(tool).toBeDefined();
    expect(tool.input.required).toEqual(['issueUrl']);
    await expect(tool.execute({}, { sessionID: 'ses_1' })).rejects.toThrow('Pass an issue URL');
    await expect(
      tool.execute(
        { issueUrl: 'https://github.com/owner/agent-friction/issues/1', resolutionLabel: 123 },
        { sessionID: 'ses_1' },
      ),
    ).rejects.toThrow('Pass an issue URL');
    await expect(
      tool.execute({ issueUrl: 'https://github.com/other/repo/issues/1' }, { sessionID: 'ses_1' }),
    ).rejects.toThrow('configured vent destination');
    await expect(
      tool.execute(
        {
          issueUrl: 'https://github.com/other/repo/issues/1',
          resolutionLabel: 'resolution::fixed',
        },
        { sessionID: 'ses_1' },
      ),
    ).rejects.toThrow('configured vent destination');
  });

  test('close_github_vent notes the cwd fallback when the session directory is gone', async () => {
    const dir = await makeTempDir();
    const deletedDirectory = join(dir, 'gone-session-worktree');
    const issueUrl = 'https://github.com/owner/repo/issues/73';
    const cwds: (string | undefined)[] = [];

    await mock.module('./exec.ts', () => ({
      exec: async (
        _file: string,
        args: string[],
        options?: { cwd?: string },
      ): Promise<ExecResult> => {
        cwds.push(options?.cwd);

        const isWrite = args.includes('PATCH');

        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            number: 73,
            html_url: issueUrl,
            state: isWrite ? 'closed' : 'open',
            labels: [{ name: 'agent-friction' }],
          }),
        };
      },
    }));

    const fresh = await import(`./index.ts?cwd-fallback-test=${Date.now()}`);
    const registeredTools = new Map<string, unknown>();

    const ctx = {
      options: {
        destinations: {
          github: { type: 'github', repo: 'owner/repo', labels: ['agent-friction'] },
        },
      },
      location: { directory: deletedDirectory },
      session: {
        get: async () => ({ location: { directory: deletedDirectory } }),
        hook: async () => ({ dispose: async () => {} }),
      },
      skill: { transform: async () => ({ dispose: async () => {} }) },
      tool: {
        transform: async (cb: (editor: { add: (t: unknown) => void }) => void) => {
          cb({
            add: (tool) => registeredTools.set((tool as { name: string }).name, tool),
          });
          return { dispose: async () => {} };
        },
      },
    } as unknown as Plugin.Context;

    const freshPlugin = fresh.default as Plugin.Plugin;

    await freshPlugin.setup(ctx);

    const tool = registeredTools.get('close_github_vent') as {
      execute: (
        input: unknown,
        context: { sessionID: string; signal?: AbortSignal },
      ) => Promise<{ content: string }>;
    };
    const result = await tool.execute({ issueUrl }, { sessionID: 'ses_1' });

    expect(result.content).toContain(`GitHub confirmed closure of ${issueUrl}`);
    expect(result.content).toContain(`The session directory ${deletedDirectory} no longer exists`);
    // Both gh spawns run from the fallback instead of the deleted directory.
    expect(cwds.length).toBe(2);
    expect(cwds.every((cwd) => cwd === homedir())).toBe(true);
  });
});
