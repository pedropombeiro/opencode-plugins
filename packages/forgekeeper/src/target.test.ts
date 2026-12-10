import { describe, expect, test } from 'bun:test';
import { githubTraits } from './adapters/github/adapter';
import { gitlabTraits } from './adapters/gitlab/adapter';
import {
  applyTargetChange,
  classifyTargets,
  DEFAULT_TITLE_MARKS,
  DroppedTargetError,
  matchedPreviousPrefix,
  parseTarget,
  parseTargetChange,
  targetOutput,
  targetPrefix,
  targetRequest,
  targetsPrefix,
} from './target';

describe('parseTarget', () => {
  test.each([
    ['https://gitlab.com/group/project/-/merge_requests/456', '[○ !456]'],
    ['https://gitlab.example.com/group/subgroup/project/-/merge_requests/456', '[○ !456]'],
    ['https://gitlab.com/group/project/-/issues/123', '[○ #123]'],
    ['https://gitlab.com/group/project/-/work_items/123', '[○ #123]'],
    ['https://github.com/owner/repo/pull/456', '[○ #456]'],
    ['https://github.com/owner/repo/issues/123', '[○ #123]'],
    ['https://github.example.com/owner/repo/pull/456', '[○ #456]'],
  ])('formats %s', (url, prefix) => {
    const target = parseTarget({ target: url });

    expect(target).toEqual({ url });
    expect(targetPrefix(target!)).toBe(prefix);
  });

  test('normalizes links and accepts an established related issue', () => {
    const target = parseTarget({
      target: 'https://gitlab.com/group/project/-/merge_requests/456/?tab=changes#note_1',
      issue_url: 'https://gitlab.com/group/other/-/issues/789',
    });

    expect(target?.url).toBe('https://gitlab.com/group/project/-/merge_requests/456');
    expect(targetPrefix(target!)).toBe('[○ #789, !456]');
  });

  test('supports clearing all targets', () => {
    expect(parseTarget({ target: 'none' })).toBeUndefined();
  });

  test.each([
    {},
    { target: '!456' },
    { target: 'file:///group/project/-/issues/123' },
    { target: 'https://user:password@gitlab.com/group/project/-/issues/123' },
    { target: 'https://github.com/owner/repo/pull/456/files' },
    { target: 'https://gitlab.com/group/project/-/pipelines/7' },
    { target: 'https://gitlab.com/group/project/issues/7' },
    { target: 'branch' },
    { target: 'none', issue_url: 'https://gitlab.com/group/project/-/issues/123' },
    {
      target: 'https://gitlab.com/group/project/-/issues/123',
      issue_url: 'https://gitlab.com/group/project/-/issues/789',
    },
    {
      target: 'https://gitlab.com/group/project/-/merge_requests/456',
      issue_url: 'https://gitlab.com/group/project/-/merge_requests/789',
    },
  ])('rejects invalid input %j', (input) => {
    expect(() => parseTarget(input)).toThrow();
  });
});

describe('target requests and prefixes', () => {
  test('identifies pull and merge requests for source branch lookups', () => {
    expect(
      targetRequest({ url: 'https://gitlab.example.com/group/sub/project/-/merge_requests/456' }),
    ).toEqual({
      forge: 'gitlab',
      host: 'gitlab.example.com',
      project: 'group/sub/project',
      iid: '456',
    });
    expect(targetRequest({ url: 'https://github.com/owner/repo/pull/7' })).toEqual({
      forge: 'github',
      host: 'github.com',
      project: 'owner/repo',
      iid: '7',
    });
    expect(targetRequest({ url: 'https://gitlab.com/group/project/-/issues/1' })).toBeUndefined();
  });

  test('uses a branch-derived issue unless an explicit issue is set', () => {
    const url = 'https://gitlab.com/group/project/-/merge_requests/456';

    expect(targetPrefix({ url, branchIssue: '123' })).toBe('[○ #123, !456]');
    expect(
      targetPrefix({
        url,
        branchIssue: '123',
        issueUrl: 'https://gitlab.com/group/project/-/issues/9',
      }),
    ).toBe('[○ #9, !456]');
    expect(
      targetPrefix({ url: 'https://gitlab.com/group/project/-/issues/5', branchIssue: '123' }),
    ).toBe('[○ #5]');
  });

  test('does not infer an issue with the same number as a GitHub pull request', () => {
    const url = 'https://github.com/owner/repo/pull/42';

    expect(targetPrefix({ url, branchIssue: '42' })).toBe('[○ #42]');
    expect(targetPrefix({ url, branchIssue: '0042' })).toBe('[○ #42]');
    expect(targetPrefix({ url, branchIssue: '17' })).toBe('[○ #17, #42]');
    expect(
      targetPrefix({
        url,
        branchIssue: '42',
        issueUrl: 'https://github.com/owner/other/issues/42',
      }),
    ).toBe('[○ #42, #42]');
  });

  test('allows a GitLab issue and merge request to share a number', () => {
    const url = 'https://gitlab.com/group/project/-/merge_requests/42';

    expect(targetPrefix({ url, branchIssue: '42' })).toBe('[○ #42, !42]');
  });

  test('reports only the URLs over RPC, with the first target at the top level', () => {
    expect(targetOutput(undefined)).toEqual({});
    expect(targetOutput([])).toEqual({});
    expect(targetOutput([{ url: 'u', branchIssue: '1' }])).toEqual({
      url: 'u',
      targets: [{ url: 'u' }],
    });
    expect(targetOutput([{ url: 'u', issueUrl: 'i' }, { url: 'v' }])).toEqual({
      url: 'u',
      issueUrl: 'i',
      targets: [{ url: 'u', issueUrl: 'i' }, { url: 'v' }],
    });
  });

  const mr = (iid: number) => ({
    url: `https://gitlab.com/group/project/-/merge_requests/${iid}`,
    branchIssue: '9',
  });

  test("lists only the targets' own references for several targets", () => {
    expect(targetsPrefix([])).toBeUndefined();
    expect(targetsPrefix([mr(1)])).toBe('[○ #9, !1]');
    expect(
      targetsPrefix([
        mr(1),
        { url: 'https://github.com/o/r/pull/2' },
        { url: 'https://gitlab.com/g/p/-/issues/3' },
      ]),
    ).toBe('[○ !1, #2, #3]');
    expect(targetsPrefix([mr(1), { ...mr(2), branchIssue: '8' }])).toBe('[○ !1, !2]');
    expect(targetsPrefix([mr(1), { url: mr(2).url }])).toBe('[○ !1, !2]');
  });

  test('puts first the issue that every target shares', () => {
    expect(targetsPrefix([1, 2, 3, 4].map(mr))).toBe('[○ #9, !1, !2, !3, !4]');
    expect(targetsPrefix([1, 2, 3, 4, 5, 6].map(mr))).toBe('[○ #9, !1, !2, !3, +3]');
    // An explicit issue matches the same issue inferred from a source branch.
    const explicit = { url: mr(2).url, issueUrl: 'https://gitlab.com/group/project/-/issues/9' };

    expect(targetsPrefix([mr(1), explicit])).toBe('[○ #9, !1, !2]');
    // The same number in another project is another issue.
    const elsewhere = {
      url: 'https://gitlab.com/group/other/-/merge_requests/3',
      branchIssue: '9',
    };

    expect(targetsPrefix([mr(1), elsewhere])).toBe('[○ !1, !3]');
    const shared = 'https://gitlab.com/group/project/-/issues/9';

    expect(targetsPrefix([{ ...elsewhere, issueUrl: shared }, explicit])).toBe('[○ #9, !3, !2]');
  });
});

describe('targetsPrefix with retired references', () => {
  const mr = (iid: number) => ({
    url: `https://gitlab.com/group/project/-/merge_requests/${iid}`,
    branchIssue: '9',
  });
  const closed = (iid: number) => ({
    url: `https://gitlab.com/group/project/-/merge_requests/${iid}`,
  });

  test('heads the active and retired references separately', () => {
    // The shared issue stays first, and the retired references follow.
    expect(targetsPrefix([mr(1)], [closed(789), closed(101)])).toBe('[○ #9, !1, ✓ !789, !101]');
    // Retired only: every target was pruned.
    expect(targetsPrefix([], [closed(789), closed(101)])).toBe('[✓ !789, !101]');
  });

  test('caps the combined list, keeping the active references first', () => {
    // Two active and three retired references: the first three survive the
    // cap, and the count covers the combined list.
    expect(
      targetsPrefix([mr(1), { ...mr(2), branchIssue: '8' }], [closed(3), closed(4), closed(5)]),
    ).toBe('[○ !1, !2, ✓ !3, +2]');
    // Retired references that overflow stay in the count without a head.
    expect(targetsPrefix([1, 2, 3, 4].map(mr), [closed(789)])).toBe('[○ #9, !1, !2, !3, +2]');
  });

  test('an empty mark omits its head', () => {
    expect(targetsPrefix([mr(1)], [closed(789)], { active: '', retired: '✓' })).toBe(
      '[#9, !1, ✓ !789]',
    );
    expect(targetsPrefix([mr(1)], [], { active: '', retired: '' })).toBe('[#9, !1]');
  });
});

const a = 'https://gitlab.com/group/project/-/merge_requests/1';
const b = 'https://gitlab.com/group/project/-/merge_requests/2';
const c = 'https://gitlab.com/other/project/-/merge_requests/3';
const issue = 'https://gitlab.com/group/project/-/issues/9';

describe('parseTargetChange', () => {
  test('defaults to replacing with a single target or clearing all targets', () => {
    expect(parseTargetChange({ target: a, issue_url: issue })).toEqual({
      operation: 'replace',
      targets: [{ url: a, issueUrl: issue }],
    });
    expect(parseTargetChange({ target: 'none' })).toEqual({ operation: 'none' });
    expect(parseTargetChange({ target: 'none', operation: 'replace' })).toEqual({
      operation: 'none',
    });
  });

  test('prunes without naming targets', () => {
    expect(parseTargetChange({ operation: 'prune' })).toEqual({ operation: 'prune' });
  });

  test('normalizes and deduplicates several targets', () => {
    expect(
      parseTargetChange({ targets: [a, `${b}?tab=diffs`, `${a}/`], operation: 'add' }),
    ).toEqual({
      operation: 'add',
      targets: [{ url: a }, { url: b }],
    });
  });

  test('relates PRs and MRs from multiple forges to a shared issue_url', () => {
    const pr = 'https://github.com/o/r/pull/2';

    expect(
      parseTargetChange({ targets: [a, c, pr], issue_url: `${issue}#note_1`, operation: 'add' }),
    ).toEqual({
      operation: 'add',
      targets: [
        { url: a, issueUrl: issue },
        { url: c, issueUrl: issue },
        { url: pr, issueUrl: issue },
      ],
    });
  });

  test.each([
    { targets: [] },
    { targets: 'https://gitlab.com/group/project/-/merge_requests/1' },
    { targets: [a, 7] },
    { targets: [a, 'none'] },
    { targets: [a], target: b },
    { targets: [a, issue], issue_url: issue },
    { targets: [a, b], issue_url: b },
    { targets: [a], operation: 'remove', issue_url: issue },
    { targets: Array.from({ length: 51 }, (_, index) => `${a.slice(0, -1)}${index + 1}`) },
    { target: a, operation: 'merge' },
    { target: a, operation: 'remove', issue_url: issue },
    { target: 'none', operation: 'add' },
    { operation: 'prune', target: a },
    { operation: 'prune', targets: [a] },
    { operation: 'prune', issue_url: issue },
    'nope',
  ])('rejects %j', (input) => {
    expect(() => parseTargetChange(input)).toThrow();
  });

  test('names the field that a call lost, saves it, and applies it on retry', () => {
    // A model's tool-call generation can drop the URL field (vent #75, vent #133)
    // and then repeat the same broken shape, so the error names what arrived,
    // saves `operation` and `issue_url` for the retry, and tells the model to
    // give up after one retry.
    const dropped = { operation: 'add', issue_url: `${issue}#note_1` };
    let caught: unknown;

    try {
      parseTargetChange(dropped);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DroppedTargetError);
    const saved = (caught as DroppedTargetError).saved;

    expect(saved).toEqual({ operation: 'add', issue_url: issue });
    expect((caught as Error).message).toContain(
      'The target or targets field did not arrive in this call; only operation, issue_url arrived and was saved for your retry.',
    );
    expect((caught as Error).message).toContain(
      'Send one new call with only {"target": "<full issue, pull request, or merge request URL>"} (omit operation and issue_url; the saved values apply automatically)',
    );
    expect((caught as Error).message).toContain('skip this update');

    // A retry with only `target` (or `targets`) applies the saved operation and issue_url.
    expect(parseTargetChange({ target: a }, saved)).toEqual({
      operation: 'add',
      targets: [{ url: a, issueUrl: issue }],
    });
    expect(parseTargetChange({ targets: [a, issue] }, saved)).toEqual({
      operation: 'add',
      targets: [{ url: a, issueUrl: issue }, { url: issue }],
    });
    // Targeting an issue or clearing targets ignores a saved issue_url.
    expect(parseTargetChange({ target: issue }, saved)).toEqual({
      operation: 'add',
      targets: [{ url: issue }],
    });
    expect(parseTargetChange({ target: 'none' }, saved)).toEqual({ operation: 'none' });

    // A second dropped call without arguments preserves the earlier saved fields.
    try {
      parseTargetChange({}, saved);
    } catch (error) {
      caught = error;
    }

    expect((caught as DroppedTargetError).saved).toEqual(saved);
    expect((caught as Error).message).toContain('which carried no arguments');

    // A single arrived field uses singular wording.
    expect(() => parseTargetChange({ operation: 'add' })).toThrow(
      'only operation arrived and was saved for your retry',
    );
    expect(() => parseTargetChange({ operation: 'add' })).toThrow(
      '(omit operation; the saved value applies automatically)',
    );
    // A field that arrived but is not a string keeps the plain rejection.
    expect(() => parseTargetChange({ target: 42 })).toThrow('Provide a target URL or "none".');
    expect(() => parseTargetChange({ issue_url: 42 })).toThrow(
      'issue_url must be a full issue URL.',
    );
  });
});

describe('applyTargetChange', () => {
  const current = [
    { url: a, branchIssue: '5' },
    { url: b, issueUrl: issue },
  ];

  test('replaces the targets, keeping inferred issues of targets it keeps', () => {
    expect(
      applyTargetChange(current, {
        operation: 'replace',
        targets: [{ url: c }, { url: a }, { url: b }],
      }),
    ).toEqual({
      targets: [{ url: c }, { url: a, branchIssue: '5' }, { url: b }],
      retired: [],
      missing: [],
    });
  });

  test('adds targets after the current ones, keeping their details', () => {
    expect(
      applyTargetChange(current, { operation: 'add', targets: [{ url: b }, { url: c }] }).targets,
    ).toEqual([{ url: a, branchIssue: '5' }, { url: b, issueUrl: issue }, { url: c }]);
    expect(
      applyTargetChange(current, { operation: 'add', targets: [{ url: a, issueUrl: issue }] })
        .targets[0],
    ).toEqual({
      url: a,
      issueUrl: issue,
    });
  });

  test('links added PRs and MRs to the session issue when all current targets share one issue URL', () => {
    const ghIssue = 'https://github.com/owner/agent-friction/issues/133';
    const ghPr = 'https://github.com/owner/opencode-plugins/pull/360';
    const secondPr = 'https://github.com/owner/opencode-plugins/pull/361';
    const otherIssue = 'https://github.com/owner/agent-friction/issues/134';

    const withFirstPr = applyTargetChange([{ url: ghIssue }], {
      operation: 'add',
      targets: [{ url: ghPr }],
    }).targets;

    expect(withFirstPr).toEqual([{ url: ghIssue }, { url: ghPr, issueUrl: ghIssue }]);

    // Adding a second PR when all current targets still share that issue links it too.
    expect(
      applyTargetChange(withFirstPr, {
        operation: 'add',
        targets: [{ url: secondPr }, { url: otherIssue }],
      }).targets,
    ).toEqual([
      { url: ghIssue },
      { url: ghPr, issueUrl: ghIssue },
      { url: secondPr, issueUrl: ghIssue },
      { url: otherIssue },
    ]);

    // Once targets span multiple issues, adding a PR without issue_url does not guess.
    expect(
      applyTargetChange([{ url: ghIssue }, { url: otherIssue }], {
        operation: 'add',
        targets: [{ url: ghPr }],
      }).targets,
    ).toEqual([{ url: ghIssue }, { url: otherIssue }, { url: ghPr }]);
  });

  test("removes targets and reports the ones it didn't have", () => {
    expect(
      applyTargetChange(current, { operation: 'remove', targets: [{ url: a }, { url: c }] }),
    ).toEqual({
      targets: [{ url: b, issueUrl: issue }],
      retired: [],
      missing: [c],
    });
  });

  test('clears every target', () => {
    expect(applyTargetChange(current, { operation: 'none' })).toEqual({
      targets: [],
      retired: [],
      missing: [],
    });
  });

  test('leaves the targets alone for a prune, which the server turns into a removal', () => {
    expect(applyTargetChange(current, { operation: 'prune' })).toEqual({
      targets: current,
      retired: [],
      missing: [],
    });
  });

  test('a target that becomes active again leaves the retired list', () => {
    const retired = [{ url: c, branchIssue: '7' }];

    expect(
      applyTargetChange(current, { operation: 'add', targets: [{ url: c }] }, retired),
    ).toEqual({
      targets: [...current, { url: c }],
      retired: [],
      missing: [],
    });
    expect(
      applyTargetChange(current, { operation: 'replace', targets: [{ url: c }] }, retired),
    ).toEqual({ targets: [{ url: c }], retired: [], missing: [] });
    // Retired references survive a replace that doesn't name them.
    expect(
      applyTargetChange(current, { operation: 'replace', targets: [{ url: a }] }, retired),
    ).toEqual({ targets: [{ url: a, branchIssue: '5' }], retired, missing: [] });
  });

  test('removing a target also drops it from the retired list without reporting it missing', () => {
    const retired = [{ url: c }];

    expect(
      applyTargetChange(current, { operation: 'remove', targets: [{ url: c }] }, retired),
    ).toEqual({
      targets: current,
      retired: [],
      missing: [],
    });
    const unknown = 'https://gitlab.com/group/project/-/merge_requests/999';

    expect(
      applyTargetChange(
        current,
        { operation: 'remove', targets: [{ url: a }, { url: c }, { url: unknown }] },
        retired,
      ),
    ).toEqual({
      targets: [{ url: b, issueUrl: issue }],
      retired: [],
      missing: [unknown],
    });
  });

  test('clearing all targets also clears the retired list', () => {
    expect(applyTargetChange(current, { operation: 'none' }, [{ url: c }])).toEqual({
      targets: [],
      retired: [],
      missing: [],
    });
  });

  test('limits how many targets a session can have', () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      url: `${a.slice(0, -1)}${index + 10}`,
    }));
    const more = Array.from({ length: 30 }, (_, index) => ({
      url: `${c.slice(0, -1)}${index + 10}`,
    }));

    expect(() => applyTargetChange(many, { operation: 'add', targets: more })).toThrow(
      'at most 50',
    );
  });
});

describe('matchedPreviousPrefix', () => {
  test('keeps stored prefix for sessions with their own record', () => {
    expect(
      matchedPreviousPrefix(
        '[!1] User title',
        { targets: [{ url: a }], retired: [], prefix: '[○ !1]', own: true },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !1]');
  });

  test('matches unmarked, pre-prune, and previous custom mark prefixes for inherited forks', () => {
    // Ancestor upgraded from unmarked to default marks.
    expect(
      matchedPreviousPrefix(
        '[!1] Review changes (fork #1)',
        { targets: [{ url: a }], retired: [], prefix: '[○ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[!1]');

    // Ancestor pruned !1 into retired after the fork was created.
    expect(
      matchedPreviousPrefix(
        '[○ !1] Review changes (fork #1)',
        { targets: [], retired: [{ url: a }], prefix: '[✓ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !1]');

    // Ancestor partially pruned !1 out of [!1, !2], reordering references into [○ !2, ✓ !1].
    expect(
      matchedPreviousPrefix(
        '[○ !1, !2] Review changes (fork #1)',
        {
          targets: [{ url: b }],
          retired: [{ url: a }],
          prefix: '[○ !2, ✓ !1]',
          own: false,
        },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !1, !2]');

    // Ancestor had a shared related issue and overflow count before pruning.
    expect(
      matchedPreviousPrefix(
        '[○ #9, !1, !2, +2] Review changes (fork #1)',
        {
          targets: [{ url: b, issueUrl: issue }],
          retired: [{ url: a, issueUrl: issue }],
          prefix: '[○ #9, !2, ✓ !1]',
          own: false,
        },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ #9, !1, !2, +2]');

    // Ancestor replaced targets with an unrelated MR or cleared them; recorded history still matches.
    expect(
      matchedPreviousPrefix(
        '[○ !1, !2] Review changes (fork #1)',
        { targets: [{ url: c }], retired: [], prefix: '[○ !3]', own: false },
        DEFAULT_TITLE_MARKS,
        undefined,
        ['[○ !1, !2]'],
      ),
    ).toBe('[○ !1, !2]');
    expect(
      matchedPreviousPrefix(
        '[○ !1] Review changes (fork #1)',
        { targets: [], retired: [], prefix: null, own: false },
        DEFAULT_TITLE_MARKS,
        undefined,
        ['[○ !1]'],
      ),
    ).toBe('[○ !1]');

    // User-authored brackets or unrelated references are never stripped.
    expect(
      matchedPreviousPrefix(
        '[WIP] Review changes (fork #1)',
        { targets: [{ url: b }], retired: [{ url: a }], prefix: '[○ !2, ✓ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !2, ✓ !1]');
    expect(
      matchedPreviousPrefix(
        '[○ !999] Review changes (fork #1)',
        { targets: [{ url: b }], retired: [{ url: a }], prefix: '[○ !2, ✓ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !2, ✓ !1]');
    expect(
      matchedPreviousPrefix(
        '[WIP] Review changes (fork #1)',
        { targets: [], retired: [], prefix: null, own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBeNull();

    // Ancestor switched custom marks.
    expect(
      matchedPreviousPrefix(
        '[🔵 !1] Review changes (fork #1)',
        { targets: [{ url: a }], retired: [], prefix: '[🟢 !1]', own: false },
        { active: '🟢', retired: '✅' },
        { active: '🔵', retired: '☑️' },
      ),
    ).toBe('[🔵 !1]');

    // Fork title still carries the earlier emoji default marks.
    expect(
      matchedPreviousPrefix(
        '[🟡 !2, ✔️ !1] Review changes (fork #1)',
        { targets: [{ url: b }], retired: [{ url: a }], prefix: '[○ !2, ✓ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[🟡 !2, ✔️ !1]');

    // Falls back to state.prefix when nothing matches.
    expect(
      matchedPreviousPrefix(
        '[#99] Custom prefix (fork #1)',
        { targets: [{ url: a }], retired: [], prefix: '[○ !1]', own: false },
        DEFAULT_TITLE_MARKS,
      ),
    ).toBe('[○ !1]');
  });
});

describe('classifyTargets', () => {
  test('recognizes a PR or MR target on any forge', () => {
    expect(
      classifyTargets({ url: 'https://gitlab.com/group/project/-/merge_requests/42' }),
    ).toEqual([
      {
        kind: 'merge-request',
        ref: { forge: 'gitlab', host: 'gitlab.com', project: 'group/project', iid: '42' },
        url: 'https://gitlab.com/group/project/-/merge_requests/42',
      },
    ]);
    expect(classifyTargets({ url: 'https://github.com/owner/repo/pull/7' })).toMatchObject([
      {
        kind: 'merge-request',
        ref: { forge: 'github', host: 'github.com', project: 'owner/repo', iid: '7' },
      },
    ]);
  });

  test.each([
    'https://gitlab.com/group/project/-/issues/7',
    'https://github.com/owner/repo/issues/7',
  ])('marks an issue target as not a PR/MR: %s', (url) => {
    expect(classifyTargets({ url })).toEqual([{ kind: 'other', url }]);
  });

  test('prefers the list of targets over the first target', () => {
    expect(classifyTargets({ url: a, targets: [{ url: a }, { url: issue }] })).toMatchObject([
      { kind: 'merge-request', url: a },
      { kind: 'other', url: issue },
    ]);
  });

  test('treats a missing target as automatic', () => {
    expect(classifyTargets({})).toBeUndefined();
    expect(classifyTargets({ targets: [] })).toBeUndefined();
    expect(classifyTargets({ url: 42 })).toBeUndefined();
    expect(classifyTargets(undefined)).toBeUndefined();
  });
});

describe('parseUrl', () => {
  test('parses a GitLab MR URL in a nested group', () => {
    expect(
      gitlabTraits.parseUrl('https://gitlab.com/gitlab-org/security/gitlab/-/merge_requests/42'),
    ).toEqual({
      forge: 'gitlab',
      host: 'gitlab.com',
      project: 'gitlab-org/security/gitlab',
      iid: '42',
    });
  });

  test.each([
    'not a url',
    'https://gitlab.com/group/project/-/issues/42',
    'https://github.com/me/project/pull/42',
    'ftp://gitlab.com/group/project/-/merge_requests/42',
  ])('GitLab rejects %p', (value) => {
    expect(gitlabTraits.parseUrl(value)).toBeUndefined();
  });

  test.each([
    'https://github.com/owner/repo/issues/42',
    'https://github.com/owner/repo/pull/42/files',
    'https://gitlab.com/group/project/-/merge_requests/42',
    'https://github.com/owner/repo/pull/0',
    'https://gitlab.example.com/owner/repo/pull/42',
  ])('GitHub rejects %p', (value) => {
    expect(githubTraits.parseUrl(value)).toBeUndefined();
  });
});

describe('parseIssueUrl', () => {
  test('parses issues and work items, but not PRs/MRs', () => {
    expect(gitlabTraits.parseIssueUrl('https://gitlab.com/g/sub/p/-/work_items/3')).toMatchObject({
      project: 'g/sub/p',
      iid: '3',
    });
    expect(gitlabTraits.parseIssueUrl('https://gitlab.com/g/p/-/merge_requests/3')).toBeUndefined();
    expect(githubTraits.parseIssueUrl('https://github.com/o/r/issues/3')).toMatchObject({
      forge: 'github',
      iid: '3',
    });
    expect(githubTraits.parseIssueUrl('https://github.com/o/r/pull/3')).toBeUndefined();
  });
});
