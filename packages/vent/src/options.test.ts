import { describe, expect, test } from 'bun:test';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveOptions, selectDestination } from './index.ts';
import { makeTempDir } from './testing.ts';

describe('options and routing', () => {
  test('parses valid destinations, defaults, and routes', () => {
    const options = resolveOptions({
      defaultDestination: 'local',
      similarityThreshold: 0.5,
      destinations: {
        local: { type: 'file', path: '~/notes/vents.md' },
        gitlab: {
          type: 'gitlab',
          project: 'org/repo',
          epic: 'https://gitlab.com/groups/org/-/epics/42',
          labels: ['friction'],
        },
        github: {
          type: 'github',
          repo: 'owner/repo',
          labels: ['tooling'],
        },
        invalid: { type: 'gitlab' },
      },
      routes: [
        { directoryPrefix: '~/work', destination: 'gitlab' },
        { remoteContains: 'github.com/owner/', destination: 'github' },
      ],
    });

    expect(options.defaultDestination).toBe('local');
    expect(options.similarityThreshold).toBe(0.5);
    expect(Object.keys(options.destinations)).toEqual(['local', 'gitlab', 'github']);
    expect(options.destinations.gitlab).toEqual({
      type: 'gitlab',
      project: 'org/repo',
      epic: 'https://gitlab.com/groups/org/-/epics/42',
      host: 'gitlab.com',
      confidential: true,
      labels: ['friction'],
    });

    expect(
      selectDestination(options, {
        requested: 'github',
        directory: '/Users/dev/work/app',
        home: '/Users/dev',
      }).name,
    ).toBe('github');

    expect(
      selectDestination(options, {
        directory: '/Users/dev/work/app',
        home: '/Users/dev',
      }).name,
    ).toBe('gitlab');

    expect(
      selectDestination(options, {
        directory: '/Users/dev/other',
        remote: 'git@github.com:owner/repo.git',
        home: '/Users/dev',
      }).name,
    ).toBe('github');

    expect(
      selectDestination(options, {
        directory: '/Users/dev/other',
        home: '/Users/dev',
      }).name,
    ).toBe('local');
  });

  test('selects the sole destination when no defaultDestination is configured', () => {
    const options = resolveOptions({
      destinations: {
        only: { type: 'file', path: '~/vents.md' },
      },
    });

    expect(selectDestination(options, {}).name).toBe('only');
  });

  test('enforces project routes with an exception for opted-in destinations', () => {
    const options = resolveOptions({
      defaultDestination: 'local',
      destinations: {
        local: { type: 'file', path: '~/vents.md' },
        gitlab: { type: 'gitlab', project: 'dev/friction' },
        github: {
          type: 'github',
          repo: 'dev/friction',
          acceptsUnrelated: true,
        },
      },
      routes: [
        { directoryPrefix: '~/gdk', destination: 'gitlab', enforced: true },
        {
          remoteRepository: 'gitlab.com/gitlab-org/gitlab',
          destination: 'gitlab',
          enforced: true,
        },
      ],
    });
    const locations = [
      { directory: '/home/dev/gdk/gitlab/app', home: '/home/dev' },
      {
        directory: '/worktrees/feature',
        remote: 'git@gitlab.com:gitlab-org/gitlab.git',
      },
      {
        directory: '/recovery/clone',
        fetchRemotes: [
          'https://gitlab.com/dev/fork.git',
          'ssh://git@gitlab.com:22/gitlab-org/gitlab.git',
        ],
      },
    ];

    for (const location of locations) {
      expect(selectDestination(options, location).name).toBe('gitlab');
      expect(selectDestination(options, { ...location, requested: 'gitlab' }).name).toBe('gitlab');
      expect(() => selectDestination(options, { ...location, requested: 'github' })).toThrow(
        'set destination to one of "github"',
      );
      expect(() =>
        selectDestination(options, {
          ...location,
          requested: 'github',
          unrelatedReason: ' ',
        }),
      ).toThrow('unrelatedReason');
      expect(() =>
        selectDestination(options, {
          ...location,
          requested: 'local',
          unrelatedReason: "The file destination hasn't opted in.",
        }),
      ).toThrow('This checkout routes');
      expect(
        selectDestination(options, {
          ...location,
          requested: 'github',
          unrelatedReason: 'SSH signing fails in personal repositories too.',
        }).name,
      ).toBe('github');
    }

    expect(() =>
      selectDestination(options, {
        directory: '/home/dev/gdk/gitlab',
        home: '/home/dev',
        unrelatedReason: 'No destination was given.',
      }),
    ).toThrow('requires an explicit destination');
    expect(
      selectDestination(options, {
        directory: '/home/dev/gdk-backup',
        home: '/home/dev',
        remote: 'https://gitlab.com/gitlab-org/gitlab-other.git',
      }).name,
    ).toBe('local');
  });

  test('rejects unrelatedReason for a requested destination without acceptsUnrelated', () => {
    const options = resolveOptions({
      destinations: {
        github: { type: 'github', repo: 'owner/repo' },
        local: { type: 'file', path: '~/vents.md' },
      },
    });

    expect(() =>
      selectDestination(options, {
        requested: 'github',
        unrelatedReason: 'The friction is on the NAS host, not in this checkout.',
      }),
    ).toThrow('Destination "github" does not accept unrelated friction');
    expect(() =>
      selectDestination(options, {
        requested: 'github',
        unrelatedReason: 'The friction is on the NAS host, not in this checkout.',
      }),
    ).toThrow('No configured destination accepts unrelated friction');
  });

  test('names the accepting destinations when a requested one rejects unrelatedReason', () => {
    const options = resolveOptions({
      destinations: {
        github: { type: 'github', repo: 'owner/repo' },
        personal: { type: 'github', repo: 'owner/personal', acceptsUnrelated: true },
      },
    });

    expect(() =>
      selectDestination(options, {
        requested: 'github',
        unrelatedReason: 'The friction is on the NAS host, not in this checkout.',
      }),
    ).toThrow('set destination to one of "personal"');
  });

  test('keeps the unrelated override for a requested destination with acceptsUnrelated', () => {
    const options = resolveOptions({
      destinations: {
        github: { type: 'github', repo: 'owner/repo', acceptsUnrelated: true },
      },
    });

    expect(
      selectDestination(options, {
        requested: 'github',
        unrelatedReason: 'The friction is on the NAS host, not in this checkout.',
      }),
    ).toEqual({ name: 'github', config: options.destinations.github, unrelatedOverride: true });
  });

  test('throws on missing or unknown destination', () => {
    expect(() => selectDestination(resolveOptions({}), {})).toThrow('No vent destinations');
    const options = resolveOptions({
      destinations: {
        local: { type: 'file', path: '~/vents.md' },
      },
    });

    expect(() => selectDestination(options, { requested: 'missing' })).toThrow(
      'Unknown vent destination',
    );
    expect(() => selectDestination(options, { requested: 'toString' })).toThrow(
      'Unknown vent destination',
    );
    expect(() => selectDestination(options, { requested: 'constructor' })).toThrow(
      'Unknown vent destination',
    );
  });

  test('matches directoryPrefix across symlinks and root prefix', async () => {
    const rootDir = await makeTempDir();
    const realWorkDir = join(rootDir, 'work', 'repo');
    const symlinkPath = join(rootDir, 'shortcut-repo');

    await mkdir(realWorkDir, { recursive: true });
    await symlink(realWorkDir, symlinkPath);

    const options = resolveOptions({
      defaultDestination: 'public',
      destinations: {
        work: { type: 'gitlab', project: 'group/work' },
        public: { type: 'github', repo: 'owner/public' },
      },
      routes: [{ directoryPrefix: join(rootDir, 'work'), destination: 'work', enforced: true }],
    });

    expect(selectDestination(options, { directory: symlinkPath }).name).toBe('work');

    const rootRouteOptions = resolveOptions({
      destinations: {
        work: { type: 'gitlab', project: 'group/work' },
      },
      routes: [{ directoryPrefix: '/', destination: 'work', enforced: true }],
    });

    expect(selectDestination(rootRouteOptions, { directory: '/workspace/project' }).name).toBe(
      'work',
    );
  });
});

describe('label scheme parsing', () => {
  test('keeps the legacy labels array as the always-applied list', () => {
    const options = resolveOptions({
      destinations: {
        github: { type: 'github', repo: 'owner/repo', labels: ['agent-friction'] },
      },
    });

    expect(options.destinations.github).toMatchObject({ labels: ['agent-friction'] });
  });

  test('parses the nested labels object', () => {
    const options = resolveOptions({
      destinations: {
        github: {
          type: 'github',
          repo: 'owner/repo',
          labels: {
            always: ['agent-friction'],
            category: 'type::',
            allowed: ['type::', 'repo::'],
            resolution: 'resolution::',
            reopen: ['resolution::cannot-reproduce'],
          },
        },
      },
    });

    expect(options.destinations.github).toEqual({
      type: 'github',
      repo: 'owner/repo',
      host: 'github.com',
      labels: ['agent-friction'],
      categoryLabelPrefix: 'type::',
      allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['*'] },
      resolutionLabelPrefix: 'resolution::',
      reopenLabels: ['resolution::cannot-reproduce'],
    });
  });

  test('keeps the map form of allowed with known values', () => {
    const options = resolveOptions({
      destinations: {
        github: {
          type: 'github',
          repo: 'owner/repo',
          labels: {
            allowed: { 'type::': ['*'], 'repo::': ['nas', 'dotfiles'] },
          },
        },
      },
    });

    expect(options.destinations.github).toMatchObject({
      labels: [],
      allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['nas', 'dotfiles'] },
    });
  });

  test('flat resolution and reopen keys fall back when the nested form omits them', () => {
    const options = resolveOptions({
      destinations: {
        github: {
          type: 'github',
          repo: 'owner/repo',
          labels: { always: ['agent-friction'], category: 'type::' },
          reopenLabels: ['resolution::mitigated'],
          resolutionLabelPrefix: 'resolution::',
        },
      },
    });

    expect(options.destinations.github).toMatchObject({
      reopenLabels: ['resolution::mitigated'],
      resolutionLabelPrefix: 'resolution::',
      categoryLabelPrefix: 'type::',
    });
  });

  test('nested scheme values win over flat fallbacks', () => {
    const options = resolveOptions({
      destinations: {
        github: {
          type: 'github',
          repo: 'owner/repo',
          labels: { resolution: 'status::' },
          resolutionLabelPrefix: 'resolution::',
        },
      },
    });

    expect(options.destinations.github).toMatchObject({ resolutionLabelPrefix: 'status::' });
  });

  test('rejects unknown keys in the labels object', () => {
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { prefixes: ['type::'] },
          },
        },
      }),
    ).toThrow('Unknown "labels" key "prefixes"');
  });

  test('rejects invalid allowed values', () => {
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: { 'repo::': 'nas' } },
          },
        },
      }),
    ).toThrow('must be an array of label values');
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: [] },
          },
        },
      }),
    ).toThrow('must list at least one label prefix');
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: 'type::' },
          },
        },
      }),
    ).toThrow('must be an array of prefixes or an object of known label values');
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: { '': ['*'] } },
          },
        },
      }),
    ).toThrow('must be non-empty label prefixes');
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: { 'repo::': [] } },
          },
        },
      }),
    ).toThrow('`labels.allowed["repo::"]` must list at least one label value');
    expect(() =>
      resolveOptions({
        destinations: {
          github: {
            type: 'github',
            repo: 'owner/repo',
            labels: { allowed: {} },
          },
        },
      }),
    ).toThrow('`labels.allowed` must list at least one label prefix');
  });
});
