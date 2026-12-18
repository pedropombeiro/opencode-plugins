import { describe, expect, spyOn, test } from 'bun:test';
import type { ReviewComment, ReviewRequest } from './forge';
import { detailsMessage, footerSegments } from './format';
import { statusPill } from './gui-pill';
import { FETCH_INTERVAL, SETTLE_TIME } from './human-review-watch';
import { SUMMARY_MAX_TOKENS } from './review-summary';
import { PENDING_TARGET_TTL_MS } from './server';
import { cleanupWatchKey } from './session-cleanup';
import { DEFAULT_TITLE_MARKS } from './target';
import {
  defaultSessions,
  duoComment,
  harness,
  issue,
  mr,
  nextMr,
  projectA,
  projectB,
  ProviderMessage,
  quiet,
  settle,
  StatusForge,
  textOf,
  type Transcript,
} from './server-harness';

describe('session targets', () => {
  test('registers set_session_target as a direct tool', async () => {
    const app = await harness();

    expect(app.toolOptions()).toEqual({ codemode: false });
    await app.cleanup();
  });

  test("leaves a compaction alone unless it summarizes a linked session's task", async () => {
    const app = await harness();
    const messages = [
      new ProviderMessage({ role: 'user', content: [{ type: 'text', text: 'earlier work' }] }),
    ];
    const event = await app.compact('one', messages);

    expect(event.messages).toEqual(messages);
    await app.cleanup();
  });

  test('a failed prompt substitution leaves a request without automation untouched', async () => {
    const app = await harness({ status: new StatusForge() });
    // The part can't be read once, as when the substitution fails.
    let reads = 0;
    const unreadable = {
      type: 'text',
      get text(): string {
        if (reads++ === 0) throw new Error('unreadable part');
        return 'earlier work';
      },
    };
    const messages = [new ProviderMessage({ role: 'user', content: [unreadable] })];
    const event = await app.request('one', false, messages);

    expect(event.messages).toEqual(messages);
    expect(app.notices()).toEqual([]);
    await app.cleanup();
  });

  test('writes the instruction entry when the first prompt is admitted', async () => {
    const app = await harness();

    await app.admit();
    expect(app.entries()['forgekeeper-session-target']).toBe('Current session target: none.');
    expect(app.entryWrites).toEqual(['put forgekeeper-session-target']);
    const first = await app.system();

    expect(first).toContain('call set_session_target');
    expect(first).not.toContain('Current session target');
    expect(await app.system()).toBe(first);
    await app.admit();
    expect(app.entryWrites).toEqual(['put forgekeeper-session-target']);
    await app.cleanup();
  });

  test('skips the prompt-time entry for child sessions and other directories', async () => {
    const sessions = defaultSessions();

    sessions.set('child', {
      title: 'Child',
      location: { directory: '/repo' },
      parentID: 'one',
    });
    sessions.set('elsewhere', {
      title: 'Elsewhere',
      location: { directory: '/other' },
      parentID: undefined,
    });
    const app = await harness({ sessions });

    await app.admit('child');
    await app.admit('elsewhere');
    expect(app.entryWrites).toEqual([]);
    await app.cleanup();
  });

  test('admits the prompt when the session read fails', async () => {
    const app = await harness();

    app.failNextRead(new Error('unavailable'));
    await app.admit();
    expect(app.entryWrites).toEqual([]);
    await app.cleanup();
  });

  test('writes a missing entry from the context hook without adding system text', async () => {
    const app = await harness();
    const first = await app.system();

    expect(app.entries()['forgekeeper-session-target']).toBe('Current session target: none.');
    expect(first).not.toContain('Current session target');
    expect(await app.system()).toBe(first);
    expect(app.entryWrites).toEqual(['put forgekeeper-session-target']);
    await app.cleanup();
  });

  test('updates the instruction entry without changing the steady-state system prompt', async () => {
    const app = await harness();

    await app.admit();
    const stable = await app.system();

    expect(stable).not.toContain('Current session target');
    await app.set({ target: mr });
    expect(app.entries()['forgekeeper-session-target']).toContain(mr);
    expect(await app.system()).toBe(stable);
    await app.set({ target: mr });
    expect(app.entryWrites).toEqual([
      'put forgekeeper-session-target',
      'put forgekeeper-session-target',
    ]);
    await app.set({ target: 'none' });
    expect(app.entries()['forgekeeper-session-target']).toBe('Current session target: none.');
    expect(await app.system()).toBe(stable);
    await app.cleanup();
  });

  test('registers guidance and prefixes the title when a target is set', async () => {
    const app = await harness();

    expect(await app.context()).toContain('call set_session_target');
    await app.set({ target: mr });
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(await app.context()).toContain(mr);
    expect(await app.context('two')).not.toContain(mr);
    expect(app.sessions.get('two')?.title).toBe('Other session');
    await app.cleanup();
  });

  test('the setTarget RPC sets and clears a target without a model call', async () => {
    const app = await harness();

    const output = await app.setTarget(mr);

    expect(output.url).toBe(mr);
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(app.entries()['forgekeeper-session-target']).toContain(mr);
    expect(app.emitted.filter((event) => event.name === 'targetChanged')).toEqual([
      { name: 'targetChanged', data: { sessionID: 'one', url: mr, targets: [{ url: mr }] } },
    ]);

    expect(await app.setTarget('none')).toEqual({});
    expect(app.sessions.get('one')?.title).toBe('Review changes');
    await app.cleanup();
  });

  test('the setTarget RPC rejects a URL that is not a forge request', async () => {
    const app = await harness();

    await expect(app.setTarget('https://example.com/x')).rejects.toThrow(
      'Use a GitHub or GitLab issue, pull request, or merge request URL.',
    );
    await app.cleanup();
  });

  test('persists the target and owned prefix across plugin reloads', async () => {
    const storage = new Map<string, unknown>();
    const first = await harness({ storage });

    await first.set({ target: mr, issue_url: issue });
    const title = first.sessions.get('one')!.title;

    await first.cleanup();

    const second = await harness({ storage });

    second.sessions.get('one')!.title = title;
    expect(await second.context()).toContain(mr);
    await second.set({ target: nextMr });
    expect(second.sessions.get('one')?.title).toBe('[○ !789] Review changes');
    await second.set({ target: nextMr });
    expect(second.renames()).toBe(1);
    await second.cleanup();
  });

  describe('forked sessions', () => {
    // Forks of 'one' that copied its title, like OpenCode does.
    const forked = () => {
      const sessions = defaultSessions();

      sessions.set('fork', {
        title: '[○ !456] Review changes (fork #1)',
        location: { directory: '/repo' },
        parentID: undefined,
        fork: { sessionID: 'one' },
      });
      sessions.set('nested', {
        title: '[○ !456] Review changes (fork #1) (fork #1)',
        location: { directory: '/repo' },
        parentID: undefined,
        fork: { sessionID: 'fork' },
      });
      return sessions;
    };

    test('inherits the source session targets and owned prefix', async () => {
      const app = await harness({ sessions: forked() });

      await app.set({ target: mr });
      expect(await app.context('fork')).toContain(mr);
      expect(await app.target('fork')).toEqual(await app.target());
      app.emit({ type: 'session.renamed', data: { sessionID: 'fork' } });
      await settle();
      expect(app.sessions.get('fork')?.title).toBe('[○ !456] Review changes (fork #1)');
      expect(app.storage.get('sessions/fork')).toEqual(app.storage.get('sessions/one'));
      await app.cleanup();
    });

    test('inherits through a fork of a fork', async () => {
      const app = await harness({ sessions: forked() });

      await app.set({ target: mr });
      expect(await app.context('nested')).toContain(mr);
      await app.cleanup();
    });

    test('keeps its own targets once it has set them', async () => {
      const app = await harness({ sessions: forked() });

      await app.set({ target: mr });
      await app.set({ target: nextMr }, 'fork');
      expect(app.sessions.get('fork')?.title).toBe('[○ !789] Review changes (fork #1)');
      expect(await app.context('fork')).toContain(nextMr);
      expect(await app.context('fork')).not.toContain(mr);
      expect(await app.context()).toContain(mr);
      await app.cleanup();
    });

    test('keeps the inherited targets when the source changes later', async () => {
      const app = await harness({ sessions: forked() });

      await app.set({ target: mr });
      app.emit({ type: 'session.renamed', data: { sessionID: 'fork' } });
      await settle();
      await app.set({ target: nextMr });
      expect(await app.context('fork')).toContain(mr);
      expect(await app.context('fork')).not.toContain(nextMr);
      await app.cleanup();
    });

    test('leaves unrelated sessions without targets', async () => {
      const app = await harness({ sessions: forked() });

      await app.set({ target: mr });
      expect(await app.context('two')).toContain('Current session target: none.');
      await app.cleanup();
    });

    test('does not duplicate a fork prefix after the ancestor partially prunes or replaces targets', async () => {
      const first = 'https://gitlab.com/group/project/-/merge_requests/1';
      const second = 'https://gitlab.com/group/project/-/merge_requests/2';
      const third = 'https://gitlab.com/group/project/-/merge_requests/3';
      const forge = new StatusForge();

      forge.set('group/project', '1', { state: 'merged' });
      forge.set('group/project', '2', { state: 'opened' });
      const sessions = defaultSessions();

      sessions.get('one')!.title = 'Review';
      sessions.set('fork-pruned', {
        title: '[○ !1, !2] Review (fork #1)',
        location: { directory: '/repo' },
        parentID: undefined,
        fork: { sessionID: 'one' },
      });
      sessions.set('fork-replaced', {
        title: '[○ !1, !2] Review (fork #2)',
        location: { directory: '/repo' },
        parentID: undefined,
        fork: { sessionID: 'one' },
      });
      const app = await harness({ sessions, status: forge, pluginOptions: quiet });

      await app.set({ targets: [first, second] });
      expect(app.sessions.get('one')?.title).toBe('[○ !1, !2] Review');

      await app.set({ operation: 'prune' });
      expect(app.sessions.get('one')?.title).toBe('[○ !2, ✓ !1] Review');

      // Reconciling the fork after the ancestor's partial prune replaces [○ !1, !2] instead of stacking.
      app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'fork-pruned' } });
      await settle();
      expect(app.sessions.get('fork-pruned')?.title).toBe('[○ !2, ✓ !1] Review (fork #1)');

      // Even if the ancestor later replaces targets with an unrelated MR, recorded prefix history strips [○ !1, !2].
      await app.set({ target: third });
      app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'fork-replaced' } });
      await settle();
      expect(app.sessions.get('fork-replaced')?.title).toBe('[○ !3, ✓ !1] Review (fork #2)');
      await app.cleanup();
    });
  });

  test('preserves a user rename that happens while prune waits for the forge', async () => {
    let releaseLookup = () => {};
    const lookupWaiting = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let lookupStarted = () => {};
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    const baseRequestStates = forge.requestStates.bind(forge);

    forge.requestStates = async (project, iids) => {
      lookupStarted();
      await lookupWaiting;
      return baseRequestStates(project, iids);
    };

    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: mr });
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');

    const pruning = app.set({ operation: 'prune' });

    await started;
    // The user renames the session while prune is waiting on the forge.
    app.sessions.get('one')!.title = '[○ !456] Follow-up notes';
    releaseLookup();
    await pruning;

    expect(app.sessions.get('one')?.title).toBe('[✓ !456] Follow-up notes');
    await app.cleanup();
  });

  test('clearing targets removes the prefix and updates the context', async () => {
    const app = await harness();

    await app.set({ target: mr });
    await app.set({ target: 'none' });
    expect(app.sessions.get('one')?.title).toBe('Review changes');
    expect(await app.context()).toContain('Current session target: none.');
    await app.cleanup();
  });

  test('preserves user-written references when retargeting after detach and reload', async () => {
    const app = await harness();

    await app.set({ target: mr });
    const title = '[#12, !45] General question';

    app.sessions.get('one')!.title = `[○ !456] ${title}`;
    await app.runCommand('forge-detach');
    expect(app.sessions.get('one')?.title).toBe(title);
    await app.cleanup();

    const reloaded = await harness({ storage: app.storage, sessions: app.sessions });

    await reloaded.set({ target: nextMr });
    expect(reloaded.sessions.get('one')?.title).toBe(`[○ !789] ${title}`);
    await reloaded.cleanup();
  });

  test.each(['session.created', 'session.renamed'])(
    'preserves references when setting the first target after %s',
    async (type) => {
      const app = await harness();
      const title = '[#12, !45] Review changes';

      app.sessions.get('one')!.title = title;
      app.emit({ type, data: { sessionID: 'one' } });
      await settle();
      expect(app.sessions.get('one')?.title).toBe(title);
      expect(await app.target()).toEqual({});
      await app.cleanup();

      const reloaded = await harness({ storage: app.storage, sessions: app.sessions });

      await reloaded.set({ target: mr });
      expect(reloaded.sessions.get('one')?.title).toBe(`[○ !456] ${title}`);
      await reloaded.cleanup();
    },
  );

  test('replaces a legacy prefix when setting the first target without stored state', async () => {
    const app = await harness();

    app.sessions.get('one')!.title = '[#12, !45] Review changes';
    await app.set({ target: mr });
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    await app.cleanup();
  });

  test('clearing a target leaves a long manual rename intact', async () => {
    const app = await harness();

    await app.set({ target: mr });
    const title = `General question ${'with more detail '.repeat(8).trimEnd()}`;

    app.sessions.get('one')!.title = title;
    await app.set({ target: 'none' });
    expect(app.sessions.get('one')?.title).toBe(title);
    await app.cleanup();
  });

  test('serializes concurrent switches and drops the previous related issue', async () => {
    const app = await harness();

    await Promise.all([app.set({ target: mr, issue_url: issue }), app.set({ target: nextMr })]);
    expect(app.sessions.get('one')?.title).toBe('[○ !789] Review changes');
    await app.cleanup();
  });

  test('rejects invalid targets without changing the current target', async () => {
    const app = await harness();

    await app.set({ target: mr });
    await expect(app.set({ target: '!789' })).rejects.toThrow();
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(await app.context()).toContain(mr);
    await app.cleanup();
  });

  test('targets a newly created MR with its issue', async () => {
    const app = await harness();

    expect(await app.context()).toContain('After you create a PR or MR for the current task');
    await app.set({ target: 'https://gitlab.com/group/project/-/issues/123' });
    expect(app.sessions.get('one')?.title).toBe('[○ #123] Review changes');
    await app.set({ target: mr, issue_url: 'https://gitlab.com/group/project/-/issues/123' });
    expect(app.sessions.get('one')?.title).toBe('[○ #123, !456] Review changes');
    await app.cleanup();
  });

  test('adds a GitHub PR with a GitLab work item as its related issue', async () => {
    const app = await harness();
    const workItem = 'https://gitlab.com/group/project/-/work_items/42';
    const pr = 'https://github.com/owner/repo/pull/456';
    const secondPr = 'https://github.com/owner/repo/pull/789';

    await app.set({ target: workItem });
    await app.set({ operation: 'add', target: pr, issue_url: workItem });
    expect(await app.target()).toMatchObject({
      targets: [{ url: workItem }, { url: pr, issueUrl: workItem }],
    });
    // If a subsequent call drops `target` while passing `operation` and `issue_url`,
    // retrying with only `target` applies the saved fields.
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'only operation, issue_url arrived and were saved for your retry',
    );
    await app.set({ target: secondPr });
    expect(await app.target()).toMatchObject({
      targets: [
        { url: workItem },
        { url: pr, issueUrl: workItem },
        { url: secondPr, issueUrl: workItem },
      ],
    });
    expect(app.sourceLookups).toEqual([]);
    await app.cleanup();
  });

  test('discards saved dropped-target fields on second drop, other error, timeout, or deletion', async () => {
    let clock = 10_000;
    const app = await harness({ status: new StatusForge(), now: () => clock });
    const workItem = 'https://gitlab.com/group/project/-/work_items/42';
    const pr = 'https://github.com/owner/repo/pull/456';
    const otherPr = 'https://github.com/owner/repo/pull/789';

    await app.set({ target: workItem });

    // A second dropped call discards the saved fields so a later call replaces normally.
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'were saved for your retry',
    );
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'did not arrive again',
    );
    await app.set({ target: pr });
    expect(await app.target()).toMatchObject({ targets: [{ url: pr }] });

    // Any other parse error on the retry also discards the saved fields.
    await app.set({ target: workItem });
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'were saved for your retry',
    );
    await expect(app.set({ target: 'not-a-url' })).rejects.toThrow();
    await app.set({ target: pr });
    expect(await app.target()).toMatchObject({ targets: [{ url: pr }] });

    // Expired saved fields do not affect a later call.
    await app.set({ target: workItem });
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'were saved for your retry',
    );
    clock += PENDING_TARGET_TTL_MS;
    await app.set({ target: otherPr });
    expect(await app.target()).toMatchObject({ targets: [{ url: otherPr }] });

    // Deleting a session drops its pending fields.
    await app.set({ target: workItem });
    await expect(app.set({ operation: 'add', issue_url: workItem })).rejects.toThrow(
      'were saved for your retry',
    );
    app.emit({ type: 'session.deleted', data: { sessionID: 'one' } });
    await settle();
    await app.set({ target: pr });
    expect(await app.target()).toMatchObject({ targets: [{ url: pr }] });

    await app.cleanup();
  });

  test('guides the agent to target existing work it reviews', async () => {
    const app = await harness();

    expect(await app.context()).toContain(
      'Reviewing, triaging, or addressing feedback on existing issues, PRs, or MRs makes them the primary targets.',
    );
    await app.cleanup();
  });

  test('infers the related issue from the MR source branch', async () => {
    const app = await harness({ sourceBranches: new Map([['456', '321-fix-timeout']]) });

    await app.set({ target: mr });
    expect(app.sourceLookups).toEqual([
      { forge: 'gitlab', host: 'gitlab.com', project: 'group/project', iid: '456' },
    ]);
    expect(app.sessions.get('one')?.title).toBe('[○ #321, !456] Review changes');
    expect(await app.context()).toContain('"branchIssue":"321"');
    await app.set({ target: nextMr });
    expect(app.sessions.get('one')?.title).toBe('[○ !789] Review changes');
    await app.cleanup();
  });

  test('prefers an explicit issue and skips lookups for issue targets', async () => {
    const app = await harness({ sourceBranches: new Map([['456', '321-fix-timeout']]) });

    await app.set({ target: mr, issue_url: 'https://gitlab.com/group/other/-/issues/42' });
    expect(app.sessions.get('one')?.title).toBe('[○ #42, !456] Review changes');
    await app.set({ target: 'https://gitlab.com/group/project/-/issues/7' });
    expect(app.sessions.get('one')?.title).toBe('[○ #7] Review changes');
    expect(app.sourceLookups).toEqual([]);
    await app.cleanup();
  });

  test('exposes the target over RPC and announces changes', async () => {
    const storage = new Map<string, unknown>();
    const app = await harness({ storage });

    expect(await app.target()).toEqual({});
    await app.set({ target: mr, issue_url: issue });
    expect(await app.target()).toEqual({
      url: mr,
      issueUrl: issue,
      targets: [{ url: mr, issueUrl: issue }],
    });
    expect(await app.target('two')).toEqual({});
    await app.set({ target: 'none' });
    expect(await app.target()).toEqual({});
    expect(app.emitted).toEqual([
      {
        name: 'targetChanged',
        data: {
          sessionID: 'one',
          url: mr,
          issueUrl: issue,
          targets: [{ url: mr, issueUrl: issue }],
        },
      },
      { name: 'targetChanged', data: { sessionID: 'one' } },
    ]);
    await app.cleanup();
    expect(app.disposed).toEqual(['command', 'tool', 'rpc']);

    const reloaded = await harness({ storage });

    await reloaded.set({ target: nextMr });
    expect(await reloaded.target()).toEqual({ url: nextMr, targets: [{ url: nextMr }] });
    await reloaded.cleanup();
  });

  test('keeps the inferred issue of a stored target when adding another', async () => {
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr, branchIssue: '123' }], prefix: '[#123, !45]' }],
    ]);
    const app = await harness({ storage, sourceBranches: new Map([['456', '999-other']]) });

    expect(await app.target()).toEqual({ url: mr, targets: [{ url: mr }] });
    await app.set({ target: nextMr, operation: 'add' });
    // The stored target keeps its inferred issue, so only the new one is looked up.
    expect(app.sourceLookups.map((ref) => ref.iid)).toEqual(['789']);
    expect(storage.get('sessions/one')).toEqual({
      targets: [{ url: mr, branchIssue: '123' }, { url: nextMr }],
      prefix: '[○ !456, !789]',
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789] Review changes');
    await app.cleanup();
  });

  test('sets, adds, and removes several targets', async () => {
    const app = await harness({
      sourceBranches: new Map([
        ['456', '321-fix-timeout'],
        ['101', '5-other'],
      ]),
    });
    const third = 'https://gitlab.com/group/other/-/merge_requests/101';

    expect(await app.set({ targets: [mr, nextMr] })).toEqual({
      content: `Session targets (2):\n- ${mr}\n- ${nextMr}`,
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789] Review changes');
    expect(await app.context()).toContain(
      `Current session target: 2 targets: [{"url":"${mr}","branchIssue":"321"},{"url":"${nextMr}"}]`,
    );

    await app.set({ target: third, operation: 'add' });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789, !101] Review changes');
    expect(await app.target()).toEqual({
      url: mr,
      targets: [{ url: mr }, { url: nextMr }, { url: third }],
    });
    expect(app.emitted.at(-1)?.data).toMatchObject({
      sessionID: 'one',
      targets: [{ url: mr }, { url: nextMr }, { url: third }],
    });

    expect(await app.set({ targets: [nextMr, issue], operation: 'remove' })).toEqual({
      content: `Session targets (2):\n- ${mr}\n- ${third}\nNot session targets, so not removed: ${issue}`,
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !101] Review changes');

    // The remaining target shows its inferred issue again, without another lookup.
    await app.set({ target: third, operation: 'remove' });
    expect(app.sessions.get('one')?.title).toBe('[○ #321, !456] Review changes');
    expect(app.sourceLookups.map((ref) => ref.iid)).toEqual(['456', '789', '101']);

    expect(await app.set({ target: mr, operation: 'remove' })).toEqual({
      content: 'Session target: none.',
    });
    expect(app.sessions.get('one')?.title).toBe('Review changes');
    expect(await app.context()).toContain('Current session target: none.');
    await app.cleanup();
  });

  test('prunes merged and closed targets without naming URLs', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    forge.set('group/project', '789', { state: 'closed' });
    forge.set('group/other', '101');
    forge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });
    const app = await harness({ status: forge, pluginOptions: quiet });
    const third = 'https://gitlab.com/group/other/-/merge_requests/101';

    await app.set({ targets: [mr, nextMr, third, issue] });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789, !101, #42] Review changes');
    expect(await app.set({ operation: 'prune' })).toEqual({
      content: `Session target: ${third}\nRemoved merged or closed targets: ${mr}, ${nextMr}, ${issue}`,
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !101, ✓ !456, !789, #42] Review changes');
    expect(await app.context()).toContain(`Current session target: {"url":"${third}"}`);
    await app.cleanup();
  });

  test('keeps a prune target whose lookup fails, and says so', async () => {
    const forge = new StatusForge();

    forge.failingLookups.add('group/project!456');
    forge.set('group/project', '789');
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ targets: [mr, nextMr] });
    expect(await app.set({ operation: 'prune' })).toEqual({
      content: `Session targets (2):\n- ${mr}\n- ${nextMr}\nCould not check, so kept: ${mr}`,
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789] Review changes');
    await app.cleanup();
  });

  test('reports a prune that finds nothing closed', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456');
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: mr });
    expect(await app.set({ operation: 'prune' })).toEqual({
      content: `Session target: ${mr}\nNo target merged or closed.`,
    });
    await app.cleanup();
  });

  test('refuses to prune without forge access', async () => {
    const app = await harness();

    await app.set({ target: mr });
    await expect(app.set({ operation: 'prune' })).rejects.toThrow('Pruning needs forge access');
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    await app.cleanup();
  });

  test('prune keeps the closed references in the title', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: mr });
    await app.set({ operation: 'prune' });
    // The last target left the active list, but its reference stays.
    expect(app.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
    expect(app.storage.get('sessions/one')).toEqual({
      retired: [{ url: mr }],
      prefix: '[✓ !456]',
    });
    // A title-only update keeps the retired reference.
    app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'one' } });
    await settle();
    expect(app.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
    await app.cleanup();
  });

  test('retired references survive a reload and un-retire when set again', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: mr });
    await app.set({ operation: 'prune' });
    await app.cleanup();

    const reloaded = await harness({ storage: app.storage, sessions: app.sessions });

    // Replacing the (empty) active target doesn't wipe the history.
    await reloaded.set({ target: nextMr });
    expect(reloaded.sessions.get('one')?.title).toBe('[○ !789, ✓ !456] Review changes');
    // Setting a retired URL again un-retires it.
    await reloaded.set({ target: mr });
    expect(reloaded.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(reloaded.storage.get('sessions/one')).toEqual({
      targets: [{ url: mr }],
      prefix: '[○ !456]',
    });
    await reloaded.cleanup();
  });

  test('clearing every target also clears the retired references', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: mr });
    await app.set({ operation: 'prune' });
    await app.set({ target: 'none' });
    expect(app.sessions.get('one')?.title).toBe('Review changes');
    expect(app.storage.get('sessions/one')).toEqual({});
    await app.cleanup();
  });

  test('removing a named URL also drops it from the retired references without reporting it missing', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    forge.set('group/project', '789');
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ targets: [mr, nextMr] });
    await app.set({ operation: 'prune' });
    expect(app.sessions.get('one')?.title).toBe('[○ !789, ✓ !456] Review changes');
    expect(await app.set({ target: mr, operation: 'remove' })).toEqual({
      content: `Session target: ${nextMr}`,
    });
    expect(app.sessions.get('one')?.title).toBe('[○ !789] Review changes');
    expect(app.storage.get('sessions/one')).toEqual({
      targets: [{ url: nextMr }],
      prefix: '[○ !789]',
    });
    await app.cleanup();
  });

  test('orders newly pruned targets first so older retired references collapse into +N', async () => {
    const forge = new StatusForge();
    const mr1 = 'https://gitlab.com/group/project/-/merge_requests/1';
    const mr2 = 'https://gitlab.com/group/project/-/merge_requests/2';
    const mr3 = 'https://gitlab.com/group/project/-/merge_requests/3';
    const mr4 = 'https://gitlab.com/group/project/-/merge_requests/4';
    const mr5 = 'https://gitlab.com/group/project/-/merge_requests/5';

    forge.set('group/project', '1', { state: 'merged' });
    forge.set('group/project', '2', { state: 'merged' });
    forge.set('group/project', '3');
    forge.set('group/project', '4');
    forge.set('group/project', '5');
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ targets: [mr1, mr2, mr3, mr4, mr5] });
    await app.set({ operation: 'prune' });
    expect(app.sessions.get('one')?.title).toBe('[○ !3, !4, !5, +2] Review changes');
    forge.set('group/project', '3', { state: 'merged' });
    forge.set('group/project', '4', { state: 'merged' });
    await app.set({ operation: 'prune' });
    // !3 and !4 were retired more recently than !1 and !2, so they stay visible while !1 and !2 collapse.
    expect(app.sessions.get('one')?.title).toBe('[○ !5, ✓ !3, !4, +2] Review changes');
    await app.cleanup();
  });

  test('tells the agent to set every target of a task, even ones it has to find', async () => {
    const app = await harness();
    const guidance = await app.context();

    expect(guidance).toContain('with all of their full URLs in targets');
    expect(guidance).toContain(
      'If the user describes them instead of linking them, find them first',
    );
    expect(guidance).toContain('use operation "add" so they are kept');
    expect(guidance).not.toMatch(/weekly|distill/i);
    await app.cleanup();
  });

  test('relates a batch of MRs to one issue and shows it first in the title', async () => {
    const app = await harness();

    await app.set({ targets: [mr, nextMr], issue_url: issue });
    expect(app.storage.get('sessions/one')).toMatchObject({
      targets: [
        { url: mr, issueUrl: issue },
        { url: nextMr, issueUrl: issue },
      ],
    });
    expect(app.sessions.get('one')?.title).toBe('[○ #42, !456, !789] Review changes');
    await app.cleanup();
  });

  test('rejects invalid batches without changing the targets', async () => {
    const app = await harness();

    await app.set({ targets: [mr, nextMr] });
    await expect(app.set({ targets: [mr, 'branch'] })).rejects.toThrow();
    await expect(app.set({ targets: [mr, issue], issue_url: issue })).rejects.toThrow();
    expect(app.sessions.get('one')?.title).toBe('[○ !456, !789] Review changes');
    await app.cleanup();
  });

  test('skips child sessions and sessions in another location', async () => {
    const app = await harness();

    app.sessions.get('one')!.parentID = 'parent';
    expect(await app.context()).toBe('');
    await expect(app.set({ target: mr })).rejects.toThrow('root session');
    app.sessions.get('two')!.location.directory = '/another/location';
    expect(await app.context('two')).toBe('');
    await expect(app.set({ target: mr }, 'two')).rejects.toThrow('root session');
    await app.cleanup();
  });

  test('keeps targets and titles but serves no status with status off', async () => {
    const forge = new StatusForge();
    const app = await harness({ status: forge, pluginOptions: { status: false } });

    await app.set({ target: mr });
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(await app.watch(['one'], 'one')).toEqual({ enabled: false, statuses: {} });
    expect((await app.refresh()).enabled).toBe(false);
    expect(forge.lookups).toEqual([]);
    await app.cleanup();
  });

  test('still runs Forgekeeper steps queued earlier without tools or history when status is off', async () => {
    const tagged = new ProviderMessage({
      role: 'user',
      content: [{ type: 'text', text: 'Update\n\n[forgekeeper:msg_forgekeeper_summary_abc]' }],
    });
    const earlier = new ProviderMessage({
      role: 'user',
      content: [{ type: 'text', text: 'work' }],
    });
    // A summary queued before monitoring was turned off, and its record.
    const storage = new Map<string, unknown>([
      ['status/summaries/one/msg_forgekeeper_summary_abc', { findings: 'secret review text' }],
    ]);
    const transcripts = new Map<string, Transcript>([
      ['one', [{ type: 'synthetic', id: 'msg_forgekeeper_summary_abc' }]],
    ]);
    const app = await harness({
      storage,
      transcripts,
      status: new StatusForge(),
      pluginOptions: { status: false },
    });
    const partial = {
      role: 'assistant',
      content: [{ type: 'text', text: 'partial review findings that must be dropped' }],
    };
    const continuation = new ProviderMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces.',
        },
      ],
    });

    for (const messages of [
      [earlier, tagged],
      // Without the tag, such as after a compaction, the stored record and
      // the context still show the step.
      [earlier],
      // A truncated summary retrying after status was disabled must also drop
      // partial output and the continuation prompt.
      [earlier, tagged, partial, continuation],
    ]) {
      const request = await app.request('one', false, messages);

      expect(request.tools).toEqual({});
      expect(request.options.maxTokens).toBe(SUMMARY_MAX_TOKENS);
      expect(request.messages).toHaveLength(1);
      expect(textOf(request)).toContain('The review text is unavailable');
      expect(textOf(request)).not.toContain('secret review text');
      expect(JSON.stringify(request.messages)).not.toContain('partial review findings');
      expect(await app.toolCall()).toContain('Tools are disabled');
      expect(await app.permission()).toBe('deny');
    }

    const capped = await app.request(
      'one',
      false,
      [earlier, tagged, partial, continuation],
      undefined,
      { maxTokens: 4_096 },
    );

    expect(capped.options.maxTokens).toBe(4_096);
    expect(capped.messages).toHaveLength(1);
    // A user prompt ends the step, and later requests run as usual.
    app.prompt();
    const ordinary = await app.request('one', false, [earlier]);

    expect(Object.keys(ordinary.tools)).toEqual(['read', 'bash']);
    expect(await app.toolCall()).toBeUndefined();
    expect(await app.permission()).toBe('allow');
    // Sessions without Forgekeeper steps aren't restricted.
    expect(Object.keys((await app.request('two', false, [earlier])).tools)).toEqual([
      'read',
      'bash',
    ]);
    await app.cleanup();
  });

  test('keeps tools for an ordinary turn compacted while status is off and a summary record remains', async () => {
    const storage = new Map<string, unknown>([
      ['status/summaries/one/msg_forgekeeper_summary_abc', { findings: 'secret review text' }],
    ]);
    const transcripts = new Map<string, Transcript>([
      ['one', [{ type: 'user', id: 'msg_user_work', time: { created: 500 } }]],
    ]);
    const app = await harness({ storage, transcripts, pluginOptions: { status: false } });
    const work = new ProviderMessage({ role: 'user', content: [{ type: 'text', text: 'work' }] });

    await app.compact();
    transcripts.set('one', [{ type: 'compaction', id: 'msg_compacted', time: { created: 1_000 } }]);
    const request = await app.request('one', false, [work]);

    expect(Object.keys(request.tools)).toEqual(['read', 'bash']);
    expect(await app.toolCall()).toBeUndefined();
    // Without a recorded turn, the step may be a summary.
    storage.delete('status/turns/one');
    const unknown = await app.request('one', false, [work]);

    expect(unknown.tools).toEqual({});
    expect(textOf(unknown)).toContain('The review text is unavailable');
    await app.cleanup();
  });

  test("never blocks the model request when the session can't be read", async () => {
    const app = await harness({ failingSession: true });

    expect(await app.context()).toBe('');
    await app.cleanup();
  });
});

describe('startup sweep', () => {
  test('renames the prefixes of earlier runs to the current format on startup', async () => {
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[!456] Review changes';
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[!456]' }],
    ]);
    const app = await harness({ sessions, storage });

    await settle();
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(app.storage.get('sessions/one')).toEqual({
      targets: [{ url: mr }],
      prefix: '[○ !456]',
    });
    await app.cleanup();

    // The next startup hits the directory watermark and does no scan, rename, or write.
    const reloaded = await harness({ sessions, storage });

    await settle();
    expect(reloaded.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(reloaded.renames()).toBe(0);
    expect(reloaded.scanCalls()).toBe(0);
    expect(reloaded.storageWrites()).toBe(0);
    await reloaded.cleanup();
  });

  test('skips a fork that has no record of its own and avoids duplicating its prefix on later updates', async () => {
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[!456] Review changes';
    sessions.set('fork', {
      title: '[!456] Review changes (fork #1)',
      location: { directory: '/repo' },
      parentID: undefined,
      fork: { sessionID: 'one' },
    });
    sessions.set('fork-retarget', {
      title: '[!456] Review changes (fork #2)',
      location: { directory: '/repo' },
      parentID: undefined,
      fork: { sessionID: 'one' },
    });
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[!456]' }],
    ]);
    const app = await harness({ sessions, storage });

    await settle();
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    // The fork keeps the prefix it copied, and no record is saved for it.
    expect(app.sessions.get('fork')?.title).toBe('[!456] Review changes (fork #1)');
    expect(app.storage.get('sessions/fork')).toBeUndefined();

    // When the fork later updates or retargets, the ancestor's new prefix does not duplicate [!456].
    app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'fork' } });
    await settle();
    expect(app.sessions.get('fork')?.title).toBe('[○ !456] Review changes (fork #1)');

    await app.set({ target: nextMr }, 'fork-retarget');
    expect(app.sessions.get('fork-retarget')?.title).toBe('[○ !789] Review changes (fork #2)');
    await app.cleanup();
  });

  test('skips archived sessions until they are unarchived, and reconciles moved sessions', async () => {
    const sessions = defaultSessions();
    const one = sessions.get('one')! as { title: string; time?: { archived?: number } };

    one.title = '[!456] Review changes';
    one.time = { archived: 1 };
    sessions.set('moved', {
      title: '[!789] Moved session',
      location: { directory: '/other' },
      parentID: undefined,
    });
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[!456]' }],
      ['sessions/moved', { targets: [{ url: nextMr }], prefix: '[!789]' }],
    ]);
    const app = await harness({ sessions, storage });

    await settle();
    expect(app.sessions.get('one')?.title).toBe('[!456] Review changes');
    expect(app.storage.get('sessions/one')).toEqual({ targets: [{ url: mr }], prefix: '[!456]' });

    delete one.time;
    app.emit({ type: 'session.unarchived', data: { sessionID: 'one' } });
    sessions.get('moved')!.location.directory = '/repo';
    app.emit({ type: 'session.moved', data: { sessionID: 'moved' } });
    await settle();
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(app.sessions.get('moved')?.title).toBe('[○ !789] Moved session');
    await app.cleanup();
  });

  test('renames every owned session across scan pages and session.list pages', async () => {
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[!456] Review changes';
    sessions.get('two')!.title = '[!789] Other session';
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[!456]' }],
      ['sessions/two', { targets: [{ url: nextMr }], prefix: '[!789]' }],
    ]);
    const app = await harness({ sessions, storage, scanPageSize: 1 });

    await settle();
    expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect(app.sessions.get('two')?.title).toBe('[○ !789] Other session');
    await app.cleanup();

    // Changing custom marks renames across paginated session.list without scanning storage.
    const listed = await harness({
      sessions,
      storage,
      sessionList: true,
      sessionListPageSize: 1,
      pluginOptions: { title: { active: '🔵', retired: '✅' } },
    });

    await settle();
    expect(listed.sessions.get('one')?.title).toBe('[🔵 !456] Review changes');
    expect(listed.sessions.get('two')?.title).toBe('[🔵 !789] Other session');
    expect(listed.sessionListCalls()).toBe(2);
    expect(listed.scanCalls()).toBe(0);
    await listed.cleanup();
  });

  test('batches forge-backed retired-target refreshes on startup, respects cooldown, and keeps retired-only sessions cleanable', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    forge.set('group/project', '789');
    forge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });
    let clock = 10_000;
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[○ !456] Review changes';
    sessions.get('two')!.title = '[○ !789, #42] Other session';
    sessions.set('retired', {
      title: '[✓ !456] Already retired',
      location: { directory: '/repo' },
      parentID: undefined,
    });
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[○ !456]' }],
      ['sessions/two', { targets: [{ url: nextMr }, { url: issue }], prefix: '[○ !789, #42]' }],
      ['sessions/retired', { retired: [{ url: mr }], prefix: '[✓ !456]' }],
    ]);

    const app = await harness({
      sessions,
      storage,
      status: forge,
      sessionList: true,
      now: () => clock,
      pluginOptions: quiet,
    });

    await settle();

    // Both active MRs across sessions one and two were checked in a single batched call; retired-only session skipped.
    expect(forge.stateLookups).toEqual([{ project: 'group/project', numbers: ['456', '789'] }]);
    expect(forge.issueStateLookups).toEqual([{ project: 'group/project', numbers: ['42'] }]);
    expect(app.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
    expect(app.sessions.get('two')?.title).toBe('[○ !789, ✓ #42] Other session');
    expect(app.storage.get('sessions/one')).toEqual({
      retired: [{ url: mr }],
      prefix: '[✓ !456]',
    });
    expect(app.storage.get('sessions/two')).toEqual({
      targets: [{ url: nextMr }],
      retired: [{ url: issue }],
      prefix: '[○ !789, ✓ #42]',
    });
    expect(app.notices()).toContainEqual({
      message: 'Retired 2 merged or closed targets across 2 sessions.',
      variant: 'info',
    });

    // Session one has only retired targets left, yet remains eligible for /forge-cleanup.
    const candidates = await app.cleanupCandidates();

    expect(candidates.candidates.map((candidate) => candidate.sessionID).sort()).toEqual([
      'one',
      'retired',
    ]);
    const cleaned = await app.cleanupSessions(['one']);

    expect(cleaned.archived).toEqual(['one']);
    // A fork whose archived ancestor has only retired targets still resolves via cleanupTargets.
    sessions.set('retired-fork', {
      title: '[✓ !456] Review changes (fork #1)',
      location: { directory: '/repo' },
      parentID: undefined,
      fork: { sessionID: 'one' },
    });
    const afterArchive = await app.cleanupCandidates();

    expect(afterArchive.candidates.map((candidate) => candidate.sessionID).sort()).toEqual([
      'retired',
      'retired-fork',
    ]);
    await app.cleanup();

    // Reloading within the cooldown performs zero forge lookups.
    forge.stateLookups.length = 0;
    forge.issueStateLookups.length = 0;
    const warm = await harness({
      sessions,
      storage,
      status: forge,
      sessionList: true,
      now: () => clock + 60_000,
      pluginOptions: quiet,
    });

    await settle();
    expect(forge.stateLookups).toEqual([]);
    expect(forge.issueStateLookups).toEqual([]);
    await warm.cleanup();

    // After the cooldown expires, merging !789 retires it on startup.
    forge.set('group/project', '789', { state: 'merged' });
    clock += 2 * 60 * 60_000;
    const cooled = await harness({
      sessions,
      storage,
      status: forge,
      sessionList: true,
      now: () => clock,
      pluginOptions: quiet,
    });

    await settle();
    expect(forge.stateLookups).toEqual([{ project: 'group/project', numbers: ['789'] }]);
    expect(cooled.sessions.get('two')?.title).toBe('[✓ !789, #42] Other session');
    expect(cooled.notices()).toContainEqual({
      message: 'Retired 1 merged or closed target in 1 session.',
      variant: 'info',
    });
    await cooled.cleanup();
  });

  test('skips forge refresh when status is disabled and preserves unread inbox items on startup', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'merged' });
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[○ !456] Review changes';
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[○ !456]' }],
      [
        `feedback-inbox/${encodeURIComponent('/repo')}`,
        {
          paused: false,
          items: [
            {
              id: 'merged-456',
              kind: 'merged',
              sessionID: 'one',
              url: mr,
              title: '!456 merged',
              links: [mr],
              at: 1,
            },
          ],
        },
      ],
    ]);

    const disabled = await harness({
      sessions,
      storage,
      status: forge,
      pluginOptions: { status: false },
    });

    await settle();
    expect(forge.stateLookups).toEqual([]);
    expect(disabled.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    await disabled.cleanup();

    // With status enabled, the unread inbox item prevents auto-retiring !456 on startup.
    const enabled = await harness({
      sessions,
      storage,
      status: forge,
      pluginOptions: quiet,
    });

    await settle();
    expect(enabled.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    expect((await enabled.feedback()).items).toHaveLength(1);

    // Once the user marks that inbox item read, it stays in the inbox with `read: true`
    // and no longer blocks retirement on the next startup.
    await enabled.markFeedbackRead(['merged-456']);
    expect((await enabled.feedback()).items[0]?.read).toBe(true);
    await enabled.cleanup();

    const afterRead = await harness({
      sessions,
      storage,
      status: forge,
      pluginOptions: quiet,
    });

    await settle();
    expect(afterRead.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
    await afterRead.cleanup();
  });

  test.each(['resume', 'summary', 'passive', 'undelivered'] as const)(
    'reconciles existing merged targets on startup with %s delivery',
    async (mode) => {
      const forge = new StatusForge();

      forge.set('group/project', '456', { state: 'merged' });
      const sessions = defaultSessions();

      sessions.get('one')!.title = '[○ !456] Review changes';
      const storage = new Map<string, unknown>([
        ['sessions/one', { targets: [{ url: mr }], prefix: '[○ !456]' }],
        [
          'feedback-inbox/%2Frepo',
          {
            paused: false,
            items: [
              {
                id: 'merged-456',
                kind: 'merged',
                sessionID: 'one',
                url: mr,
                title: '!456 merged',
                links: [mr],
                at: 0,
                delivery: mode === 'undelivered' ? 'resume' : mode,
                ...(mode === 'undelivered' ? {} : { notifiedAt: 0 }),
                ...(mode === 'passive' ? { passiveContext: true } : {}),
              },
            ],
          },
        ],
      ]);
      const app = await harness({ status: forge, sessions, storage, pluginOptions: quiet });

      try {
        await settle();
        const retires = mode === 'resume' || mode === 'summary';

        expect(sessions.get('one')?.title).toBe(`[${retires ? '✓' : '○'} !456] Review changes`);
        expect((await app.feedback()).items).toHaveLength(retires ? 0 : 1);
        expect(app.synthetic).toEqual([]);
      } finally {
        await app.cleanup();
      }
    },
  );

  test('retires a PR/MR that closes live but not one first seen already closed', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456');
    const app = await harness({ status: forge });

    try {
      await app.set({ target: mr });
      await app.watch(['one'], 'one');
      await settle();
      forge.set('group/project', '456', { state: 'closed' });
      await app.refresh('one');
      await settle();
      expect(app.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
      await app.set({ target: mr });
      await app.refresh('one');
      await settle();
      expect(app.sessions.get('one')?.title).toBe('[○ !456] Review changes');
    } finally {
      await app.cleanup();
    }
  });

  test('manual status refresh retires an issue first seen closed and preserves cleanup eligibility', async () => {
    const url = 'https://github.com/owner/repo/issues/103';
    const forge = new StatusForge('github');

    forge.issues.set('owner/repo#103', { forge: 'github', open: false, url });
    const app = await harness({ status: forge });

    try {
      await app.set({ target: url });
      await app.watch(['one'], 'one');
      await settle();
      expect(await app.target('one')).toMatchObject({ url });
      expect(app.storage.get(cleanupWatchKey('one'))).toMatchObject({ ready: true });
      forge.issueReadTargets.length = 0;

      const { snapshot } = await app.refresh('one');

      expect(detailsMessage(snapshot)).toContain(`Issue closed: ${url}`);
      await settle();
      expect(forge.issueReadTargets).toContain('owner/repo#103');
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #103] Review changes');
      expect(app.lastStatus('one')?.snapshot.lookup).toMatchObject({
        issues: [{ url, open: false, retired: true }],
        cleanupReady: { kind: 'closed-issues' },
      });
      expect(app.storage.get(cleanupWatchKey('one'))).toMatchObject({ ready: true });
    } finally {
      await app.cleanup();
    }
  });

  test.each(['missing', 'failed'])(
    'manual status refresh keeps an issue active when its lookup is %s',
    async (outcome) => {
      const forge = new StatusForge();

      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: true,
        assignees: [],
        labels: [],
      });
      const app = await harness({ status: forge });

      try {
        await app.set({ target: issue });
        const initial = await app.refresh('one');

        expect(detailsMessage(initial.snapshot)).toContain(`Issue open: ${issue}`);
        await settle();
        const watch = app.storage.get(cleanupWatchKey('one'));

        expect(watch).toMatchObject({ ready: false, notified: false });
        const lookup = spyOn(forge, 'issue');

        if (outcome === 'failed') lookup.mockRejectedValue(new Error('Forge unavailable'));
        else lookup.mockResolvedValue(undefined);
        const unavailable = await app.refresh('one');

        expect(lookup).toHaveBeenCalledTimes(1);
        if (outcome === 'failed') {
          expect(detailsMessage(unavailable.snapshot)).toContain(`Issue open: ${issue}`);
          expect(detailsMessage(unavailable.snapshot)).toContain('Forge unavailable');
          expect(footerSegments(unavailable.snapshot).map((segment) => segment.text)).toEqual([
            '#42',
            'open',
            'stale',
          ]);
        } else {
          expect(detailsMessage(unavailable.snapshot)).toContain(`Issue unavailable: ${issue}`);
          expect(footerSegments(unavailable.snapshot).map((segment) => segment.text)).toEqual([
            '#42',
            'unavailable',
          ]);
        }

        expect(unavailable.snapshot.lookup?.cleanupReady).toBeUndefined();
        await settle();
        expect(await app.target('one')).toMatchObject({ url: issue });
        expect(app.storage.get(cleanupWatchKey('one'))).toEqual(watch);
      } finally {
        await app.cleanup();
      }
    },
  );

  test('preserves previous issue workflow status with stale warning on transient refresh failure and recovers on retry', async () => {
    const forge = new StatusForge();

    forge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: true,
      status: 'In dev',
      assignees: [],
      labels: [],
    });
    const app = await harness({ status: forge, pluginOptions: quiet });

    try {
      await app.set({ target: issue });
      const initial = await app.refresh('one');

      expect(footerSegments(initial.snapshot).map((segment) => segment.text)).toEqual([
        '#42',
        'In dev',
      ]);

      const lookup = spyOn(forge, 'issue').mockRejectedValueOnce(new Error('502 Bad Gateway'));
      const failed = await app.refresh('one');

      expect(lookup).toHaveBeenCalledTimes(1);
      expect(footerSegments(failed.snapshot).map((segment) => segment.text)).toEqual([
        '#42',
        'In dev',
        'stale',
      ]);
      expect(statusPill(failed.snapshot, { external: () => {} })).toMatchObject({
        label: '#42 · stale · In dev',
        tone: 'warning',
      });
      expect(detailsMessage(failed.snapshot)).toContain(`Issue open (In dev): ${issue}`);
      expect(detailsMessage(failed.snapshot)).toContain('502 Bad Gateway');

      lookup.mockRestore();
      const recovered = await app.refresh('one');

      expect(footerSegments(recovered.snapshot).map((segment) => segment.text)).toEqual([
        '#42',
        'In dev',
      ]);
      expect(recovered.snapshot.error).toBeUndefined();
    } finally {
      await app.cleanup();
    }
  });

  test('preserves previous issue status on transient failure in mixed sessions and does not retire an attached closed issue on a failed manual refresh', async () => {
    const forge = new StatusForge();
    const issueUrl = 'https://gitlab.com/group/a/-/issues/99';

    forge.set('group/a', '1', { state: 'opened' });
    forge.issues.set('group/a#99', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });
    const app = await harness({ status: forge, pluginOptions: quiet });

    try {
      // Explicitly attach an already-closed issue alongside an open MR.
      await app.set({ targets: [projectA, issueUrl] });
      await app.watch(['one'], 'one');
      await settle();

      // First automatic lookup observes it closed, but keeps it active because it was attached closed.
      expect(await app.target('one')).toMatchObject({
        targets: [{ url: projectA }, { url: issueUrl }],
      });
      expect(app.lastStatus('one')?.snapshot.lookup).toMatchObject({
        kind: 'found',
        issues: [{ url: issueUrl, open: false }],
      });

      // A failing manual refresh must preserve the prior issue status AND must not retire it.
      const lookup = spyOn(forge, 'issue').mockRejectedValueOnce(new Error('rate limited'));
      const refreshed = await app.refresh('one');

      expect(lookup).toHaveBeenCalledTimes(1);
      expect(refreshed.snapshot.lookup).toMatchObject({
        kind: 'found',
        issues: [{ url: issueUrl, open: false }],
      });
      await settle();
      expect(await app.target('one')).toMatchObject({
        targets: [{ url: projectA }, { url: issueUrl }],
      });
    } finally {
      await app.cleanup();
    }
  });

  test('defers retiring a GitHub PR whose lifecycle record or unread inbox item uses different repo casing', async () => {
    const ghLower = 'https://github.com/owner/repo/pull/42';
    const ghUpper = 'https://github.com/Owner/Repo/pull/42';
    const ghForge = new StatusForge('github');

    ghForge.set('Owner/Repo', '42', { state: 'merged' });
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[○ #42] Ship fix';
    sessions.get('two')!.title = '[○ #42] Follow up';
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: ghLower }], prefix: '[○ #42]' }],
      ['sessions/two', { targets: [{ url: ghLower }], prefix: '[○ #42]' }],
      [
        `status/lifecycle/one/${encodeURIComponent(ghUpper)}`,
        { sessionID: 'one', url: ghUpper, reference: '#42', state: 'opened', pending: [] },
      ],
      [
        `feedback-inbox/${encodeURIComponent('/repo')}`,
        {
          paused: false,
          items: [
            {
              id: 'merged-42',
              kind: 'merged',
              sessionID: 'two',
              url: ghUpper,
              title: '#42 merged',
              links: [ghUpper],
              at: 1,
            },
          ],
        },
      ],
    ]);

    const app = await harness({
      sessions,
      storage,
      status: ghForge,
      pluginOptions: quiet,
    });

    await settle();
    expect(app.sessions.get('one')?.title).toBe('[○ #42] Ship fix');
    expect(app.sessions.get('two')?.title).toBe('[○ #42] Follow up');
    await app.cleanup();
  });

  test('rechecks the forge before retiring a deferred issue or PR/MR on retry', async () => {
    const forge = new StatusForge();

    forge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: true,
      assignees: ['me'],
      labels: [],
    });
    const app = await harness({ status: forge });

    try {
      await app.set({ target: issue });
      await app.watch(['one'], 'one');
      await settle();

      // Pause monitoring, close the issue, refresh (retirement is deferred),
      // then reopen on the forge before resuming monitoring.
      await app.pauseFeedback(true);
      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: false,
        assignees: ['me'],
        labels: [],
      });
      await app.refresh('one');
      await settle();
      expect(app.sessions.get('one')?.title).toBe('[○ #42] Review changes');

      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: true,
        assignees: ['me'],
        labels: [],
      });
      forge.issueStateLookups.length = 0;
      await app.pauseFeedback(false);
      await settle();

      expect(forge.issueStateLookups).toEqual([{ project: 'group/project', numbers: ['42'] }]);
      expect(app.sessions.get('one')?.title).toBe('[○ #42] Review changes');
      expect(await app.target('one')).toMatchObject({ url: issue });
      expect(app.lastStatus('one')?.snapshot.lookup?.cleanupReady).toBeUndefined();

      // Closing the issue again while unpaused still retires it and keeps cleanup eligibility.
      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: false,
        assignees: ['me'],
        labels: [],
      });
      await app.refresh('one');
      await settle();
      expect(app.sessions.get('one')?.title).toBe('[✓ #42] Review changes');
      expect(await app.target('one')).toEqual({});
      expect(app.lastStatus('one')?.snapshot.lookup?.cleanupReady).toEqual({
        kind: 'closed-issues',
        reason: 'Tracked issue closed',
      });
    } finally {
      await app.cleanup();
    }

    // A deferred retry whose forge check fails keeps the target active instead of retiring it.
    const failingForge = new StatusForge();

    failingForge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: true,
      assignees: ['me'],
      labels: [],
    });
    const failingApp = await harness({ status: failingForge });

    try {
      await failingApp.set({ target: issue });
      await failingApp.watch(['one'], 'one');
      await settle();
      await failingApp.pauseFeedback(true);
      failingForge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: false,
        assignees: ['me'],
        labels: [],
      });
      await failingApp.refresh('one');
      await settle();
      failingForge.failingLookups.add('group/project#42');
      await failingApp.pauseFeedback(false);
      await settle();
      expect(failingApp.sessions.get('one')?.title).toBe('[○ #42] Review changes');
      expect(await failingApp.target('one')).toMatchObject({ url: issue });

      // Once the forge responds again and confirms it is still closed, the retry retires it.
      failingForge.failingLookups.delete('group/project#42');
      await failingApp.pauseFeedback(true);
      await failingApp.pauseFeedback(false);
      await settle();
      expect(failingApp.sessions.get('one')?.title).toBe('[✓ #42] Review changes');
      expect(await failingApp.target('one')).toEqual({});
    } finally {
      await failingApp.cleanup();
    }

    // Marking an unread inbox item read rechecks a deferred MR and keeps it if reopened.
    const reopenedMrForge = new StatusForge();

    reopenedMrForge.set('group/project', '456');
    const reopenedMrApp = await harness({
      status: reopenedMrForge,
      pluginOptions: { inbox: true, delivery: { lifecycle: 'inbox' } },
    });

    try {
      await reopenedMrApp.set({ target: mr });
      await reopenedMrApp.watch(['one'], 'one');
      await settle();
      reopenedMrForge.set('group/project', '456', { state: 'merged' });
      await reopenedMrApp.refresh('one');
      await settle();
      expect(reopenedMrApp.sessions.get('one')?.title).toBe('[○ !456] Review changes');
      const [mergedItem] = (await reopenedMrApp.feedback()).items;

      expect(mergedItem?.kind).toBe('merged');

      reopenedMrForge.set('group/project', '456', { state: 'opened' });
      reopenedMrForge.stateLookups.length = 0;
      await reopenedMrApp.markFeedbackRead([mergedItem.id]);
      await settle();
      expect(reopenedMrForge.stateLookups).toEqual([
        { project: 'group/project', numbers: ['456'] },
      ]);
      expect(reopenedMrApp.sessions.get('one')?.title).toBe('[○ !456] Review changes');
      expect(await reopenedMrApp.target('one')).toMatchObject({ url: mr });
    } finally {
      await reopenedMrApp.cleanup();
    }
  });

  test('keeps cleanup eligibility available after retiring the last merged target without restarting monitoring', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456');
    const app = await harness({
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'resume' } },
    });

    try {
      await app.set({ target: mr });
      await app.watch(['one'], 'one');
      await settle();

      forge.set('group/project', '456', { state: 'merged' });
      await app.refresh('one');
      await settle();

      expect(app.sessions.get('one')?.title).toBe('[✓ !456] Review changes');
      expect(await app.target('one')).toEqual({});
      expect(app.lastStatus('one')?.snapshot.lookup).toEqual({
        kind: 'none',
        reason: 'The session target is retired',
        forge: 'gitlab',
        cleanupReady: {
          kind: 'merged-requests',
          reason: 'MR merged',
          targets: [{ url: 'https://gitlab.com/group/project/-/merge_requests/456' }],
        },
      });
      expect(
        app
          .notices()
          .filter(
            (notice) => (notice as { title?: string }).title === 'MR merged — ready to archive',
          ),
      ).toHaveLength(1);
      expect((await app.cleanupCandidates()).candidates.map((c) => c.sessionID)).toEqual(['one']);

      // Feedback monitoring does not restart after retirement.
      await app.watch(['one'], undefined);
      await settle();
      const monitoring = await app.monitoringStatus('one');

      expect(monitoring.discovered).toBe(false);
      expect(monitoring.polling).toBe(false);
      expect(monitoring.targets).toEqual([]);

      // Clearing targets explicitly removes retired targets and cleanup eligibility.
      await app.set({ target: 'none' });
      await app.watch(['one'], 'one');
      await settle();
      expect(app.lastStatus('one')?.snapshot.lookup).toEqual({
        kind: 'none',
        reason: 'No session target is set',
      });
    } finally {
      await app.cleanup();
    }
  });

  test('pruning the last merged PR updates cleanup-watch, publishes cleanupReady, and fires the ready-to-archive notice', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'opened' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    try {
      await app.set({ target: mr });
      await app.watch(['one'], 'one');
      await settle();
      // Prime statusCache and cleanup-watch while the MR is still open.
      expect(app.storage.get(cleanupWatchKey('one'))).toMatchObject({
        ready: false,
        notified: false,
      });

      // Merge on the forge without refreshing first, then prune explicitly.
      forge.set('group/project', '456', { state: 'merged' });
      await app.set({ operation: 'prune' });
      await settle();

      expect(app.lastStatus('one')?.snapshot.lookup).toEqual({
        kind: 'none',
        reason: 'The session target is retired',
        forge: 'gitlab',
        cleanupReady: {
          kind: 'merged-requests',
          reason: 'MR merged',
          targets: [{ url: 'https://gitlab.com/group/project/-/merge_requests/456' }],
        },
      });
      expect(app.storage.get(cleanupWatchKey('one'))).toMatchObject({
        ready: true,
        notified: true,
      });
      expect(
        app
          .notices()
          .filter(
            (notice) => (notice as { title?: string }).title === 'MR merged — ready to archive',
          ),
      ).toHaveLength(1);
    } finally {
      await app.cleanup();
    }
  });

  test('pruning a closed unmerged PR does not mark cleanup-watch ready or emit a ready-to-archive notice', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456', { state: 'opened' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    try {
      await app.set({ target: mr });
      await app.watch(['one'], 'one');
      await settle();

      forge.set('group/project', '456', { state: 'closed' });
      await app.set({ operation: 'prune' });
      await settle();

      expect(app.lastStatus('one')?.snapshot.lookup?.cleanupReady).toBeUndefined();
      expect(app.storage.get(cleanupWatchKey('one'))).toMatchObject({
        ready: false,
        notified: false,
      });
      expect(
        app
          .notices()
          .some((notice) =>
            ((notice as { title?: string }).title ?? '').includes('ready to archive'),
          ),
      ).toBe(false);
    } finally {
      await app.cleanup();
    }
  });

  test('retires a closed MR with an old opened lifecycle baseline when watch.lifecycle is disabled, while still blocking on pending events', async () => {
    const storage = new Map<string, unknown>();
    const sessions = defaultSessions();
    const forge = new StatusForge();

    forge.set('group/project', '456');

    // First run records an opened lifecycle baseline while lifecycle watching is on.
    const withLifecycle = await harness({ status: forge, sessions, storage });

    await withLifecycle.set({ target: mr });
    await withLifecycle.watch(['one'], 'one');
    await settle();
    const lifecycleKey = `status/lifecycle/one/${encodeURIComponent(mr)}`;

    expect(storage.get(lifecycleKey)).toMatchObject({ state: 'opened', pending: [] });
    await withLifecycle.cleanup();

    // Disabling watch.lifecycle lets a fresh terminal lookup supersede the old baseline.
    const withoutLifecycle = await harness({
      status: forge,
      sessions,
      storage,
      pluginOptions: { watch: { lifecycle: false } },
    });

    try {
      await withoutLifecycle.watch(['one'], 'one');
      await settle();
      forge.set('group/project', '456', { state: 'closed' });
      await withoutLifecycle.refresh('one');
      await settle();
      expect(sessions.get('one')?.title).toBe('[✓ !456] Review changes');
      expect(await withoutLifecycle.target('one')).toEqual({});
    } finally {
      await withoutLifecycle.cleanup();
    }

    // Pending lifecycle events still block retirement even when watch.lifecycle is disabled.
    const pendingStorage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[○ !456]' }],
      [
        lifecycleKey,
        {
          sessionID: 'one',
          url: mr,
          reference: '!456',
          state: 'opened',
          pending: [{ kind: 'merged', id: 'pending-1', detectedAt: 1 }],
        },
      ],
    ]);
    const pendingSessions = defaultSessions();

    pendingSessions.get('one')!.title = '[○ !456] Review changes';
    const pendingForge = new StatusForge();

    pendingForge.set('group/project', '456');
    const pendingApp = await harness({
      status: pendingForge,
      sessions: pendingSessions,
      storage: pendingStorage,
      pluginOptions: { watch: { lifecycle: false } },
    });

    try {
      await pendingApp.watch(['one'], 'one');
      await settle();
      pendingForge.set('group/project', '456', { state: 'closed' });
      await pendingApp.refresh('one');
      await settle();
      expect(pendingSessions.get('one')?.title).toBe('[○ !456] Review changes');
      expect(await pendingApp.target('one')).toMatchObject({ url: mr });
    } finally {
      await pendingApp.cleanup();
    }
  });
});

describe('shared target observations', () => {
  test('a first open observation clears stale cleanup readiness for an idle retired session', async () => {
    const forge = new StatusForge();
    const storage = new Map<string, unknown>([
      ['sessions/one', { retired: [{ url: issue }], prefix: '[✓ #42]' }],
      ['sessions/two', { retired: [{ url: issue }], prefix: '[✓ #42]' }],
    ]);

    forge.issues.set('group/project#42', {
      forge: 'gitlab',
      open: false,
      assignees: [],
      labels: [],
    });
    const app = await harness({ status: forge, storage, pluginOptions: quiet });

    try {
      await app.refresh('two');
      await settle();
      expect(app.lastStatus('two')?.snapshot.lookup?.cleanupReady?.kind).toBe('closed-issues');
      for (const key of storage.keys()) {
        if (key.startsWith('status/observed-targets/')) storage.delete(key);
      }

      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: true,
        assignees: [],
        labels: [],
      });
      await app.refresh('one');
      await settle();

      expect(app.lastStatus('two')?.snapshot.lookup?.cleanupReady).toBeUndefined();
      expect(storage.get('status/cleanup-watch/two')).toMatchObject({ ready: false });
    } finally {
      await app.cleanup();
    }
  });

  test('startup retirement checks cleanup readiness even if the shared state did not change', async () => {
    const forge = new StatusForge();
    const key = JSON.stringify([false, 'gitlab', 'gitlab.com', 'group/project', '456']);
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: mr }], prefix: '[○ !456]' }],
      [
        `status/observed-targets/directory%3A%2Frepo/${encodeURIComponent(key)}`,
        { key, state: 'merged', at: 1 },
      ],
    ]);

    forge.set('group/project', '456', { state: 'merged' });
    const app = await harness({ status: forge, storage, pluginOptions: quiet });

    try {
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.lastStatus('one')?.snapshot.lookup?.cleanupReady?.kind).toBe('merged-requests');
      expect(storage.get('status/cleanup-watch/one')).toMatchObject({ ready: true });
    } finally {
      await app.cleanup();
    }
  });

  test('retires an already recorded merge after its inbox update is read', async () => {
    const forge = new StatusForge();
    const sessions = defaultSessions();
    const storage = new Map<string, unknown>();
    const options = { status: forge, sessions, storage, pluginOptions: quiet };

    forge.set('group/project', '456');
    const first = await harness(options);

    try {
      await first.set({ target: mr });
      await first.refresh('one');
      await settle();
      forge.set('group/project', '456', { state: 'merged' });
      await first.refresh('one');
      await settle();
      expect(await first.target('one')).toMatchObject({ url: mr });
    } finally {
      await first.cleanup();
    }

    // Reproduce a session with only the old per-session lifecycle record.
    for (const key of storage.keys()) {
      if (key.startsWith('status/observed-targets/')) storage.delete(key);
    }

    const reloaded = await harness(options);

    try {
      await reloaded.refresh('one');
      await settle();
      const [item] = (await reloaded.feedback()).items;

      expect(item?.kind).toBe('merged');
      expect(await reloaded.target('one')).toMatchObject({ url: mr });
      await reloaded.markFeedbackRead([item.id]);
      await settle();
      expect(await reloaded.target('one')).toEqual({});
    } finally {
      await reloaded.cleanup();
    }
  });

  test.each(['same checkout', 'another worktree'] as const)(
    'publishes issue closure to an idle session in the %s',
    async (scope) => {
      const forge = new StatusForge();
      const sessions = defaultSessions();
      const storage = new Map<string, unknown>();
      const other = scope === 'another worktree';
      const options = {
        sessions,
        storage,
        status: forge,
        projectID: 'shared',
        pluginOptions: quiet,
      };

      if (other) sessions.get('two')!.location.directory = '/worktree';
      forge.issues.set('group/project#42', {
        forge: 'gitlab',
        open: true,
        assignees: [],
        labels: [],
      });
      const observer = await harness(options);
      const receiver = other ? await harness({ ...options, directory: '/worktree' }) : observer;

      try {
        await observer.set({ target: issue });
        await receiver.set({ target: issue }, 'two');
        await receiver.refresh('two');
        await observer.refresh('one');
        await settle();
        expect(receiver.lastStatus('two')?.snapshot.lookup?.cleanupReady).toBeUndefined();

        forge.issues.set('group/project#42', {
          forge: 'gitlab',
          open: false,
          assignees: [],
          labels: [],
        });
        await observer.refresh('one');
        await settle();

        expect(await receiver.target('two')).toEqual({});
        expect(sessions.get('two')?.title).toBe('[✓ #42] Other session');
        expect(receiver.lastStatus('two')?.snapshot.lookup?.cleanupReady?.kind).toBe(
          'closed-issues',
        );
        expect(
          receiver.notices().filter(
            (notice) =>
              JSON.stringify(notice) ===
              JSON.stringify({
                sessionID: 'two',
                title: 'Tracked issue closed — ready to archive',
                message: 'Run /forge-cleanup to archive this session and close its tab.',
                variant: 'info',
                openTab: false,
              }),
          ),
        ).toHaveLength(1);
      } finally {
        if (other) await receiver.cleanup();
        await observer.cleanup();
      }
    },
  );

  test('a merge seen by one session updates the other but waits for its own acknowledgement', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456');
    const app = await harness({ status: forge, pluginOptions: quiet });

    try {
      await app.set({ target: mr });
      await app.set({ target: mr }, 'two');
      await app.refresh('one');
      await app.refresh('two');
      await settle();

      forge.set('group/project', '456', { state: 'merged' });
      await app.refresh('one');
      await settle();

      expect(app.lastStatus('two')?.snapshot.lookup?.cleanupReady?.kind).toBe('merged-requests');
      expect(await app.target('two')).toMatchObject({ url: mr });
      const item = (await app.feedback()).items.find(
        ({ sessionID, kind }) => sessionID === 'two' && kind === 'merged',
      );

      expect(item).toBeDefined();
      await app.markFeedbackRead([item!.id]);
      await settle();
      expect(await app.target('two')).toEqual({});
      expect(await app.target('one')).toMatchObject({ url: mr });
    } finally {
      await app.cleanup();
    }
  });

  test('looks up and retires a GitHub issue tracked alongside a PR when the PR merges and auto-closes it', async () => {
    const ghIssue = 'https://github.com/owner/repo/issues/10';
    const ghPr = 'https://github.com/owner/repo/pull/11';
    const forge = new StatusForge('github');

    forge.issues.set('owner/repo#10', { forge: 'github', open: true, url: ghIssue });
    forge.setPR('owner/repo', '11', { state: 'opened' });
    const app = await harness({
      status: forge,
      pluginOptions: { ...quiet, delivery: { lifecycle: 'resume' } },
    });

    try {
      await app.set({ targets: [ghIssue, ghPr] });
      await app.watch(['one'], 'one');
      await settle();
      expect(forge.issueReadTargets).toContain('owner/repo#10');
      expect(app.sessions.get('one')?.title).toBe('[○ #10, #11] Review changes');

      forge.setPR('owner/repo', '11', { state: 'merged' });
      forge.issues.set('owner/repo#10', { forge: 'github', open: false, url: ghIssue });
      await app.refresh('one');
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #11, #10] Review changes');
    } finally {
      await app.cleanup();
    }
  });

  test('retires a pre-existing closed GitHub issue automatically on lookup without a prior open baseline', async () => {
    const ghIssue = 'https://github.com/owner/repo/issues/104';
    const ghPr = 'https://github.com/owner/repo/pull/105';
    const forge = new StatusForge('github');
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[○ #104, ✓ #105] Review changes';
    forge.issues.set('owner/repo#104', { forge: 'github', open: false, url: ghIssue });
    const now = 10_000;
    const storage = new Map<string, unknown>([
      [
        'sessions/one',
        {
          targets: [{ url: ghIssue }],
          retired: [{ url: ghPr }],
          prefix: '[○ #104, ✓ #105]',
        },
      ],
      // Put the session in startup-sweep cooldown so startup sweep does not retire it first.
      ['title-sweep/%2Frepo', { marks: DEFAULT_TITLE_MARKS, checked: { one: now } }],
    ]);
    const app = await harness({
      status: forge,
      sessions,
      storage,
      now: () => now,
      pluginOptions: quiet,
    });

    try {
      await settle();
      expect(await app.target('one')).toMatchObject({ url: ghIssue });

      await app.watch(['one'], 'one');
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #104, #105] Review changes');
    } finally {
      await app.cleanup();
    }
  });

  test('discovers recent issue-only sessions without an open tab and retires their issue when it closes', async () => {
    const ghIssue = 'https://github.com/owner/repo/issues/106';
    const forge = new StatusForge('github');

    forge.issues.set('owner/repo#106', { forge: 'github', open: true, url: ghIssue });
    const now = Date.now();
    const app = await harness({
      status: forge,
      activity: now - 60_000,
      now: () => now,
      pluginOptions: quiet,
    });

    try {
      await app.set({ target: ghIssue });
      await settle();
      expect(await app.monitoringStatus('one')).toMatchObject({
        discovered: true,
        leased: false,
        polling: true,
      });

      forge.issues.set('owner/repo#106', { forge: 'github', open: false, url: ghIssue });
      await app.refresh('one');
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #106] Review changes');
      expect((await app.monitoringStatus('one')).discovered).toBe(false);
    } finally {
      await app.cleanup();
    }
  });

  test('runs periodic batched sweeps for older idle sessions, skips when paused, and preserves newly attached closed issues', async () => {
    const idleIssue = 'https://github.com/owner/repo/issues/201';
    const attachedIssue = 'https://github.com/owner/repo/issues/202';
    const forge = new StatusForge('github');
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[○ #201] Review changes';
    sessions.get('two')!.title = 'Other session';
    forge.issues.set('owner/repo#201', { forge: 'github', open: true, url: idleIssue });
    forge.issues.set('owner/repo#202', { forge: 'github', open: false, url: attachedIssue });
    let clock = 10_000;
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: idleIssue }], prefix: '[○ #201]' }],
    ]);
    const app = await harness({
      status: forge,
      sessions,
      storage,
      sessionList: true,
      now: () => clock,
      sweepInterval: 30,
      pluginOptions: quiet,
    });

    try {
      await settle();
      expect(await app.target('one')).toMatchObject({ url: idleIssue });

      // Explicitly attach an already-closed issue in session two during this instance.
      await app.set({ target: attachedIssue }, 'two');
      await settle();

      // Pause monitoring, close session one's issue, and advance past cooldown.
      await app.pauseFeedback(true);
      forge.issues.set('owner/repo#201', { forge: 'github', open: false, url: idleIssue });
      clock += 20 * 60_000;
      await new Promise((resolve) => setTimeout(resolve, 80));
      await settle();
      expect(await app.target('one')).toMatchObject({ url: idleIssue });

      // Unpause: the next periodic sweep retires session one's closed issue,
      // but leaves session two's newly attached closed issue active.
      await app.pauseFeedback(false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #201] Review changes');
      expect(await app.target('two')).toMatchObject({ url: attachedIssue });
      expect(app.sessions.get('two')?.title).toBe('[○ #202] Other session');
    } finally {
      await app.cleanup();
    }
  });

  test('retries periodic retirement after the inbox becomes readable again', async () => {
    const url = 'https://github.com/owner/repo/issues/203';
    const inboxKey = 'feedback-inbox/%2Frepo';
    const forge = new StatusForge('github');
    const sessions = defaultSessions();
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url }], prefix: '[○ #203]' }],
    ]);
    let clock = 10_000;

    sessions.get('one')!.title = '[○ #203] Review changes';
    forge.issues.set('owner/repo#203', { forge: 'github', open: true, url });
    const app = await harness({
      status: forge,
      sessions,
      storage,
      sessionList: true,
      now: () => clock,
      sweepInterval: 30,
      pluginOptions: quiet,
    });
    const read = storage.get.bind(storage);
    let failedReads = 0;

    await settle();
    const get = spyOn(storage, 'get').mockImplementation((key) => {
      if (key === inboxKey) {
        failedReads++;
        throw new Error('Inbox unavailable');
      }

      return read(key);
    });

    try {
      forge.issues.set('owner/repo#203', { forge: 'github', open: false, url });
      clock += 20 * 60_000;
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(failedReads).toBeGreaterThan(0);
      expect(await app.target('one')).toMatchObject({ url });

      get.mockRestore();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();
      expect(await app.target('one')).toEqual({});
      expect(app.sessions.get('one')?.title).toBe('[✓ #203] Review changes');
    } finally {
      get.mockRestore();
      await app.cleanup();
    }
  });

  test('does not let a prior opened observation before attachment retire a newly attached closed target on lookup or sweep', async () => {
    const ghIssue = 'https://github.com/owner/repo/issues/301';
    const ghPr = 'https://github.com/owner/repo/pull/302';
    const forge = new StatusForge('github');
    let clock = 10_000;

    forge.issues.set('owner/repo#301', { forge: 'github', open: true, url: ghIssue });
    forge.setPR('owner/repo', '302', { state: 'opened' });
    const app = await harness({
      status: forge,
      sessionList: true,
      now: () => clock,
      sweepInterval: 30,
      pluginOptions: quiet,
    });

    try {
      // Session one observes both targets open at t = 10_000, then detaches.
      await app.set({ targets: [ghIssue, ghPr] }, 'one');
      await app.watch(['one'], 'one');
      await settle();
      await app.set({ target: 'none' }, 'one');
      await app.watch([], undefined);
      await settle();

      // Both targets close on GitHub while unpolled.
      forge.issues.set('owner/repo#301', { forge: 'github', open: false, url: ghIssue });
      forge.setPR('owner/repo', '302', { state: 'closed' });

      // Session two explicitly attaches the already-closed targets at t = 20_000.
      clock = 20_000;
      await app.set({ targets: [ghIssue, ghPr] }, 'two');

      // First lookup at t = 25_000 transitions observed state opened -> closed
      // (changedAt = 25_000 > since = 20_000, but openedAt = 10_000 < 20_000).
      clock = 25_000;
      await app.watch(['two'], 'two');
      await settle();
      expect(await app.target('two')).toMatchObject({
        targets: [{ url: ghIssue }, { url: ghPr }],
      });
      expect(app.sessions.get('two')?.title).toBe('[○ #301, #302] Other session');

      // A periodic sweep after cooldown also observes the targets and must not retire them.
      clock += 20 * 60_000;
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();
      expect(await app.target('two')).toMatchObject({
        targets: [{ url: ghIssue }, { url: ghPr }],
      });
      expect(app.sessions.get('two')?.title).toBe('[○ #301, #302] Other session');

      // If another session later observes the issue reopened (>= since) and closed again (> since),
      // session two retires it via shared observations.
      await app.watch([], undefined);
      clock += 10_000;
      forge.issues.set('owner/repo#301', { forge: 'github', open: true, url: ghIssue });
      await app.set({ target: ghIssue }, 'one');
      await app.refresh('one');
      await settle();

      clock += 10_000;
      forge.issues.set('owner/repo#301', { forge: 'github', open: false, url: ghIssue });
      await app.refresh('one');
      await settle();
      expect(await app.target('two')).toMatchObject({ url: ghPr });
      expect(app.sessions.get('two')?.title).toBe('[○ #302, ✓ #301] Other session');
    } finally {
      await app.cleanup();
    }
  });
});

describe('state shared across instances and reloads', () => {
  // Two sessions in two checkouts, whose instances share storage.
  function sharedSessions() {
    const sessions = defaultSessions();

    sessions.set('three', {
      title: 'Elsewhere',
      location: { directory: '/other' },
      parentID: undefined,
    });
    return sessions;
  }

  test("keeps every instance's Duo feedback baseline in shared storage after delivery fails", async () => {
    const storage = new Map<string, unknown>();
    const sessions = sharedSessions();
    const forge = new StatusForge();

    forge.set('group/a', '1', { duoReviewState: 'REVIEW_STARTED' });
    forge.set('group/b', '1', { duoReviewState: 'REVIEW_STARTED' });
    let ready = false;
    const options = {
      status: forge,
      storage,
      sessions,
      pluginOptions: quiet,
      failingInbox: 1,
      feedback: async (request: ReviewRequest) => ({
        complete: true,
        viewerID: 'me',
        comments: ready ? [duoComment(request.url, '7')] : [],
      }),
    };
    const here = await harness(options);
    const there = await harness({ ...options, directory: '/other' });

    await here.set({ target: projectA });
    await there.set({ target: projectB }, 'three');
    await here.watch(['one'], 'one');
    await there.watch(['three'], 'three');
    await settle();
    forge.set('group/a', '1', { duoReviewState: 'REVIEWED' });
    forge.set('group/b', '1', { duoReviewState: 'REVIEWED' });
    ready = true;
    await here.refresh('one');
    await there.refresh('three');
    await settle();
    expect(
      storage.get(`status/feedback/${encodeURIComponent(`duo one ${projectA}`)}`),
    ).toMatchObject({ baseline: 0, announced: [] });
    expect(
      storage.get(`status/feedback/${encodeURIComponent(`duo three ${projectB}`)}`),
    ).toMatchObject({ baseline: 0, announced: [] });
    await here.cleanup();
    await there.cleanup();
  });

  test("never lets an old instance's title update overwrite a target set after a reload", async () => {
    const storage = new Map<string, unknown>([['sessions/one', { prefix: '[!45]' }]]);
    const sessions = defaultSessions();

    sessions.get('one')!.title = '[!45] Review changes';
    const old = await harness({ storage, sessions });
    const release = old.holdNextGet('sessions/one');

    old.emit({ type: 'session.execution.succeeded', data: { sessionID: 'one' } });
    await settle();
    const stopping = old.cleanup();

    const replacement = await harness({ storage, sessions });

    await replacement.set({ target: mr });
    release();
    await stopping;
    await settle();
    expect(storage.get('sessions/one')).toMatchObject({ targets: [{ url: mr }] });
    expect(sessions.get('one')?.title).toBe('[○ !456] Review changes');
    await replacement.cleanup();
  });

  test('never restores old targets from a read that overlapped a target change', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.set('group/b', '1');
    const reader = {
      clock: 100 * SETTLE_TIME,
      gate: undefined as Promise<void> | undefined,
      comments: [] as ReviewComment[],
    };
    let open = () => {};
    const app = await harness({
      status: forge,
      now: () => reader.clock,
      feedback: async () => {
        await reader.gate;
        return { complete: true, viewerID: 'me', comments: reader.comments };
      },
    });

    await app.set({ target: projectA });
    await app.watch(['one'], 'one');
    await settle();
    // A settled human comment on A, whose fetch is still running.
    reader.clock += FETCH_INTERVAL;
    reader.comments = [
      {
        id: '7',
        order: 7,
        url: `${projectA}#note_7`,
        editedAt: reader.clock - SETTLE_TIME,
        resolved: false,
        bot: false,
        authorID: 'someone',
        username: 'alice',
      },
    ];
    reader.gate = new Promise<void>((resolve) => (open = resolve));
    await app.refresh();
    await settle();

    // A slow read of the targets returns A after the change to B.
    const release = app.holdNextGet('sessions/one');
    const reading = app.target();

    await settle();
    await app.set({ target: projectB });
    release();
    expect(await reading).toMatchObject({ url: projectA });
    open();
    await settle();
    expect(app.synthetic).toEqual([]);
    await app.cleanup();
  });

  test('never resumes a session for the automated review of a merged MR', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1', { duoReviewState: 'REVIEW_STARTED' });
    const app = await harness({ status: forge, pluginOptions: quiet });

    await app.set({ target: projectA });
    await app.watch(['one'], 'one');
    await settle();
    forge.set('group/a', '1', { duoReviewState: 'REVIEWED', state: 'merged' });
    await app.refresh();
    await settle();
    expect(app.synthetic).toEqual([]);
    await app.cleanup();
  });
});
