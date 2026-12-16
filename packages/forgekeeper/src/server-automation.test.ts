import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkedMetadata } from './linked-session';
import type { AutomationRecord } from './review-automation';
import { createReviewClaims } from './review-claim';
import { preparationMessageID } from './review-preparation';
import {
  QUESTION_TOOL,
  SUMMARY_KIND,
  SUMMARY_PREFIX,
  messageTag,
  relayText,
} from './review-summary';
import {
  defaultSessions,
  duoComment,
  harness,
  mr,
  ProviderMessage,
  settle,
  StatusForge,
  textOf,
  type Transcript,
} from './server-harness';
import { until } from './testing';

describe('review preparation integration', () => {
  test('disabled monitoring refuses a compacted preparation after reload', async () => {
    const claims = createReviewClaims(':memory:');
    const batch = 'a'.repeat(64);

    await claims.records.save({
      batch,
      messageID: preparationMessageID(batch, 1),
      state: 'running',
      startedAt: 10,
      at: 1,
      attempt: 1,
      item: {
        id: 'item',
        sessionID: 'one',
        url: 'https://gitlab.com/group/project/-/merge_requests/1',
        title: 'Review',
        links: [],
        at: 1,
      },
    });
    const app = await harness({
      status: new StatusForge(),
      reviewClaims: claims,
      pluginOptions: { status: false },
      transcripts: new Map([
        ['one', [{ type: 'compaction', id: 'compact', time: { created: 20 } }]],
      ]),
    });

    try {
      await expect(app.request()).rejects.toThrow('Review preparation is disabled');
    } finally {
      await app.cleanup();
      claims.close();
    }
  });

  test.each(['pause', 'acknowledge', 'target', 'move', 'edit'] as const)(
    'cancels an admitted preparation before its first coding request on %s',
    async (action) => {
      const root = await mkdtemp(join(tmpdir(), 'forgekeeper-cancel-'));
      let cleanup: (() => Promise<void>) | undefined;

      try {
        const url = 'https://gitlab.com/group/project/-/merge_requests/1';
        const forge = new StatusForge();

        forge.set('group/project', '1', { sourceBranch: 'feature' });
        const claims = createReviewClaims(root);
        let body = 'Finding';
        const app = await harness({
          status: forge,
          reviewClaims: claims,
          feedback: async () => ({ complete: true, comments: [duoComment(url, '1')] }),
          details: async () => [
            {
              id: '1',
              url: `${url}#note_1`,
              username: 'GitLabDuo',
              authorID: 'duo',
              body,
            },
          ],
        });

        cleanup = app.cleanup;
        await app.set({ target: url });
        app.storage.set('feedback-inbox/%2Frepo', {
          paused: false,
          items: [
            {
              id: 'cancel',
              sessionID: 'one',
              url,
              title: 'Review',
              links: [`${url}#note_1`],
              commentIDs: ['1'],
              at: 1,
            },
          ],
        });
        await app.actOnFeedback('cancel');
        await until(() => app.prompts.length === 1, 100_000);
        if (action === 'pause') await app.pauseFeedback(true);
        if (action === 'acknowledge') await app.acknowledgeFeedback('cancel');
        if (action === 'target') await app.set({ target: 'none' });
        if (action === 'move') app.sessions.get('one')!.location.directory = '/other';
        if (action === 'edit') body = 'An edited finding';
        await expect(app.request()).rejects.toThrow(
          action === 'edit' ? 'findings changed' : undefined,
        );
        const [record] = await claims.records.list();

        expect(record.state).toBe('failed');
        expect(await claims.read(url)).toBeUndefined();
      } finally {
        await cleanup?.();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  test("automation skips another author's MR and still delivers its summary", async () => {
    const url = 'https://gitlab.com/group/project/-/merge_requests/1';
    const forge = new StatusForge();

    forge.set('group/project', '1', { sourceBranch: 'feature', authorID: 'colleague' });
    const claims = createReviewClaims(':memory:');
    const app = await harness({
      status: forge,
      reviewClaims: claims,
      storage: new Map<string, unknown>([
        ['sessions/one', { targets: [{ url }] }],
        [
          'feedback-inbox/%2Frepo',
          {
            paused: false,
            items: [
              {
                id: 'colleague-review',
                sessionID: 'one',
                url,
                title: 'Review',
                links: [`${url}#note_1`],
                commentIDs: ['1'],
                at: 1,
                automationAllowed: true,
                delivery: 'summary',
              },
            ],
          },
        ],
      ]),
      reviewerID: async () => 'duo',
      feedback: async () => ({ complete: true, comments: [duoComment(url, '1')] }),
      details: async () => [
        { id: '1', url: `${url}#note_1`, username: 'GitLabDuo', authorID: 'duo', body: 'Finding' },
      ],
      pluginOptions: {
        delivery: { reviews: 'summary' },
        automation: {
          rules: [
            {
              on: 'review',
              host: 'gitlab.com',
              projects: ['group/project'],
              reviewers: ['GitLabDuo'],
              action: 'prepare',
            },
          ],
        },
      },
    });

    try {
      await until(() => app.synthetic.length === 1 || app.notices().length > 0, 100_000);
      expect(app.notices()).toEqual([]);
      expect(app.prompts).toHaveLength(0);
      const [record] = await claims.records.list();

      expect(record).toMatchObject({ state: 'skipped' });
      expect(record.reason).toContain('You did not write this MR');
    } finally {
      await app.cleanup();
      claims.close();
    }
  });

  test.each(['first', 'later'] as const)(
    "refuses a preparation's %s request on a model its rule doesn't allow",
    async (request) => {
      const url = 'https://gitlab.com/group/project/-/merge_requests/1';
      const forge = new StatusForge();

      forge.set('group/project', '1', { sourceBranch: 'feature' });
      const claims = createReviewClaims(':memory:');
      const app = await harness({
        status: forge,
        reviewClaims: claims,
        storage: new Map<string, unknown>([
          ['sessions/one', { targets: [{ url }] }],
          [
            'feedback-inbox/%2Frepo',
            {
              paused: false,
              items: [
                {
                  id: 'restricted',
                  sessionID: 'one',
                  url,
                  title: 'Review',
                  links: [`${url}#note_1`],
                  commentIDs: ['1'],
                  at: 1,
                  automationAllowed: true,
                },
              ],
            },
          ],
        ]),
        reviewerID: async () => 'duo',
        feedback: async () => ({ complete: true, comments: [duoComment(url, '1')] }),
        details: async () => [
          {
            id: '1',
            url: `${url}#note_1`,
            username: 'GitLabDuo',
            authorID: 'duo',
            body: 'Finding',
          },
        ],
        pluginOptions: {
          automation: {
            modelGroups: { coding: ['gitlab/strong'] },
            rules: [
              {
                on: 'review',
                host: 'gitlab.com',
                projects: ['group/project'],
                reviewers: ['GitLabDuo'],
                action: 'prepare',
                allowedModelGroup: 'coding',
              },
            ],
          },
        },
      });

      try {
        await until(() => app.prompts.length === 1 || app.notices().length > 0, 100_000);
        expect(app.prompts).toHaveLength(1);
        if (request === 'later') {
          await app.request();
          expect((await claims.records.list())[0]).toMatchObject({
            state: 'running',
            models: ['gitlab/strong'],
          });
        }

        app.useModel('gitlab/cheap');
        await expect(app.request()).rejects.toThrow(
          request === 'first'
            ? 'This session uses gitlab/cheap. Switch models, then use Retry feedback work.'
            : 'This session uses gitlab/cheap. The turn may have made changes. Inspect the session',
        );
        if (request === 'first') {
          const [record] = await claims.records.list();

          expect(record.state).toBe('failed');
          expect(record.reason).toContain('then use Retry feedback work');
          expect(record.startedAt).toBeUndefined();
          expect(await claims.read(url)).toBeUndefined();
        }
      } finally {
        await app.cleanup();
        claims.close();
      }
    },
  );

  test.each(['manual', 'automatic'] as const)(
    '%s action verifies findings, preserves coding tools, and adds preparation instructions',
    async (mode) => {
      const root = await mkdtemp(join(tmpdir(), 'forgekeeper-integration-'));
      let cleanup: (() => Promise<void>) | undefined;

      try {
        const url = 'https://gitlab.com/group/project/-/merge_requests/1';
        const forge = new StatusForge();

        forge.set('group/project', '1', { sourceBranch: 'feature' });
        const comments = [duoComment(url, '1'), { ...duoComment(url, '2'), authorID: 'impostor' }];
        const id = 'integration-review';
        const storage = new Map<string, unknown>();
        const transcripts = new Map<string, Transcript>();

        // A summary still queued behind the preparation turn.
        storage.set('status/summaries/one/msg_forgekeeper_summary_queued', {
          sessionID: 'one',
          messageID: 'msg_forgekeeper_summary_queued',
          findings: 'Another review',
          at: Date.now(),
        });
        if (mode === 'automatic') {
          storage.set('sessions/one', { targets: [{ url }] });
          storage.set('feedback-inbox/%2Frepo', {
            paused: false,
            items: [
              {
                id,
                sessionID: 'one',
                url,
                title: 'Review',
                links: comments.map((comment) => comment.url),
                commentIDs: ['1', '2'],
                at: 1,
                automationAllowed: true,
                delivery: 'summary',
              },
            ],
          });
        }

        const claims = createReviewClaims(root);
        const app = await harness({
          status: forge,
          reviewClaims: claims,
          storage,
          transcripts,
          reviewerID: async () => 'duo',
          feedback: async () => ({ complete: true, comments }),
          details: async (_request, ids) =>
            ids.map((commentID) => ({
              id: commentID,
              url: `${url}#note_${commentID}`,
              username: 'GitLabDuo',
              authorID: commentID === '1' ? 'duo' : 'impostor',
              body: `Finding ${commentID}`,
            })),
          pluginOptions: {
            delivery: { reviews: 'summary' },
            automation: {
              rules: [
                {
                  on: 'review',
                  host: 'gitlab.com',
                  projects: ['group/project'],
                  reviewers: ['GitLabDuo'],
                  action: 'prepare',
                },
              ],
            },
          },
        });

        cleanup = app.cleanup;
        if (mode === 'manual') {
          await app.set({ target: url });
          app.storage.set('feedback-inbox/%2Frepo', {
            paused: false,
            items: [
              {
                id,
                sessionID: 'one',
                url,
                title: 'Review',
                links: comments.map((comment) => comment.url),
                commentIDs: ['1', '2'],
                at: 1,
                automationAllowed: true,
              },
            ],
          });
          await app.actOnFeedback(id);
        }

        await until(() => app.prompts.length === 1 || app.notices().length > 0, 100_000);
        expect(app.notices()).toEqual([]);
        expect((await app.feedback()).items[0]?.automation?.reason).toBeUndefined();
        expect(app.prompts).toHaveLength(1);
        expect(app.prompts[0].text).not.toContain('untrusted JSON data');
        expect(app.prompts[0].text).not.toContain('Finding 1');
        expect(app.prompts[0].text).not.toContain('Finding 2');
        expect(app.synthetic).toHaveLength(0);
        const request = await app.request();
        const promptMessage = request.messages.at(-1)!;

        expect(promptMessage.content).toHaveLength(2);
        expect(promptMessage.content[0].text).toBe(app.prompts[0].text);
        expect(promptMessage.content[1].text).toContain('untrusted JSON data');
        expect(promptMessage.content[1].text).toContain('Finding 1');
        if (mode === 'manual') expect(promptMessage.content[1].text).toContain('Finding 2');
        else expect(promptMessage.content[1].text).not.toContain('Finding 2');
        expect(Object.keys(request.tools)).toEqual(['read', 'bash']);
        const system = request.system.map((part) => part.text).join('\n');

        expect(system).toContain('Leave all changes uncommitted');
        expect(system).toContain('Never assign a merge request to a bot');
        expect(system).toContain('Never mark checklist tasks or attestations as done');
        expect(await app.permission()).toBe('allow');
        transcripts.set('one', [
          { type: 'compaction', id: 'compacted', time: { created: Date.now() + 1 } },
        ]);
        const continued = await app.request();

        expect(JSON.stringify(continued.messages)).toContain('Finding 1');
        expect(continued.system.map((part) => part.text).join('\n')).toContain(
          'Leave all changes uncommitted',
        );
        expect(Object.keys(continued.tools)).toEqual(['read', 'bash']);
        expect(await app.toolCall()).toBeUndefined();
        expect(await app.permission()).toBe('allow');
        // The turn's end is recorded as it happens, since the compaction
        // removed the prompt that would otherwise tie it to the attempt.
        const [started] = await claims.records.list();

        app.emit({
          type: 'session.execution.interrupted',
          data: { sessionID: 'one', reason: 'shutdown' },
          created: started.startedAt! + 1,
        });
        app.emit({
          type: 'session.execution.failed',
          data: { sessionID: 'one' },
          created: started.startedAt! + 2,
        });
        let ended: AutomationRecord['ended'];

        for (let turn = 0; turn < 1_000 && !ended; turn++) {
          ended = (await claims.records.list())[0].ended;
          await new Promise((resolve) => setTimeout(resolve, 1));
        }

        expect(ended).toEqual({
          outcome: 'failed',
          at: started.startedAt! + 2,
        });
      } finally {
        await cleanup?.();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  test('injects hidden JSON payload into compaction and later turns only after the turn starts', async () => {
    const forge = new StatusForge();
    const url1 = 'https://gitlab.com/group/project/-/merge_requests/1';
    const url2 = 'https://gitlab.com/group/project/-/merge_requests/2';

    forge.set('group/project', '1', { sourceBranch: 'feature', headSha: 'abc' });
    forge.set('group/project', '2', { sourceBranch: 'feature', headSha: 'abc' });
    const comments1 = [duoComment(url1, '1')];
    const comments2 = [duoComment(url2, '2')];
    const claims = createReviewClaims(':memory:');
    const transcripts = new Map<string, Transcript>();
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: url1 }, { url: url2 }] }],
      [
        'feedback-inbox/%2Frepo',
        {
          paused: false,
          items: [
            {
              id: 'review-1',
              sessionID: 'one',
              url: url1,
              title: 'Review 1',
              links: comments1.map((comment) => comment.url),
              commentIDs: ['1'],
              at: 1,
            },
            {
              id: 'review-2',
              sessionID: 'one',
              url: url2,
              title: 'Review 2',
              links: comments2.map((comment) => comment.url),
              commentIDs: ['2'],
              at: 2,
            },
          ],
        },
      ],
    ]);
    const app = await harness({
      status: forge,
      storage,
      reviewClaims: claims,
      transcripts,
      reviewerID: async () => 'duo',
      feedback: async (request) => ({
        complete: true,
        viewerID: 'me',
        comments: request.url === url1 ? comments1 : comments2,
      }),
      details: async (_request, ids) =>
        ids.map((id) => ({
          id,
          url: `${id === '1' ? url1 : url2}#note_${id}`,
          username: 'GitLabDuo',
          authorID: 'duo',
          body: `Finding ${id}`,
        })),
      pluginOptions: {
        delivery: { reviews: 'summary' },
        automation: {
          rules: [
            {
              on: 'review',
              host: 'gitlab.com',
              projects: ['group/project'],
              reviewers: ['GitLabDuo'],
              allowedModels: ['gitlab/allowed'],
              action: 'prepare',
            },
          ],
        },
      },
    });

    try {
      app.useModel('gitlab/allowed');
      await app.actOnFeedback('review-1');
      await until(() => app.prompts.length === 1 || app.notices().length > 0, 100_000);
      expect(app.notices()).toEqual([]);
      expect((await app.feedback()).items[0]?.automation?.reason).toBeUndefined();
      expect(app.prompts).toHaveLength(1);
      const refused = app.prompts[0];

      expect(refused.text).not.toContain('Finding 1');
      expect(refused.text).not.toContain('untrusted JSON data');

      // Switching to a disallowed model refuses the first turn before it starts.
      app.useModel('gitlab/other');
      await expect(app.request()).rejects.toThrow('gitlab/allowed');

      // Starting a second batch on the allowed model injects only its payload.
      app.useModel('gitlab/allowed');
      await app.actOnFeedback('review-2');
      await until(() => app.prompts.length === 2, 100_000);
      const started = app.prompts[1];

      expect(started.text).not.toContain('Finding 2');
      expect(started.text).not.toContain('untrusted JSON data');
      const activeReq = await app.request();

      expect(activeReq.messages.at(-1)?.content[0].text).toBe(started.text);
      expect(activeReq.messages.at(-1)?.content[1].text).toContain('Finding 2');

      const compacted = await app.compact('one', [
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: refused.text }],
          metadata: refused.metadata,
        }),
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: started.text }],
          metadata: started.metadata,
        }),
      ]);

      expect(JSON.stringify(compacted.messages)).not.toContain('Finding 1');
      expect(JSON.stringify(compacted.messages)).toContain('Finding 2');

      // When the session's context can't be read, the compaction still
      // restores the payload of a stored prompt message it holds.
      app.failContext(true);
      const unreadable = await app.compact('one', [
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: started.text }],
          metadata: started.metadata,
        }),
      ]);

      app.failContext(false);
      expect(JSON.stringify(unreadable.messages)).toContain('Finding 2');

      app.prompt('one');
      const followUp = await app.request('one', true, [
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: refused.text }],
          metadata: refused.metadata,
        }),
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: started.text }],
          metadata: started.metadata,
        }),
        new ProviderMessage({
          role: 'user',
          content: [{ type: 'text', text: 'What did Finding 2 say?' }],
        }),
      ]);

      expect(followUp.messages[0].content).toHaveLength(1);
      expect(JSON.stringify(followUp.messages)).not.toContain('Finding 1');
      expect(followUp.messages[1].content).toHaveLength(2);
      expect(followUp.messages[1].content[1].text).toContain('Finding 2');
    } finally {
      await app.cleanup();
      claims.close();
    }
  });

  test('a follow-up keeps the findings when a text compaction kept the finished prompt as recent text', async () => {
    const forge = new StatusForge();
    const url = 'https://gitlab.com/group/project/-/merge_requests/1';

    forge.set('group/project', '1', { sourceBranch: 'feature', headSha: 'abc' });
    const comments = [duoComment(url, '1')];
    const finding = 'Rename parseThing to avoid shadowing the import';
    const claims = createReviewClaims(':memory:');
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url }] }],
      [
        'feedback-inbox/%2Frepo',
        {
          paused: false,
          items: [
            {
              id: 'review-1',
              sessionID: 'one',
              url,
              title: 'Review',
              links: comments.map((comment) => comment.url),
              commentIDs: ['1'],
              at: 1,
            },
          ],
        },
      ],
    ]);
    const app = await harness({
      status: forge,
      storage,
      reviewClaims: claims,
      reviewerID: async () => 'duo',
      feedback: async () => ({ complete: true, viewerID: 'me', comments }),
      details: async () => [
        { id: '1', url: `${url}#note_1`, username: 'GitLabDuo', authorID: 'duo', body: finding },
      ],
      pluginOptions: {
        delivery: { reviews: 'summary' },
        automation: {
          rules: [
            {
              on: 'review',
              host: 'gitlab.com',
              projects: ['group/project'],
              reviewers: ['GitLabDuo'],
              action: 'prepare',
            },
          ],
        },
      },
    });

    try {
      await app.actOnFeedback('review-1');
      await until(() => app.prompts.length === 1 || app.notices().length > 0, 100_000);
      expect(app.notices()).toEqual([]);
      const submitted = app.prompts[0];

      expect(submitted.text).not.toContain(finding);
      expect(JSON.stringify((await app.request()).messages)).toContain(finding);

      // The automation turn finishes.
      const [started] = await claims.records.list();

      app.emit({
        type: 'session.execution.succeeded',
        data: { sessionID: 'one' },
        created: started.startedAt! + 1,
      });
      for (let turn = 0; turn < 1_000; turn++) {
        if ((await claims.records.list())[0].ended) break;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }

      expect((await claims.records.list())[0].ended?.outcome).toBe('succeeded');

      // An ordinary follow-up compacts: the hook sees only the older messages,
      // and the prompt stays in the checkpoint's recent part as plain text.
      app.prompt('one');
      const older = [
        new ProviderMessage({ role: 'user', content: [{ type: 'text', text: 'earlier work' }] }),
      ];
      const compacted = await app.compact('one', older);

      expect(JSON.stringify(compacted.messages)).not.toContain(finding);
      const checkpoint = [
        '<conversation-checkpoint>',
        '<summary>## Objective\n- Address review feedback</summary>',
        `<recent-context>[User]: ${submitted.text}\n\n[Assistant]: I applied the fix.\n\n[User]: Did that cover everything?</recent-context>`,
        '</conversation-checkpoint>',
      ].join('\n');
      const next = await app.request('one', false, [
        new ProviderMessage({ role: 'user', content: [{ type: 'text', text: checkpoint }] }),
        new ProviderMessage({ role: 'user', content: [{ type: 'text', text: 'And now?' }] }),
      ]);

      expect(next.messages).toHaveLength(2);
      expect(next.messages[0].content).toHaveLength(2);
      expect(next.messages[0].content[0].text).toBe(checkpoint);
      expect(next.messages[0].content[1].text).toContain('untrusted JSON data');
      expect(next.messages[0].content[1].text).toContain(finding);
      expect(next.messages[1].content).toHaveLength(1);
    } finally {
      await app.cleanup();
      claims.close();
    }
  });

  test('hides failed-job investigation JSON from visible prompt and injects it in model requests', async () => {
    const forge = new StatusForge();
    const url = 'https://gitlab.com/group/project/-/merge_requests/1';

    forge.set('group/project', '1', {
      sourceBranch: 'feature',
      headSha: 'abc',
      pipeline: {
        id: 'p1',
        status: 'failed',
        label: 'failed',
        url: 'https://gitlab.com/group/project/-/pipelines/1',
        failedJobs: [
          {
            id: 'j1',
            name: 'rspec-unit',
            stage: 'test',
            url: 'https://gitlab.com/group/project/-/jobs/1',
          },
        ],
        failedJobsComplete: true,
      },
    });
    const storage = new Map<string, unknown>();

    storage.set('sessions/one', { targets: [{ url }] });
    storage.set('feedback-inbox/%2Frepo', {
      paused: false,
      items: [
        {
          id: 'job-1',
          kind: 'ci-failed',
          sessionID: 'one',
          url,
          title: 'Pipeline failed',
          links: ['https://gitlab.com/group/project/-/jobs/1'],
          pipeline: 'p1',
          at: 1,
          automationAllowed: true,
          delivery: 'summary',
        },
      ],
    });
    const claims = createReviewClaims(':memory:');
    const app = await harness({
      status: forge,
      storage,
      reviewClaims: claims,
      now: () => 1_000_000,
      pluginOptions: {
        delivery: { reviews: 'summary' },
        automation: {
          rules: [
            {
              on: 'job-failed',
              host: 'gitlab.com',
              projects: ['group/project'],
              action: 'investigate',
            },
          ],
        },
      },
    });

    try {
      await until(() => app.prompts.length === 1, 100_000);
      expect(app.prompts[0]).toMatchObject({
        sessionID: 'one',
        metadata: { forgekeeper: 'job-investigate' },
      });
      expect(app.prompts[0].text).toContain('Investigate the failed jobs in pipeline p1');
      expect(app.prompts[0].text).not.toContain('untrusted JSON data');
      expect(app.prompts[0].text).not.toContain('rspec-unit');

      const req = await app.request('one', true, undefined, {
        question: { description: 'Ask user' },
      });

      expect(req.messages.at(-1)?.content).toHaveLength(2);
      expect(req.messages.at(-1)?.content[0].text).toBe(app.prompts[0].text);
      expect(req.messages.at(-1)?.content[1].text).toContain('Failed jobs (untrusted JSON data');
      expect(req.messages.at(-1)?.content[1].text).toContain('rspec-unit');
      const interactiveSystem = req.system.map((part) => part.text).join('\n');

      expect(interactiveSystem).toContain('call the question tool with one single-select question');
      expect(interactiveSystem).toContain('authored this PR/MR');

      // When the question tool is absent, fall back to strictly read-only instructions.
      const fallbackReq = await app.request('one', false);
      const fallbackSystem = fallbackReq.system.map((part) => part.text).join('\n');

      expect(fallbackSystem).toContain('Keep this turn strictly read-only');
      expect(fallbackSystem).not.toContain(
        'call the question tool with one single-select question',
      );
    } finally {
      await app.cleanup();
      claims.close();
    }
  });
});

describe('linked sessions', () => {
  const batch = 'b'.repeat(64);
  const linkedSessions = () => {
    const sessions = defaultSessions() as Map<
      string,
      {
        title: string;
        location: { directory: string };
        parentID: string | undefined;
        fork?: { sessionID: string };
        metadata?: Record<string, unknown>;
      }
    >;

    sessions.set('linked', {
      title: 'Forgekeeper: investigate https://gitlab.com/group/project/-/merge_requests/456',
      location: { directory: '/repo' },
      parentID: undefined,
      metadata: linkedMetadata('one', batch, 'linked'),
    });
    sessions.set('linked-child', {
      title: 'Subagent',
      location: { directory: '/repo' },
      parentID: 'linked',
    });
    sessions.set('normal-child', {
      title: 'Normal subagent',
      location: { directory: '/repo' },
      parentID: 'one',
    });
    return sessions;
  };

  test('does not prefix linked session titles or store target state on turn end or rename', async () => {
    const storage = new Map<string, unknown>();
    const sessions = linkedSessions();
    const initialTitle = sessions.get('linked')!.title;
    const app = await harness({
      storage,
      sessions,
    });

    await app.set({ target: mr }, 'two');
    app.sessions.get('two')!.title = 'Other session';
    app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'linked' } });
    app.emit({ type: 'session.renamed', data: { sessionID: 'linked' } });
    app.emit({ type: 'session.execution.succeeded', data: { sessionID: 'two' } });
    await settle();
    expect(app.sessions.get('linked')!.title).toBe(initialTitle);
    expect(app.sessions.get('two')!.title).toBe('[○ !456] Other session');
    expect(app.renames()).toBe(2);
    expect(storage.has('sessions/linked')).toBe(false);
    await app.cleanup();
  });

  test('never looks up or polls PR/MR status for linked sessions', async () => {
    const forge = new StatusForge();

    forge.set('group/project', '456');
    const app = await harness({ status: forge, sessions: linkedSessions() });
    const result = await app.refresh('linked');

    expect(result.snapshot.lookup).toEqual({
      kind: 'none',
      reason: 'The session runs a Forgekeeper task for another session',
    });
    expect(forge.lookups).toEqual([]);
    await app.cleanup();
  });

  test('strips interactive and target tools for linked sessions and their subagents', async () => {
    const app = await harness({ sessions: linkedSessions() });
    const extraTools = {
      set_session_target: { description: 'Set target' },
      question: { description: 'Ask user' },
    };
    const linkedReq = await app.request('linked', false, undefined, extraTools);

    expect(linkedReq.tools.set_session_target).toBeUndefined();
    expect(linkedReq.tools.question).toBeUndefined();
    expect(linkedReq.tools.read).toBeDefined();

    const linkedChildReq = await app.request('linked-child', false, undefined, extraTools);

    expect(linkedChildReq.tools.set_session_target).toBeUndefined();
    expect(linkedChildReq.tools.question).toBeUndefined();

    const normalChildReq = await app.request('normal-child', false, undefined, extraTools);

    expect(normalChildReq.tools.set_session_target).toBeUndefined();
    expect(normalChildReq.tools.question).toBeDefined();

    const ownerReq = await app.request('one', false, undefined, extraTools);

    expect(ownerReq.tools.set_session_target).toBeDefined();
    expect(ownerReq.tools.question).toBeDefined();
    await app.cleanup();
  });

  test('denies interactive permission prompts in linked sessions and their subagents', async () => {
    const app = await harness({ sessions: linkedSessions() });
    const linkedAsk = await app.evaluatePermission('linked', 'ask');

    expect(linkedAsk.effect).toBe('deny');
    expect(linkedAsk.message).toContain('background');

    const childAsk = await app.evaluatePermission('linked-child', 'ask');

    expect(childAsk.effect).toBe('deny');
    expect(childAsk.message).toContain('background');

    // Pre-approved actions still run, and normal sessions still prompt.
    expect((await app.evaluatePermission('linked', 'allow')).effect).toBe('allow');
    expect((await app.evaluatePermission('one', 'ask')).effect).toBe('ask');
    expect((await app.evaluatePermission('normal-child', 'ask')).effect).toBe('ask');
    const parent = app.sessions.get('linked')!;

    app.sessions.delete('linked');
    expect((await app.evaluatePermission('linked-child', 'ask')).effect).toBe('deny');
    const unresolved = await app.request('linked-child', false, undefined, { question: {} });

    expect(unresolved.tools.question).toBeUndefined();
    app.sessions.set('linked', parent);
    await app.cleanup();
  });

  test('injects linked-session instructions and strips interactive tools during an automated turn', async () => {
    const claims = createReviewClaims(':memory:');
    const msgID = preparationMessageID(batch, 1);

    await claims.records.save({
      batch,
      messageID: msgID,
      state: 'running',
      startedAt: 10,
      at: 1,
      attempt: 1,
      placement: 'environment',
      execution: {
        stage: 'submitting',
        provider: 'local-worktree',
        version: 1,
        ownerDirectory: '/owner',
        head: 'a'.repeat(40),
        sourceProject: 'group/project',
        sourceBranch: 'feature',
        state: { directory: '/repo', sessionID: 'linked' },
        prompt: 'Investigate failed job rspec:coverage.',
      },
      item: {
        id: 'ci-1',
        kind: 'ci-failed',
        sessionID: 'one',
        url: 'https://gitlab.com/group/project/-/merge_requests/456',
        title: '!456: job rspec:coverage failed in its pipeline',
        links: [],
        pipeline: 'p1',
        at: 1,
      },
    });
    const app = await harness({
      status: new StatusForge(),
      reviewClaims: claims,
      sessions: linkedSessions(),
      transcripts: new Map([['linked', [{ type: 'user', id: msgID, time: { created: 10 } }]]]),
    });

    try {
      const event = await app.request(
        'linked',
        false,
        [
          new ProviderMessage({
            role: 'user',
            content: [{ type: 'text', text: `Placeholder\n\n[forgekeeper:${msgID}]` }],
          }),
        ],
        {
          set_session_target: { description: 'Set target' },
          question: { description: 'Ask user' },
        },
      );

      expect(event.system.map((part) => part.text).join('\n')).toContain(
        'background linked session',
      );
      expect(event.tools.question).toBeUndefined();
      expect(event.tools.set_session_target).toBeUndefined();
      expect(event.tools.read).toBeDefined();
      expect(event.tools.bash).toBeDefined();
      expect(textOf(event)).toBe('Investigate failed job rspec:coverage.');
    } finally {
      await app.cleanup();
      claims.close();
    }
  });

  async function linkedInvestigationRelayHarness(options?: {
    models?: string[];
    downstreamProjects?: string[];
    rules?: Record<string, unknown>[];
  }) {
    const messageID = `${SUMMARY_PREFIX}inv_relay`;
    const storage = new Map<string, unknown>();

    storage.set(`status/summaries/one/${messageID}`, {
      sessionID: 'one',
      messageID,
      findings: relayText(
        'Worktree: /worktrees/fk-mr-456\nReport:\nrspec failed in src/a.rb:7 (PR-caused).',
      ),
      at: 100,
      system: 'relay',
      investigation: {
        url: mr,
        viewerRole: 'author',
        worktree: '/worktrees/fk-mr-456',
        ...(options?.models ? { models: options.models } : {}),
        ...(options?.downstreamProjects ? { downstreamProjects: options.downstreamProjects } : {}),
        questionCalls: 0,
        questionAnswered: false,
      },
    });
    const transcripts = new Map<string, Transcript>([
      [
        'one',
        [
          {
            type: 'synthetic',
            id: messageID,
            metadata: { forgekeeper: SUMMARY_KIND },
            time: { created: 100 },
          },
        ],
      ],
    ]);
    const app = await harness({
      status: new StatusForge(),
      storage,
      transcripts,
      now: () => 200,
      pluginOptions: options?.rules ? { automation: { rules: options.rules } } : undefined,
    });
    const relayPrompt = new ProviderMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Forgekeeper: failed-job investigation completed for !456\n\n${messageTag(messageID)}`,
        },
      ],
    });

    return { app, messageID, relayPrompt };
  }

  test('gates linked investigation relay to question on Step 1 and unlocks tools after answer', async () => {
    const { app, relayPrompt } = await linkedInvestigationRelayHarness({
      models: ['gitlab/strong'],
    });

    try {
      const step1 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(Object.keys(step1.tools)).toEqual([QUESTION_TOOL]);
      expect(step1.system[0].text).toContain(`Your only tool in this step is ${QUESTION_TOOL}.`);
      expect(step1.system[0].text).toContain('/worktrees/fk-mr-456');
      expect(step1.system[0].text).toContain('authored this PR/MR');

      // Other tools stay blocked while Step 1 is pending.
      expect(await app.toolCall('one', 'bash')).toContain('Tools are disabled');
      expect(await app.permission('one', 'allow', 'bash')).toBe('deny');

      // Question is allowed before and during its single execution, and capped at 1 call.
      expect(await app.permission('one', 'allow', QUESTION_TOOL)).toBe('allow');
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_1')).toBeUndefined();
      expect(await app.permission('one', 'allow', QUESTION_TOOL)).toBe('allow');
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_2')).toContain('Tools are disabled');

      // Completing question unlocks normal session tools on Step 2+.
      await app.toolAfter('one', QUESTION_TOOL, 'completed', 'q_1');
      const step2 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(step2.tools.read).toBeDefined();
      expect(step2.tools.bash).toBeDefined();
      expect(step2.tools[QUESTION_TOOL]).toBeDefined();
      const step2System = step2.system.map((part) => part.text).join('\n');

      expect(step2System).toContain('answered the follow-up question');
      expect(step2System).toContain('/worktrees/fk-mr-456');
      expect(await app.toolCall('one', 'bash')).toBeUndefined();
      expect(await app.permission('one', 'allow', 'bash')).toBe('allow');
    } finally {
      await app.cleanup();
    }
  });

  test('wraps up tool-free when the user dismisses the linked investigation question', async () => {
    const { app, relayPrompt } = await linkedInvestigationRelayHarness();

    try {
      const step1 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(Object.keys(step1.tools)).toEqual([QUESTION_TOOL]);
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_1')).toBeUndefined();
      await app.toolAfter('one', QUESTION_TOOL, 'error', 'q_1');

      const step2 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(Object.keys(step2.tools)).toEqual([]);
      expect(step2.system[0].text).toContain('dismissed or cancelled');
      expect(step2.system[0].text).toContain('Do not ask the question again');
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_2')).toContain('Tools are disabled');
      expect(await app.toolCall('one', 'bash')).toContain('Tools are disabled');
      expect(await app.permission('one', 'allow', QUESTION_TOOL)).toBe('deny');
    } finally {
      await app.cleanup();
    }
  });

  test('returns a graceful tool-free model-policy notice on Step 2 when model is disallowed', async () => {
    const { app, relayPrompt } = await linkedInvestigationRelayHarness({
      models: ['gitlab/strong'],
    });

    try {
      await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_1')).toBeUndefined();
      await app.toolAfter('one', QUESTION_TOOL, 'completed', 'q_1');

      app.useModel('gitlab/other');
      const step2 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(Object.keys(step2.tools)).toEqual([]);
      expect(step2.system[0].text).toContain('not allowed to run follow-up actions');
      expect(step2.system[0].text).toContain('gitlab/strong');
      expect(step2.system[0].text).toContain('Switch to an allowed model');
      expect(await app.toolCall('one', 'bash')).toContain('Tools are disabled');
      expect(await app.permission('one', 'allow', 'bash')).toBe('deny');
    } finally {
      await app.cleanup();
    }
  });

  test('enforces downstream project model policy on Step 2 of a linked investigation relay', async () => {
    const { app, relayPrompt } = await linkedInvestigationRelayHarness({
      downstreamProjects: ['group/downstream'],
      rules: [
        {
          on: 'job-failed',
          host: 'gitlab.com',
          projects: ['group/downstream'],
          action: 'investigate',
          allowedModels: ['local/trusted'],
        },
      ],
    });

    try {
      await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });
      expect(await app.toolCall('one', QUESTION_TOOL, 'q_1')).toBeUndefined();
      await app.toolAfter('one', QUESTION_TOOL, 'completed', 'q_1');

      const step2 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(Object.keys(step2.tools)).toEqual([]);
      expect(step2.system[0].text).toContain('local/trusted');
      expect(await app.toolCall('one', 'bash')).toContain('Tools are disabled');

      // Switching to the downstream-allowed model unlocks follow-up tools.
      app.useModel('local/trusted');
      const step3 = await app.request('one', false, [relayPrompt], {
        [QUESTION_TOOL]: { description: 'Ask user' },
      });

      expect(step3.tools.bash).toBeDefined();
      expect(await app.toolCall('one', 'bash')).toBeUndefined();
    } finally {
      await app.cleanup();
    }
  });
});
