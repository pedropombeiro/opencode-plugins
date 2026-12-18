import { describe, expect, test } from 'bun:test';
import type { Plugin } from '@opencode/plugin';
import type { ForgeCatalog } from './forges';
import type { CleanupProgress } from './rpc';
import type { WorktreeCleanupCandidate } from './session-cleanup';
import {
  buildStoredTargetsMap,
  missingSession,
  runSessionCleanupCandidates,
} from './status-server-helpers';

describe('missingSession', () => {
  test('matches SessionNotFound tags, Error messages, strings, and RPC failure messages', () => {
    expect(missingSession({ _tag: 'SessionNotFoundError' })).toBe(true);
    expect(missingSession({ _tag: 'Session.NotFoundError' })).toBe(true);
    expect(
      missingSession(
        Object.assign(new Error(''), { _tag: 'Session.NotFoundError', sessionID: 'ses_123' }),
      ),
    ).toBe(true);
    expect(missingSession(new Error('Session not found: ses_123'))).toBe(true);
    expect(missingSession('Session not found')).toBe(true);
    expect(missingSession({ type: 'rpc.internal', message: 'Session not found' })).toBe(true);
  });

  test('ignores unrelated objects even when nested fields mention session not found', () => {
    expect(missingSession({ status: 503, request: { title: 'Session not found' } })).toBe(false);
    expect(missingSession({ _tag: 'Project.NotFoundError' })).toBe(false);
    expect(missingSession(Object.create(null))).toBe(false);
    expect(missingSession(undefined)).toBe(false);
  });
});

describe('runSessionCleanupCandidates', () => {
  test('includes inspected Forgekeeper worktrees and reports worktrees progress phase', async () => {
    const progress: CleanupProgress[] = [];
    const worktree: WorktreeCleanupCandidate = {
      directory: '/worktrees/forgekeeper-gitlab-1-abcd1234',
      name: 'forgekeeper-gitlab-1-abcd1234',
      url: 'https://gitlab.com/team/project/-/merge_requests/1',
      reference: '!1',
      state: 'merged',
      superseded: false,
      dirtyFiles: 1,
      hasLocalCommits: false,
      extraSessions: [],
      linkedSessionIDs: [],
      reasons: ['dirty'],
      autoSafe: false,
      removable: true,
    };
    const ctx = {
      session: {
        list: async () => ({ data: [], cursor: {} }),
      },
      storage: {
        scan: async () => ({ entries: [], cursor: {} }),
        get: async () => undefined,
      },
    } as unknown as Plugin.Context;
    const forges: ForgeCatalog = {
      kinds: ['gitlab'],
      kind: () => undefined,
      forHost: () => undefined,
      projects: async () => [],
      repository: async () => ({ kind: 'none', reason: 'not used' }),
    };

    const result = await runSessionCleanupCandidates({
      ctx,
      projectID: 'proj',
      directory: '/repo',
      forges,
      scanID: 'scan-1',
      storedTargets: async () => [],
      inboxList: async () => ({ items: [], paused: false }),
      inspectWorktrees: async () => [worktree],
      cleanupProgress: (event) => progress.push(event),
    });

    expect(result.candidates).toEqual([]);
    expect(result.worktrees).toEqual([worktree]);
    expect(progress.some((event) => event.scanID === 'scan-1' && event.phase === 'worktrees')).toBe(
      true,
    );
  });
});

describe('buildStoredTargetsMap', () => {
  test('prefers active targets and falls back to retired targets when active targets are empty', () => {
    const active = { url: 'https://gitlab.com/team/project/-/merge_requests/1' };
    const retired = { url: 'https://gitlab.com/team/project/-/merge_requests/2' };
    const map = buildStoredTargetsMap([
      { key: 'sessions/both', value: { targets: [active], retired: [retired] } },
      { key: 'sessions/retired-only', value: { retired: [retired] } },
      { key: 'sessions/detached', value: {} },
    ]);

    expect(map.get('both')).toEqual([active]);
    expect(map.get('retired-only')).toEqual([retired]);
    expect(map.get('detached')).toEqual([]);
  });
});
