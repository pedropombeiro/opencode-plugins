import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec as run } from '../../_shared/src/index.ts';
import type { Exec } from './exec';
import {
  dirtyFileCount,
  parseRemote,
  resolveProjects,
  resolveRepository,
  workingTreeDigest,
} from './git';

const onGitLab = (host: string) => host === 'gitlab.com';

describe('resolveProjects', () => {
  test('lists GitLab remotes with origin first', async () => {
    const run = fakeGit({
      'config --get-regexp ^remote\\..*\\.url$': [
        'remote.security.url git@gitlab.com:gitlab-org/security/gitlab.git',
        'remote.github.url git@github.com:me/gitlab.git',
        'remote.origin.url git@gitlab.com:gitlab-org/gitlab.git',
      ].join('\n'),
    });

    expect(await resolveProjects(run, '/repo', onGitLab)).toEqual({
      kind: 'projects',
      projects: [
        { host: 'gitlab.com', path: 'gitlab-org/gitlab' },
        { host: 'gitlab.com', path: 'gitlab-org/security/gitlab' },
      ],
    });
  });

  test('reports a checkout without GitLab remotes', async () => {
    const run = fakeGit({
      'config --get-regexp ^remote\\..*\\.url$': 'remote.origin.url git@github.com:me/x.git',
    });

    expect(await resolveProjects(run, '/repo', onGitLab)).toEqual({
      kind: 'none',
      reason: 'No matching forge remote',
    });
  });
});

describe('parseRemote', () => {
  test.each([
    ['git@gitlab.com:gitlab-org/gitlab.git', { host: 'gitlab.com', path: 'gitlab-org/gitlab' }],
    [
      'ssh://git@gitlab.com:2222/group/sub/project.git',
      { host: 'gitlab.com', path: 'group/sub/project' },
    ],
    ['https://oauth2@GitLab.com/group/project/', { host: 'gitlab.com', path: 'group/project' }],
    ['gitlab.com:group/project', { host: 'gitlab.com', path: 'group/project' }],
  ])('parses %s', (url, expected) => {
    expect(parseRemote(url)).toEqual(expected);
  });

  test.each(['/srv/repo.git', 'file:///srv/repo.git', 'https://gitlab.com/project', 'not a url'])(
    'rejects %s',
    (url) => {
      expect(parseRemote(url)).toBeUndefined();
    },
  );
});

type Responses = Record<string, string | undefined>;

function fakeGit(responses: Responses): Exec {
  return async (_file, args) => {
    const output = responses[args.join(' ')];

    return output === undefined
      ? { stdout: '', stderr: 'fatal', code: 128 }
      : { stdout: `${output}\n`, stderr: '', code: 0 };
  };
}

const REFS =
  'for-each-ref --format=%(push:remotename)%00%(push:remoteref)%00%(upstream:remotename)%00%(upstream:remoteref) refs/heads/feature';

const base: Responses = {
  'rev-parse --show-toplevel': '/repo',
  'symbolic-ref --quiet --short HEAD': 'feature',
  'rev-parse HEAD': 'abc123',
  'config --get-regexp ^remote\\..*\\.url$': [
    'remote.origin.url git@gitlab.com:me/project.git',
    'remote.upstream.url https://gitlab.com/group/project.git',
    'remote.github.url git@github.com:me/project.git',
  ].join('\n'),
  [REFS]: 'origin\0refs/heads/remote-feature\0origin\0refs/heads/remote-feature',
  'symbolic-ref --quiet --short refs/remotes/origin/HEAD': 'origin/main',
};

describe('resolveRepository', () => {
  test('uses the push branch and includes same-host remotes as targets', async () => {
    const lookup = await resolveRepository(fakeGit(base), '/repo', onGitLab);

    expect(lookup).toEqual({
      kind: 'repository',
      repository: {
        head: 'abc123',
        branch: 'feature',
        sourceBranch: 'remote-feature',
        source: { host: 'gitlab.com', path: 'me/project' },
        targets: [
          { host: 'gitlab.com', path: 'me/project' },
          { host: 'gitlab.com', path: 'group/project' },
        ],
      },
    });
  });

  test('uses the upstream branch when the push branch is unresolved', async () => {
    const branch = async (refs: string) => {
      const lookup = await resolveRepository(fakeGit({ ...base, [REFS]: refs }), '/repo', onGitLab);

      return lookup.kind === 'repository' && lookup.repository.sourceBranch;
    };

    // Like `push.default=simple` with an upstream branch of another name.
    expect(await branch('origin\0\0origin\0refs/heads/remote-feature')).toBe('remote-feature');
    // An upstream on another remote isn't where the branch pushes.
    expect(await branch('origin\0\0upstream\0refs/heads/remote-feature')).toBe('feature');
  });

  test('falls back to origin and the local branch name without tracking', async () => {
    const lookup = await resolveRepository(
      fakeGit({ ...base, [REFS]: '\0\0\0' }),
      '/repo',
      onGitLab,
    );

    expect(lookup.kind === 'repository' && lookup.repository.sourceBranch).toBe('feature');
  });

  test('reports detached HEAD', async () => {
    const responses = { ...base, 'symbolic-ref --quiet --short HEAD': undefined };

    expect(await resolveRepository(fakeGit(responses), '/repo', onGitLab)).toEqual({
      kind: 'none',
      reason: 'Detached HEAD',
    });
  });

  test('reports a non-repository', async () => {
    const lookup = await resolveRepository(fakeGit({}), '/tmp', onGitLab);

    expect(lookup).toEqual({ kind: 'none', reason: 'Not a Git repository' });
  });

  test('ignores branches whose source remote is not GitLab', async () => {
    const responses = { ...base, [REFS]: 'github\0refs/heads/feature\0\0' };

    expect(await resolveRepository(fakeGit(responses), '/repo', onGitLab)).toEqual({
      kind: 'none',
      reason: 'Not a supported forge remote',
    });
  });

  test("skips the remote's default branch", async () => {
    const responses = { ...base, [REFS]: 'origin\0refs/heads/main\0\0' };

    expect(await resolveRepository(fakeGit(responses), '/repo', onGitLab)).toEqual({
      kind: 'none',
      reason: 'Default branch',
    });
  });
});

describe('workingTreeDigest and dirtyFileCount', () => {
  const dirs: string[] = [];
  const realExec: Exec = (file, args, cwd) => run(file, args, { cwd });
  const git = async (cwd: string, ...args: string[]) => {
    const result = await realExec('git', args, cwd);

    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test('fingerprints clean, unstaged, staged, untracked, symlink, and renamed states accurately', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'forgekeeper-git-digest-'));

    dirs.push(repo);
    await git(repo, 'init', '--quiet', '--initial-branch=main');
    await git(repo, 'config', 'user.name', 'Test');
    await git(repo, 'config', 'user.email', 'test@example.com');
    writeFileSync(join(repo, 'tracked.txt'), 'base\n');
    await git(repo, 'add', 'tracked.txt');
    await git(repo, 'commit', '--quiet', '--no-gpg-sign', '-m', 'init');

    expect(await dirtyFileCount(realExec, repo)).toBe(0);
    expect(await workingTreeDigest(realExec, repo)).toBe('');

    // Unstaged edit
    writeFileSync(join(repo, 'tracked.txt'), 'edit-1\n');
    expect(await dirtyFileCount(realExec, repo)).toBe(1);
    const edit1 = await workingTreeDigest(realExec, repo);

    expect(edit1).toBeTruthy();

    // Single-byte change produces a different digest
    writeFileSync(join(repo, 'tracked.txt'), 'edit-2\n');
    const edit2 = await workingTreeDigest(realExec, repo);

    expect(edit2).toBeTruthy();
    expect(edit2).not.toBe(edit1);

    // Staging changes the digest (index changed)
    await git(repo, 'add', 'tracked.txt');
    const staged = await workingTreeDigest(realExec, repo);

    expect(staged).toBeTruthy();
    expect(staged).not.toBe(edit2);

    // Untracked file + symlink are included and counted
    writeFileSync(join(repo, 'extra.txt'), 'hello\n');
    symlinkSync('tracked.txt', join(repo, 'link.txt'));
    expect(await dirtyFileCount(realExec, repo)).toBe(3);
    const withUntracked = await workingTreeDigest(realExec, repo);

    expect(withUntracked).toBeTruthy();
    expect(withUntracked).not.toBe(staged);

    // Editing untracked file content changes digest
    writeFileSync(join(repo, 'extra.txt'), 'hello!\n');
    const withUntrackedEdit = await workingTreeDigest(realExec, repo);

    expect(withUntrackedEdit).not.toBe(withUntracked);

    // Renamed staged file counts as 1 entry (secondary porcelain -z path skipped)
    rmSync(join(repo, 'extra.txt'));
    rmSync(join(repo, 'link.txt'));
    await git(repo, 'reset', '--quiet', '--hard', 'HEAD');
    await git(repo, 'mv', 'tracked.txt', 'renamed.txt');
    expect(await dirtyFileCount(realExec, repo)).toBe(1);
    expect(await workingTreeDigest(realExec, repo)).toBeTruthy();
  });
});
