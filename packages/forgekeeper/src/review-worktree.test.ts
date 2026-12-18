import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { exec as run } from '../../_shared/src/index.ts';
import type { Exec } from './exec';
import { resolveRepository } from './git';
import { Ineligible, type AutomationRecord } from './review-automation';
import { createReviewClaims, type CheckoutLock, type RecordedWorktree } from './review-claim';
import { linkedMetadata, presenceKey, type DirectorySession } from './linked-session';
import type { Plugin } from '@opencode/plugin';
import { createLocalEnvironment } from './local-automation-environment';
import type { UpdateExecution } from './automation-environment';
import { PLUGIN_ID } from './plugin-id';
import {
  CREATION_TIME,
  inCheckout,
  inspectWorktrees,
  REMOVAL_TIME,
  prepareWorktree,
  recordWorktreeTurnEnd,
  recordWorktreeTurnStart,
  removeWorktrees,
  sweepWorktrees,
  worktreeMismatch,
  type SweepDependencies,
  type WorktreeDependencies,
  type WorktreeRequest,
} from './review-worktree';

const exec: Exec = (file, args, cwd) => run(file, args, { cwd });
const URL = 'https://gitlab.com/team/project/-/merge_requests/7';
const REMOTE = 'https://gitlab.com/team/project.git';

async function git(cwd: string, ...args: string[]) {
  const result = await run('git', args, { cwd });

  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

beforeAll(() => {
  // Isolates the tests from the developer's Git configuration, such as
  // signing or hooks.
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
});

let root: string;
let main: string;
let origin: string;

// A repository with a `main` commit and a `feature` commit, whose `origin`
// is a GitLab URL that Git rewrites to a local bare repository.
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'forgekeeper-worktree-')));
  origin = join(root, 'origin.git');
  main = join(root, 'main');
  mkdirSync(main);
  await git(root, 'init', '--quiet', '--bare', origin);
  await git(main, 'init', '--quiet', '--initial-branch=main');
  await git(main, 'config', 'user.name', 'Test');
  await git(main, 'config', 'user.email', 'test@example.com');
  await git(main, 'config', `url.${origin}.insteadOf`, REMOTE);
  await git(main, 'remote', 'add', 'origin', REMOTE);
  writeFileSync(join(main, 'file'), 'one\n');
  await git(main, 'add', 'file');
  await git(main, 'commit', '--quiet', '-m', 'one');
  await git(main, 'switch', '--quiet', '-c', 'feature');
  writeFileSync(join(main, 'file'), 'two\n');
  await git(main, 'commit', '--quiet', '-am', 'two');
  await git(main, 'push', '--quiet', 'origin', 'main', 'feature');
  await git(main, 'switch', '--quiet', 'main');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const head = (ref = 'feature') => git(main, 'rev-parse', ref);

async function request(overrides: Partial<WorktreeRequest> = {}): Promise<WorktreeRequest> {
  return {
    url: URL,
    host: 'gitlab.com',
    iid: '7',
    sourceProject: 'team/project',
    sourceBranch: 'feature',
    ...overrides,
    headSha: overrides.headSha ?? (await head()),
  };
}

// The lock of attempt `batch`, whose PR/MR claim is its own.
const lock = (batch = 'b1'): CheckoutLock => ({
  batch,
  messageID: `m-${batch}`,
  url: `${URL}#${batch}`,
  at: 1,
});

// Stores attempt `batch` as running, holding its claim, so it may take
// checkouts. Returns its lock.
async function running(claims: ReturnType<typeof createReviewClaims>, batch = 'b1') {
  const held = lock(batch);

  if (!(await claims.records.read(batch))) {
    const queued: AutomationRecord = {
      batch,
      messageID: held.messageID,
      state: 'queued',
      attempt: 1,
      at: 1,
      item: { id: batch, sessionID: 'one', url: held.url, title: 'Review', links: [], at: 1 },
    };

    await claims.records.save(queued);
    expect(await claims.records.start({ ...queued, state: 'running' }, queued)).toBe(true);
  }

  return held;
}

// OpenCode's default worktree strategy, which always creates a detached HEAD.
function fixture(sessions: Record<string, DirectorySession[]> = {}) {
  const claims = createReviewClaims(':memory:');
  const created: string[] = [];
  const removed: string[] = [];
  const removedCalls: { directory: string; force: boolean }[] = [];
  let failCreate = false;
  let beforeCreate: (name: string) => Promise<void> | void = () => {};
  const deps: WorktreeDependencies = {
    exec,
    claims,
    projectID: 'project',
    ownerDirectory: main,
    worktree: {
      async create({ branch, name }) {
        await beforeCreate(name!);
        const directory = join(root, name!);

        await git(main, 'worktree', 'add', '--quiet', '--detach', directory, branch ?? 'HEAD');
        created.push(directory);
        if (failCreate) throw new Error('The start command failed');
        return { directory };
      },
      list: async () => created.map((directory) => ({ directory, strategy: 'git' })),
      async remove({ directory, force }) {
        await git(main, 'worktree', 'remove', ...(force ? ['--force'] : []), directory);
        removed.push(directory);
        removedCalls.push({ directory, force });
        created.splice(created.indexOf(directory), 1);
      },
    },
    sessions: async (directory) => sessions[directory] ?? [],
    repository: (directory) => resolveRepository(exec, directory, () => true),
    now: () => 1_000,
  };

  return {
    deps,
    claims,
    created,
    removed,
    removedCalls,
    failNextCreate: () => (failCreate = true),
    onCreate: (hook: typeof beforeCreate) => (beforeCreate = hook),
    lock: (batch?: string) => running(claims, batch),
  };
}

const NEW = /^forgekeeper-project-7-[0-9a-f]{8}$/;

test('the local provider recovers a session created before its ID was saved and cleans up its worktree', async () => {
  const listed: Record<string, DirectorySession[]> = {};
  const f = fixture(listed);

  await f.lock();
  let record = (await f.claims.records.read('b1'))!;
  const execution = {
    stage: 'provisioning' as const,
    provider: 'local-worktree',
    version: 1,
    state: {},
  };

  await f.claims.records.save({ ...record, execution }, record);
  record = (await f.claims.records.read('b1'))!;
  let creates = 0;
  let interrupted = true;
  let closed = false;
  const archived: string[] = [];
  const prompts: unknown[] = [];
  const source = await request();
  const ctx = {
    location: { directory: main, project: { id: 'project' } },
    worktree: f.deps.worktree,
    plugin: { list: async () => ({ data: [{ id: PLUGIN_ID, state: { status: 'active' } }] }) },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        agent: 'build',
        time: {},
      }),
      list: async () => ({
        data: Object.entries(listed).flatMap(([directory, sessions]) =>
          sessions.map((session) => ({ ...session, location: { directory } })),
        ),
        cursor: {},
      }),
      create: async (value: {
        location: { directory: string };
        metadata: Record<string, unknown>;
      }) => {
        creates++;
        listed[value.location.directory] = [{ id: 'linked', time: {}, metadata: value.metadata }];
        if (interrupted) throw new Error('Interrupted after session creation');
        return { id: 'linked' };
      },
      update: async (value: {
        sessionID: string;
        archived?: boolean;
        metadata?: Record<string, unknown>;
      }) => {
        if (value.archived) archived.push(value.sessionID);
        for (const sessions of Object.values(listed))
          for (const session of sessions)
            if (session.id === value.sessionID && value.metadata) session.metadata = value.metadata;
      },
      prompt: async (value: unknown) => {
        prompts.push(value);
      },
    },
  } as unknown as Plugin.Context;
  const make = () =>
    createLocalEnvironment({
      ctx,
      deps: f.deps,
      signal: new AbortController().signal,
      closing: () => false,
      request: async () => ({ state: closed ? 'closed' : 'opened', ...source }),
      policy: async () => ({ agent: 'build', permissions: [] }),
      exists: async () => true,
      outcome: async () => 'completed',
      startContext: () => ({
        pending: async () => {},
        rules: async () => [],
        check: async () => [],
      }),
      pushNotice: () => 'push',
    });
  const update: UpdateExecution = async (patch) => {
    const next = { ...record, execution: { ...record.execution!, ...patch } as typeof execution };

    if (!(await f.claims.records.save(next, record))) throw new Error('Stale attempt');
    record = next;
    return record;
  };

  try {
    await expect(make().provision(record, update)).rejects.toThrow('Interrupted');
    expect(record.execution!.state.sessionCreating).toBe(true);
    expect(f.created).toHaveLength(1);
    const savedSessions = listed[f.created[0]];

    listed[f.created[0]] = [];
    await expect(make().recover(record)).rejects.toThrow('still unresolved');
    await expect(make().outcome(record)).rejects.toThrow('still unresolved');
    expect(creates).toBe(1);
    listed[f.created[0]] = savedSessions;
    interrupted = false;
    const recovered = make();

    await recovered.recover(record);
    await recovered.provision(record, update);
    expect(creates).toBe(1);
    expect(f.created).toHaveLength(1);
    expect(record.execution!.state).toMatchObject({ sessionID: 'linked', sessionCreating: false });
    const ready = {
      ...record,
      execution: { ...record.execution!, stage: 'submitting' as const, prompt: 'task' },
    };

    await recovered.verify(ready);
    await recovered.submit(ready);
    expect(prompts).toHaveLength(1);
    expect(await recovered.describe(ready, 'started')).toContain('Linked session: linked');
    await f.claims.records.finish({ ...record, state: 'completed' }, record);
    closed = true;
    expect(await recovered.sweep()).toHaveLength(1);
    expect(archived).toEqual(['linked']);
  } finally {
    f.claims.close();
  }
});

const session = (id: string, extra: Partial<DirectorySession> = {}): DirectorySession => ({
  id,
  time: { idle: 5 },
  ...extra,
});

describe('prepareWorktree', () => {
  test('reuses a clean worktree that has the source branch at the head commit', async () => {
    const existing = join(root, 'existing');

    await git(main, 'worktree', 'add', '--quiet', existing, 'feature');
    const f = fixture();
    const placement = await prepareWorktree(f.deps, await request(), await f.lock());

    expect(placement).toEqual({
      directory: existing,
      created: false,
      remote: 'origin',
      detached: false,
    });
    expect(f.created).toEqual([]);
    expect(await f.claims.locks.read(existing)).toEqual(lock());
  });

  test('skips a worktree with changes, or with a busy session, for one it creates', async () => {
    const dirty = join(root, 'dirty');

    await git(main, 'worktree', 'add', '--quiet', '--detach', dirty, 'feature');
    writeFileSync(join(dirty, 'file'), 'mine\n');
    const busy = join(root, 'busy');

    await git(main, 'worktree', 'add', '--quiet', '--detach', busy, 'feature');
    const f = fixture({ [busy]: [session('s1', { time: { idle: 1, busy: 2 } })] });
    const placement = await prepareWorktree(f.deps, await request(), await f.lock());

    expect(basename(placement.directory)).toMatch(NEW);
    expect(placement.created).toBe(true);
    // The busy worktree's lock was given back.
    expect(await f.claims.locks.read(busy)).toBeUndefined();
  });

  test('reuses its own worktree for the PR/MR with uncommitted fixes', async () => {
    const f = fixture();
    const first = await prepareWorktree(f.deps, await request(), await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));
    writeFileSync(join(first.directory, 'file'), 'fixed\n');
    const second = await prepareWorktree(f.deps, await request(), await f.lock('b2'));

    expect(second).toEqual(first);
    expect(f.created).toHaveLength(1);
    // Another PR/MR at the same commit doesn't take the changed worktree.
    await f.claims.locks.release(lock('b2'));
    const other = await prepareWorktree(
      f.deps,
      await request({ url: `${URL}0`, iid: '70' }),
      await f.lock('b3'),
    );

    expect(other.directory).not.toBe(first.directory);
  });

  test('one attempt at a time uses a worktree', async () => {
    const existing = join(root, 'existing');

    await git(main, 'worktree', 'add', '--quiet', existing, 'feature');
    const f = fixture();

    expect((await prepareWorktree(f.deps, await request(), await f.lock('b1'))).directory).toBe(
      existing,
    );
    const second = await prepareWorktree(
      f.deps,
      await request({ url: `${URL}0`, iid: '70' }),
      await f.lock('b2'),
    );

    expect(second.directory).not.toBe(existing);
  });

  test('puts a new worktree on the local branch when it is at the head commit', async () => {
    const f = fixture();
    const placement = await prepareWorktree(f.deps, await request(), await f.lock());

    expect(placement.detached).toBe(false);
    expect(await git(placement.directory, 'symbolic-ref', '--short', 'HEAD')).toBe('feature');
    expect(await git(main, 'rev-parse', 'feature')).toBe(await head());
  });

  test('creates the local branch, tracking the source branch, when there is none', async () => {
    const sha = await head();

    await git(main, 'branch', '-D', 'feature');
    const f = fixture();
    const placement = await prepareWorktree(
      f.deps,
      await request({ headSha: sha }),
      await f.lock(),
    );

    expect(placement.detached).toBe(false);
    expect(await git(placement.directory, 'rev-parse', 'HEAD')).toBe(sha);
    const lookup = await resolveRepository(exec, placement.directory, () => true);

    expect(lookup.kind === 'repository' && lookup.repository.sourceBranch).toBe('feature');
  });

  test('detaches when the branch is checked out elsewhere at another commit', async () => {
    const sha = await head();
    const elsewhere = join(root, 'elsewhere');

    await git(main, 'worktree', 'add', '--quiet', elsewhere, 'feature');
    writeFileSync(join(elsewhere, 'file'), 'three\n');
    await git(elsewhere, 'commit', '--quiet', '-am', 'three');
    const f = fixture();
    const placement = await prepareWorktree(
      f.deps,
      await request({ headSha: sha }),
      await f.lock(),
    );

    expect(placement).toMatchObject({ created: true, detached: true, remote: 'origin' });
    expect(await git(placement.directory, 'rev-parse', 'HEAD')).toBe(sha);
    // The other worktree's branch is untouched.
    expect(await git(elsewhere, 'rev-parse', 'HEAD')).not.toBe(sha);
  });

  test('detaches when the local branch is at another commit', async () => {
    const sha = await head();

    await git(main, 'branch', '--force', 'feature', 'main');
    const f = fixture();
    const placement = await prepareWorktree(
      f.deps,
      await request({ headSha: sha }),
      await f.lock(),
    );

    expect(placement.detached).toBe(true);
    expect(await git(main, 'rev-parse', 'feature')).toBe(await git(main, 'rev-parse', 'main'));
  });

  test('fetches only the source branch when the head commit is missing', async () => {
    const pusher = join(root, 'pusher');

    await git(root, 'clone', '--quiet', origin, pusher);
    await git(pusher, 'config', 'user.name', 'Test');
    await git(pusher, 'config', 'user.email', 'test@example.com');
    await git(pusher, 'switch', '--quiet', 'feature');
    writeFileSync(join(pusher, 'file'), 'pushed\n');
    await git(pusher, 'commit', '--quiet', '-am', 'pushed');
    await git(pusher, 'push', '--quiet', 'origin', 'feature');
    await git(pusher, 'switch', '--quiet', '-c', 'unrelated');
    await git(pusher, 'push', '--quiet', 'origin', 'unrelated');
    const sha = await git(pusher, 'rev-parse', 'feature');
    const before = await git(main, 'rev-parse', 'feature');

    const f = fixture();
    const placement = await prepareWorktree(
      f.deps,
      await request({ headSha: sha }),
      await f.lock(),
    );

    expect(await git(placement.directory, 'rev-parse', 'HEAD')).toBe(sha);
    // The local branch is behind, so it stays as it was, and so do others.
    expect(placement.detached).toBe(true);
    expect(await git(main, 'rev-parse', 'feature')).toBe(before);
    expect(
      (await run('git', ['rev-parse', '--verify', 'origin/unrelated'], { cwd: main })).code,
    ).not.toBe(0);
  });

  test('skips with a reason when the head commit is still missing after fetching', async () => {
    const f = fixture();
    const missing = 'f'.repeat(40);
    const error = await prepareWorktree(
      f.deps,
      await request({ headSha: missing }),
      await f.lock(),
    ).catch((error) => error);

    expect(error).toBeInstanceOf(Ineligible);
    expect(error.message).toContain('even after fetching feature from origin');
  });

  test('records what a failed creation left, so cleanup can find it', async () => {
    const f = fixture();

    f.failNextCreate();
    await expect(prepareWorktree(f.deps, await request(), await f.lock())).rejects.toThrow(
      'The start command failed',
    );
    const rows = await f.claims.worktrees.list();

    expect(rows).toEqual([
      expect.objectContaining({ key: f.created[0], directory: f.created[0], state: 'ready' }),
    ]);
  });

  test("a failed creation records only its own worktree, never another one's", async () => {
    const f = fixture();
    // Another creation for the PR/MR makes a worktree with the same prefix
    // while this one runs, and already has it recorded.
    const other = join(root, 'forgekeeper-project-7-0badc0de');
    const recorded: RecordedWorktree = {
      key: other,
      directory: other,
      name: basename(other),
      url: `${URL}0`,
      projectID: 'project',
      state: 'ready',
      at: 1,
      creation: '0badc0de',
    };

    f.onCreate(async () => {
      await git(main, 'worktree', 'add', '--quiet', '--detach', other, 'feature');
      f.created.push(other);
      await f.claims.worktrees.save(recorded);
    });
    f.failNextCreate();
    await expect(prepareWorktree(f.deps, await request(), await f.lock())).rejects.toThrow(
      'The start command failed',
    );
    const mine = f.created.find((directory) => directory !== other)!;

    expect(basename(mine)).toMatch(NEW);
    expect(await f.claims.worktrees.read(other)).toEqual(recorded);
    expect(await f.claims.worktrees.list()).toEqual([
      recorded,
      expect.objectContaining({ directory: mine, url: URL, state: 'ready' }),
    ]);
  });

  test('a creation that ends after its attempt did takes no lock, and stays recorded', async () => {
    const f = fixture();
    const held = await f.lock();

    // The owning session is deleted while OpenCode creates the worktree,
    // and another session's recovery ends the attempt.
    f.onCreate(async () => {
      const stored = (await f.claims.records.read(held.batch))!;

      expect(await f.claims.records.finish({ ...stored, state: 'failed' }, stored)).toBe(true);
    });
    await expect(prepareWorktree(f.deps, await request(), held)).rejects.toThrow(
      'The attempt ended',
    );
    expect(await f.claims.locks.read(f.created[0])).toBeUndefined();
    expect(await f.claims.worktrees.list()).toEqual([
      expect.objectContaining({ directory: f.created[0], state: 'ready' }),
    ]);
    // A later attempt can use it.
    const later = await prepareWorktree(f.deps, await request(), await f.lock('b2'));

    expect(later.directory).toBe(f.created[0]);
  });

  test('checks a worktree for changes only once it holds it', async () => {
    const existing = join(root, 'existing');

    await git(main, 'worktree', 'add', '--quiet', '--detach', existing, 'feature');
    const f = fixture();
    const acquire = f.claims.locks.acquire;

    // Another attempt that held the clean worktree left changes there, and
    // let it go, just before this attempt takes it.
    f.claims.locks.acquire = async (directory, holder) => {
      if (directory === existing) writeFileSync(join(existing, 'file'), 'theirs\n');
      return acquire(directory, holder);
    };

    const placement = await prepareWorktree(f.deps, await request(), await f.lock());

    expect(placement.directory).not.toBe(existing);
    expect(await f.claims.locks.read(existing)).toBeUndefined();
  });

  describe('on a fork, whose local branch of the same name pushes upstream', () => {
    const FORK = 'https://gitlab.com/fork/project.git';
    const fromFork = () => request({ sourceProject: 'fork/project' });

    beforeEach(async () => {
      const fork = join(root, 'fork.git');

      await git(root, 'init', '--quiet', '--bare', fork);
      await git(main, 'config', `url.${fork}.insteadOf`, FORK);
      await git(main, 'remote', 'add', 'fork', FORK);
      await git(main, 'push', '--quiet', 'fork', 'feature');
      await git(main, 'fetch', '--quiet', 'origin');
      await git(main, 'branch', '--quiet', '--set-upstream-to=origin/feature', 'feature');
    });

    test('a new worktree stays detached, pushing to the fork', async () => {
      const f = fixture();
      const placement = await prepareWorktree(f.deps, await fromFork(), await f.lock());

      expect(placement).toMatchObject({ created: true, detached: true, remote: 'fork' });
      const symbolic = await run('git', ['symbolic-ref', '-q', 'HEAD'], {
        cwd: placement.directory,
      });

      expect(symbolic.code).not.toBe(0);
      expect(
        await worktreeMismatch(exec, f.deps.repository, placement.directory, await fromFork()),
      ).toBeUndefined();
    });

    test('a worktree on that branch is skipped', async () => {
      const existing = join(root, 'existing');

      await git(main, 'worktree', 'add', '--quiet', existing, 'feature');
      const f = fixture();
      const placement = await prepareWorktree(f.deps, await fromFork(), await f.lock());

      expect(placement.directory).not.toBe(existing);
      expect(placement).toMatchObject({ detached: true, remote: 'fork' });
      expect(await f.claims.locks.read(existing)).toBeUndefined();
    });
  });

  describe('when the MR belongs to another repository', () => {
    const OTHER_URL = 'https://gitlab.com/other/repo/-/merge_requests/12';
    const OTHER_REMOTE = 'https://gitlab.com/other/repo.git';
    let otherOrigin: string;
    let otherMain: string;
    let otherHead: string;

    beforeEach(async () => {
      otherOrigin = join(root, 'other-origin.git');
      otherMain = join(root, 'other-main');
      mkdirSync(otherMain);
      await git(root, 'init', '--quiet', '--bare', otherOrigin);
      await git(otherMain, 'init', '--quiet', '--initial-branch=main');
      await git(otherMain, 'config', 'user.name', 'Test');
      await git(otherMain, 'config', 'user.email', 'test@example.com');
      await git(otherMain, 'config', `url.${otherOrigin}.insteadOf`, OTHER_REMOTE);
      await git(otherMain, 'remote', 'add', 'origin', OTHER_REMOTE);
      writeFileSync(join(otherMain, 'app.txt'), 'v1\n');
      await git(otherMain, 'add', 'app.txt');
      await git(otherMain, 'commit', '--quiet', '-m', 'init');
      await git(otherMain, 'switch', '--quiet', '-c', 'skills-fix');
      writeFileSync(join(otherMain, 'app.txt'), 'v2\n');
      await git(otherMain, 'commit', '--quiet', '-am', 'fix');
      await git(otherMain, 'push', '--quiet', 'origin', 'main', 'skills-fix');
      otherHead = await git(otherMain, 'rev-parse', 'skills-fix');
    });

    const otherRequest = (overrides: Partial<WorktreeRequest> = {}): WorktreeRequest => ({
      url: OTHER_URL,
      host: 'gitlab.com',
      iid: '12',
      sourceProject: 'other/repo',
      sourceBranch: 'skills-fix',
      headSha: otherHead,
      ...overrides,
    });

    test('reuses a known matching checkout for repository B and leaves repository A untouched', async () => {
      const aHeadBefore = await git(main, 'rev-parse', 'HEAD');
      const f = fixture();
      const sessionScopes: (string | undefined)[] = [];
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [{ directory: otherMain, projectID: 'project-b' }],
        sessions: async (_directory, projectID) => {
          sessionScopes.push(projectID);
          return [];
        },
      };
      const placement = await prepareWorktree(deps, otherRequest(), await f.lock());

      expect(placement).toEqual({
        directory: otherMain,
        created: false,
        projectID: 'project-b',
        remote: 'origin',
        detached: false,
      });
      expect(sessionScopes).toEqual(['project-b']);
      expect(f.created).toEqual([]);
      expect(await git(main, 'rev-parse', 'HEAD')).toBe(aHeadBefore);
      expect(await f.claims.locks.read(otherMain)).toEqual(lock());
    });

    test('fetches and creates a worktree in repository B without touching repository A', async () => {
      const pusher = join(root, 'other-pusher');

      await git(root, 'clone', '--quiet', otherOrigin, pusher);
      await git(pusher, 'config', 'user.name', 'Test');
      await git(pusher, 'config', 'user.email', 'test@example.com');
      await git(pusher, 'switch', '--quiet', 'skills-fix');
      writeFileSync(join(pusher, 'app.txt'), 'v3\n');
      await git(pusher, 'commit', '--quiet', '-am', 'pushed');
      await git(pusher, 'push', '--quiet', 'origin', 'skills-fix');
      const pushedSha = await git(pusher, 'rev-parse', 'skills-fix');

      await git(otherMain, 'switch', '--quiet', 'main');
      const createdInProjects: string[] = [];
      const f = fixture();
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [
          { directory: main, projectID: 'project' },
          { directory: join(root, 'missing-dir'), projectID: 'missing' },
          { directory: otherMain, projectID: 'project-b' },
        ],
        worktree: {
          ...f.deps.worktree,
          async create({ projectID, branch, name }) {
            createdInProjects.push(projectID);
            const sourceRepo = projectID === 'project-b' ? otherMain : main;
            const directory = join(root, name!);

            await git(
              sourceRepo,
              'worktree',
              'add',
              '--quiet',
              '--detach',
              directory,
              branch ?? 'HEAD',
            );
            f.created.push(directory);
            return { directory };
          },
        },
      };
      const placement = await prepareWorktree(
        deps,
        otherRequest({ headSha: pushedSha }),
        await f.lock(),
      );

      expect(createdInProjects).toEqual(['project-b']);
      expect(placement).toMatchObject({
        created: true,
        projectID: 'project-b',
        remote: 'origin',
        detached: true,
      });
      expect(await git(placement.directory, 'rev-parse', 'HEAD')).toBe(pushedSha);
      // Repository A never received repository B's commit.
      expect(
        (await run('git', ['cat-file', '-e', `${pushedSha}^{commit}`], { cwd: main })).code,
      ).not.toBe(0);
      const recorded = await f.claims.worktrees.read(placement.directory);

      expect(recorded).toMatchObject({ projectID: 'project-b', url: OTHER_URL });
    });

    test('names the checked directory and source project when no checkout matches', async () => {
      const f = fixture();
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [],
      };
      const error = await prepareWorktree(deps, otherRequest(), await f.lock()).catch(
        (caught) => caught,
      );

      expect(error).toBeInstanceOf(Ineligible);
      expect(error.message).toContain(main);
      expect(error.message).toContain('other/repo');
    });

    test('refuses to create a worktree when the matching checkout has no OpenCode project ID', async () => {
      await git(otherMain, 'switch', '--quiet', 'main');
      const f = fixture();
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [{ directory: otherMain }],
      };
      const error = await prepareWorktree(deps, otherRequest(), await f.lock()).catch(
        (caught) => caught,
      );

      expect(error).toBeInstanceOf(Ineligible);
      expect(error.message).toContain('other/repo');
      expect(error.message).toContain(otherMain);
      expect(f.created).toEqual([]);
    });

    test('prefers a matching checkout with a known project ID over one without', async () => {
      await git(otherMain, 'switch', '--quiet', 'main');
      const otherClone = join(root, 'other-clone');

      await git(root, 'clone', '--quiet', otherOrigin, otherClone);
      await git(otherClone, 'config', `url.${otherOrigin}.insteadOf`, OTHER_REMOTE);
      await git(otherClone, 'remote', 'set-url', 'origin', OTHER_REMOTE);
      await git(otherClone, 'switch', '--quiet', 'skills-fix');

      const f = fixture();
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [
          { directory: otherMain },
          { directory: otherClone, projectID: 'project-b' },
        ],
      };
      const placement = await prepareWorktree(deps, otherRequest(), await f.lock());

      expect(placement).toEqual({
        directory: otherClone,
        created: false,
        projectID: 'project-b',
        remote: 'origin',
        detached: false,
      });
    });

    test('falls back to the owning checkout when it already has the head commit without a remote', async () => {
      const f = fixture();
      const deps: WorktreeDependencies = {
        ...f.deps,
        checkouts: async () => [],
      };
      const placement = await prepareWorktree(
        deps,
        await request({ sourceProject: 'fork/unconfigured' }),
        await f.lock(),
      );

      expect(placement).toMatchObject({ created: true, detached: true });
      expect(placement.remote).toBeUndefined();
    });

    test('local provider discovers repository B from known checkouts and scopes sessions to it', async () => {
      const f = fixture();

      await f.lock();
      await f.claims.worktrees.save({
        key: join(root, 'recorded-wt'),
        directory: join(root, 'recorded-wt'),
        name: 'recorded-wt',
        url: 'https://gitlab.com/other/recorded/-/merge_requests/1',
        projectID: 'recorded-proj',
        state: 'ready',
        at: 1,
      });
      let record = (await f.claims.records.read('b1'))!;
      const execution = {
        stage: 'provisioning' as const,
        provider: 'local-worktree',
        version: 1,
        state: {},
      };

      record = {
        ...record,
        item: { ...record.item, url: OTHER_URL },
        execution,
      };
      const claim = { batch: 'b1', messageID: 'm-b1', sessionID: 'one' };

      await f.claims.records.save(record, await f.claims.records.read('b1'));
      await f.claims.release(`${URL}#b1`, claim);
      expect(await f.claims.acquire(OTHER_URL, claim)).toBe(true);

      const listCalls: Record<string, unknown>[] = [];
      const createdSessions: { directory: string }[] = [];
      const staleDir = join(root, 'stale-dir');
      const inboxDir = join(root, 'inbox-dir');
      const ctx = {
        location: { directory: main, project: { id: 'project' } },
        worktree: f.deps.worktree,
        plugin: { list: async () => ({ data: [{ id: PLUGIN_ID, state: { status: 'active' } }] }) },
        session: {
          get: async ({ sessionID }: { sessionID: string }) => ({
            id: sessionID,
            agent: 'build',
            time: {},
          }),
          list: async (query: Record<string, unknown>) => {
            listCalls.push(query);
            if (!query.project && !query.directory) {
              if (!query.cursor) {
                return {
                  data: [
                    { id: 's-stale', projectID: 'stale-proj', location: { directory: staleDir } },
                  ],
                  cursor: { next: 'p2' },
                };
              }

              return {
                data: [
                  { id: 's-other', projectID: 'project-b', location: { directory: otherMain } },
                ],
                cursor: {},
              };
            }

            return { data: [], cursor: {} };
          },
          create: async (value: { location: { directory: string } }) => {
            createdSessions.push({ directory: value.location.directory });
            return { id: 'linked-b' };
          },
          update: async () => ({}),
        },
      } as unknown as Plugin.Context;

      const provider = createLocalEnvironment({
        ctx,
        deps: f.deps,
        signal: new AbortController().signal,
        closing: () => false,
        scan: async (prefix) => {
          if (prefix === 'automation-hosts/') {
            return [
              {
                key: presenceKey(otherMain),
                value: { at: 1_000, instance: 'b', rules: [] },
              },
              {
                key: presenceKey(staleDir),
                value: { at: -200_000, instance: 'stale', rules: [], projectID: 'stale-proj' },
              },
              { key: 'automation-hosts/%E0%A4%A', value: {} },
            ];
          }

          if (prefix === 'feedback-inbox/') {
            return [{ key: `feedback-inbox/${encodeURIComponent(inboxDir)}`, value: {} }];
          }

          return [];
        },
        request: async () => ({
          state: 'opened',
          headSha: otherHead,
          sourceProject: 'other/repo',
          sourceBranch: 'skills-fix',
        }),
        policy: async () => ({ agent: 'build', permissions: [] }),
        exists: async () => true,
        outcome: async () => 'completed',
        startContext: () => ({
          pending: async () => {},
          rules: async () => [],
          check: async () => [],
        }),
        pushNotice: () => 'push',
      });
      const update: UpdateExecution = async (patch) => {
        const next = {
          ...record,
          execution: { ...record.execution!, ...patch } as typeof execution,
        };

        if (!(await f.claims.records.save(next, record))) throw new Error('Stale attempt');
        record = next;
        return record;
      };

      const provisioned = await provider.provision(record, update);

      expect(provisioned.execution?.state).toMatchObject({
        directory: otherMain,
        projectID: 'project-b',
        sessionID: 'linked-b',
        remote: 'origin',
        detached: false,
      });
      expect(createdSessions).toEqual([{ directory: otherMain }]);

      const ready = {
        ...provisioned,
        execution: { ...provisioned.execution!, stage: 'submitting' as const, prompt: 'task' },
      };

      await provider.verify(ready);
      expect(listCalls).toContainEqual({ project: 'project-b', archived: false, limit: 200 });
    });

    test('recovers an interrupted session creation in repository B when projectID is unknown', async () => {
      const f = fixture();

      await f.lock();
      let record = (await f.claims.records.read('b1'))!;
      const execution = {
        stage: 'provisioning' as const,
        provider: 'local-worktree',
        version: 1,
        state: {},
      };

      record = {
        ...record,
        item: { ...record.item, url: OTHER_URL },
        execution,
      };
      const claim = { batch: 'b1', messageID: 'm-b1', sessionID: 'one' };

      await f.claims.records.save(record, await f.claims.records.read('b1'));
      await f.claims.release(`${URL}#b1`, claim);
      expect(await f.claims.acquire(OTHER_URL, claim)).toBe(true);

      const listCalls: Record<string, unknown>[] = [];
      const bSessions: {
        id: string;
        location: { directory: string };
        metadata?: Record<string, unknown>;
      }[] = [];
      let creates = 0;
      const ctx = {
        location: { directory: main, project: { id: 'project' } },
        worktree: f.deps.worktree,
        plugin: { list: async () => ({ data: [{ id: PLUGIN_ID, state: { status: 'active' } }] }) },
        session: {
          get: async ({ sessionID }: { sessionID: string }) => ({
            id: sessionID,
            agent: 'build',
            time: {},
          }),
          list: async (query: Record<string, unknown>) => {
            listCalls.push(query);
            if (query.directory === otherMain) return { data: bSessions, cursor: {} };

            return { data: [], cursor: {} };
          },
          create: async (value: {
            location: { directory: string };
            metadata?: Record<string, unknown>;
          }) => {
            creates += 1;
            bSessions.push({
              id: 'linked-b',
              location: { directory: value.location.directory },
              metadata: value.metadata,
            });
            throw new Error('response lost');
          },
          update: async () => ({}),
        },
      } as unknown as Plugin.Context;

      const make = () =>
        createLocalEnvironment({
          ctx,
          deps: f.deps,
          signal: new AbortController().signal,
          closing: () => false,
          scan: async (prefix) => {
            if (prefix === 'feedback-inbox/') {
              return [{ key: `feedback-inbox/${encodeURIComponent(otherMain)}`, value: {} }];
            }

            return [];
          },
          request: async () => ({
            state: 'opened',
            headSha: otherHead,
            sourceProject: 'other/repo',
            sourceBranch: 'skills-fix',
          }),
          policy: async () => ({ agent: 'build', permissions: [] }),
          exists: async () => true,
          outcome: async () => 'completed',
          startContext: () => ({
            pending: async () => {},
            rules: async () => [],
            check: async () => [],
          }),
          pushNotice: () => 'push',
        });
      const update: UpdateExecution = async (patch) => {
        const next = {
          ...record,
          execution: { ...record.execution!, ...patch } as typeof execution,
        };

        if (!(await f.claims.records.save(next, record))) throw new Error('Stale attempt');
        record = next;
        return record;
      };

      await expect(make().provision(record, update)).rejects.toThrow(
        'Linked session creation could not be confirmed',
      );
      expect(record.execution?.state).toMatchObject({
        directory: otherMain,
        projectID: null,
        sessionCreating: true,
      });

      const recovered = make();

      await recovered.recover(record);
      const provisioned = await recovered.provision(record, update);

      expect(creates).toBe(1);
      expect(provisioned.execution?.state).toMatchObject({
        directory: otherMain,
        projectID: null,
        sessionID: 'linked-b',
        sessionCreating: false,
      });

      const ready = {
        ...provisioned,
        execution: { ...provisioned.execution!, stage: 'submitting' as const, prompt: 'task' },
      };

      await recovered.verify(ready);
      expect(listCalls).toContainEqual({ directory: otherMain, archived: false, limit: 200 });
      expect(listCalls.some((call) => call.project === 'project')).toBe(false);
    });

    test('ignores stale presence projectID instead of creating a worktree in the old project', async () => {
      const f = fixture();

      await f.lock();
      writeFileSync(join(otherMain, 'dirty.txt'), 'uncommitted\n');
      let record = (await f.claims.records.read('b1'))!;
      const execution = {
        stage: 'provisioning' as const,
        provider: 'local-worktree',
        version: 1,
        state: {},
      };

      record = {
        ...record,
        item: { ...record.item, url: OTHER_URL },
        execution,
      };
      const claim = { batch: 'b1', messageID: 'm-b1', sessionID: 'one' };

      await f.claims.records.save(record, await f.claims.records.read('b1'));
      await f.claims.release(`${URL}#b1`, claim);
      expect(await f.claims.acquire(OTHER_URL, claim)).toBe(true);

      const createdIn: string[] = [];
      const ctx = {
        location: { directory: main, project: { id: 'project' } },
        worktree: {
          ...f.deps.worktree,
          create: async (input: { projectID: string; branch: string; name: string }) => {
            createdIn.push(input.projectID);
            return f.deps.worktree.create(input);
          },
        },
        plugin: { list: async () => ({ data: [{ id: PLUGIN_ID, state: { status: 'active' } }] }) },
        session: {
          get: async ({ sessionID }: { sessionID: string }) => ({
            id: sessionID,
            agent: 'build',
            time: {},
          }),
          list: async () => ({ data: [], cursor: {} }),
          create: async () => ({ id: 'linked-b' }),
          update: async () => ({}),
        },
      } as unknown as Plugin.Context;

      const provider = createLocalEnvironment({
        ctx,
        deps: f.deps,
        signal: new AbortController().signal,
        closing: () => false,
        scan: async (prefix) => {
          if (prefix === 'automation-hosts/') {
            return [
              {
                key: presenceKey(otherMain),
                value: {
                  at: -200_000,
                  instance: 'stale',
                  rules: [],
                  projectID: 'stale-project-c',
                },
              },
            ];
          }

          return [];
        },
        request: async () => ({
          state: 'opened',
          headSha: otherHead,
          sourceProject: 'other/repo',
          sourceBranch: 'skills-fix',
        }),
        policy: async () => ({ agent: 'build', permissions: [] }),
        exists: async () => true,
        outcome: async () => 'completed',
        startContext: () => ({
          pending: async () => {},
          rules: async () => [],
          check: async () => [],
        }),
        pushNotice: () => 'push',
      });
      const update: UpdateExecution = async (patch) => {
        const next = {
          ...record,
          execution: { ...record.execution!, ...patch } as typeof execution,
        };

        if (!(await f.claims.records.save(next, record))) throw new Error('Stale attempt');
        record = next;
        return record;
      };

      await expect(provider.provision(record, update)).rejects.toThrow(
        'OpenCode project is unknown, so Forgekeeper cannot create a worktree there',
      );
      expect(createdIn).toEqual([]);
      expect(f.created).toEqual([]);
    });
  });
});

describe('inCheckout', () => {
  test('counts the checkout and below it, but no sibling or nested checkout', () => {
    const checkouts = ['/repo', '/repo/.worktrees/a', '/repo-other'];

    expect(inCheckout('/repo', '/repo', checkouts)).toBe(true);
    expect(inCheckout('/repo/packages/app', '/repo', checkouts)).toBe(true);
    expect(inCheckout('/repo-other', '/repo', checkouts)).toBe(false);
    expect(inCheckout('/repo/.worktrees/a/src', '/repo', checkouts)).toBe(false);
    expect(inCheckout('/repo/.worktrees/a/src', '/repo/.worktrees/a', checkouts)).toBe(true);
    // Without the repository's checkouts, a nested one counts too.
    expect(inCheckout('/repo/.worktrees/a/src', '/repo', [])).toBe(true);
  });

  test('counts a session reached through a symbolic link', () => {
    const checkout = join(root, 'main');
    const alias = join(root, 'alias');

    symlinkSync(checkout, alias);
    mkdirSync(join(checkout, 'nested'));
    expect(inCheckout(join(alias, 'nested'), checkout, [checkout])).toBe(true);
    expect(inCheckout(join(checkout, 'nested'), alias, [checkout])).toBe(true);
  });
});

describe('worktreeMismatch', () => {
  const repository = (directory: string) => resolveRepository(exec, directory, () => true);

  test('accepts the source branch or a detached HEAD at the head commit', async () => {
    const onBranch = join(root, 'on-branch');

    await git(main, 'worktree', 'add', '--quiet', onBranch, 'feature');
    expect(await worktreeMismatch(exec, repository, onBranch, await request())).toBeUndefined();
    const detached = join(root, 'detached');

    await git(main, 'worktree', 'add', '--quiet', '--detach', detached, 'feature');
    expect(await worktreeMismatch(exec, repository, detached, await request())).toBeUndefined();
  });

  test('rejects another commit, branch, or source project', async () => {
    const original = await request();
    const other = join(root, 'other');

    await git(main, 'worktree', 'add', '--quiet', other, 'feature');
    writeFileSync(join(other, 'file'), 'moved\n');
    await git(other, 'commit', '--quiet', '-am', 'moved');
    expect(await worktreeMismatch(exec, repository, other, original)).toContain('head commit');
    await git(other, 'reset', '--quiet', '--hard', original.headSha);
    await git(main, 'switch', '--quiet', '-c', 'renamed', 'feature');
    expect(
      await worktreeMismatch(exec, repository, main, await request({ sourceBranch: 'elsewhere' })),
    ).toContain('source branch');
    const detached = join(root, 'detached');

    await git(main, 'worktree', 'add', '--quiet', '--detach', detached, 'feature');
    expect(
      await worktreeMismatch(
        exec,
        repository,
        detached,
        await request({ sourceProject: 'fork/project' }),
      ),
    ).toContain('fork/project');
  });
});

describe('sweepWorktrees', () => {
  async function swept(
    setup: (directory: string, f: ReturnType<typeof fixture>) => Promise<void> | void,
    state = 'merged',
    sessions: (
      directory: string,
      f: ReturnType<typeof fixture>,
    ) => DirectorySession[] | Promise<DirectorySession[]> = () => [],
  ) {
    const f = fixture();
    const final = await request();
    const placement = await prepareWorktree(f.deps, final, await f.lock());

    await f.claims.locks.release(lock());
    await setup(placement.directory, f);
    const archived: string[] = [];
    const deps: SweepDependencies = {
      ...f.deps,
      sessions: async (directory) => sessions(directory, f),
      request: async () => ({ state, headSha: final.headSha }),
      archive: async (id) => void archived.push(id),
    };

    return { removed: await sweepWorktrees(deps), placement, f, archived };
  }

  test('removes a clean worktree it created once the PR/MR merged', async () => {
    const linked = session('s2', { metadata: linkedMetadata('s1', 'b', 's2') });
    const result = await swept(
      () => {},
      'merged',
      () => [linked],
    );

    expect(result.removed).toEqual([result.placement.directory]);
    expect(await result.f.claims.worktrees.list()).toEqual([]);
    expect(result.archived).toEqual(['s2']);
  });

  test('keeps it while the PR/MR is open', async () => {
    expect((await swept(() => {}, 'opened')).removed).toEqual([]);
  });

  test('keeps it with uncommitted changes', async () => {
    const result = await swept((directory) => writeFileSync(join(directory, 'file'), 'x\n'));

    expect(result.removed).toEqual([]);
  });

  test('keeps it with commits the PR/MR never had', async () => {
    const result = await swept(async (directory) => {
      writeFileSync(join(directory, 'file'), 'local\n');
      await git(directory, 'commit', '--quiet', '-am', 'local');
    });

    expect(result.removed).toEqual([]);
  });

  test('keeps it while an attempt holds it, or another session uses it', async () => {
    const held = await swept(async (directory, f) => {
      await f.claims.locks.acquire(directory, await f.lock('b9'));
    });

    expect(held.removed).toEqual([]);
    const used = await swept(
      () => {},
      'merged',
      () => [session('mine')],
    );

    expect(used.removed).toEqual([]);
  });

  test('keeps it while an attempt holds it', async () => {
    const result = await swept(async (directory, f) => {
      expect(await f.claims.locks.acquire(directory, await f.lock('b9'))).toBe(true);
    });

    expect(result.removed).toEqual([]);
    expect(result.f.removed).toEqual([]);
    expect(await result.f.claims.locks.read(result.placement.directory)).toEqual(lock('b9'));
  });

  test('no attempt can take it while cleanup checks it', async () => {
    const taken: boolean[] = [];
    const result = await swept(
      () => {},
      'merged',
      async (directory, f) => {
        // Another PR/MR at the same commit tries to reuse the worktree.
        taken.push(await f.claims.locks.acquire(directory, await f.lock('b9')));
        return [];
      },
    );

    expect(taken).toEqual([false]);
    expect(result.removed).toEqual([result.placement.directory]);
    expect(await result.f.claims.locks.read(result.placement.directory)).toBeUndefined();
  });

  const linkedRoot = session('s2', { metadata: linkedMetadata('s1', 'b', 's2') });

  test('keeps it while a subagent there is busy', async () => {
    const result = await swept(
      () => {},
      'merged',
      () => [linkedRoot, session('sub', { parentID: 's2', time: { idle: 1, busy: 2 } })],
    );

    expect(result.removed).toEqual([]);
  });

  test("keeps it while it has a subagent of a session that isn't linked", async () => {
    const result = await swept(
      () => {},
      'merged',
      () => [linkedRoot, session('sub', { parentID: 'elsewhere' })],
    );

    expect(result.removed).toEqual([]);
  });

  test('removes it with idle subagents of its linked session, archiving only the linked one', async () => {
    const result = await swept(
      () => {},
      'merged',
      () => [linkedRoot, session('sub', { parentID: 's2' })],
    );

    expect(result.removed).toEqual([result.placement.directory]);
    expect(result.archived).toEqual(['s2']);
  });

  test('takes over a removal that a crash left, and makes the worktree reusable when it no longer qualifies', async () => {
    const result = await swept(async (directory, f) => {
      const [row] = await f.claims.worktrees.list();

      expect(row.state).toBe('ready');
      expect(await f.claims.worktrees.reserveRemoval(row as RecordedWorktree, 1)).toBeDefined();
      // The removal stopped there, and the worktree changed since.
      writeFileSync(join(directory, 'file'), 'changed\n');
      f.deps.now = () => 1 + REMOVAL_TIME;
    });

    expect(result.removed).toEqual([]);
    expect(await result.f.claims.worktrees.list()).toEqual([
      expect.objectContaining({ state: 'ready' }),
    ]);
    expect(
      await result.f.claims.locks.acquire(result.placement.directory, await result.f.lock('b9')),
    ).toBe(true);
  });

  test('never removes a worktree it did not create', async () => {
    const existing = join(root, 'existing');

    await git(main, 'worktree', 'add', '--quiet', existing, 'feature');
    const f = fixture();
    const removed = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: await head() }),
      archive: async () => {},
    });

    expect(removed).toEqual([]);
    expect(f.removed).toEqual([]);
  });

  test('records what an interrupted creation left only under its own name', async () => {
    const f = fixture();
    const add = async (name: string) => {
      const directory = join(root, name);

      await git(main, 'worktree', 'add', '--quiet', '--detach', directory, 'feature');
      f.created.push(directory);
      return directory;
    };

    const intent = (name: string, creation?: string) => ({
      key: `intent:${name}`,
      name,
      url: URL,
      projectID: 'project',
      state: 'creating' as const,
      at: 1,
      ...(creation ? { creation } : {}),
    });
    const left = await add('forgekeeper-project-7-abcd1234');

    // Another worktree with the PR/MR's prefix, and one an earlier version
    // named without a creation's random part.
    await add('forgekeeper-project-7-feedf00d');
    await add('forgekeeper-project-7');
    await f.claims.worktrees.save(intent('forgekeeper-project-7-abcd1234', 'abcd1234'));
    await f.claims.worktrees.save(intent('forgekeeper-project-7'));
    f.deps.now = () => 1 + CREATION_TIME;
    await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'opened' }),
      archive: async () => {},
    });
    expect(await f.claims.worktrees.list()).toEqual([
      expect.objectContaining({ directory: left, state: 'ready', creation: 'abcd1234' }),
    ]);
  });

  test('removes a clean worktree after rebase/amend when HEAD is in knownHeads', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock());

    await f.claims.locks.release(lock());

    // Simulate the MR being rebased/amended so the merged SHA is unrelated to initial.headSha.
    await git(main, 'switch', '--quiet', 'main');
    await git(main, 'switch', '--quiet', '-c', 'rebased');
    writeFileSync(join(main, 'rebased.txt'), 'rebased\n');
    await git(main, 'add', 'rebased.txt');
    await git(main, 'commit', '--quiet', '-m', 'rebased');
    const mergedSha = await head('rebased');

    const removed = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: mergedSha }),
      archive: async () => {},
    });

    expect(removed).toEqual([placement.directory]);
    expect(f.removedCalls).toEqual([{ directory: placement.directory, force: false }]);
  });

  test('removes a legacy worktree after rebase using recorded attempt head fallback', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock());

    await f.claims.locks.release(lock());

    // Strip knownHeads to simulate a worktree recorded before knownHeads existed.
    const row = (await f.claims.worktrees.read(placement.directory)) as RecordedWorktree;

    await f.claims.worktrees.save({ ...row, knownHeads: undefined }, row);
    await f.claims.records.save({
      batch: 'legacy-batch',
      state: 'completed',
      at: 1,
      attempt: 1,
      item: {
        id: 'i1',
        sessionID: 's1',
        url: URL,
        title: 'MR 7',
        reference: '!7',
        at: 1,
        read: true,
      },
      execution: {
        stage: 'submitting',
        provider: 'local-worktree',
        version: 1,
        head: initial.headSha,
        sourceProject: 'team/project',
        sourceBranch: 'feature',
        state: { directory: placement.directory, sessionID: 'linked-1' },
      },
    } as unknown as AutomationRecord);

    await git(main, 'switch', '--quiet', 'main');
    await git(main, 'switch', '--quiet', '-c', 'squashed');
    writeFileSync(join(main, 'squashed.txt'), 'squashed\n');
    await git(main, 'add', 'squashed.txt');
    await git(main, 'commit', '--quiet', '-m', 'squashed');
    const squashedSha = await head('squashed');

    const removed = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: squashedSha }),
      archive: async () => {},
    });

    expect(removed).toEqual([placement.directory]);
  });

  test('force-sweeps untouched prepared fixes on merge, but protects manual edits', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock());

    await recordWorktreeTurnStart(f.deps, placement.directory, 'b1:m1');
    // While in flight, preparedDiffHash is cleared so an interrupted turn can't match a prior digest.
    const inFlight = (await f.claims.worktrees.read(placement.directory)) as RecordedWorktree;

    expect(inFlight.preparedDiffHash).toBeUndefined();
    expect(inFlight.activeAttempt).toBe('b1:m1');
    writeFileSync(join(placement.directory, 'file'), 'prepared fix\n');
    // Unmatched attemptKey (e.g., unstarted attempt) cannot bless changes.
    await recordWorktreeTurnEnd(f.deps, placement.directory, 'other:m2');
    expect(
      ((await f.claims.worktrees.read(placement.directory)) as RecordedWorktree).preparedDiffHash,
    ).toBeUndefined();
    await recordWorktreeTurnEnd(f.deps, placement.directory, 'b1:m1');
    await f.claims.locks.release(lock());

    // A manual edit invalidates the preparedDiffHash so sweep keeps the worktree.
    writeFileSync(join(placement.directory, 'file'), 'manual tweak\n');
    const kept = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: initial.headSha }),
      archive: async () => {},
    });

    expect(kept).toEqual([]);

    // Restoring the exact prepared diff matches preparedDiffHash and sweeps with force: true.
    writeFileSync(join(placement.directory, 'file'), 'prepared fix\n');
    const sweptDirs = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: initial.headSha }),
      archive: async () => {},
    });

    expect(sweptDirs).toEqual([placement.directory]);
    expect(f.removedCalls).toEqual([{ directory: placement.directory, force: true }]);
  });

  test('permanently disables auto force-sweep when external changes exist before a later turn', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock());

    // External edit appears before a turn starts (mismatching clean preparedDiffHash '').
    writeFileSync(join(placement.directory, 'file'), 'human edit\n');
    await recordWorktreeTurnStart(f.deps, placement.directory, 'b1:m1');
    writeFileSync(join(placement.directory, 'extra.txt'), 'agent edit\n');
    await recordWorktreeTurnEnd(f.deps, placement.directory, 'b1:m1');
    await f.claims.locks.release(lock());

    const row = (await f.claims.worktrees.read(placement.directory)) as RecordedWorktree;

    expect(row.externalChanges).toBe(true);
    expect(row.preparedDiffHash).toBeUndefined();

    const sweptDirs = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: initial.headSha }),
      archive: async () => {},
    });

    expect(sweptDirs).toEqual([]);
  });

  test('records new headSha in knownHeads on fast-path reuse of an owned worktree', async () => {
    const f = fixture();
    const first = await request();
    const firstPlacement = await prepareWorktree(f.deps, first, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));

    // Commit and push C2 directly from the Forgekeeper worktree.
    writeFileSync(join(firstPlacement.directory, 'file'), 'user commit\n');
    await git(firstPlacement.directory, 'commit', '--quiet', '-am', 'user commit');
    await git(firstPlacement.directory, 'push', '--quiet', 'origin', 'HEAD:refs/heads/feature');
    const secondSha = await git(firstPlacement.directory, 'rev-parse', 'HEAD');

    // A later batch reuses the worktree on the fast path (entry.head === request.headSha).
    const secondPlacement = await prepareWorktree(
      f.deps,
      await request({ headSha: secondSha }),
      await f.lock('b2'),
    );

    expect(secondPlacement.directory).toBe(firstPlacement.directory);
    await f.claims.locks.release(lock('b2'));

    const row = (await f.claims.worktrees.read(firstPlacement.directory)) as RecordedWorktree;

    expect(row.knownHeads).toEqual([first.headSha, secondSha]);

    // Squashed/rebased merge still sweeps cleanly because secondSha is in knownHeads.
    await git(main, 'switch', '--quiet', '-c', 'squashed-fast-path');
    writeFileSync(join(main, 'squashed.txt'), 'squashed\n');
    await git(main, 'add', 'squashed.txt');
    await git(main, 'commit', '--quiet', '-m', 'squashed');
    const mergedSha = await head('squashed-fast-path');

    await git(main, 'switch', '--quiet', 'main');

    const sweptDirs = await sweepWorktrees({
      ...f.deps,
      request: async () => ({ state: 'merged', headSha: mergedSha }),
      archive: async () => {},
    });

    expect(sweptDirs).toEqual([firstPlacement.directory]);
  });

  test('reuses a clean idle Forgekeeper worktree for the same PR/MR when headSha advances', async () => {
    const f = fixture();
    const first = await request();
    const firstPlacement = await prepareWorktree(f.deps, first, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));

    // Push a new commit to origin/feature (without checking out the branch already in firstPlacement).
    await git(main, 'switch', '--quiet', '--detach', 'feature');
    writeFileSync(join(main, 'file'), 'second commit\n');
    await git(main, 'commit', '--quiet', '-am', 'second');
    const secondSha = await head('HEAD');

    await git(main, 'push', '--quiet', 'origin', 'HEAD:refs/heads/feature');
    await git(main, 'switch', '--quiet', 'main');
    const second = await request({ headSha: secondSha });

    const secondPlacement = await prepareWorktree(f.deps, second, await f.lock('b2'));

    expect(secondPlacement.directory).toBe(firstPlacement.directory);
    expect(secondPlacement.created).toBe(true);
    expect(f.created).toHaveLength(1);
    const row = (await f.claims.worktrees.read(firstPlacement.directory)) as RecordedWorktree;

    expect(row.knownHeads).toEqual([first.headSha, second.headSha]);
  });

  test('does not reuse an older Forgekeeper worktree if dirty or occupied by a non-linked session', async () => {
    const f = fixture();
    const first = await request();
    const firstPlacement = await prepareWorktree(f.deps, first, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));
    writeFileSync(join(firstPlacement.directory, 'file'), 'dirty\n');

    await git(main, 'switch', '--quiet', '--detach', 'feature');
    writeFileSync(join(main, 'file'), 'second commit\n');
    await git(main, 'commit', '--quiet', '-am', 'second');
    const secondSha = await head('HEAD');

    await git(main, 'push', '--quiet', 'origin', 'HEAD:refs/heads/feature');
    await git(main, 'switch', '--quiet', 'main');
    const second = await request({ headSha: secondSha });

    const secondPlacement = await prepareWorktree(f.deps, second, await f.lock('b2'));

    expect(secondPlacement.directory).not.toBe(firstPlacement.directory);
    expect(f.created).toHaveLength(2);
  });
});

describe('inspectWorktrees and removeWorktrees', () => {
  test('inspects merged, closed, and superseded worktrees with exact reasons and force-removes confirmed ones', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));
    writeFileSync(join(placement.directory, 'file'), 'uncommitted\n');

    const userSession: DirectorySession = {
      id: 'user-1',
      title: 'Stray session',
      time: { idle: 2 },
    };
    const linkedSession: DirectorySession = {
      id: 'linked-1',
      metadata: linkedMetadata('owner-1', 'b1', 'linked-1'),
      time: { idle: 2 },
    };

    const deps: SweepDependencies = {
      ...f.deps,
      sessions: async () => [userSession, linkedSession],
      request: async () => ({ state: 'merged', headSha: initial.headSha }),
      archive: async () => {},
    };

    const candidates = await inspectWorktrees(deps);

    expect(candidates).toEqual([
      expect.objectContaining({
        directory: placement.directory,
        reference: '!7',
        state: 'merged',
        superseded: false,
        dirtyFiles: 1,
        hasLocalCommits: false,
        extraSessions: [{ sessionID: 'user-1', title: 'Stray session' }],
        linkedSessionIDs: ['linked-1'],
        reasons: ['dirty', 'user-sessions'],
        autoSafe: false,
        removable: true,
      }),
    ]);

    // Refuses non-Forgekeeper directories and delegates client archiving when unsupported.
    const removedResult = await removeWorktrees(
      {
        ...deps,
        archiveSession: async (id) => (id === 'user-1' ? 'unsupported' : 'archived'),
      },
      [placement.directory, main],
    );

    expect(removedResult).toEqual({
      removed: [placement.directory],
      archivedSessions: ['linked-1'],
      needsClientArchive: ['user-1'],
      sessionDirectories: {
        'user-1': placement.directory,
        'linked-1': placement.directory,
      },
      failed: [{ directory: main, reason: 'Not a Forgekeeper worktree for this project' }],
    });
    expect(f.removedCalls).toEqual([{ directory: placement.directory, force: true }]);
    expect(await f.claims.worktrees.list()).toEqual([]);
  });

  test('does not classify an open PR/MR worktree with unpushed local commits as superseded', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));

    // User creates a local commit ahead of request.headSha before pushing.
    writeFileSync(join(placement.directory, 'file'), 'ahead of remote\n');
    await git(placement.directory, 'commit', '--quiet', '-am', 'local ahead');

    const candidates = await inspectWorktrees({
      ...f.deps,
      request: async () => ({ state: 'opened', headSha: initial.headSha }),
      archive: async () => {},
    });

    expect(candidates).toEqual([]);
  });

  test('flags superseded worktrees on open PRs/MRs and refuses removal while a session is busy', async () => {
    const f = fixture();
    const initial = await request();
    const placement = await prepareWorktree(f.deps, initial, await f.lock('b1'));

    await f.claims.locks.release(lock('b1'));

    await git(main, 'switch', '--quiet', '--detach', 'feature');
    writeFileSync(join(main, 'file'), 'newer\n');
    await git(main, 'commit', '--quiet', '-am', 'newer');
    const newerSha = await head('HEAD');

    await git(main, 'switch', '--quiet', 'main');

    const busyDeps: SweepDependencies = {
      ...f.deps,
      sessions: async () => [{ id: 'busy-1', time: { idle: 1, busy: 5 } }],
      request: async () => ({ state: 'opened', headSha: newerSha }),
      archive: async () => {},
    };

    const candidates = await inspectWorktrees(busyDeps);

    expect(candidates).toEqual([
      expect.objectContaining({
        directory: placement.directory,
        state: 'opened',
        superseded: true,
        removable: false,
        reasons: ['superseded', 'busy', 'user-sessions'],
      }),
    ]);

    const result = await removeWorktrees(busyDeps, [placement.directory]);

    expect(result.removed).toEqual([]);
    expect(result.failed).toEqual([
      {
        directory: placement.directory,
        reason: 'A session is currently running in this worktree',
      },
    ]);
  });
});
