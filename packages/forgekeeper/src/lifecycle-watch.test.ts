import { describe, expect, test } from 'bun:test';
import { settledFeedback } from './feedback-cleanup';
import type { GitHubPullRequest, GitLabMergeRequest, ReviewRequest } from './forge';
import {
  createLifecycleWatcher,
  observe,
  unchanged,
  MAX_SEEN_FAILURES,
  UNLISTED_FAILURE,
  type LifecycleEvent,
  type LifecycleRecord,
} from './lifecycle-watch';
import type { Lookup } from './store';

const mr = (iid: string, overrides: Partial<GitLabMergeRequest> = {}): ReviewRequest =>
  ({
    forge: 'gitlab',
    iid,
    url: `https://gitlab.com/g/p/-/merge_requests/${iid}`,
    state: 'opened',
    conflicts: false,
    conflictsKnown: true,
    awaitingReviewers: [],
    targetProject: 'g/p',
    targetBranch: 'main',
    sourceProject: 'g/p',
    sourceBranch: `branch-${iid}`,
    ...overrides,
  }) as ReviewRequest;

const reference = (request: ReviewRequest) => `!${request.iid}`;

// Runs lookups through `observe` in order, as the watcher stores them.
function run(...lookups: ReviewRequest[][]) {
  let records = new Map<string, LifecycleRecord>();
  let at = 0;

  for (const requests of lookups) {
    const next = observe('one', requests, records, reference, ++at);

    records = new Map([...records, ...next.map((record) => [record.url, record] as const)]);
  }

  return records;
}

const events = (records: Map<string, LifecycleRecord>) =>
  [...records.values()].flatMap((record) => record.pending.map((event) => event.id));

describe('observe', () => {
  test('does not announce cancelled checks or cancellations followed by a pending rerun', () => {
    const pipeline = {
      id: 'sha',
      status: 'CANCELLED',
      label: '1 check cancelled',
      failedJobs: [],
      failedJobsComplete: true,
    };
    const records = run(
      [mr('1')],
      [mr('1', { pipeline })],
      [
        mr('1', {
          pipeline: { ...pipeline, status: 'PENDING', label: '1 check cancelled, 1 check pending' },
        }),
      ],
    );

    expect(events(records)).toEqual([]);
  });

  test('records the first lookup without events, so nothing old is announced', () => {
    const records = run([mr('1', { conflicts: true }), mr('2', { state: 'merged' })]);

    expect(events(records)).toEqual([]);
    expect(records.get(mr('1').url)).toMatchObject({ conflicts: true, cycles: 0, pending: [] });
  });

  test('announces a PR/MR that starts to conflict, once per conflict', () => {
    const records = run(
      [mr('1')],
      [mr('1', { conflicts: true })],
      [mr('1', { conflicts: true })],
      [mr('1')],
      [mr('1', { conflicts: true })],
    );

    expect(events(records)).toEqual([
      JSON.stringify(['one', mr('1').url, 'conflict', 1]),
      JSON.stringify(['one', mr('1').url, 'conflict', 2]),
    ]);
  });

  test('keeps the last known mergeability while the forge recalculates it', () => {
    const records = run(
      [mr('1')],
      [mr('1', { conflicts: true, conflictsKnown: false })],
      [mr('1', { conflicts: true })],
    );

    expect(events(records)).toHaveLength(1);
    // Without a known state yet, the first known conflict isn't a change.
    expect(
      events(run([mr('1', { conflictsKnown: false })], [mr('1', { conflicts: true })])),
    ).toEqual([]);
  });

  test('announces a merge, but not a close, nor a conflict on a PR/MR that is no longer open', () => {
    const records = run(
      [mr('1'), mr('2')],
      [mr('1', { state: 'merged', conflicts: true }), mr('2', { state: 'closed' })],
    );

    expect(events(records)).toEqual([JSON.stringify(['one', mr('1').url, 'merged'])]);
  });

  describe('requested changes', () => {
    const requested = { changesRequested: true };
    const quiet = { changesRequested: false };
    const changes = (n: number) => JSON.stringify(['one', mr('1').url, 'changes-requested', n]);

    test('announces a request for changes, once per request', () => {
      const records = run(
        [mr('1', quiet)],
        [mr('1', requested)],
        [mr('1', requested)],
        [mr('1', quiet)],
        [mr('1', requested)],
      );

      expect(events(records)).toEqual([changes(1), changes(2)]);
    });

    test('records the first lookup without an event, even when changes are requested', () => {
      const records = run([mr('1', requested)]);

      expect(events(records)).toEqual([]);
      expect(records.get(mr('1').url)).toMatchObject({ changesRequested: true });
      expect(events(run([mr('1', requested)], [mr('1', requested)]))).toEqual([]);
    });

    test('does not announce a draft or a PR/MR that is not open', () => {
      for (const next of [
        { ...requested, draft: true },
        { ...requested, state: 'merged' },
      ])
        expect(
          events(run([mr('1', quiet)], [mr('1', next)])).filter((id) => id.includes('changes')),
        ).toEqual([]);
    });

    test('keeps the last known state across an unknown lookup', () => {
      const unknown = mr('1');

      expect(run([mr('1', requested)], [unknown]).get(unknown.url)?.changesRequested).toBe(true);
      expect(events(run([mr('1', requested)], [unknown], [mr('1', requested)]))).toEqual([]);
      expect(events(run([mr('1', quiet)], [unknown], [mr('1', requested)]))).toEqual([changes(1)]);
      expect(events(run([unknown], [mr('1', requested)]))).toEqual([]);
    });

    test('clears once the request no longer stands', () => {
      const item = { url: mr('1').url, kind: 'changes-requested' as const };
      const found = (overrides: Partial<GitLabMergeRequest>): Lookup => ({
        kind: 'found',
        requests: [mr('1', overrides)],
      });

      expect(settledFeedback(item, found(requested))).toBe(false);
      expect(settledFeedback(item, found({}))).toBe(false);
      expect(settledFeedback(item, found(quiet))).toBe(true);
      expect(settledFeedback(item, found({ ...requested, state: 'closed' }))).toBe(true);
    });

    test('tracks change requesters independently per reviewer and clears each reviewer individually', () => {
      const alice = { id: 'u:alice', username: 'alice' };
      const bob = { id: 'u:bob', username: 'bob' };
      const withRequesters = (
        changeRequesters: { id?: string; username: string; reviewID?: string }[],
        complete = true,
      ) => ({
        changesRequested: changeRequesters.length > 0,
        changeRequesters,
        changeRequestersComplete: complete,
      });
      const eventID = (key: string, cycle: number) =>
        JSON.stringify(['one', mr('1').url, 'changes-requested', key, cycle]);

      const records = run(
        [mr('1', withRequesters([]))],
        [mr('1', withRequesters([alice]))],
        // Bob requests changes on a partial lookup -> still emitted while Alice is preserved.
        [mr('1', withRequesters([bob], false))],
        // Alice clears on a complete lookup while Bob remains active.
        [mr('1', withRequesters([bob]))],
        // Alice requests changes a second time -> new cycle.
        [mr('1', withRequesters([alice, bob]))],
      );

      expect(events(records)).toEqual([
        eventID('id:u:alice', 1),
        eventID('id:u:bob', 1),
        eventID('id:u:alice', 2),
      ]);
      expect(records.get(mr('1').url)?.pending.map((event) => event.requester)).toEqual([
        alice,
        bob,
        alice,
      ]);
      expect(records.get(mr('1').url)?.pending.map((event) => event.cycle)).toEqual([1, 1, 2]);

      // A partial lookup before a baseline exists does not emit, and the first complete lookup seeds cleanly.
      const unseeded = run(
        [mr('1', withRequesters([alice], false))],
        [mr('1', withRequesters([alice], true))],
      );

      expect(events(unseeded)).toEqual([]);
      expect(unseeded.get(mr('1').url)?.changeRequesters).toEqual(['id:u:alice']);

      const aliceItem = {
        url: mr('1').url,
        kind: 'changes-requested' as const,
        reviewers: ['alice'],
        requesterID: 'u:alice',
      };
      const found = (overrides: Partial<GitLabMergeRequest>): Lookup => ({
        kind: 'found',
        requests: [mr('1', overrides)],
      });

      expect(settledFeedback(aliceItem, found(withRequesters([alice, bob])))).toBe(false);
      expect(settledFeedback(aliceItem, found(withRequesters([bob], false)))).toBe(false);
      expect(settledFeedback(aliceItem, found(withRequesters([bob])))).toBe(true);
      expect(settledFeedback(aliceItem, found({ ...withRequesters([alice]), draft: true }))).toBe(
        true,
      );
    });

    test('seeds upgraded records that already had changesRequested: true without re-notifying', () => {
      const alice = { id: 'u:alice', username: 'alice' };
      const bob = { id: 'u:bob', username: 'bob' };
      const legacyActive = new Map<string, LifecycleRecord>([
        [
          mr('1').url,
          {
            sessionID: 'one',
            url: mr('1').url,
            reference: '!1',
            state: 'opened',
            conflicts: false,
            cycles: 0,
            changesRequested: true,
            requestCycles: 1,
            targetProject: 'g/p',
            targetBranch: 'main',
            pending: [],
            at: 1000,
          },
        ],
      ]);
      const seeded = observe(
        'one',
        [
          mr('1', {
            changesRequested: true,
            changeRequesters: [alice],
            changeRequestersComplete: true,
          }),
        ],
        legacyActive,
        (request) => `!${request.iid}`,
        2000,
      );

      expect(seeded[0].pending).toEqual([]);
      expect(seeded[0].changeRequesters).toEqual(['id:u:alice']);

      // Once seeded, a second reviewer is detected.
      const next = observe(
        'one',
        [
          mr('1', {
            changesRequested: true,
            changeRequesters: [alice, bob],
            changeRequestersComplete: true,
          }),
        ],
        new Map([[seeded[0].url, seeded[0]]]),
        (request) => `!${request.iid}`,
        3000,
      );

      expect(next[0].pending.map((event) => event.requester)).toEqual([bob]);

      // An upgraded record that had changesRequested: false still emits for a new requester.
      const legacyQuiet = new Map<string, LifecycleRecord>([
        [mr('1').url, { ...legacyActive.get(mr('1').url)!, changesRequested: false }],
      ]);
      const fresh = observe(
        'one',
        [
          mr('1', {
            changesRequested: true,
            changeRequesters: [alice],
            changeRequestersComplete: true,
          }),
        ],
        legacyQuiet,
        (request) => `!${request.iid}`,
        2000,
      );

      expect(fresh[0].pending.map((event) => event.requester)).toEqual([alice]);
    });

    test('settles a GitHub change-request item when its review ID is replaced', () => {
      const item = {
        url: mr('1').url,
        kind: 'changes-requested' as const,
        reviewers: ['alice'],
        requesterID: 'u:alice',
        changeReviewID: 'r1',
      };
      const found = (reviewID: string): Lookup => ({
        kind: 'found',
        requests: [
          mr('1', {
            changesRequested: true,
            changeRequesters: [{ id: 'u:alice', username: 'alice', reviewID }],
            changeRequestersComplete: true,
          }),
        ],
      });

      expect(settledFeedback(item, found('r1'))).toBe(false);
      expect(settledFeedback(item, found('r2'))).toBe(true);
    });

    test('tracks and settles id-less requesters by username and supports legacy GitHub changeReviewIDs', () => {
      const carol = { username: 'Carol' };
      const bot = { username: 'lint-bot', bot: true };
      const records = run(
        [
          mr('1', {
            changesRequested: false,
            changeRequesters: [],
            changeRequestersComplete: true,
          }),
        ],
        [
          mr('1', {
            changesRequested: true,
            changeRequesters: [carol, bot],
            changeRequestersComplete: true,
          }),
        ],
      );

      expect(events(records)).toEqual([
        JSON.stringify(['one', mr('1').url, 'changes-requested', 'user:carol', 1]),
        JSON.stringify(['one', mr('1').url, 'changes-requested', 'bot:lint-bot', 1]),
      ]);

      const carolItem = {
        url: mr('1').url,
        kind: 'changes-requested' as const,
        reviewers: ['Carol'],
      };

      expect(
        settledFeedback(carolItem, {
          kind: 'found',
          requests: [
            mr('1', {
              changesRequested: true,
              changeRequesters: [carol, bot],
              changeRequestersComplete: true,
            }),
          ],
        }),
      ).toBe(false);
      expect(
        settledFeedback(carolItem, {
          kind: 'found',
          requests: [
            mr('1', {
              changesRequested: true,
              changeRequesters: [bot],
              changeRequestersComplete: true,
            }),
          ],
        }),
      ).toBe(true);

      const legacyPR = (overrides: Partial<GitHubPullRequest> = {}): GitHubPullRequest => ({
        forge: 'github',
        iid: '1',
        title: 'PR',
        url: 'https://github.com/g/p/pull/1',
        state: 'opened',
        draft: false,
        conflicts: false,
        conflictsKnown: true,
        approved: false,
        awaitingReviewers: [],
        reviewersComplete: true,
        targetProject: 'g/p',
        targetBranch: 'main',
        unresolvedThreads: 0,
        threadsComplete: true,
        ...overrides,
      });
      const legacyRecords = run(
        [legacyPR({ changesRequested: false })],
        [legacyPR({ changesRequested: true, changeReviewIDs: ['rev-1'] })],
        [legacyPR({ changesRequested: false })],
        [legacyPR({ changesRequested: true, changeReviewIDs: ['rev-1'] })],
        [legacyPR({ changesRequested: true, changeReviewIDs: ['rev-2'] })],
      );

      expect(events(legacyRecords)).toEqual([
        JSON.stringify(['one', 'https://github.com/g/p/pull/1', 'changes-requested', 1]),
        JSON.stringify(['one', 'https://github.com/g/p/pull/1', 'changes-requested', 2]),
      ]);
    });
  });

  // A pipeline with these failed jobs, each `name` or `name#attempt`, still
  // running unless `status` says.
  const pipeline = (id: string, failed: string[], status = 'RUNNING', complete = true) => ({
    pipeline: {
      id,
      status,
      label: status.toLowerCase(),
      failedJobs: failed.map((entry) => ({
        id: `job-${entry}`,
        name: entry.split('#')[0],
        url: `https://gitlab.com/g/p/-/jobs/${entry}`,
      })),
      failedJobsComplete: complete,
    },
  });
  const failure = (id: string, ...jobs: string[]) =>
    JSON.stringify(['one', mr('1').url, 'ci-failed', id, jobs.map((job) => `job-${job}`)]);

  test('announces failed jobs while the pipeline still runs, and each later failure', () => {
    const records = run(
      [mr('1', pipeline('p1', []))],
      [mr('1', pipeline('p1', ['rspec']))],
      // A job that's still failing, and the pipeline's end, are nothing new.
      [mr('1', pipeline('p1', ['rspec']))],
      [mr('1', pipeline('p1', ['rspec', 'lint', 'security']))],
      [mr('1', pipeline('p1', ['rspec', 'lint', 'security'], 'FAILED'))],
    );

    expect(events(records)).toEqual([failure('p1', 'rspec'), failure('p1', 'lint', 'security')]);
    expect(records.get(mr('1').url)?.pending[1]).toMatchObject({
      kind: 'ci-failed',
      pipeline: 'p1',
      jobs: ['job-lint', 'job-security'],
    });
    expect(records.get(mr('1').url)?.ci).toMatchObject({
      id: 'p1',
      failed: true,
      running: false,
      complete: true,
    });
  });

  test('announces another pipeline that fails, and a retry that fails again', () => {
    const records = run(
      [mr('1', pipeline('p1', []))],
      [mr('1', pipeline('p1', ['rspec']))],
      // A retry is a new attempt of the job, which failed again.
      [mr('1', pipeline('p1', ['rspec#2']))],
      // A new pipeline that already fails when first seen is new.
      [mr('1', pipeline('p2', ['rspec']))],
    );

    expect(events(records)).toEqual([
      failure('p1', 'rspec'),
      failure('p1', 'rspec#2'),
      failure('p2', 'rspec'),
    ]);
  });

  test('announces a job attempt once, even when it leaves the listed jobs and comes back', () => {
    // Each lookup's events are delivered, as the watcher does, so an event
    // ID that repeats counts again.
    let records = new Map<string, LifecycleRecord>();
    const announced: string[] = [];

    for (const [at, failed] of [[], ['a'], ['b'], ['a']].entries()) {
      const [record] = observe(
        'one',
        [mr('1', pipeline('p1', failed, 'RUNNING', at === 0))],
        records,
        reference,
        at,
      );

      announced.push(...record.pending.map((event) => event.id));
      records = new Map([[record.url, { ...record, pending: [] }]]);
    }

    // Newer failures push `a` past the jobs the forge reads, then retries of
    // those let it back in.
    expect(announced).toEqual([failure('p1', 'a'), failure('p1', 'b')]);
    expect(records.get(mr('1').url)?.ci?.seen).toEqual(['job-a', 'job-b']);
    // Another pipeline starts afresh.
    const next = run([mr('1', pipeline('p1', ['a']))], [mr('1', pipeline('p2', ['a']))]);

    expect(next.get(mr('1').url)?.ci?.seen).toEqual(['job-a']);
  });

  test('keeps only the newest failed job attempts it has seen', () => {
    const many = Array.from({ length: MAX_SEEN_FAILURES + 5 }, (_, index) => `j${index}`);
    const records = run([mr('1', pipeline('p1', []))], [mr('1', pipeline('p1', many))]);
    const seen = records.get(mr('1').url)?.ci?.seen ?? [];

    expect(seen).toHaveLength(MAX_SEEN_FAILURES);
    expect(seen.at(-1)).toBe(`job-j${MAX_SEEN_FAILURES + 4}`);
  });

  test('records whether the forge listed every failed job', () => {
    const records = run([mr('1', pipeline('p1', ['rspec'], 'RUNNING', false))]);

    expect(records.get(mr('1').url)?.ci?.complete).toBe(false);
  });

  test("announces an unread job's failure once the pipeline's status reports it", () => {
    const records = run(
      [mr('1', pipeline('p1', []))],
      // Only jobs allowed to fail were read, and more failed: nothing is known.
      [mr('1', pipeline('p1', [], 'RUNNING', false))],
      [mr('1', pipeline('p1', [], 'FAILED', false))],
      [mr('1', pipeline('p1', [], 'FAILED', false))],
    );

    expect(events(records)).toEqual([
      JSON.stringify(['one', mr('1').url, 'ci-failed', 'p1', [UNLISTED_FAILURE]]),
    ]);
    expect(records.get(mr('1').url)?.ci).toMatchObject({ failed: true, unlisted: true });
  });

  test('records failed pipelines without events on the first lookup, and in older records', () => {
    expect(events(run([mr('1', pipeline('p1', ['rspec']))]))).toEqual([]);
    // A record from before Forgekeeper watched pipelines only learns it.
    const [legacy] = observe('one', [mr('1')], new Map(), reference, 1);

    delete legacy.ci;
    const [record] = observe(
      'one',
      [mr('1', pipeline('p1', ['rspec']))],
      new Map([[legacy.url, legacy]]),
      reference,
      2,
    );

    expect(record.pending).toEqual([]);
    expect(record.ci).toMatchObject({ id: 'p1', failed: true });
    // So does one from before Forgekeeper told job attempts apart.
    const unidentified = {
      ...record,
      ci: { id: 'p1', failed: true, running: true, jobs: [{ name: 'rspec' }] },
    } as unknown as LifecycleRecord;
    const [upgraded] = observe(
      'one',
      [mr('1', pipeline('p1', ['rspec']))],
      new Map([[record.url, unidentified]]),
      reference,
      3,
    );

    expect(upgraded.pending).toEqual([]);
    // Nor does a PR/MR that's no longer open announce one.
    expect(
      events(
        run(
          [mr('1', pipeline('p1', []))],
          [mr('1', { state: 'closed', ...pipeline('p1', ['x']) })],
        ),
      ),
    ).toEqual([]);
  });

  test('counts a failed job only in a pipeline the forge identifies', () => {
    const unidentified = { pipeline: { status: 'FAILED', label: 'failed' } };

    expect(events(run([mr('1')], [mr('1', unidentified)]))).toEqual([]);
  });

  test('records the delivery mode each event happened under, except the inbox', () => {
    const previous = new Map([[mr('1').url, run([mr('1')]).get(mr('1').url)!]]);
    const merged = [mr('1', { state: 'merged' })];
    const pending = (mode: 'inbox' | 'summary') =>
      observe('one', merged, previous, reference, 5, undefined, () => mode)[0].pending;

    expect(pending('summary')).toMatchObject([{ kind: 'merged', delivery: 'summary' }]);
    expect(pending('inbox')[0].delivery).toBeUndefined();
  });

  test('records the policy each event happened under', () => {
    const policy = { mode: 'prepare' as const, actions: ['retarget' as const] };
    const [record] = observe(
      'one',
      [mr('1', { state: 'merged' })],
      new Map([[mr('1').url, run([mr('1')]).get(mr('1').url)!]]),
      reference,
      5,
      (kind) => (kind === 'merged' ? policy : undefined),
    );

    expect(record.pending).toEqual([
      {
        kind: 'merged',
        id: JSON.stringify(['one', mr('1').url, 'merged']),
        detectedAt: 5,
        policy,
      },
    ]);
  });

  test('links a target to the one whose source branch it targets, and keeps that after a merge', () => {
    const parent = mr('1');
    const child = mr('2', { targetBranch: 'branch-1' });
    let records = run([parent, child]);

    expect(records.get(child.url)?.parent).toBe(parent.url);
    // GitLab retargets the child and deletes the branch when the parent merges.
    records = run([parent, child], [mr('1', { state: 'merged' }), mr('2')]);
    expect(records.get(child.url)?.parent).toBe(parent.url);
    // A parent that's still open and no longer matches isn't one.
    expect(run([parent, child], [parent, mr('2')]).get(child.url)?.parent).toBeUndefined();
    // Nor is one the session no longer targets.
    expect(run([parent, child], [mr('2')]).get(child.url)?.parent).toBeUndefined();
  });

  test('links only matching projects on the same host, and nothing when several match', () => {
    const child = mr('2', { targetBranch: 'branch-1' });

    expect(run([mr('1', { sourceProject: 'fork/p' }), child]).get(child.url)?.parent).toBe(
      undefined,
    );
    const elsewhere = mr('1', { url: 'https://example.com/g/p/-/merge_requests/1' });

    expect(run([elsewhere, child]).get(child.url)?.parent).toBeUndefined();
    const twin = mr('3', { sourceBranch: 'branch-1' });

    expect(run([mr('1'), twin, child]).get(child.url)?.parent).toBeUndefined();
  });

  test('compares records without their write time', () => {
    const [a] = observe('one', [mr('1')], new Map(), reference, 1);
    const [b] = observe('one', [mr('1')], new Map(), reference, 2);

    expect(unchanged(a, b)).toBe(true);
    expect(unchanged(a, { ...b, conflicts: true })).toBe(false);
    expect(unchanged(undefined, b)).toBe(false);
  });

  test('emits merge-blocked on initial observation of an approved blocked MR and on transitions', () => {
    const blocked = mr('275286', {
      draft: false,
      approved: true,
      hasApprovals: true,
      approvalRequirementsSatisfied: true,
      reviewersComplete: true,
      approvalsComplete: true,
      autoMergeEnabled: true,
      unresolvedThreads: 1,
      threadsComplete: true,
      mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
      pipeline: { status: 'SUCCESS', label: 'passed' },
    });
    const first = run([blocked]).get(blocked.url)!;

    expect(first.mergeBlocked).toBe('threads');
    expect(first.mergeBlockedCycles).toBe(1);
    expect(first.pending).toMatchObject([
      {
        kind: 'merge-blocked',
        blocker: 'threads',
        unresolvedThreads: 1,
        autoMergeEnabled: true,
      },
    ]);

    // Clearing the thread settles the item; becoming blocked again increments the cycle.
    const unblocked = {
      ...blocked,
      unresolvedThreads: 0,
      mergeStatus: 'MERGEABLE',
    } as ReviewRequest;

    expect(
      settledFeedback(
        { url: blocked.url, kind: 'merge-blocked', mergeBlocker: 'threads' },
        { kind: 'found', requests: [unblocked] },
      ),
    ).toBe(true);

    const again = run([blocked], [unblocked], [blocked]).get(blocked.url)!;

    expect(again.mergeBlockedCycles).toBe(2);
    expect(again.pending).toHaveLength(2);

    const unknown = { ...blocked, conflictsKnown: false };
    const seed = run([unblocked]).get(blocked.url)!;
    const legacy: LifecycleRecord = { ...seed, mergeBlocked: undefined };
    const [upgraded] = observe('one', [blocked], new Map([[blocked.url, legacy]]), reference, 2);

    expect(upgraded.pending).toMatchObject([{ kind: 'merge-blocked' }]);
    const firstKnown = run([unknown], [blocked], [unknown], [blocked]).get(blocked.url)!;

    expect(firstKnown.mergeBlockedCycles).toBe(1);
    expect(firstKnown.pending).toHaveLength(1);
    expect(
      settledFeedback(
        { url: blocked.url, kind: 'merge-blocked', mergeBlocker: 'threads' },
        { kind: 'found', requests: [unknown] },
      ),
    ).toBe(false);
  });

  test('emits ready-to-merge when CHECKING resolves to MERGEABLE without auto-merge strategies', () => {
    const base = {
      draft: false,
      approved: true,
      hasApprovals: true,
      approvalRequirementsSatisfied: true,
      reviewersComplete: true,
      approvalsComplete: true,
      autoMergeEnabled: false,
      unresolvedThreads: 0,
      threadsComplete: true,
      pipeline: { status: 'SUCCESS', label: 'passed' },
    };
    const checking = mr('1', {
      ...base,
      conflictsKnown: false,
      mergeStatus: 'CHECKING',
    });
    const mergeNow = mr('1', {
      ...base,
      conflictsKnown: true,
      mergeStatus: 'MERGEABLE',
      canMerge: true,
      autoMergeAvailable: false,
    });
    const maintainerOnly = mr('1', {
      ...base,
      conflictsKnown: true,
      mergeStatus: 'MERGEABLE',
      canMerge: false,
      autoMergeAvailable: false,
    });

    const mergeRecord = run([checking], [mergeNow]).get(checking.url)!;

    expect(mergeRecord.readyToMerge).toBe(true);
    expect(mergeRecord.pending).toMatchObject([{ kind: 'ready-to-merge', readyMode: 'merge' }]);

    const maintainerRecord = run([checking], [maintainerOnly]).get(checking.url)!;

    expect(maintainerRecord.readyToMerge).toBe(true);
    expect(maintainerRecord.pending).toMatchObject([
      { kind: 'ready-to-merge', readyMode: 'maintainer-merge' },
    ]);

    // Transitioning from CI_STILL_RUNNING (not auto-mergeable) to MERGEABLE emits once.
    const ciRunning = mr('1', {
      ...base,
      conflictsKnown: true,
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
      canMerge: false,
      autoMergeAvailable: false,
    });
    const afterCi = run([ciRunning], [maintainerOnly]).get(checking.url)!;

    expect(afterCi.pending).toMatchObject([
      { kind: 'ready-to-merge', readyMode: 'maintainer-merge' },
    ]);
  });

  test('supersedes ready-to-merge when mode changes from auto-merge to merge without duplicating subsequent polls', () => {
    const base = {
      draft: false,
      approved: true,
      hasApprovals: true,
      approvalRequirementsSatisfied: true,
      reviewersComplete: true,
      approvalsComplete: true,
      autoMergeEnabled: false,
      unresolvedThreads: 0,
      threadsComplete: true,
    };
    const autoMerge = mr('1', {
      ...base,
      conflictsKnown: true,
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
      canMerge: true,
      autoMergeAvailable: true,
    });
    const mergeNow = mr('1', {
      ...base,
      conflictsKnown: true,
      mergeStatus: 'MERGEABLE',
      pipeline: { status: 'SUCCESS', label: 'passed' },
      canMerge: true,
      autoMergeAvailable: false,
    });
    const checking = mr('1', {
      ...base,
      conflictsKnown: false,
      mergeStatus: 'CHECKING',
      pipeline: { status: 'SUCCESS', label: 'passed' },
    });

    const record = run([autoMerge], [mergeNow], [mergeNow], [checking], [mergeNow]).get(
      autoMerge.url,
    )!;

    expect(record.readyToMerge).toBe(true);
    expect(record.readyToMergeMode).toBe('merge');
    expect(record.readyToMergeCycles).toBe(2);
    expect(record.pending).toMatchObject([
      { kind: 'ready-to-merge', readyMode: 'auto-merge' },
      { kind: 'ready-to-merge', readyMode: 'merge' },
    ]);

    // Legacy records without readyToMergeMode treat readyToMerge=true as 'auto-merge'.
    const legacy = {
      ...run([autoMerge]).get(autoMerge.url)!,
      pending: [],
      readyToMergeMode: undefined,
    };
    const [sameLegacy] = observe(
      'one',
      [autoMerge],
      new Map([[autoMerge.url, legacy]]),
      reference,
      2,
    );

    expect(sameLegacy.pending).toEqual([]);
    const [upgradedLegacy] = observe(
      'one',
      [mergeNow],
      new Map([[autoMerge.url, legacy]]),
      reference,
      3,
    );

    expect(upgradedLegacy.pending).toMatchObject([{ kind: 'ready-to-merge', readyMode: 'merge' }]);

    // Cleanup settles an auto-merge item once GitLab offers only Merge, and keeps it while unchanged or checking.
    expect(
      settledFeedback(
        { url: autoMerge.url, kind: 'ready-to-merge', readyMode: 'auto-merge' },
        { kind: 'found', requests: [mergeNow] },
      ),
    ).toBe(true);
    expect(
      settledFeedback(
        { url: autoMerge.url, kind: 'ready-to-merge', readyMode: 'merge' },
        { kind: 'found', requests: [mergeNow] },
      ),
    ).toBe(false);
    expect(
      settledFeedback(
        { url: autoMerge.url, kind: 'ready-to-merge', readyMode: 'merge' },
        { kind: 'found', requests: [checking] },
      ),
    ).toBe(false);
  });
});

describe('createLifecycleWatcher', () => {
  function harness(deliver: (event: LifecycleEvent) => Promise<void>) {
    const stored = new Map<string, LifecycleRecord>();
    const writes: LifecycleRecord[] = [];
    const watcher = createLifecycleWatcher({
      records: async (sessionID) =>
        [...stored.values()].filter((record) => record.sessionID === sessionID),
      write: async (record) => {
        writes.push(structuredClone(record));
        stored.set(record.url, structuredClone(record));
      },
      waiting: async () => [...stored.values()].filter((record) => record.pending.length),
      deliver: (_record, event) => deliver(event),
      reference,
      now: () => 1,
    });

    return { watcher, stored, writes };
  }

  test('stores each event with its baseline before delivering it', async () => {
    const delivered: string[] = [];
    const app = harness(async (event) => {
      // The event is already stored when its delivery starts.
      expect(app.stored.get(mr('1').url)?.pending.map((entry) => entry.id)).toContain(event.id);
      delivered.push(event.kind);
    });

    await app.watcher.observe('one', [mr('1')]);
    expect(app.writes).toHaveLength(1);
    // An unchanged lookup writes nothing.
    await app.watcher.observe('one', [mr('1')]);
    expect(app.writes).toHaveLength(1);
    await app.watcher.observe('one', [mr('1', { state: 'merged' })]);
    expect(delivered).toEqual(['merged']);
    expect(app.stored.get(mr('1').url)?.pending).toEqual([]);
  });

  test('keeps an event that fails for a retry, and clears one whose delivery completes', async () => {
    let failing = true;
    const delivered: string[] = [];
    const app = harness(async (event) => {
      if (failing && event.kind === 'merged') throw new Error('session unavailable');
      delivered.push(event.kind);
    });

    await app.watcher.observe('one', [mr('1'), mr('2')]);
    await expect(
      app.watcher.observe('one', [mr('1', { state: 'merged' }), mr('2', { conflicts: true })]),
    ).rejects.toThrow('session unavailable');
    // The other event still went, and the failed one waits.
    expect(delivered).toEqual(['conflict']);
    expect(app.stored.get(mr('1').url)?.pending).toHaveLength(1);
    expect(app.stored.get(mr('2').url)?.pending).toEqual([]);
    // Nothing polls a merged MR, so only the retry delivers it.
    failing = false;
    await app.watcher.retry();
    expect(delivered).toEqual(['conflict', 'merged']);
    expect(app.stored.get(mr('1').url)?.pending).toEqual([]);
  });

  test("runs a session's lookups one at a time, so concurrent ones announce once", async () => {
    const delivered: string[] = [];
    const app = harness(async (event) => {
      delivered.push(event.id);
    });

    await app.watcher.observe('one', [mr('1')]);
    await Promise.all([
      app.watcher.observe('one', [mr('1', { state: 'merged' })]),
      app.watcher.observe('one', [mr('1', { state: 'merged' })]),
      app.watcher.retry(),
    ]);
    expect(delivered).toHaveLength(1);
  });
});
