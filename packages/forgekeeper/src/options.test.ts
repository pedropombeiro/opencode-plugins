import { describe, expect, test } from 'bun:test';
import { DEFAULT_REVIEW_BOTS, coversProject, matchesReviewBot, statusOptions } from './options';
import { targetsPrefix } from './target';

const notify = { mode: 'notify' as const, actions: [] };
const prepare = { mode: 'prepare' as const, actions: ['retarget' as const] };

describe('statusOptions', () => {
  test('automation is opt-in and validates whole rules without broadening them', () => {
    const rule = {
      on: 'review' as const,
      host: 'GitLab.com',
      projects: ['team/project'],
      reviewers: ['GitLabDuo'],
      action: 'prepare' as const,
    };

    expect(statusOptions({ automation: { rules: [rule] } }).automation.rules).toEqual([
      { ...rule, host: 'gitlab.com', reviewers: ['gitlabduo'] },
    ]);
    for (const invalid of [
      { ...rule, host: '*.gitlab.com' },
      { ...rule, projects: ['te*m/project'] },
      { ...rule, projects: ['**'] },
      { ...rule, excludeProjects: ['team/*'] },
      { ...rule, excludeProjects: [] },
      { ...rule, reviewers: ['duo*'] },
      { ...rule, reviewers: [] },
      { ...rule, action: 'push' },
      { ...rule, unexpected: true },
    ]) {
      const options = statusOptions({ automation: { rules: [invalid] } });

      expect(options.automation.rules).toEqual([]);
      expect(options.problems).toHaveLength(1);
    }

    expect(statusOptions({ reviewBots: { 'gitlab.com': ['GitLabDuo'] } }).automation.rules).toEqual(
      [],
    );
  });

  test('automation rules cover wildcard projects minus the excluded ones', () => {
    const rule = {
      on: 'review' as const,
      host: 'gitlab.com',
      projects: ['*'],
      excludeProjects: ['Team/Secret', 'team/secret'],
      reviewers: ['gitlabduo'],
      action: 'prepare' as const,
    };
    const groupInput = {
      ...rule,
      projects: ['Team/*', 'team/*', 'team/sub/*', 'Solo/Repo'],
      excludeProjects: undefined,
    };
    const jobInput = {
      on: 'job-failed' as const,
      host: 'gitlab.com',
      projects: ['team/sub/*'],
      excludeProjects: ['team/sub/noisy'],
    };
    const parsed = statusOptions({ automation: { rules: [rule, groupInput, jobInput] } });

    expect(parsed.problems).toEqual([]);
    const [read, group, job] = parsed.automation.rules;

    expect(read).toEqual({ ...rule, excludeProjects: ['team/secret'] });
    expect(coversProject(read, 'team/project')).toBe(true);
    expect(coversProject(read, 'team/secret')).toBe(false);
    expect(coversProject(read, 'Team/Secret')).toBe(false);
    expect(group).toEqual({
      on: 'review',
      host: 'gitlab.com',
      projects: ['team/*', 'team/sub/*', 'solo/repo'],
      reviewers: ['gitlabduo'],
      action: 'prepare',
    });
    expect(coversProject(group, 'team/sub/project')).toBe(true);
    expect(coversProject(group, 'teammate/project')).toBe(false);
    expect(coversProject(group, 'solo/repo')).toBe(true);
    expect(coversProject(group, 'solo/other')).toBe(false);
    expect(job).toEqual({
      on: 'job-failed',
      host: 'gitlab.com',
      projects: ['team/sub/*'],
      excludeProjects: ['team/sub/noisy'],
      action: 'investigate',
    });
    expect(coversProject(job, 'team/sub/project')).toBe(true);
    expect(coversProject(job, 'team/sub/noisy')).toBe(false);
    expect(coversProject(job, 'team/other')).toBe(false);
  });

  test('automation rules restrict models inline or through a named group', () => {
    const rule = {
      on: 'review' as const,
      host: 'gitlab.com',
      projects: ['team/project'],
      reviewers: ['gitlabduo'],
      action: 'prepare' as const,
    };
    const modelGroups = { coding: ['gitlab/strong', 'gitlab/strong', 'openrouter/vendor/model'] };
    const read = (rules: unknown[], groups: unknown = modelGroups) =>
      statusOptions({ automation: { modelGroups: groups, rules } });
    const grouped = read([
      { ...rule, allowedModelGroup: 'coding' },
      { ...rule, allowedModels: ['gitlab/other'] },
      rule,
    ]);

    expect(grouped.problems).toEqual([]);
    expect(grouped.automation.rules).toEqual([
      { ...rule, allowedModels: ['gitlab/strong', 'openrouter/vendor/model'] },
      { ...rule, allowedModels: ['gitlab/other'] },
      rule,
    ]);
    for (const [invalid, problem] of [
      [
        { ...rule, allowedModelGroup: 'coding', allowedModels: ['gitlab/strong'] },
        'automation.rules[0] can set allowedModels or allowedModelGroup, not both; using no rule',
      ],
      [
        { ...rule, allowedModelGroup: 'missing' },
        'automation.rules[0] names allowed model group "missing", which automation.modelGroups doesn\'t define; using no rule',
      ],
      [
        { ...rule, allowedModels: [] },
        'automation.rules[0] allowedModels must be a nonempty list of "provider/model" IDs; using no rule',
      ],
      [
        { ...rule, allowedModels: ['strong'] },
        'automation.rules[0] allowedModels has ["strong"], but entries must be "provider/model" IDs; using no rule',
      ],
      [
        { ...rule, allowedModels: ['gitlab/strong', ''] },
        'automation.rules[0] allowedModels has empty entries, likely from {env:...} placeholders with unset variables, but entries must be "provider/model" IDs; using no rule',
      ],
    ] as const) {
      const options = read([invalid]);

      expect(options.automation.rules).toEqual([]);
      expect(options.problems).toEqual([problem]);
    }

    const broken = read([{ ...rule, allowedModelGroup: 'empty' }], {
      empty: [],
      unset: ['gitlab/strong', '', ''],
      'bad name': ['gitlab/strong'],
    });

    expect(broken.automation.rules).toEqual([]);
    expect(broken.problems).toEqual([
      'automation.modelGroups.empty must be a nonempty list of "provider/model" IDs; using no group',
      'automation.modelGroups.unset has empty entries, likely from {env:...} placeholders with unset variables, but entries must be "provider/model" IDs; using no group',
      'automation.modelGroups has "bad name", which isn\'t a group name; using no group',
      'automation.rules[0] names allowed model group "empty", which automation.modelGroups doesn\'t define; using no rule',
    ]);
  });

  test('automation rules name their trigger, and unsupported triggers are ignored', () => {
    const untriggered = {
      host: 'gitlab.com',
      projects: ['team/project'],
      reviewers: ['GitLabDuo'],
      action: 'prepare',
    };

    for (const rule of [untriggered, { ...untriggered, on: 'pipeline' }]) {
      const options = statusOptions({ automation: { rules: [rule] } });

      expect(options.automation.rules).toEqual([]);
      expect(options.problems).toEqual([
        'automation.rules[0] must set "on" to "review" or "job-failed"; using no rule',
      ]);
    }

    expect(statusOptions({ reviewAutomation: { rules: [] } }).problems).toEqual([
      "reviewAutomation isn't a Forgekeeper option; ignoring it",
    ]);
  });

  test('rules opt in to environment execution, and an invalid mode drops the rule', () => {
    const review = {
      on: 'review',
      host: 'gitlab.com',
      projects: ['team/project'],
      reviewers: ['gitlabduo'],
      action: 'prepare',
    };
    const job = { on: 'job-failed', host: 'gitlab.com', projects: ['team/project'] };
    const options = statusOptions({
      automation: {
        rules: [
          { ...review, execution: 'environment' },
          { ...review, execution: 'session' },
          { ...job, execution: 'environment' },
        ],
      },
    });

    expect(options.problems).toEqual([]);
    expect(options.automation.rules).toEqual([
      { ...review, execution: 'environment' },
      review,
      { ...job, action: 'investigate', execution: 'environment' },
    ] as never);
    for (const rule of [
      { ...review, execution: 'elsewhere' },
      { ...job, execution: true },
    ]) {
      const invalid = statusOptions({ automation: { rules: [rule] } });

      expect(invalid.automation.rules).toEqual([]);
      expect(invalid.problems).toEqual([
        'automation.rules[0] execution must be one of "session", "environment"; using no rule',
      ]);
    }

    for (const rule of [review, job]) {
      const invalid = statusOptions({ automation: { rules: [{ ...rule, checkout: 'worktree' }] } });

      expect(invalid.automation.rules).toEqual([]);
      expect(invalid.problems).toEqual([
        'automation.rules[0] checkout was replaced by execution: "session" or "environment"; using no rule',
      ]);
    }
  });

  test('job-failed rules investigate matching projects, with an optional model list', () => {
    const job = { on: 'job-failed', host: 'GitLab.com', projects: ['gitlab-org/gitlab'] };
    const options = statusOptions({
      automation: {
        modelGroups: { coding: ['gitlab/strong'] },
        rules: [job, { ...job, action: 'investigate', allowedModelGroup: 'coding' }],
      },
    });

    expect(options.problems).toEqual([]);
    expect(options.automation.rules).toEqual([
      {
        on: 'job-failed',
        host: 'gitlab.com',
        projects: ['gitlab-org/gitlab'],
        action: 'investigate',
      },
      {
        on: 'job-failed',
        host: 'gitlab.com',
        projects: ['gitlab-org/gitlab'],
        action: 'investigate',
        allowedModels: ['gitlab/strong'],
      },
    ]);
    for (const invalid of [
      { ...job, action: 'prepare' },
      { ...job, reviewers: ['GitLabDuo'] },
      { ...job, projects: ['gitlab-org/*x'] },
    ]) {
      const ignored = statusOptions({ automation: { rules: [invalid] } });

      expect(ignored.automation.rules).toEqual([]);
      expect(ignored.problems).toEqual([
        'automation.rules[0] needs an exact host, valid projects, and action "investigate"; using no rule',
      ]);
    }

    expect(statusOptions({ reviewAutomation: { rules: [] } }).problems).toEqual([
      "reviewAutomation isn't a Forgekeeper option; ignoring it",
    ]);
  });

  test('both rule types accept exact extra authors, and invalid ones drop the rule', () => {
    const review = {
      on: 'review' as const,
      host: 'gitlab.com',
      projects: ['team/project'],
      reviewers: ['gitlabduo'],
      action: 'prepare' as const,
    };
    const job = { on: 'job-failed' as const, host: 'gitlab.com', projects: ['team/project'] };
    const authors = ['Service-Bot', 'service-bot', 'other.user'];
    const options = statusOptions({
      automation: { rules: [{ ...review, authors }, { ...job, authors }, review] },
    });

    expect(options.problems).toEqual([]);
    expect(options.automation.rules).toEqual([
      { ...review, authors: ['service-bot', 'other.user'] },
      { ...job, action: 'investigate' as const, authors: ['service-bot', 'other.user'] },
      review,
    ]);
    for (const rule of [review, job])
      for (const invalid of [[], ['service-*'], 'service-bot', [42]]) {
        const ignored = statusOptions({ automation: { rules: [{ ...rule, authors: invalid }] } });

        expect(ignored.automation.rules).toEqual([]);
        expect(ignored.problems).toEqual([
          'automation.rules[0] authors must be a nonempty list of exact usernames; using no rule',
        ]);
      }
  });

  test('defaults to status only and inbox delivery when enabled', () => {
    expect(statusOptions(undefined)).toEqual({
      enabled: true,
      inbox: false,
      pollSeconds: 120,
      watch: {
        humanReviews: true,
        automatedReviews: true,
        reviewBots: true,
        lifecycle: true,
        reviewRequests: true,
        issues: true,
      },
      reviewBots: DEFAULT_REVIEW_BOTS,
      delivery: { reviews: 'inbox', lifecycle: 'inbox' },
      lifecycleExecution: { parentMerged: notify },
      automation: { rules: [] },
      title: { active: '○', retired: '✓' },
      problems: [],
    });
    expect(DEFAULT_REVIEW_BOTS).toEqual({
      'gitlab.com': ['duo-security-review-gitlab-org', 'ai-appsec-security-mr-reviewer-gitlab-org'],
    });
  });

  test('reads explicit settings, and keeps the defaults of sources it leaves out', () => {
    expect(
      statusOptions({
        status: false,
        pollSeconds: 45,
        watch: { humanReviews: false, lifecycle: false, reviewRequests: false },
        delivery: { reviews: 'inbox' },
        hosts: ['gitlab.example.com'],
        githubHosts: [],
      }),
    ).toMatchObject({
      enabled: false,
      pollSeconds: 45,
      watch: {
        humanReviews: false,
        automatedReviews: true,
        reviewBots: true,
        lifecycle: false,
        reviewRequests: false,
        issues: true,
      },
      delivery: { reviews: 'inbox', lifecycle: 'inbox' },
      problems: [],
    });
    expect(statusOptions({ delivery: { lifecycle: 'passive' } }).delivery).toEqual({
      reviews: 'inbox',
      lifecycle: 'passive',
    });
  });

  test('ignores invalid values and says which, where, and what it uses instead', () => {
    for (const [options, problem] of [
      [{ status: 'false' }, 'status must be true or false; using true'],
      [{ pollSeconds: -1 }, 'pollSeconds must be a positive number; using 120'],
      [{ pollSeconds: '45' }, 'pollSeconds must be a positive number; using 120'],
      [{ watch: { lifecycle: 'false' } }, 'watch.lifecycle must be true or false; using true'],
      [{ watch: ['lifecycle'] }, 'watch must be an object; using the defaults'],
      [
        { delivery: { reviews: 'Summary' } },
        'delivery.reviews must be one of "inbox", "passive", "summary", "resume"; using "inbox"',
      ],
      [{ delivery: 'summary' }, 'delivery must be an object; using the defaults'],
      [{ hosts: 'gitlab.example.com' }, 'hosts must be a list of host names'],
    ] as const) {
      expect(statusOptions(options).problems).toEqual([expect.stringContaining(problem)]);
    }

    const invalid = statusOptions({ watch: { lifecycle: 'false' }, delivery: { reviews: 'x' } });

    expect(invalid.watch.lifecycle).toBe(true);
    expect(invalid.delivery.reviews).toBe('inbox');
  });

  test('reports unknown options, at every level, without failing the others', () => {
    const options = statusOptions({
      reviewBot: {},
      resumeSession: true,
      watch: { humanReview: false, lifecycle: false },
      delivery: { review: 'summary' },
      lifecycleExecution: { conflict: { mode: 'notify' } },
      title: { wrong: true },
    });

    expect(options.problems).toEqual([
      "reviewBot isn't a Forgekeeper option; ignoring it",
      "resumeSession isn't a Forgekeeper option; ignoring it",
      "watch.humanReview isn't a Forgekeeper option; ignoring it",
      "delivery.review isn't a Forgekeeper option; ignoring it",
      "lifecycleExecution.conflict isn't a Forgekeeper option; ignoring it",
      "title.wrong isn't a Forgekeeper option; ignoring it",
    ]);
    expect(options.watch.lifecycle).toBe(false);
  });

  test('reads title marks, and keeps the defaults for invalid values', () => {
    const custom = statusOptions({ title: { active: '🟢', retired: '💀' } });

    expect(custom.title).toEqual({ active: '🟢', retired: '💀' });
    expect(custom.problems).toEqual([]);
    expect(statusOptions({ title: {} }).title).toEqual({ active: '○', retired: '✓' });
    for (const [value, problem] of [
      [{ active: 1 }, 'title.active must be a string; using "○"'],
      [{ retired: [] }, 'title.retired must be a string; using "✓"'],
      ['○', 'title must be an object; using the defaults'],
    ] as const) {
      const options = statusOptions({ title: value });

      expect(options.title).toEqual({ active: '○', retired: '✓' });
      expect(options.problems).toEqual([problem]);
    }

    // The marks land in the title prefix.
    const target = { url: 'https://gitlab.com/group/project/-/merge_requests/456' };
    const retired = { url: 'https://gitlab.com/group/project/-/merge_requests/455' };

    expect(targetsPrefix([target], [retired], custom.title)).toBe('[🟢 !456, 💀 !455]');
  });

  test('reads the review bots by host, which replace the defaults, and keeps them for invalid values', () => {
    expect(
      statusOptions({
        reviewBots: { 'GitLab.example.com': ['SAST-bot', 'sast-bot'], 'github.com': [] },
      }).reviewBots,
    ).toEqual({ 'gitlab.example.com': ['sast-bot'], 'github.com': [] });
    expect(statusOptions({ reviewBots: {} }).reviewBots).toEqual({});
    for (const [value, reason] of [
      [['duo-security-review-gitlab-org'], 'must map hosts'],
      ['sast-bot', 'must map hosts'],
      [{ 'gitlab.com': ['duo-security-review-*'] }, 'without wildcards'],
      [{ 'gitlab.com': ['two words'] }, 'without wildcards'],
      [{ 'gitlab.com': 'sast-bot' }, 'must list usernames'],
      [{ 'https://gitlab.com': ['sast-bot'] }, "isn't a host name"],
    ] as const) {
      const options = statusOptions({ reviewBots: value });

      expect(options.reviewBots).toEqual(DEFAULT_REVIEW_BOTS);
      expect(options.problems).toEqual([
        expect.stringMatching(new RegExp(`^reviewBots .*${reason}.*; using the defaults$`)),
      ]);
    }
  });

  test('matches review bots by exact username on their own host, ignoring case', () => {
    const bots = statusOptions({
      reviewBots: { 'gitlab.com': ['duo-security-review-gitlab-org'] },
    }).reviewBots;

    expect(matchesReviewBot(bots, 'gitlab.com', 'Duo-Security-Review-GitLab-Org')).toBe(true);
    // A name that only starts the same, or the same name on another host.
    expect(matchesReviewBot(bots, 'gitlab.com', 'duo-security-review-gitlab-org-evil')).toBe(false);
    expect(matchesReviewBot(bots, 'gitlab.example.com', 'duo-security-review-gitlab-org')).toBe(
      false,
    );
  });

  test('works out only what each event policy states', () => {
    const options = statusOptions({
      lifecycleExecution: { parentMerged: { mode: 'prepare', actions: ['retarget', 'retarget'] } },
    });

    expect(options.lifecycleExecution.parentMerged).toEqual(prepare);
    expect(options.problems).toEqual([]);
    expect(
      statusOptions({ lifecycleExecution: { parentMerged: { mode: 'notify' } } }),
    ).toMatchObject({ lifecycleExecution: { parentMerged: notify }, problems: [] });
  });

  test('falls back to notifying for every invalid or unsupported policy, and says why', () => {
    for (const [policy, reason] of [
      [{ mode: 'prepare', actions: [] }, 'mode "prepare" needs at least one action'],
      [
        { mode: 'prepare', actions: ['push'] },
        'actions has ["push"], but supports only "retarget"',
      ],
      [{ mode: 'everything' }, 'mode must be one of "notify", "prepare"'],
      [{ mode: 'apply', actions: ['retarget'] }, 'mode must be one of "notify", "prepare"'],
      [{ mode: 'prepare', actions: 'retarget' }, 'actions must be a list'],
      ['apply', 'must be an object, such as {"mode": "notify"}'],
    ] as const) {
      const options = statusOptions({ lifecycleExecution: { parentMerged: policy } });

      expect(options.lifecycleExecution.parentMerged).toEqual(notify);
      expect(options.problems).toEqual([
        `lifecycleExecution.parentMerged ${reason}; using "notify"`,
      ]);
    }

    const extra = statusOptions({
      lifecycleExecution: { parentMerged: { mode: 'notify', actions: ['retarget'], when: 'now' } },
    });

    expect(extra.lifecycleExecution.parentMerged).toEqual(notify);
    expect(extra.problems).toEqual([
      "lifecycleExecution.parentMerged.when isn't a Forgekeeper option; ignoring it",
      'lifecycleExecution.parentMerged mode "notify" takes no actions; using no actions',
    ]);
    expect(statusOptions({ lifecycleExecution: 'apply' }).problems).toEqual([
      'lifecycleExecution must be an object; using the defaults',
    ]);
  });
});
