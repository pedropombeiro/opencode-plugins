import { describe, expect, test } from 'bun:test';
import {
  REFRESH_COOLDOWN_MS,
  runStartupSweep,
  SWEEP_STORE_PREFIX,
  type StartupSweepDependencies,
  type SweepSession,
  type SweepStorage,
} from './startup-sweep';
import { catalogFor, StatusForge } from './server-harness';
import { DEFAULT_TITLE_MARKS } from './target';

const mr = (iid: number) => `https://gitlab.com/group/project/-/merge_requests/${iid}`;
const issue = (iid: number) => `https://gitlab.com/group/project/-/issues/${iid}`;
const sweepKey = (dir = '/repo') => `${SWEEP_STORE_PREFIX}${encodeURIComponent(dir)}`;

function makeStorage(
  initial: [string, unknown][] = [],
  failures?: {
    get?: (key: string) => boolean;
    set?: (key: string) => boolean;
    scan?: (prefix: string) => boolean;
  },
) {
  const map = new Map<string, unknown>(initial);
  let scans = 0;
  let sets = 0;
  const storage = {
    get: async (key: string) => {
      if (failures?.get?.(key)) throw new Error(`get failed: ${key}`);
      return structuredClone(map.get(key));
    },
    set: async (key: string, value: unknown) => {
      sets++;
      if (failures?.set?.(key)) throw new Error(`set failed: ${key}`);
      map.set(key, structuredClone(value));
    },
    remove: async (key: string) => {
      map.delete(key);
    },
    scan: async ({ prefix, after }: { prefix: string; after?: string }) => {
      scans++;
      if (failures?.scan?.(prefix)) throw new Error(`scan failed: ${prefix}`);
      const keys = [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = after === undefined ? 0 : keys.indexOf(after) + 1;

      return {
        entries: keys.slice(start).map((key) => ({ key, value: structuredClone(map.get(key)) })),
      };
    },
  } as unknown as SweepStorage;

  return { map, storage, scans: () => scans, sets: () => sets };
}

function session(id: string, overrides: Partial<SweepSession> = {}): SweepSession {
  return {
    id,
    title: `Session ${id}`,
    location: { directory: '/repo' },
    time: {},
    ...overrides,
  };
}

describe('runStartupSweep', () => {
  test('exits in O(1) when marks match and forge refresh is disabled', async () => {
    const store = makeStorage([
      [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
      ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
    ]);
    let listCalls = 0;
    let getCalls = 0;

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      listSessions: async () => {
        listCalls++;
        return { data: [] };
      },
      getSession: async () => {
        getCalls++;
        return undefined;
      },
      updateTitle: async () => {},
      retireTargets: async () => 0,
      isClosing: () => false,
    });
    expect(store.scans()).toBe(0);
    expect(store.sets()).toBe(0);
    expect(listCalls).toBe(0);
    expect(getCalls).toBe(0);
  });

  test('pages through listSessions, renames only mismatched records including retired-only ones, and prunes stale checked entries', async () => {
    const customMarks = { active: '🔵', retired: '✅' };
    const store = makeStorage([
      [
        sweepKey(),
        {
          marks: DEFAULT_TITLE_MARKS,
          checked: { gone: 900, active: 900 },
        },
      ],
      ['sessions/active', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ['sessions/retired', { retired: [{ url: mr(2) }], prefix: '[✓ !2]' }],
      ['sessions/already', { targets: [{ url: mr(3) }], prefix: '[🔵 !3]' }],
      ['sessions/empty', {}],
      ['sessions/other-dir', { targets: [{ url: mr(4) }], prefix: '[○ !4]' }],
    ]);
    const pages: SweepSession[][] = [
      [
        session('active'),
        session('active'), // duplicate across pages is deduplicated
        session('retired'),
        session('archived', { time: { archived: 1 } }),
        session('child', { parentID: 'active' }),
        session('linked', { metadata: { forgekeeper: { ownerSessionID: 'active' } } }),
      ],
      [
        session('already'),
        session('empty'),
        session('unrecorded'),
        session('untitled', { title: '' }),
        session('other-dir', { location: { directory: '/elsewhere' } }),
      ],
    ];
    const renamed: string[] = [];
    let observedPrevious: unknown;

    await runStartupSweep({
      directory: '/repo',
      marks: customMarks,
      storage: store.storage,
      listSessions: async ({ cursor }) => {
        const index = cursor ? Number(cursor) : 0;

        return {
          data: pages[index],
          cursor: index + 1 < pages.length ? { next: String(index + 1) } : {},
        };
      },
      getSession: async () => undefined,
      updateTitle: async (id) => {
        renamed.push(id);
      },
      retireTargets: async () => 0,
      onPreviousMarks: (previous) => {
        observedPrevious = previous;
      },
      isClosing: () => false,
      now: () => 1_000,
    });

    expect(observedPrevious).toEqual(DEFAULT_TITLE_MARKS);
    expect(renamed).toEqual(['active', 'retired']);
    expect(store.map.get(sweepKey())).toEqual({
      marks: customMarks,
      checked: { active: 900 },
    });
  });

  test('in scan fallback mode skips records whose prefix already matches without calling getSession', async () => {
    const store = makeStorage([
      ['sessions/already', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ['sessions/stale', { targets: [{ url: mr(2) }], prefix: '[!2]' }],
      ['sessions/empty', {}],
    ]);
    const lookedUp: string[] = [];
    const renamed: string[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      getSession: async (id) => {
        lookedUp.push(id);
        return session(id);
      },
      updateTitle: async (id) => {
        renamed.push(id);
      },
      retireTargets: async () => 0,
      isClosing: () => false,
    });
    expect(lookedUp).toEqual(['stale']);
    expect(renamed).toEqual(['stale']);
    expect(store.map.get(sweepKey())).toEqual({ marks: DEFAULT_TITLE_MARKS });
  });

  test('caps forge refresh targets, deduplicates shared URLs, persists partial closed results, and skips cooldown sessions', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '1', { state: 'merged' });
    forge.set('group/project', '2');
    forge.failingLookups.add('group/project!3');
    forge.set('group/project', '4', { state: 'merged' });
    forge.issues.set('group/project#5', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });

    const store = makeStorage([
      [sweepKey(), { marks: DEFAULT_TITLE_MARKS, checked: { recent: 9_000 } }],
      ['sessions/recent', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ['sessions/newest', { targets: [{ url: mr(1) }, { url: mr(2) }], prefix: '[○ !1, !2]' }],
      ['sessions/partial', { targets: [{ url: mr(1) }, { url: mr(3) }], prefix: '[○ !1, !3]' }],
      ['sessions/overflow', { targets: [{ url: mr(4) }, { url: issue(5) }], prefix: '[○ !4, #5]' }],
      ['sessions/retired-only', { retired: [{ url: mr(1) }], prefix: '[✓ !1]' }],
    ]);
    const sessions = new Map<string, SweepSession>([
      ['recent', session('recent', { time: { updated: 500 } })],
      ['newest', session('newest', { time: { updated: 400 } })],
      ['partial', session('partial', { time: { updated: 300 } })],
      ['overflow', session('overflow', { time: { updated: 200 } })],
      ['retired-only', session('retired-only', { time: { updated: 100 } })],
    ]);
    const retiredCalls: { id: string; urls: string[] }[] = [];
    const notices: { targets: number; sessions: number }[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      listSessions: async () => ({ data: [...sessions.values()] }),
      getSession: async (id) => sessions.get(id),
      forges: catalogFor(forge),
      updateTitle: async () => {},
      retireTargets: async (id, urls) => {
        retiredCalls.push({ id, urls: [...urls] });
        return urls.size;
      },
      onRetired: (summary) => {
        notices.push(summary);
      },
      isClosing: () => false,
      now: () => 10_000,
      maxTargets: 3,
    });

    // Only 3 unique URLs (!1, !2, !3) were queried in one batch; overflow (!4, #5) stayed out of budget.
    expect(forge.stateLookups).toEqual([{ project: 'group/project', numbers: ['1', '2', '3'] }]);
    expect(forge.issueStateLookups).toEqual([]);
    // Both newest and partial retired !1; newest is stamped, partial is NOT stamped because !3 was unchecked.
    expect(retiredCalls).toEqual([
      { id: 'newest', urls: [mr(1)] },
      { id: 'partial', urls: [mr(1)] },
    ]);
    expect(notices).toEqual([{ targets: 2, sessions: 2 }]);
    expect(store.map.get(sweepKey())).toEqual({
      marks: DEFAULT_TITLE_MARKS,
      checked: { recent: 9_000, newest: 10_000 },
    });
  });

  test('defers retiring targets with unread inbox items, pending or open lifecycle records, or pending issue records', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '1', { state: 'merged' });
    forge.set('group/project', '2', { state: 'merged' });
    forge.set('group/project', '3', { state: 'merged' });
    forge.set('group/project', '4', { state: 'merged' });
    forge.set('group/project', '5', { state: 'merged' });
    forge.set('group/project', '6', { state: 'merged' });
    const ghLower = 'https://github.com/owner/repo/pull/7';
    const ghUpper = 'https://github.com/Owner/Repo/pull/7';
    const ghInboxLower = 'https://github.com/owner/repo/pull/8';
    const ghInboxUpper = 'https://github.com/Owner/Repo/pull/8';
    const ghForge = new StatusForge('github');

    ghForge.set('Owner/Repo', '7', { state: 'merged' });
    ghForge.set('Owner/Repo', '8', { state: 'merged' });
    const baseCatalog = catalogFor(forge);
    const catalog = {
      ...baseCatalog,
      kind: (host: string) =>
        host === 'github.com' ? ('github' as const) : baseCatalog.kind(host),
      forHost: (host: string, dir: string) =>
        host === 'github.com' ? ghForge : baseCatalog.forHost(host, dir),
    };

    const store = makeStorage([
      [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
      ['sessions/inbox', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ['sessions/open-lc', { targets: [{ url: mr(2) }], prefix: '[○ !2]' }],
      ['sessions/pending-lc', { targets: [{ url: mr(3) }], prefix: '[○ !3]' }],
      ['sessions/pending-issue', { targets: [{ url: mr(4) }], prefix: '[○ !4]' }],
      ['sessions/done-lc', { targets: [{ url: mr(5) }], prefix: '[○ !5]' }],
      ['sessions/read-inbox', { targets: [{ url: mr(6) }], prefix: '[○ !6]' }],
      ['sessions/gh-case-lc', { targets: [{ url: ghLower }], prefix: '[○ #7]' }],
      ['sessions/gh-case-inbox', { targets: [{ url: ghInboxLower }], prefix: '[○ #8]' }],
      [`status/lifecycle/open-lc/${encodeURIComponent(mr(2))}`, { state: 'opened', pending: [] }],
      [
        `status/lifecycle/pending-lc/${encodeURIComponent(mr(3))}`,
        { state: 'merged', pending: [{ kind: 'merged' }] },
      ],
      ['status/issues/pending-issue/item1', { merge: { url: mr(4) } }],
      [`status/lifecycle/done-lc/${encodeURIComponent(mr(5))}`, { state: 'merged', pending: [] }],
      // Malformed key and unrelated record are ignored cleanly.
      ['status/lifecycle/done-lc/%E0%A4%A', { state: 'opened', pending: [] }],
      ['status/lifecycle/done-lc/empty', undefined],
      [
        `status/lifecycle/gh-case-lc/${encodeURIComponent(ghUpper)}`,
        { url: ghUpper, state: 'opened', pending: [] },
      ],
    ]);
    const sessions = [
      'inbox',
      'open-lc',
      'pending-lc',
      'pending-issue',
      'done-lc',
      'read-inbox',
      'gh-case-lc',
      'gh-case-inbox',
    ].map((id) => session(id));
    const retiredCalls: { id: string; urls: string[] }[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      listSessions: async () => ({ data: sessions }),
      getSession: async () => undefined,
      forges: catalog,
      inboxItems: async () => [
        { sessionID: 'inbox', url: mr(1) },
        { sessionID: 'read-inbox', url: mr(6), read: true },
        { sessionID: 'gh-case-inbox', url: ghInboxUpper },
        { sessionID: 'other', url: 'not-a-forge-url' },
      ],
      updateTitle: async () => {},
      retireTargets: async (id, urls) => {
        retiredCalls.push({ id, urls: [...urls] });
        return urls.size;
      },
      isClosing: () => false,
      now: () => 50_000,
    });

    expect(retiredCalls.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'done-lc', urls: [mr(5)] },
      { id: 'read-inbox', urls: [mr(6)] },
    ]);
    // Deferred sessions remain unstamped so they retry once inbox/lifecycle clears.
    expect(store.map.get(sweepKey())).toEqual({
      marks: DEFAULT_TITLE_MARKS,
      checked: { 'done-lc': 50_000, 'read-inbox': 50_000 },
    });
  });

  test('supersedes an opened lifecycle baseline when watchLifecycle is false, while still blocking on pending events', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '1', { state: 'closed' });
    forge.set('group/project', '2', { state: 'closed' });
    const catalog = catalogFor(forge);
    const store = makeStorage([
      ['sessions/open-lc', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ['sessions/pending-lc', { targets: [{ url: mr(2) }], prefix: '[○ !2]' }],
      [`status/lifecycle/open-lc/${encodeURIComponent(mr(1))}`, { state: 'opened', pending: [] }],
      [
        `status/lifecycle/pending-lc/${encodeURIComponent(mr(2))}`,
        { state: 'opened', pending: [{ kind: 'merged' }] },
      ],
    ]);
    const retiredCalls: { id: string; urls: string[] }[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      listSessions: async () => ({ data: [session('open-lc'), session('pending-lc')] }),
      getSession: async () => undefined,
      forges: catalog,
      inboxItems: async () => [],
      watchLifecycle: false,
      updateTitle: async () => {},
      retireTargets: async (id, urls) => {
        retiredCalls.push({ id, urls: [...urls] });
        return urls.size;
      },
      isClosing: () => false,
      now: () => 50_000,
    });

    expect(retiredCalls).toEqual([{ id: 'open-lc', urls: [mr(1)] }]);
  });

  test('handles storage, list, scan, session, inbox, lifecycle, rename, retire, and notice errors without throwing or advancing marks prematurely', async () => {
    const baseDeps = (overrides: Partial<StartupSweepDependencies>): StartupSweepDependencies => ({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: makeStorage().storage,
      getSession: async () => session('one'),
      updateTitle: async () => {},
      retireTargets: async () => 0,
      isClosing: () => false,
      ...overrides,
    });

    // storage.get(sweepKey) fails
    await runStartupSweep(
      baseDeps({
        storage: makeStorage([], { get: (key) => key === sweepKey() }).storage,
      }),
    );

    // listSessions fails
    await runStartupSweep(
      baseDeps({
        listSessions: async () => {
          throw new Error('list failed');
        },
      }),
    );

    // storage.scan fails in fallback mode
    await runStartupSweep(
      baseDeps({
        storage: makeStorage([], { scan: () => true }).storage,
      }),
    );

    // storage.get('sessions/one') fails in list mode -> marks not advanced
    const listGetFail = makeStorage(
      [['sessions/one', { targets: [{ url: mr(1) }], prefix: '[!1]' }]],
      {
        get: (key) => key === 'sessions/one',
      },
    );

    await runStartupSweep(
      baseDeps({
        storage: listGetFail.storage,
        listSessions: async () => ({ data: [session('one')] }),
      }),
    );
    expect(listGetFail.map.get(sweepKey())).toBeUndefined();

    // getSession fails in scan fallback mode -> marks not advanced
    const fallbackGetFail = makeStorage([
      ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[!1]' }],
    ]);

    await runStartupSweep(
      baseDeps({
        storage: fallbackGetFail.storage,
        getSession: async () => {
          throw new Error('get failed');
        },
      }),
    );
    expect(fallbackGetFail.map.get(sweepKey())).toBeUndefined();

    // updateTitle fails -> marks not advanced
    const renameFail = makeStorage([
      ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[!1]' }],
    ]);

    await runStartupSweep(
      baseDeps({
        storage: renameFail.storage,
        updateTitle: async () => {
          throw new Error('rename failed');
        },
      }),
    );
    expect(renameFail.map.get(sweepKey())).toBeUndefined();

    // inboxItems, issue scan, lifecycle get, retireTargets, storage.set, and onRetired failures are swallowed
    const forge = new StatusForge();

    forge.set('group/project', '1', { state: 'merged' });
    const inboxFail = makeStorage([
      [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
      ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
    ]);

    await runStartupSweep(
      baseDeps({
        storage: inboxFail.storage,
        forges: catalogFor(forge),
        inboxItems: async () => {
          throw new Error('inbox failed');
        },
      }),
    );
    expect(inboxFail.map.get(sweepKey())).toEqual({ marks: DEFAULT_TITLE_MARKS });

    const issueScanFail = makeStorage(
      [
        [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
        ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ],
      { scan: (prefix) => prefix.startsWith('status/issues/') },
    );

    await runStartupSweep(
      baseDeps({
        storage: issueScanFail.storage,
        listSessions: async () => ({ data: [session('one')] }),
        forges: catalogFor(forge),
      }),
    );
    expect(issueScanFail.map.get(sweepKey())).toEqual({ marks: DEFAULT_TITLE_MARKS });

    const lifecycleScanFail = makeStorage(
      [
        [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
        ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ],
      { scan: (prefix) => prefix.startsWith('status/lifecycle/') },
    );

    await runStartupSweep(
      baseDeps({
        storage: lifecycleScanFail.storage,
        listSessions: async () => ({ data: [session('one')] }),
        forges: catalogFor(forge),
      }),
    );
    expect(lifecycleScanFail.map.get(sweepKey())).toEqual({ marks: DEFAULT_TITLE_MARKS });

    const retireFail = makeStorage(
      [
        [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
        ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ],
      { set: () => true },
    );

    await runStartupSweep(
      baseDeps({
        storage: retireFail.storage,
        listSessions: async () => ({ data: [session('one')] }),
        forges: catalogFor(forge),
        retireTargets: async () => {
          throw new Error('retire failed');
        },
      }),
    );

    const noticeFail = makeStorage(
      [
        [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
        ['sessions/one', { targets: [{ url: mr(1) }], prefix: '[○ !1]' }],
      ],
      { set: () => true },
    );

    await runStartupSweep(
      baseDeps({
        storage: noticeFail.storage,
        listSessions: async () => ({ data: [session('one')] }),
        forges: catalogFor(forge),
        retireTargets: async () => 1,
        onRetired: async () => {
          throw new Error('notice failed');
        },
      }),
    );
  });

  test('stops cleanly when closing becomes true mid-sweep and re-checks after cooldown expires', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '1');
    const store = makeStorage([['sessions/one', { targets: [{ url: mr(1) }], prefix: '[!1]' }]]);
    let closing = true;

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      forges: catalogFor(forge),
      getSession: async () => session('one'),
      updateTitle: async () => {},
      retireTargets: async () => 0,
      isClosing: () => closing,
      now: () => 1_000,
    });
    expect(store.map.get(sweepKey())).toBeUndefined();

    // Run once when open, then expire cooldown and retire after merge.
    closing = false;
    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      forges: catalogFor(forge),
      getSession: async () => session('one'),
      updateTitle: async () => {},
      retireTargets: async () => 0,
      isClosing: () => false,
      now: () => 1_000,
    });
    expect(forge.stateLookups).toHaveLength(1);
    expect(store.map.get(sweepKey())).toEqual({
      marks: DEFAULT_TITLE_MARKS,
      checked: { one: 1_000 },
    });

    forge.set('group/project', '1', { state: 'merged' });
    const retired: string[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      forges: catalogFor(forge),
      getSession: async () => session('one'),
      updateTitle: async () => {},
      retireTargets: async (id) => {
        retired.push(id);
        return 1;
      },
      isClosing: () => false,
      now: () => 1_000 + REFRESH_COOLDOWN_MS,
    });
    expect(forge.stateLookups).toHaveLength(2);
    expect(retired).toEqual(['one']);
  });

  test('skipRetire keeps explicitly skipped closed targets active and still records cooldown', async () => {
    const forge = new StatusForge();

    forge.issues.set('group/project#5', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });
    const store = makeStorage([
      [sweepKey(), { marks: DEFAULT_TITLE_MARKS }],
      ['sessions/one', { targets: [{ url: issue(5) }], prefix: '[○ #5]' }],
    ]);
    const retired: string[] = [];

    await runStartupSweep({
      directory: '/repo',
      marks: DEFAULT_TITLE_MARKS,
      storage: store.storage,
      forges: catalogFor(forge),
      getSession: async () => session('one'),
      skipRetire: (sessionID, url) => sessionID === 'one' && url === issue(5),
      updateTitle: async () => {},
      retireTargets: async (id) => {
        retired.push(id);
        return 1;
      },
      isClosing: () => false,
      now: () => 5_000,
    });
    expect(retired).toEqual([]);
    expect(store.map.get(sweepKey())).toEqual({
      marks: DEFAULT_TITLE_MARKS,
      checked: { one: 5_000 },
    });
  });
});
