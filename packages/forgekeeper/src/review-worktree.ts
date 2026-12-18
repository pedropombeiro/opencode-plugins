// Runs review automation in a worktree when the owning session's checkout
// isn't at the PR/MR's head commit: finds or creates a worktree there, checks
// it before the turn, and removes the worktrees Forgekeeper created once their
// PR/MR is over and nothing in them would be lost.
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { errorMessage } from '../../_shared/src/index.ts';
import type { Exec } from './exec';
import {
  checkoutState,
  dirtyFileCount,
  fetchBranch,
  hasCommit,
  isAncestor,
  isClean,
  listWorktrees,
  localBranch,
  remoteFor,
  workingTreeDigest,
  type RepositoryLookup,
  type WorktreeEntry,
} from './git';
import { isBusy, linkedOwner, type DirectorySession } from './linked-session';
import { parseReference, requestNoun, traitsOf } from './forges';
import { Ineligible, type AutomationRecord } from './review-automation';
import type {
  CheckoutLock,
  createReviewClaims,
  RecordedWorktree,
  WorktreeIntent,
} from './review-claim';

type Claims = ReturnType<typeof createReviewClaims>;

// The source of a PR/MR's commits, and the commit its turn must run at.
export interface WorktreeRequest {
  url: string;
  host: string;
  iid: string;
  sourceProject: string;
  sourceBranch: string;
  headSha: string;
}

// A known local checkout that may belong to another repository.
export interface KnownCheckout {
  directory: string;
  projectID?: string;
}

// The worktree a turn runs in.
export interface WorktreePlacement {
  directory: string;
  created: boolean;
  // The OpenCode project ID of the repository containing `directory` when it
  // differs from the owning session's project, or `null` when unknown.
  projectID?: string | null;
  // The remote of the source project, for the push command.
  remote?: string;
  // Whether the worktree has a detached HEAD instead of the source branch.
  detached: boolean;
}

export interface WorktreeDependencies {
  exec: Exec;
  claims: Claims;
  projectID: string;
  // The owning session's checkout, whose repository the worktree shares by default.
  ownerDirectory: string;
  // Other known local checkouts to search when `ownerDirectory` does not have
  // a remote for the PR/MR's source project.
  checkouts?: () => Promise<readonly KnownCheckout[]>;
  worktree: {
    create: (input: {
      projectID: string;
      branch?: string;
      name?: string;
    }) => Promise<{ directory: string }>;
    list: (input: {
      projectID: string;
    }) => Promise<readonly { directory: string; strategy?: string }[]>;
    remove: (input: { projectID: string; directory: string; force: boolean }) => Promise<void>;
  };
  // Every non-archived session in the checkout, in its directory or below
  // it, including subagents, whose work in the checkout counts as much as
  // their parent's. Rejects when they can't all be read.
  sessions: (directory: string, projectID?: string) => Promise<DirectorySession[]>;
  // The checkout's branch and the source it pushes to.
  repository: (directory: string) => Promise<RepositoryLookup>;
  now: () => number;
}

// How long a recorded creation may take before cleanup looks for what it
// left, and how long a removal may take before another instance retries it.
export const CREATION_TIME = 60 * 60_000;
export const REMOVAL_TIME = 10 * 60_000;

// The name of the worktree Forgekeeper creates for a PR/MR. Its prefix
// names the PR/MR, and `creation`, random for each creation, sets it apart,
// so what a failed creation left is never confused with another worktree.
export function worktreeName(
  request: Pick<WorktreeRequest, 'sourceProject' | 'iid'>,
  creation: string,
) {
  const project = (request.sourceProject.split('/').at(-1) ?? 'project').replace(
    /[^A-Za-z0-9_.-]+/g,
    '-',
  );

  return `forgekeeper-${project}-${request.iid}-${creation}`;
}

// Whether OpenCode created the directory for the requested name, which it
// suffixes with a number when the directory exists.
const nameMatches = (directory: string, name: string) =>
  new RegExp(`^${name.replace(/[.]/g, '\\.')}(?:-\\d+)?$`).test(basename(directory));

// The path with symbolic links resolved, or as given when it doesn't exist.
function canonical(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

const within = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

// Whether a session at `location` works in the checkout at `root`: its
// directory is the checkout's or below it, but not in another checkout of
// the repository nested there. Both the paths as given and with symbolic
// links resolved count, so an alias never hides a session.
export function inCheckout(location: string, root: string, checkouts: readonly string[]) {
  const forms = (path: string) => [...new Set([resolve(path), canonical(path)])];
  const roots = forms(root);
  const nested = checkouts
    .flatMap(forms)
    .filter((other) => roots.some((path) => other !== path && within(other, path)));

  return forms(location).some(
    (path) =>
      roots.some((root) => within(path, root)) && !nested.some((other) => within(path, other)),
  );
}

async function git(run: Exec, directory: string, args: string[]) {
  const result = await run('git', args, directory);

  return result.code === 0;
}

interface ResolvedCheckout {
  directory: string;
  projectID?: string;
  remote?: string;
  entries: WorktreeEntry[];
  excludeTop?: string;
}

// Finds the local repository to prepare the worktree from: the owning
// session's checkout when it has a remote for the source project, otherwise a
// known local checkout with a matching remote, or the owning checkout when it
// already holds the head commit.
async function resolveCheckout(
  deps: WorktreeDependencies,
  request: WorktreeRequest,
): Promise<ResolvedCheckout> {
  const { exec, ownerDirectory } = deps;
  const project = { host: request.host, path: request.sourceProject };
  const owner = await checkoutState(exec, ownerDirectory);
  const ownerEntries = owner ? await listWorktrees(exec, ownerDirectory) : undefined;
  const ownerRemote = owner ? await remoteFor(exec, ownerDirectory, project) : undefined;

  if (owner && ownerRemote) {
    if (!ownerEntries) throw new Error("Could not read the repository's worktrees");

    return {
      directory: ownerDirectory,
      projectID: deps.projectID,
      remote: ownerRemote,
      entries: ownerEntries,
      excludeTop: owner.top,
    };
  }

  const seen = new Set<string>([canonical(owner?.top ?? ownerDirectory)]);
  let others: readonly KnownCheckout[] = [];

  try {
    others = (await deps.checkouts?.()) ?? [];
  } catch {
    // Ignore checkout discovery failures and fall back to the owning checkout.
  }

  let fallback: ResolvedCheckout | undefined;

  for (const candidate of others) {
    const key = canonical(candidate.directory);

    if (seen.has(key)) continue;
    seen.add(key);

    const remote = await remoteFor(exec, candidate.directory, project);

    if (!remote) continue;

    const entries = await listWorktrees(exec, candidate.directory);

    if (!entries) continue;

    const resolved: ResolvedCheckout = {
      directory: candidate.directory,
      ...(candidate.projectID ? { projectID: candidate.projectID } : {}),
      remote,
      entries,
      ...(owner ? { excludeTop: owner.top } : {}),
    };

    if (candidate.projectID) return resolved;

    fallback ??= resolved;
  }

  if (fallback) return fallback;

  if (owner && ownerEntries && (await hasCommit(exec, ownerDirectory, request.headSha))) {
    return {
      directory: ownerDirectory,
      projectID: deps.projectID,
      entries: ownerEntries,
      excludeTop: owner.top,
    };
  }

  throw new Ineligible(
    `The head commit is not available in ${ownerDirectory}, and no known local checkout has a remote for ${request.sourceProject}.`,
  );
}

// Finds or creates a worktree at the PR/MR's head commit, and locks it for
// the attempt. Rejects with `Ineligible` when the commit can't be had.
export async function prepareWorktree(
  deps: WorktreeDependencies,
  request: WorktreeRequest,
  holder: CheckoutLock,
): Promise<WorktreePlacement> {
  const { exec } = deps;
  const target = await resolveCheckout(deps, request);
  const { directory: repoDirectory, entries, remote, projectID: targetProjectID } = target;
  const projectOverride =
    targetProjectID === deps.projectID ? {} : { projectID: targetProjectID ?? null };

  if (remote && !(await hasCommit(exec, repoDirectory, request.headSha))) {
    await fetchBranch(exec, repoDirectory, remote, request.sourceBranch);
    if (!(await hasCommit(exec, repoDirectory, request.headSha)))
      throw new Ineligible(
        `The head commit isn't available in ${repoDirectory}, even after fetching ${request.sourceBranch} from ${remote}.`,
      );
  }

  const created = (await deps.claims.worktrees.list()).filter(
    (row): row is RecordedWorktree => row.state === 'ready',
  );
  const ours = (entry: WorktreeEntry) =>
    created.some((row) => row.directory === entry.directory && row.url === request.url);
  const usable = entries.filter(
    (entry) =>
      !entry.unusable && entry.directory !== target.excludeTop && entry.head === request.headSha,
  );
  // Forgekeeper's own worktree for the PR/MR first, even with the changes an
  // earlier batch left, then any other clean one on the branch or detached.
  const candidates = [
    ...usable.filter((entry) => ours(entry)),
    ...usable.filter(
      (entry) => !ours(entry) && (!entry.branch || entry.branch === request.sourceBranch),
    ),
  ];

  for (const entry of candidates) {
    if (!(await deps.claims.locks.acquire(entry.directory, holder))) continue;
    // Checked while the attempt holds the worktree, so no other attempt
    // changes it in between: its branch pushes to the source branch of the
    // source project, and no one else uses it or left changes there.
    const refusal =
      (await worktreeMismatch(exec, deps.repository, entry.directory, request)) ??
      (await worktreeAdmission(deps, entry.directory, request.url, undefined, targetProjectID));

    if (refusal) {
      await deps.claims.locks.release(holder);
      continue;
    }

    const createdByUs = await ownedFor(deps.claims, entry.directory, request.url);

    if (createdByUs) {
      await recordKnownHead(deps.claims, entry.directory, request.headSha);
    }

    return {
      directory: entry.directory,
      created: createdByUs,
      ...projectOverride,
      ...(remote ? { remote } : {}),
      detached: !entry.branch,
    };
  }

  const advanced = await advanceOwnedWorktree(
    deps,
    request,
    holder,
    entries,
    created,
    target.excludeTop,
    remote,
    targetProjectID,
  );

  if (advanced) return { ...advanced, ...projectOverride };

  if (!targetProjectID)
    throw new Ineligible(
      `Found a checkout for ${request.sourceProject} at ${repoDirectory}, but its OpenCode project is unknown, so Forgekeeper cannot create a worktree there.`,
    );

  const createdPlacement = await createWorktree(
    deps,
    request,
    holder,
    entries,
    remote,
    targetProjectID,
  );

  return { ...createdPlacement, ...projectOverride };
}

async function recordKnownHead(claims: Claims, directory: string, headSha: string): Promise<void> {
  const row = await claims.worktrees.read(directory);

  if (row?.state !== 'ready') return;

  const existing = row.knownHeads ?? [];

  if (existing.includes(headSha)) return;

  await claims.worktrees.save({ ...row, knownHeads: [...existing, headSha] }, row);
}

// Reuses an existing clean, idle Forgekeeper worktree for the same PR/MR at an
// older commit by detaching it to the new head commit instead of creating a
// duplicate worktree.
async function advanceOwnedWorktree(
  deps: WorktreeDependencies,
  request: WorktreeRequest,
  holder: CheckoutLock,
  entries: WorktreeEntry[],
  created: readonly RecordedWorktree[],
  ownerTop: string | undefined,
  remote: string | undefined,
  projectID: string | undefined,
): Promise<WorktreePlacement | undefined> {
  const { exec, claims } = deps;
  const reusable = entries.filter(
    (entry) =>
      !entry.unusable &&
      entry.directory !== ownerTop &&
      entry.head !== request.headSha &&
      created.some((row) => row.directory === entry.directory && row.url === request.url),
  );

  if (reusable.length === 0) return undefined;

  let attemptsCache: AutomationRecord[] | undefined;
  const getAttempts = async () => (attemptsCache ??= await claims.records.list());

  for (const entry of reusable) {
    if (!(await claims.locks.acquire(entry.directory, holder))) continue;
    try {
      const row = await claims.worktrees.read(entry.directory);

      if (row?.state !== 'ready' || row.url !== request.url) {
        await claims.locks.release(holder);
        continue;
      }

      const sessions = await deps.sessions(entry.directory, projectID);

      if (sessions.some(isBusy) || sessions.some((session) => !linkedTree(session, sessions))) {
        await claims.locks.release(holder);
        continue;
      }

      if (!(await isClean(exec, entry.directory))) {
        await claims.locks.release(holder);
        continue;
      }

      const state = await checkoutState(exec, entry.directory);

      if (!state) {
        await claims.locks.release(holder);
        continue;
      }

      // Verify the worktree has a remote for the source project before mutating HEAD.
      const worktreeRemote = await remoteFor(exec, entry.directory, {
        host: request.host,
        path: request.sourceProject,
      });

      if (!worktreeRemote) {
        await claims.locks.release(holder);
        continue;
      }

      const known = await knownHeadsFor(row, getAttempts);

      if (
        !known.has(state.head) &&
        !(await isAncestor(exec, entry.directory, state.head, request.headSha))
      ) {
        await claims.locks.release(holder);
        continue;
      }

      if (!(await git(exec, entry.directory, ['switch', '--detach', request.headSha]))) {
        await claims.locks.release(holder);
        continue;
      }

      const otherEntries = entries.filter((other) => other.directory !== entry.directory);
      const detached = !(await switchToBranch(
        deps,
        entry.directory,
        request,
        otherEntries,
        remote,
      ));

      if (await worktreeMismatch(exec, deps.repository, entry.directory, request)) {
        await claims.locks.release(holder);
        continue;
      }

      const nextHeads = [...new Set([...known, request.headSha])];
      const updated: RecordedWorktree = {
        ...row,
        knownHeads: nextHeads,
        preparedDiffHash: '',
        activeAttempt: undefined,
        externalChanges: false,
      };

      if (!(await claims.worktrees.save(updated, row))) {
        await claims.locks.release(holder);
        continue;
      }

      return {
        directory: entry.directory,
        created: true,
        ...(remote ? { remote } : {}),
        detached,
      };
    } catch {
      await claims.locks.release(holder);
    }
  }

  return undefined;
}

// Records whether unexpected (non-Forgekeeper) dirty changes appeared before a
// linked turn starts, and clears `preparedDiffHash` while the turn is in flight
// so a prior turn's digest cannot be matched if this turn is interrupted. Once
// `externalChanges` is latched, automatic force-removal stays disabled.
export async function recordWorktreeTurnStart(
  deps: Pick<WorktreeDependencies, 'exec' | 'claims'>,
  directory: string,
  attemptKey: string,
): Promise<void> {
  const row = await deps.claims.worktrees.read(directory);

  if (row?.state !== 'ready' || row.externalChanges) return;
  if (row.activeAttempt === attemptKey) return;

  const digest = await workingTreeDigest(deps.exec, directory);
  const expected = row.preparedDiffHash ?? '';

  if (digest === undefined || (digest !== '' && digest !== expected)) {
    const updated: RecordedWorktree = {
      ...row,
      externalChanges: true,
      preparedDiffHash: undefined,
      activeAttempt: undefined,
    };

    await deps.claims.worktrees.save(updated, row);
    return;
  }

  const updated: RecordedWorktree = {
    ...row,
    preparedDiffHash: undefined,
    activeAttempt: attemptKey,
  };

  await deps.claims.worktrees.save(updated, row);
}

// Snapshots the working tree digest left by a started linked turn (verified by
// matching `activeAttempt`) so sweepWorktrees can safely force-remove untouched
// prepared fixes once the PR/MR merges or closes.
export async function recordWorktreeTurnEnd(
  deps: Pick<WorktreeDependencies, 'exec' | 'claims'>,
  directory: string,
  attemptKey: string,
): Promise<void> {
  const row = await deps.claims.worktrees.read(directory);

  if (row?.state !== 'ready' || row.externalChanges || row.activeAttempt !== attemptKey) return;

  const digest = await workingTreeDigest(deps.exec, directory);
  const updated: RecordedWorktree = {
    ...row,
    preparedDiffHash: digest,
    activeAttempt: undefined,
  };

  await deps.claims.worktrees.save(updated, row);
}

// Whether Forgekeeper created the worktree for the PR/MR, so changes there
// are an earlier batch's.
async function ownedFor(claims: Claims, directory: string, url: string) {
  const row = await claims.worktrees.read(directory);

  return row?.state === 'ready' && row.url === url;
}

// Why the attempt can't run in the worktree now, or undefined when it can:
// another session there, other than `except`, such as the linked session
// about to run there, is running, or it has uncommitted changes, which only
// Forgekeeper's own worktree for the same PR/MR may keep.
export async function worktreeAdmission(
  deps: Pick<WorktreeDependencies, 'exec' | 'claims' | 'sessions'>,
  directory: string,
  url: string,
  except?: string,
  projectID?: string,
): Promise<string | undefined> {
  const sessions = await deps.sessions(directory, projectID);

  if (sessions.some((session) => session.id !== except && isBusy(session)))
    return `Another session is running in ${directory}`;

  if (!(await ownedFor(deps.claims, directory, url)) && !(await isClean(deps.exec, directory)))
    return `${directory} has uncommitted changes that this task didn't make`;

  return undefined;
}

async function createWorktree(
  deps: WorktreeDependencies,
  request: WorktreeRequest,
  holder: CheckoutLock,
  entries: WorktreeEntry[],
  remote: string | undefined,
  projectID: string,
): Promise<WorktreePlacement> {
  const { exec, claims } = deps;
  const creation = randomBytes(4).toString('hex');
  const name = worktreeName(request, creation);
  const at = deps.now();
  const intent: WorktreeIntent = {
    key: `intent:${name}`,
    name,
    url: request.url,
    projectID,
    state: 'creating',
    at,
    creation,
    knownHeads: [request.headSha],
    preparedDiffHash: '',
  };

  if (!(await claims.worktrees.save(intent)))
    throw new Error('Another instance is creating this worktree');
  const before = new Set((await deps.worktree.list({ projectID })).map((entry) => entry.directory));
  let directory: string;

  try {
    directory = (await deps.worktree.create({ projectID, branch: request.headSha, name }))
      .directory;
  } catch (error) {
    // A start command can fail after the worktree exists. The requested
    // name is this creation's alone, so what appeared under it is the one
    // it made.
    const after = await deps.worktree.list({ projectID }).catch(() => undefined);
    const left = (after ?? []).filter(
      (entry) =>
        entry.strategy && !before.has(entry.directory) && nameMatches(entry.directory, name),
    );

    if (after)
      await claims.worktrees.replace(
        intent,
        left.map((entry) => ({
          ...intent,
          key: entry.directory,
          directory: entry.directory,
          state: 'ready' as const,
        })),
      );
    throw error;
  }

  const [recorded] =
    (await claims.worktrees.replace(intent, [
      { ...intent, key: directory, directory, state: 'ready' },
    ])) ?? [];

  if (!recorded) throw new Error('The new worktree is recorded for another creation already');
  // Fails once the attempt ended during the creation, such as when its
  // owning session was deleted. The worktree stays recorded for cleanup.
  if (!(await claims.locks.acquire(directory, holder)))
    throw new Error('The attempt ended, or another took the new worktree, while it was created');
  const state = await checkoutState(exec, directory);

  if (!state)
    throw new Error(
      'The configured OpenCode worktree strategy did not create a compatible Git checkout',
    );
  if (state?.head !== request.headSha)
    throw new Error(
      `The new worktree isn't at the ${requestNoun(parseReference(request.url)?.ref.forge)}'s head commit`,
    );
  const detached = !(await switchToBranch(deps, directory, request, entries, remote));

  return { directory, created: true, ...(remote ? { remote } : {}), detached };
}

// Puts the new, detached worktree on the source branch when that changes no
// branch, and the branch pushes to the source project: the local branch is
// at the head commit and checked out nowhere, or there is none yet. Returns
// whether it did.
async function switchToBranch(
  deps: WorktreeDependencies,
  directory: string,
  request: WorktreeRequest,
  entries: WorktreeEntry[],
  remote: string | undefined,
): Promise<boolean> {
  const { exec } = deps;
  const branch = request.sourceBranch;

  if (entries.some((entry) => entry.branch === branch)) return false;

  const local = await localBranch(exec, directory, branch);

  if (local) {
    if (local !== request.headSha || !(await git(exec, directory, ['switch', branch])))
      return false;
  } else {
    if (!remote || !(await git(exec, directory, ['switch', '--create', branch]))) return false;

    await git(exec, directory, ['config', `branch.${branch}.remote`, remote]);
    await git(exec, directory, ['config', `branch.${branch}.merge`, `refs/heads/${branch}`]);
  }

  // A same-named branch of another fork, say, pushes elsewhere, so the
  // worktree stays detached, with the source project's remote to push to.
  if (!(await worktreeMismatch(exec, deps.repository, directory, request))) return true;

  if (!(await git(exec, directory, ['switch', '--detach', request.headSha])))
    throw new Error(
      `The new worktree's branch isn't the ${requestNoun(parseReference(request.url)?.ref.forge)}'s source branch`,
    );
  return false;
}

// Why the worktree can't run the turn now, or undefined when it can: it's at
// the head commit, on the source branch of the source project or detached
// with a remote for it.
export async function worktreeMismatch(
  exec: Exec,
  repository: (directory: string) => Promise<RepositoryLookup>,
  directory: string,
  request: WorktreeRequest,
): Promise<string | undefined> {
  const noun = requestNoun(parseReference(request.url)?.ref.forge);
  const state = await checkoutState(exec, directory);

  if (!state) return "The worktree isn't a Git checkout anymore";
  if (state.head !== request.headSha) return `The worktree isn't at the ${noun}'s head commit`;

  if (!state.branch) {
    const remote = await remoteFor(exec, directory, {
      host: request.host,
      path: request.sourceProject,
    });

    return remote ? undefined : `No remote of the worktree points to ${request.sourceProject}`;
  }

  const lookup = await repository(directory);

  if (
    lookup.kind !== 'repository' ||
    lookup.repository.source.host !== request.host ||
    lookup.repository.source.path !== request.sourceProject ||
    lookup.repository.sourceBranch !== request.sourceBranch
  )
    return `The worktree's branch isn't the ${noun}'s source branch`;

  return undefined;
}

export type WorktreeBlockReason =
  'dirty' | 'local-commits' | 'user-sessions' | 'busy' | 'superseded';

export interface WorktreeCleanupCandidate {
  directory: string;
  name: string;
  url: string;
  reference: string;
  state: 'merged' | 'closed' | 'opened';
  superseded: boolean;
  dirtyFiles: number;
  hasLocalCommits: boolean;
  extraSessions: { sessionID: string; title?: string }[];
  linkedSessionIDs: string[];
  reasons: WorktreeBlockReason[];
  autoSafe: boolean;
  removable: boolean;
}

export interface WorktreeCleanupFailure {
  directory: string;
  reason: string;
}

export interface WorktreeCleanupResult {
  removed: string[];
  archivedSessions: string[];
  needsClientArchive?: string[];
  sessionDirectories?: Record<string, string>;
  failed: WorktreeCleanupFailure[];
}

export interface SweepDependencies extends WorktreeDependencies {
  // The PR/MR, or undefined when it can't be read.
  request: (url: string) => Promise<{ state: string; headSha?: string } | undefined>;
  archive: (sessionID: string) => Promise<void>;
  // Optional archive callback that distinguishes whether server-side archiving
  // is supported (used during interactive `/forge-cleanup`).
  archiveSession?: (sessionID: string) => Promise<'archived' | 'unsupported' | void>;
}

// Resolves all commit SHAs Forgekeeper itself checked out or ran attempts on in
// `row`, unioning `row.knownHeads` with recorded attempt heads for the same
// worktree directory.
async function knownHeadsFor(
  row: RecordedWorktree,
  getAttempts: () => Promise<AutomationRecord[]>,
): Promise<Set<string>> {
  const heads = new Set<string>(row.knownHeads ?? []);
  const attempts = await getAttempts();

  for (const record of attempts) {
    const execution = record.execution;

    if (
      execution?.provider === 'local-worktree' &&
      execution.state.directory === row.directory &&
      typeof execution.head === 'string'
    ) {
      heads.add(execution.head);
    }
  }

  return heads;
}

async function hasUnmergedLocalCommits(
  exec: Exec,
  directory: string,
  head: string,
  knownHeads: ReadonlySet<string>,
  targetHeadSha: string | undefined,
): Promise<boolean> {
  if (knownHeads.has(head)) return false;
  if (!targetHeadSha) return true;

  return !(await isAncestor(exec, directory, head, targetHeadSha));
}

async function matchesPreparedDiff(exec: Exec, row: RecordedWorktree): Promise<boolean> {
  if (row.externalChanges || !row.preparedDiffHash) return false;

  const digest = await workingTreeDigest(exec, row.directory);

  return digest === row.preparedDiffHash;
}

// Removes the worktrees Forgekeeper created once their PR/MR merged or
// closed, and nothing in them would be lost: no external uncommitted changes,
// no commits beyond Forgekeeper's checked-out or PR/MR commits, and no session
// using it other than Forgekeeper's linked ones and their subagents, which it
// archives. Cleanup reserves a worktree before it checks it, which fails while
// an attempt holds it, and keeps any attempt from taking it until the removal
// ends.
export async function sweepWorktrees(deps: SweepDependencies): Promise<string[]> {
  const { claims, projectID } = deps;
  const removed: string[] = [];
  const rows = (await claims.worktrees.list()).filter((row) => row.projectID === projectID);
  const entries = await listWorktrees(deps.exec, deps.ownerDirectory);

  if (!entries) return removed;

  let attemptsCache: AutomationRecord[] | undefined;
  const getAttempts = async () => (attemptsCache ??= await claims.records.list());

  for (const row of rows) {
    if (row.state === 'creating') {
      await adoptLeftovers(deps, row, rows);
      continue;
    }

    // Another cleanup may still be removing it.
    if (row.state === 'removing' && deps.now() - row.at < REMOVAL_TIME) continue;
    if (!entries.some((entry) => entry.directory === row.directory)) {
      if (row.state === 'removing') await claims.worktrees.completeRemoval(row);
      else await claims.worktrees.remove(row);
      continue;
    }

    const request = await deps.request(row.url).catch(() => undefined);

    if (!request || request.state === 'opened') continue;
    const removing = await claims.worktrees.reserveRemoval(row, deps.now());

    if (!removing) continue;
    const check = await removable(deps, row, request.headSha, getAttempts).catch(() => undefined);

    if (!check) {
      await claims.worktrees.cancelRemoval(removing);
      continue;
    }

    try {
      // Without force, OpenCode refuses a worktree that changed since; force is
      // only used when the working tree digest still matches Forgekeeper's own
      // untouched prepared diff.
      await deps.worktree.remove({ projectID, directory: row.directory, force: check.force });
    } catch {
      await claims.worktrees.cancelRemoval(removing);
      continue;
    }

    await claims.worktrees.completeRemoval(removing);
    for (const session of check.linked) await deps.archive(session.id).catch(() => {});
    removed.push(row.directory);
  }

  return removed;
}

// The linked root sessions to archive and whether force-removal is justified
// when the worktree can be removed, or undefined while it can't.
async function removable(
  deps: SweepDependencies,
  row: RecordedWorktree,
  headSha: string | undefined,
  getAttempts: () => Promise<AutomationRecord[]>,
): Promise<{ linked: DirectorySession[]; force: boolean } | undefined> {
  const { directory } = row;
  const sessions = await deps.sessions(directory, deps.projectID);

  if (sessions.some(isBusy) || sessions.some((session) => !linkedTree(session, sessions)))
    return undefined;

  const state = await checkoutState(deps.exec, directory);

  if (!state) return undefined;

  const known = await knownHeadsFor(row, getAttempts);

  if (await hasUnmergedLocalCommits(deps.exec, directory, state.head, known, headSha))
    return undefined;

  const linked = sessions.filter((session) => !session.parentID);

  if (await isClean(deps.exec, directory)) return { linked, force: false };
  if (await matchesPreparedDiff(deps.exec, row)) return { linked, force: true };

  return undefined;
}

function worktreeReference(row: RecordedWorktree): string {
  const parsed = parseReference(row.url);

  return parsed ? traitsOf(parsed.ref).reference(parsed.ref.iid) : row.name;
}

// Inspects Forgekeeper-created worktrees for the project and returns those
// whose PR/MR is merged/closed or superseded by a newer head commit, along
// with the exact reasons automatic sweep kept them (if any).
export async function inspectWorktrees(
  deps: SweepDependencies,
): Promise<WorktreeCleanupCandidate[]> {
  const { claims, projectID } = deps;
  const rows = (await claims.worktrees.list()).filter(
    (row): row is RecordedWorktree => row.projectID === projectID && row.state !== 'creating',
  );

  if (rows.length === 0) return [];

  const entries = await listWorktrees(deps.exec, deps.ownerDirectory);

  if (!entries) return [];

  let attemptsCache: AutomationRecord[] | undefined;
  const getAttempts = async () => (attemptsCache ??= await claims.records.list());
  const candidates: WorktreeCleanupCandidate[] = [];

  for (const row of rows) {
    if (!entries.some((entry) => entry.directory === row.directory)) continue;
    const request = await deps.request(row.url).catch(() => undefined);

    if (!request) continue;
    const state = await checkoutState(deps.exec, row.directory);

    if (!state) continue;
    let mrState: 'merged' | 'closed' | 'opened' = 'opened';

    if (request.state === 'merged') mrState = 'merged';
    else if (request.state === 'closed') mrState = 'closed';
    const superseded =
      mrState === 'opened' &&
      Boolean(request.headSha) &&
      state.head !== request.headSha &&
      !(await isAncestor(deps.exec, row.directory, request.headSha!, state.head));

    if (mrState === 'opened' && !superseded) continue;

    const sessions = await deps.sessions(row.directory, deps.projectID).catch(() => undefined);
    const locked = await claims.locks.active(row.directory);
    const removingActive = row.state === 'removing' && deps.now() - row.at < REMOVAL_TIME;
    const busy = sessions === undefined || sessions.some(isBusy) || locked || removingActive;

    const dirtyCount = await dirtyFileCount(deps.exec, row.directory);
    const dirtyFiles = dirtyCount ?? 0;
    const clean = dirtyCount === 0;
    const known = await knownHeadsFor(row, getAttempts);
    const hasLocalCommits = await hasUnmergedLocalCommits(
      deps.exec,
      row.directory,
      state.head,
      known,
      request.headSha,
    );
    const allSessions = sessions ?? [];
    const hasNonLinked = allSessions.some((session) => !linkedTree(session, allSessions));
    const extraSessions = allSessions
      .filter((session) => !session.parentID && !linkedOwner(session))
      .map((session) => ({
        sessionID: session.id,
        ...(session.title ? { title: session.title } : {}),
      }));
    const linkedSessionIDs = allSessions
      .filter((session) => !session.parentID && Boolean(linkedOwner(session)))
      .map((session) => session.id);

    const preparedMatch = clean ? false : await matchesPreparedDiff(deps.exec, row);
    const autoSafe =
      mrState !== 'opened' &&
      !busy &&
      !hasLocalCommits &&
      !hasNonLinked &&
      (clean || preparedMatch);

    const reasons: WorktreeBlockReason[] = [];

    if (superseded) reasons.push('superseded');
    if (busy) reasons.push('busy');
    if (!clean) reasons.push('dirty');
    if (hasLocalCommits) reasons.push('local-commits');
    if (hasNonLinked) reasons.push('user-sessions');

    candidates.push({
      directory: row.directory,
      name: row.name,
      url: row.url,
      reference: worktreeReference(row),
      state: mrState,
      superseded,
      dirtyFiles,
      hasLocalCommits,
      extraSessions,
      linkedSessionIDs,
      reasons,
      autoSafe,
      removable: !busy,
    });
  }

  return candidates;
}

// Explicitly removes the named Forgekeeper-created worktrees (with force: true
// after user confirmation) and archives every non-archived root session inside
// them. Refuses any directory not recorded by Forgekeeper for this project, or
// currently busy/locked.
export async function removeWorktrees(
  deps: SweepDependencies,
  directories: readonly string[],
): Promise<WorktreeCleanupResult> {
  const { claims, projectID } = deps;
  const removed: string[] = [];
  const archivedSessions: string[] = [];
  const needsClientArchive: string[] = [];
  const sessionDirectories: Record<string, string> = {};
  const failed: WorktreeCleanupFailure[] = [];
  const entries = await listWorktrees(deps.exec, deps.ownerDirectory);
  const unique = [...new Set(directories)];

  for (const directory of unique) {
    const row = await claims.worktrees.read(directory);

    if (!row || row.state === 'creating' || row.projectID !== projectID) {
      failed.push({ directory, reason: 'Not a Forgekeeper worktree for this project' });
      continue;
    }

    const removing = await claims.worktrees.reserveRemoval(row, deps.now());

    if (!removing) {
      failed.push({ directory, reason: 'Worktree is currently in use' });
      continue;
    }

    const sessions = await deps.sessions(directory, deps.projectID).catch(() => undefined);

    if (!sessions) {
      await claims.worktrees.cancelRemoval(removing);
      failed.push({ directory, reason: 'Could not inspect sessions in worktree' });
      continue;
    }

    if (sessions.some(isBusy)) {
      await claims.worktrees.cancelRemoval(removing);
      failed.push({ directory, reason: 'A session is currently running in this worktree' });
      continue;
    }

    const stillPresent = entries ? entries.some((entry) => entry.directory === directory) : true;

    if (stillPresent) {
      try {
        await deps.worktree.remove({ projectID, directory, force: true });
      } catch (error) {
        await claims.worktrees.cancelRemoval(removing);
        failed.push({ directory, reason: errorMessage(error) });
        continue;
      }
    }

    await claims.worktrees.completeRemoval(removing);
    const roots = sessions.filter((session) => !session.parentID);

    for (const session of roots) {
      sessionDirectories[session.id] = session.directory ?? directory;
      if (deps.archiveSession) {
        const outcome = await deps.archiveSession(session.id).catch(() => undefined);

        if (outcome === 'unsupported') needsClientArchive.push(session.id);
        else archivedSessions.push(session.id);
      } else {
        await deps.archive(session.id).catch(() => {});
        archivedSessions.push(session.id);
      }
    }

    removed.push(directory);
  }

  return {
    removed,
    archivedSessions,
    ...(needsClientArchive.length > 0 ? { needsClientArchive } : {}),
    ...(Object.keys(sessionDirectories).length > 0 ? { sessionDirectories } : {}),
    failed,
  };
}

// Whether the session is a linked one or a subagent of one: its root,
// among `sessions`, is linked.
function linkedTree(session: DirectorySession, sessions: readonly DirectorySession[]) {
  const byID = new Map(sessions.map((entry) => [entry.id, entry]));
  let current: DirectorySession | undefined = session;

  for (let depth = 0; current?.parentID && depth < sessions.length; depth++)
    current = byID.get(current.parentID);
  return !!current && !current.parentID && !!linkedOwner(current);
}

// Records the worktree that a creation interrupted by a crash left, if any:
// one OpenCode lists under the requested name, which holds the creation's
// random part. An intent without one, from an earlier version, names
// nothing only its creation could have made, so it's dropped, and whatever
// it left is never removed.
async function adoptLeftovers(
  deps: SweepDependencies,
  intent: WorktreeIntent,
  rows: readonly (WorktreeIntent | RecordedWorktree)[],
) {
  if (deps.now() - intent.at < CREATION_TIME) return;

  const listed = await deps.worktree.list({ projectID: deps.projectID }).catch(() => undefined);

  if (!listed) return;

  const known = new Set(rows.map((row) => row.directory));
  const left = intent.creation
    ? listed.filter(
        (entry) =>
          entry.strategy &&
          !known.has(entry.directory) &&
          nameMatches(entry.directory, intent.name),
      )
    : [];

  await deps.claims.worktrees.replace(
    intent,
    left.map((entry) => ({
      ...intent,
      key: entry.directory,
      directory: entry.directory,
      state: 'ready' as const,
    })),
  );
}
