import { describe, expect, test } from 'bun:test';
import type { Exec, ExecOptions, ExecResult } from '../exec.ts';
import { sampleInput, sampleMetadata } from '../testing.ts';
import { closeGitHubVent, ventToGitHub } from './github.ts';

describe('closeGitHubVent', () => {
  const configured = {
    github: {
      type: 'github' as const,
      repo: 'owner/repo',
      host: 'github.com',
      labels: ['agent-friction'],
    },
  };
  const issueUrl = 'https://github.com/owner/repo/issues/73';
  const resolutionLabel = 'resolution::mitigated';

  function mockGitHub(
    update: { state: string; labels: string[] },
    current: { labels?: string[] } = { labels: ['agent-friction'] },
  ) {
    const writes: { args: string[]; body: unknown }[] = [];
    const exec: Exec = async (_file, args, options) => {
      const isWrite = args.includes('PATCH');

      if (isWrite) writes.push({ args, body: JSON.parse(options?.stdin ?? '') });

      const issue = isWrite ? update : current;

      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          number: 73,
          html_url: issueUrl,
          ...issue,
          labels: (issue.labels ?? []).map((name) => ({ name })),
        }),
      };
    };

    return { deps: { exec, cwd: '/repo' }, writes };
  }

  test('closes and adds the approved label with one REST update', async () => {
    const { deps, writes } = mockGitHub({
      state: 'closed',
      labels: ['agent-friction', resolutionLabel],
    });

    expect(await closeGitHubVent({ issueUrl, resolutionLabel }, configured, deps)).toBe(issueUrl);
    expect(writes).toEqual([
      {
        args: [
          'api',
          '--hostname',
          'github.com',
          '--method',
          'PATCH',
          '--input',
          '-',
          'repos/owner/repo/issues/73',
        ],
        body: {
          state: 'closed',
          state_reason: 'completed',
          labels: ['agent-friction', resolutionLabel],
        },
      },
    ]);
  });

  test('reports when the issue closes without the requested label', async () => {
    const { deps } = mockGitHub({ state: 'closed', labels: ['agent-friction'] });

    await expect(closeGitHubVent({ issueUrl, resolutionLabel }, configured, deps)).rejects.toThrow(
      'GitHub closed issue #73 but did not apply the label "resolution::mitigated".',
    );
  });

  test('reports when GitHub does not confirm closure', async () => {
    const { deps } = mockGitHub({ state: 'open', labels: [resolutionLabel] });

    await expect(closeGitHubVent({ issueUrl, resolutionLabel }, configured, deps)).rejects.toThrow(
      'GitHub did not confirm closure of issue #73.',
    );
  });

  test('closes a duplicate without adding a label', async () => {
    const { deps, writes } = mockGitHub({ state: 'closed', labels: ['agent-friction'] });

    await closeGitHubVent({ issueUrl }, configured, deps);
    expect(writes[0]?.body).toEqual({ state: 'closed', state_reason: 'completed' });
  });

  test('does not update an issue outside the configured destination', async () => {
    const { deps, writes } = mockGitHub({ state: 'closed', labels: [] });

    await expect(closeGitHubVent({ issueUrl }, {}, deps)).rejects.toThrow(
      'configured vent destination',
    );
    await expect(
      closeGitHubVent({ issueUrl: 'https://github.com/owner/repo/pull/73' }, configured, deps),
    ).rejects.toThrow('configured vent destination');
    await expect(
      closeGitHubVent({ issueUrl: 'http://github.com/owner/repo/issues/73' }, configured, deps),
    ).rejects.toThrow('configured vent destination');
    await expect(
      closeGitHubVent({ issueUrl }, { github: { ...configured.github, labels: ['other'] } }, deps),
    ).rejects.toThrow('does not match the configured vent destination');
    expect(writes).toHaveLength(0);
  });

  test('rejects a comma-separated label list', async () => {
    const { deps, writes } = mockGitHub({ state: 'closed', labels: [] });

    await expect(
      closeGitHubVent({ issueUrl, resolutionLabel: 'one,two' }, configured, deps),
    ).rejects.toThrow('Pass one resolution label');
    expect(writes).toHaveLength(0);
  });

  test('matches host and repo path case-insensitively', async () => {
    const { deps, writes } = mockGitHub({
      state: 'closed',
      labels: ['agent-friction', resolutionLabel],
    });

    await expect(
      closeGitHubVent(
        {
          issueUrl: 'https://GitHub.com/Owner/Repo/issues/73',
          resolutionLabel,
        },
        configured,
        deps,
      ),
    ).resolves.toBe(issueUrl);
    expect(writes[0]?.args.at(-1)).toBe('repos/Owner/Repo/issues/73');
  });

  test('validates resolutionLabelPrefix before closing when configured', async () => {
    const prefixed = {
      github: { ...configured.github, resolutionLabelPrefix: 'resolution::' },
    };
    const { deps, writes } = mockGitHub({
      state: 'closed',
      labels: ['agent-friction', resolutionLabel],
    });

    await expect(
      closeGitHubVent({ issueUrl, resolutionLabel: 'mitigated' }, prefixed, deps),
    ).rejects.toThrow('Resolution label "mitigated" must start with "resolution::".');
    await expect(
      closeGitHubVent({ issueUrl, resolutionLabel: 'resolution::' }, prefixed, deps),
    ).rejects.toThrow('Resolution label "resolution::" must start with "resolution::".');
    expect(writes).toHaveLength(0);

    await expect(closeGitHubVent({ issueUrl, resolutionLabel }, prefixed, deps)).resolves.toBe(
      issueUrl,
    );
    await expect(closeGitHubVent({ issueUrl }, prefixed, deps)).resolves.toBe(issueUrl);
    expect(writes).toHaveLength(2);
  });
});

describe('GitHub destination', () => {
  test('ignores pull requests and comments on a matching open issue', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const mockExec: Exec = async (_file, args, options?: ExecOptions): Promise<ExecResult> => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) {
        return {
          stdout: JSON.stringify([
            {
              number: 10,
              title: sampleInput.title,
              body: sampleInput.friction,
              html_url: 'https://github.com/owner/repo/pull/10',
              pull_request: {},
            },
            {
              number: 11,
              title: 'Permission prompt on `glab api` pagination flag',
              body: 'Running `glab api --paginate` asks for approval.',
              html_url: 'https://github.com/owner/repo/issues/11',
            },
          ]),
          stderr: '',
          code: 0,
        };
      }

      return {
        stdout: JSON.stringify({
          html_url: 'https://github.com/owner/repo/issues/11#issuecomment-9',
        }),
        stderr: '',
        code: 0,
      };
    };

    const result = await ventToGitHub(
      'github',
      {
        type: 'github',
        repo: 'owner/repo',
        host: 'github.com',
        labels: ['friction'],
      },
      sampleInput,
      sampleMetadata,
      { exec: mockExec, threshold: 0.45 },
    );

    expect(result.action).toBe('commented');
    expect(result.url).toBe('https://github.com/owner/repo/issues/11#issuecomment-9');
    expect(calls[1].args).toContain('repos/owner/repo/issues/11/comments');
  });

  test('creates a new issue when no open issue matches', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const mockExec: Exec = async (_file, args, options?: ExecOptions): Promise<ExecResult> => {
      calls.push({ args, stdin: options?.stdin });
      if (!args.includes('--method')) return { stdout: '[]', stderr: '', code: 0 };

      return {
        stdout: JSON.stringify({
          html_url: 'https://github.com/owner/repo/issues/12',
        }),
        stderr: '',
        code: 0,
      };
    };

    const result = await ventToGitHub(
      'github',
      {
        type: 'github',
        repo: 'owner/repo',
        host: 'github.com',
        labels: ['friction'],
      },
      sampleInput,
      sampleMetadata,
      { exec: mockExec, threshold: 0.45 },
    );

    expect(result.action).toBe('created');
    expect(result.url).toBe('https://github.com/owner/repo/issues/12');
    expect(calls[0].args).toContain(
      'repos/owner/repo/issues?state=open&per_page=100&labels=friction',
    );
    expect(calls[1].args).toContain(
      'repos/owner/repo/issues?state=closed&per_page=100&labels=friction',
    );
    const payload = JSON.parse(calls[2].stdin!) as { labels: string[] };

    expect(payload.labels).toEqual(['friction', 'permissions', 'agent-friction']);
  });

  test('matches a GitHub issue on the second page when --paginate returns concatenated JSON arrays', async () => {
    const page1 = JSON.stringify([
      {
        number: 1,
        title: 'Unrelated flaky test in CI',
        body: 'Random timeout in integration suite. See [guide][ref] for details.',
        html_url: 'https://github.com/owner/repo/issues/1',
      },
    ]);
    const page2 = JSON.stringify([
      {
        number: 105,
        title: 'Permission prompt on `glab api` pagination flag',
        body: 'Running `glab api --paginate` asks for approval in `[mode][flag]`.',
        html_url: 'https://github.com/owner/repo/issues/105',
      },
    ]);

    const mockExec: Exec = async (_file, args): Promise<ExecResult> => {
      if (!args.includes('--method')) {
        expect(args).toContain('--paginate');
        return { stdout: `${page1}${page2}[]`, stderr: '', code: 0 };
      }

      return {
        stdout: JSON.stringify({
          html_url: 'https://github.com/owner/repo/issues/105#issuecomment-42',
        }),
        stderr: '',
        code: 0,
      };
    };

    const result = await ventToGitHub(
      'github',
      {
        type: 'github',
        repo: 'owner/repo',
        host: 'github.com',
        labels: ['friction'],
      },
      sampleInput,
      sampleMetadata,
      { exec: mockExec, threshold: 0.45 },
    );

    expect(result.action).toBe('commented');
    expect(result.url).toBe('https://github.com/owner/repo/issues/105#issuecomment-42');
  });
});
