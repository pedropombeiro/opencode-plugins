import { describe, expect, test } from 'bun:test';
import type { GitLabIssueSnapshot, IssueSnapshot, ReviewRef } from './forge';
import type { FeedbackItem } from './feedback-inbox';
import { FETCH_INTERVAL } from './human-review-watch';
import {
  child,
  harness,
  projectA,
  settle,
  StatusForge,
  textOf,
  watchedFeedback,
  watchedTargets,
} from './server-harness';
import { resumeLabel } from './summary-delivery';
import { deferred } from './testing';

describe('PR/MR status lifecycle', () => {
  test('nudges once when the last discussion clears and GitLab can queue behind CI', async () => {
    const forge = new StatusForge();
    const ready = {
      approvalRequirementsSatisfied: true,
      approvalsLeft: 0,
      reviewersComplete: true,
      awaitingReviewers: ['optional'],
      threadsComplete: true,
      unresolvedThreads: 0,
      autoMergeEnabled: false,
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
    };

    forge.set('group/a', '1', {
      ...ready,
      mergeStatus: 'DISCUSSIONS_NOT_RESOLVED',
      unresolvedThreads: 1,
    });
    const { app } = await watchedTargets([projectA], { status: forge });

    try {
      const update = async (changes = {}) => {
        forge.set('group/a', '1', { ...ready, ...changes });
        await app.refresh();
        await settle();
        return (await app.feedback()).items;
      };

      expect((await app.feedback()).items).toMatchObject([{ kind: 'merge-blocked' }]);
      expect(await update()).toEqual([]);
      expect(await update({ autoMergeAvailable: false })).toEqual([]);
      const [nudge] = await update({ autoMergeAvailable: true });

      expect(nudge).toMatchObject({
        kind: 'ready-to-merge',
        title: '!1 is ready to set to auto-merge in GitLab',
        url: projectA,
        links: [projectA],
        canAct: false,
      });
      expect((await update()).map(({ id }) => id)).toEqual([nudge.id]);
      expect((await update({ autoMergeAvailable: true })).map(({ id }) => id)).toEqual([nudge.id]);
      expect(await update({ autoMergeEnabled: true, mergeTrainIndex: 0 })).toEqual([]);
    } finally {
      await app.cleanup();
    }
  });

  test('notifies when GitLab finishes checking mergeability for immediate merge and maintainer-only MRs', async () => {
    const base = {
      draft: false,
      approved: true,
      hasApprovals: true,
      approvalRequirementsSatisfied: true,
      approvalsLeft: 0,
      reviewersComplete: true,
      approvalsComplete: true,
      threadsComplete: true,
      unresolvedThreads: 0,
      autoMergeEnabled: false,
      pipeline: { status: 'SUCCESS', label: 'passed' },
    };

    const mergeForge = new StatusForge();

    mergeForge.set('group/a', '1', {
      ...base,
      conflictsKnown: false,
      mergeStatus: 'CHECKING',
    });
    const { app: mergeApp } = await watchedTargets([projectA], {
      status: mergeForge,
      pluginOptions: { delivery: { lifecycle: 'summary' } },
    });

    try {
      expect((await mergeApp.feedback()).items).toEqual([]);
      mergeForge.set('group/a', '1', {
        ...base,
        conflictsKnown: true,
        mergeStatus: 'MERGEABLE',
        canMerge: true,
        autoMergeAvailable: false,
      });
      await mergeApp.refresh();
      await settle();
      expect((await mergeApp.feedback()).items).toMatchObject([
        {
          kind: 'ready-to-merge',
          title: '!1 is ready to merge in GitLab',
          details: [
            'Forgekeeper checks GitLab merge status only. It does not check release automation or its checklists.',
            'For a coordinated release, follow the release workflow before merging or enabling auto-merge.',
          ],
          url: projectA,
          canAct: false,
        },
      ]);
      expect(
        mergeApp.synthetic.some((message) => message.text.includes('!1 is ready to merge')),
      ).toBe(true);

      // Merging or enabling auto-merge clears the notification.
      mergeForge.set('group/a', '1', {
        ...base,
        state: 'merged',
        conflictsKnown: true,
        mergeStatus: 'MERGEABLE',
        canMerge: true,
        autoMergeAvailable: false,
      });
      await mergeApp.refresh();
      await settle();
      expect(
        (await mergeApp.feedback()).items.filter((item) => item.kind === 'ready-to-merge'),
      ).toEqual([]);
    } finally {
      await mergeApp.cleanup();
    }

    const maintainerForge = new StatusForge();

    maintainerForge.set('group/a', '1', {
      ...base,
      conflictsKnown: false,
      mergeStatus: 'CHECKING',
    });
    const { app: maintainerApp } = await watchedTargets([projectA], {
      status: maintainerForge,
    });

    try {
      expect((await maintainerApp.feedback()).items).toEqual([]);
      maintainerForge.set('group/a', '1', {
        ...base,
        conflictsKnown: true,
        mergeStatus: 'MERGEABLE',
        canMerge: false,
        autoMergeAvailable: false,
      });
      await maintainerApp.refresh();
      await settle();
      expect((await maintainerApp.feedback()).items).toMatchObject([
        {
          kind: 'ready-to-merge',
          readyMode: 'maintainer-merge',
          title: '!1 is ready to merge in GitLab (maintainer required)',
          details: [
            'Forgekeeper checks GitLab merge status only. It does not check release automation or its checklists.',
            'For a coordinated release, follow the release workflow before merging or enabling auto-merge.',
            'Your account does not have permission to merge this request.',
          ],
          url: projectA,
          canAct: false,
        },
      ]);
    } finally {
      await maintainerApp.cleanup();
    }
  });

  test('supersedes Set to auto-merge with ready to merge after CI passes and avoids duplicates', async () => {
    const forge = new StatusForge();
    const base = {
      draft: false,
      approved: true,
      hasApprovals: true,
      approvalRequirementsSatisfied: true,
      approvalsLeft: 0,
      reviewersComplete: true,
      approvalsComplete: true,
      threadsComplete: true,
      unresolvedThreads: 0,
      autoMergeEnabled: false,
    };

    forge.set('group/a', '1', {
      ...base,
      mergeStatus: 'CI_STILL_RUNNING',
      pipeline: { status: 'RUNNING', label: 'running' },
      canMerge: true,
      autoMergeAvailable: true,
    });
    const { app } = await watchedTargets([projectA], { status: forge });

    try {
      const [first] = (await app.feedback()).items;

      expect(first).toMatchObject({
        kind: 'ready-to-merge',
        readyMode: 'auto-merge',
        title: '!1 is ready to set to auto-merge in GitLab',
        details: [
          'Forgekeeper checks GitLab merge status only. It does not check release automation or its checklists.',
          'For a coordinated release, follow the release workflow before merging or enabling auto-merge.',
        ],
      });

      // CI passes and GitLab now offers only immediate Merge.
      forge.set('group/a', '1', {
        ...base,
        mergeStatus: 'MERGEABLE',
        pipeline: { status: 'SUCCESS', label: 'passed' },
        canMerge: true,
        autoMergeAvailable: false,
      });
      await app.refresh();
      await settle();
      const afterCi = (await app.feedback()).items;

      expect(afterCi).toHaveLength(1);
      expect(afterCi[0]).toMatchObject({
        kind: 'ready-to-merge',
        readyMode: 'merge',
        title: '!1 is ready to merge in GitLab',
      });
      expect(afterCi[0].id).not.toBe(first.id);

      // A second MERGEABLE poll produces no duplicate or replacement item.
      await app.refresh();
      await settle();
      expect((await app.feedback()).items.map(({ id }) => id)).toEqual([afterCi[0].id]);
    } finally {
      await app.cleanup();
    }
  });

  test('announces a target that starts to conflict, once, and clears it once the conflict ends', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const { app } = await watchedTargets([projectA], { status: forge });

    expect((await app.feedback()).items).toEqual([]);
    forge.set('group/a', '1', { conflicts: true });
    await app.refresh();
    await settle();
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      { kind: 'conflict', url: projectA, title: '!1 can no longer merge: it conflicts with main' },
    ]);
    // The inbox mode, the default, posts nothing to the session.
    expect(app.passive).toEqual([]);
    forge.set('group/a', '1', { conflicts: false });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  test('announces an approved MR that is blocked by unresolved threads, marks it actionable, and clears it when resolved', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1', {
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
    const { app } = await watchedTargets([projectA], { status: forge });

    try {
      const inbox = await app.feedback();

      expect(inbox.items).toMatchObject([
        {
          kind: 'merge-blocked',
          mergeBlocker: 'threads',
          url: projectA,
          title: '!1 has auto-merge set but is blocked by unresolved threads',
          details: [
            'Auto-merge is enabled.',
            '1 unresolved thread prevents merging.',
            expect.stringContaining(
              'select this merge-blocked item and choose Review blocking threads',
            ),
          ],
          canAct: true,
        },
      ]);

      // Resolving the thread clears the merge-blocked item from the inbox.
      forge.set('group/a', '1', {
        draft: false,
        approved: true,
        hasApprovals: true,
        approvalRequirementsSatisfied: true,
        reviewersComplete: true,
        approvalsComplete: true,
        autoMergeEnabled: true,
        unresolvedThreads: 0,
        threadsComplete: true,
        mergeStatus: 'MERGEABLE',
        pipeline: { status: 'SUCCESS', label: 'passed' },
      });
      await app.refresh();
      await settle();
      expect((await app.feedback()).items).toEqual([]);
    } finally {
      await app.cleanup();
    }
  });

  test('surfaces auto-merge state in merge-blocked notifications for GitHub PRs', async () => {
    const forge = new StatusForge('github');
    const prUrl = 'https://github.com/owner/repo/pull/42';

    forge.setPR('owner/repo', '42', {
      draft: false,
      approved: true,
      reviewDecision: 'APPROVED',
      reviewersComplete: true,
      approvalsComplete: true,
      autoMergeEnabled: true,
      unresolvedThreads: 1,
      threadsComplete: true,
      discussionResolutionRequired: true,
      pipeline: { status: 'SUCCESS', label: '1 check passed' },
    });
    const { app } = await watchedTargets([prUrl], { status: forge });

    try {
      const inbox = await app.feedback();

      expect(inbox.items).toMatchObject([
        {
          kind: 'merge-blocked',
          mergeBlocker: 'threads',
          url: prUrl,
          title: '#42 has auto-merge set but is blocked by unresolved threads',
          details: [
            'Auto-merge is enabled.',
            '1 unresolved thread prevents merging.',
            expect.stringContaining(
              'select this merge-blocked item and choose Review blocking threads',
            ),
          ],
          canAct: true,
        },
      ]);
    } finally {
      await app.cleanup();
    }
  });

  test.each([
    ['NEED_REBASE', 'rebase', 'needs a rebase', 'The branch must be rebased'],
    ['JIRA_ASSOCIATION_MISSING', 'jira', 'missing a Jira issue', 'A Jira issue association'],
    ['EXTERNAL_STATUS_CHECKS', 'status-checks', 'waiting on external', 'External status checks'],
    ['BLOCKED_STATUS', 'blocked', 'blocked from merging', 'Another merge request'],
  ])(
    'reports the manual %s blocker without offering thread resolution',
    async (mergeStatus, reason, title, detail) => {
      const forge = new StatusForge();

      forge.set('group/a', '1', {
        mergeStatus,
        approvalRequirementsSatisfied: true,
        unresolvedThreads: 0,
        threadsComplete: true,
      });
      const { app } = await watchedTargets([projectA], { status: forge });

      try {
        const [item] = (await app.feedback()).items;

        expect(item).toMatchObject({ kind: 'merge-blocked', mergeBlocker: reason, canAct: false });
        expect(item.title).toContain(title);
        expect(item.details?.join(' ')).toContain(detail);
        await expect(app.actOnFeedback(item.id)).rejects.toThrow('unresolved threads');
        expect(
          (await app.feedback()).items.find((entry) => entry.id === item.id)?.read,
        ).toBeUndefined();
      } finally {
        await app.cleanup();
      }
    },
  );

  test('keeps GitLab changes requested independently of merge blockers and approval rules', async () => {
    const { GitLabForge } = await import('./adapters/gitlab/adapter');
    let mergeStatus = 'MERGEABLE';
    let incomplete = false;
    const reviewers = new Map([['alice', 'UNREVIEWED']]);
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitLabForge(async () => ({
      p0: {
        mergeRequest: {
          iid: '1',
          title: 'An MR',
          webUrl: projectA,
          state: 'opened',
          draft: false,
          conflicts: false,
          approved: true,
          approvalsRequired: 0,
          detailedMergeStatus: mergeStatus,
          targetProject: { fullPath: 'group/a' },
          targetBranch: 'main',
          reviewers: {
            nodes: [...reviewers].map(([username, reviewState]) => ({
              id: username,
              username,
              type: 'HUMAN',
              bot: false,
              mergeRequestInteraction: { reviewState, approved: reviewState === 'APPROVED' },
            })),
            pageInfo: { ...pageInfo, hasNextPage: incomplete },
          },
          approvedBy: { nodes: [], pageInfo },
          discussions: { nodes: [], pageInfo },
        },
      },
    }));
    const { app } = await watchedTargets([projectA], { status: forge });
    const refresh = async () => {
      await app.refresh();
      await settle();
      return (await app.feedback()).items.filter((item) => item.kind === 'changes-requested');
    };

    reviewers.set('alice', 'REQUESTED_CHANGES');
    mergeStatus = 'REQUESTED_CHANGES';
    const original = await refresh();

    expect(original).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@alice requested changes on !1',
        reviewers: ['alice'],
        requesterID: 'alice',
      },
    ]);
    for (mergeStatus of ['MERGE_REQUEST_BLOCKED', 'CI_STILL_RUNNING', 'REQUESTED_CHANGES']) {
      expect(await refresh()).toEqual(original);
    }

    incomplete = true;
    reviewers.set('bob', 'REQUESTED_CHANGES');
    const both = await refresh();

    expect(both).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@bob requested changes on !1',
        reviewers: ['bob'],
        requesterID: 'bob',
      },
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@alice requested changes on !1',
        reviewers: ['alice'],
        requesterID: 'alice',
      },
    ]);
    incomplete = false;
    reviewers.set('alice', 'UNREVIEWED');
    const bobOnly = await refresh();

    expect(bobOnly).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@bob requested changes on !1',
        reviewers: ['bob'],
        requesterID: 'bob',
      },
    ]);
    expect(bobOnly[0].id).toBe(both[0].id);
    expect(app.passive).toEqual([]);
    reviewers.set('bob', 'APPROVED');
    mergeStatus = 'MERGEABLE';
    incomplete = true;
    expect(await refresh()).toEqual(bobOnly);
    incomplete = false;
    expect(await refresh()).toEqual([]);
    reviewers.set('alice', 'REQUESTED_CHANGES');
    const next = await refresh();

    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      title: '@alice requested changes on !1',
      reviewers: ['alice'],
      requesterID: 'alice',
    });
    expect(next[0].id).not.toBe(original[0].id);
    await app.cleanup();
  });

  test('ignores the signed-in viewer requesting changes on GitLab while still notifying on other reviewers', async () => {
    const { GitLabForge } = await import('./adapters/gitlab/adapter');
    const reviewers = new Map([
      ['pedro', 'UNREVIEWED'],
      ['alice', 'UNREVIEWED'],
    ]);
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitLabForge(async () => ({
      p0: {
        mergeRequest: {
          iid: '1',
          title: 'An MR',
          webUrl: projectA,
          state: 'opened',
          draft: false,
          conflicts: false,
          approved: false,
          approvalsRequired: 1,
          detailedMergeStatus: 'MERGEABLE',
          targetProject: { fullPath: 'group/a' },
          targetBranch: 'main',
          reviewers: {
            nodes: [...reviewers].map(([username, reviewState]) => ({
              id: `gid://gitlab/User/${username}`,
              username,
              type: 'HUMAN',
              bot: false,
              mergeRequestInteraction: { reviewState, approved: reviewState === 'APPROVED' },
            })),
            pageInfo,
          },
          approvedBy: { nodes: [], pageInfo },
          discussions: { nodes: [], pageInfo },
        },
      },
    }));
    const { app } = await watchedTargets([projectA], {
      status: forge,
      viewerID: async () => 'gid://gitlab/User/pedro',
    });
    const refresh = async () => {
      await app.refresh();
      await settle();
      return (await app.feedback()).items.filter((item) => item.kind === 'changes-requested');
    };

    // Viewer requests changes -> suppressed (no inbox item, no toast, no passive context).
    reviewers.set('pedro', 'REQUESTED_CHANGES');
    expect(await refresh()).toEqual([]);
    expect(app.notices()).toEqual([]);
    expect(app.passive).toEqual([]);

    // Another reviewer requests changes while viewer's request is still active -> announced.
    reviewers.set('alice', 'REQUESTED_CHANGES');
    expect(await refresh()).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@alice requested changes on !1',
        reviewers: ['alice'],
        requesterID: 'gid://gitlab/User/alice',
      },
    ]);

    // When Alice clears while viewer's request remains active -> Alice's item settles.
    reviewers.set('alice', 'APPROVED');
    expect(await refresh()).toEqual([]);
    await app.cleanup();
  });

  test('does not resurrect a changes-requested notification if the target is removed while viewerID resolves', async () => {
    const { GitLabForge } = await import('./adapters/gitlab/adapter');
    let reviewState = 'UNREVIEWED';
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitLabForge(async () => ({
      p0: {
        mergeRequest: {
          iid: '1',
          title: 'An MR',
          webUrl: projectA,
          state: 'opened',
          draft: false,
          conflicts: false,
          approved: false,
          approvalsRequired: 1,
          detailedMergeStatus: 'MERGEABLE',
          targetProject: { fullPath: 'group/a' },
          targetBranch: 'main',
          reviewers: {
            nodes: [
              {
                id: 'gid://gitlab/User/alice',
                username: 'alice',
                type: 'HUMAN',
                bot: false,
                mergeRequestInteraction: { reviewState, approved: false },
              },
            ],
            pageInfo,
          },
          approvedBy: { nodes: [], pageInfo },
          discussions: { nodes: [], pageInfo },
        },
      },
    }));
    let resolveViewer!: (id: string | undefined) => void;
    const viewerGate = new Promise<string | undefined>((resolve) => {
      resolveViewer = resolve;
    });
    const { app } = await watchedTargets([projectA], {
      status: forge,
      viewerID: () => viewerGate,
    });

    reviewState = 'REQUESTED_CHANGES';
    const refreshing = app.refresh();

    await settle();
    await app.set({ target: 'none' });
    resolveViewer('gid://gitlab/User/pedro');
    await refreshing;
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  test('matches GitHub re-review requests to the requester without reannouncing an old review', async () => {
    const { GitHubForge } = await import('./adapters/github/adapter');
    const url = 'https://github.com/group/a/pull/1';
    const account = (login: string) => ({ __typename: 'User', id: `user:${login}`, login });
    const team = { requestedReviewer: { __typename: 'Team', name: 'alice' } };
    let pending = [{ requestedReviewer: account('bob') }, team];
    let reviewID: string | undefined;
    let incomplete = false;
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitHubForge(async () => ({
      repository: {
        pullRequest: {
          number: 1,
          title: 'A PR',
          url,
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          reviewDecision: reviewID ? 'CHANGES_REQUESTED' : 'REVIEW_REQUIRED',
          baseRepository: { nameWithOwner: 'group/a' },
          baseRefName: 'main',
          reviewRequests: { nodes: pending, pageInfo },
          latestOpinionatedReviews: {
            nodes: reviewID
              ? [{ id: reviewID, state: 'CHANGES_REQUESTED', author: account('alice') }]
              : [],
            pageInfo: { ...pageInfo, hasNextPage: incomplete },
          },
          reviewThreads: { nodes: [], pageInfo },
          commits: { nodes: [] },
        },
      },
    }));
    const { app } = await watchedTargets([url], { status: forge });
    const refresh = async () => {
      await app.refresh();
      await settle();
      return (await app.feedback()).items;
    };

    reviewID = 'first';
    const original = await refresh();

    expect(original).toMatchObject([
      {
        kind: 'changes-requested',
        url,
        title: '@alice requested changes on #1',
        reviewers: ['alice'],
        requesterID: 'user:alice',
        changeReviewID: 'first',
      },
    ]);
    pending = [team];
    expect(await refresh()).toEqual(original);
    incomplete = true;
    pending = [{ requestedReviewer: account('alice') }, team];
    expect(await refresh()).toEqual(original);
    incomplete = false;
    pending = [{ requestedReviewer: account('alice') }];
    expect(await refresh()).toEqual([]);
    pending = [];
    expect(await refresh()).toEqual([]);
    reviewID = 'second';
    const next = await refresh();

    expect(next).toMatchObject([
      {
        kind: 'changes-requested',
        url,
        title: '@alice requested changes on #1',
        reviewers: ['alice'],
        requesterID: 'user:alice',
        changeReviewID: 'second',
      },
    ]);
    expect(next[0].id).not.toBe(original[0].id);
    await app.cleanup();
  });

  test('ignores the signed-in viewer requesting changes on GitHub while notifying on other reviewers', async () => {
    const { GitHubForge } = await import('./adapters/github/adapter');
    const url = 'https://github.com/group/a/pull/1';
    const account = (login: string) => ({ __typename: 'User', id: `user:${login}`, login });
    const reviews: {
      id: string;
      state: string;
      author: { __typename: string; id: string; login: string };
    }[] = [];
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitHubForge(async () => ({
      repository: {
        pullRequest: {
          number: 1,
          title: 'A PR',
          url,
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          reviewDecision: reviews.length ? 'CHANGES_REQUESTED' : 'REVIEW_REQUIRED',
          baseRepository: { nameWithOwner: 'group/a' },
          baseRefName: 'main',
          reviewRequests: { nodes: [], pageInfo },
          latestOpinionatedReviews: { nodes: [...reviews], pageInfo },
          reviewThreads: { nodes: [], pageInfo },
          commits: { nodes: [] },
        },
      },
    }));
    const { app } = await watchedTargets([url], {
      status: forge,
      viewerID: async () => 'user:pedro',
    });
    const refresh = async () => {
      await app.refresh();
      await settle();
      return (await app.feedback()).items.filter((item) => item.kind === 'changes-requested');
    };

    reviews.push({ id: 'r-self', state: 'CHANGES_REQUESTED', author: account('pedro') });
    expect(await refresh()).toEqual([]);

    reviews.push({ id: 'r-bob', state: 'CHANGES_REQUESTED', author: account('bob') });
    expect(await refresh()).toMatchObject([
      {
        kind: 'changes-requested',
        url,
        title: '@bob requested changes on #1',
        reviewers: ['bob'],
        requesterID: 'user:bob',
        changeReviewID: 'r-bob',
      },
    ]);

    // A second reviewer requests changes concurrently -> both items coexist (newest first).
    reviews.push({ id: 'r-carol-1', state: 'CHANGES_REQUESTED', author: account('carol') });
    expect((await refresh()).map((item) => item.title)).toEqual([
      '@carol requested changes on #1',
      '@bob requested changes on #1',
    ]);

    // Bob submits a newer CHANGES_REQUESTED review -> supersedes Bob's older item without touching Carol's.
    reviews[1] = { id: 'r-bob-2', state: 'CHANGES_REQUESTED', author: account('bob') };
    expect(await refresh()).toMatchObject([
      { title: '@bob requested changes on #1', changeReviewID: 'r-bob-2' },
      { title: '@carol requested changes on #1', changeReviewID: 'r-carol-1' },
    ]);

    // An id-less reviewer submitting a newer CHANGES_REQUESTED review supersedes by username.
    reviews.push({
      id: 'r-dave-1',
      state: 'CHANGES_REQUESTED',
      author: { __typename: 'User', id: '', login: 'dave' },
    });
    expect((await refresh()).map((item) => item.title)).toContain('@dave requested changes on #1');
    reviews[reviews.length - 1] = {
      id: 'r-dave-2',
      state: 'CHANGES_REQUESTED',
      author: { __typename: 'User', id: '', login: 'dave' },
    };
    const daveItems = (await refresh()).filter((item) => item.reviewers?.includes('dave'));

    expect(daveItems).toMatchObject([
      { title: '@dave requested changes on #1', changeReviewID: 'r-dave-2' },
    ]);
    await app.cleanup();
  });

  test('names GitLab Duo when it requests changes and drops stale queued change-request events on retry', async () => {
    const { GitLabForge } = await import('./adapters/gitlab/adapter');
    let duoState = 'UNREVIEWED';
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitLabForge(async () => ({
      p0: {
        mergeRequest: {
          iid: '1',
          title: 'An MR',
          webUrl: projectA,
          state: 'opened',
          draft: false,
          conflicts: false,
          approved: false,
          approvalsRequired: 1,
          detailedMergeStatus: 'MERGEABLE',
          targetProject: { fullPath: 'group/a' },
          targetBranch: 'main',
          reviewers: {
            nodes: [
              {
                id: 'gid://gitlab/User/duo',
                username: 'GitLabDuo',
                type: 'DUO_CODE_REVIEW_BOT',
                bot: true,
                mergeRequestInteraction: { reviewState: duoState, approved: false },
              },
            ],
            pageInfo,
          },
          approvedBy: { nodes: [], pageInfo },
          discussions: { nodes: [], pageInfo },
        },
      },
    }));
    const storage = new Map<string, unknown>();
    const { app } = await watchedTargets([projectA], { status: forge, storage });

    duoState = 'REQUESTED_CHANGES';
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: 'GitLab Duo requested changes on !1',
        reviewers: ['GitLabDuo'],
      },
    ]);

    // Simulate a queued event whose requester already cleared while another requester remains active.
    const recordKey = [...storage.keys()].find((key) => key.startsWith('status/lifecycle/'))!;
    const storedRecord = storage.get(recordKey) as {
      pending: unknown[];
      changeRequesters?: string[];
      changesRequested?: boolean;
    };

    storage.set(recordKey, {
      ...storedRecord,
      changesRequested: true,
      changeRequesters: ['id:gid://gitlab/User/duo'],
      pending: [
        {
          kind: 'changes-requested',
          id: 'stale-alice-event',
          detectedAt: 1000,
          requester: { id: 'gid://gitlab/User/alice', username: 'alice' },
        },
      ],
    });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items.some((item) => item.id === 'stale-alice-event')).toBe(
      false,
    );
    await app.cleanup();
  });

  test('reports a known GitLab change requester even when another reviewer reviewState is null', async () => {
    const { GitLabForge } = await import('./adapters/gitlab/adapter');
    const reviewers = new Map<string, string | null>([
      ['alice', 'UNREVIEWED'],
      ['bob', 'UNREVIEWED'],
    ]);
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitLabForge(async () => ({
      p0: {
        mergeRequest: {
          iid: '1',
          title: 'An MR',
          webUrl: projectA,
          state: 'opened',
          draft: false,
          conflicts: false,
          approved: false,
          approvalsRequired: 1,
          detailedMergeStatus: 'MERGEABLE',
          targetProject: { fullPath: 'group/a' },
          targetBranch: 'main',
          reviewers: {
            nodes: [...reviewers].map(([username, reviewState]) => ({
              id: `gid://gitlab/User/${username}`,
              username,
              type: 'HUMAN',
              bot: false,
              mergeRequestInteraction: { reviewState, approved: reviewState === 'APPROVED' },
            })),
            pageInfo,
          },
          approvedBy: { nodes: [], pageInfo },
          discussions: { nodes: [], pageInfo },
        },
      },
    }));
    const { app } = await watchedTargets([projectA], { status: forge });
    const refresh = async () => {
      await app.refresh();
      await settle();
      return (await app.feedback()).items.filter((item) => item.kind === 'changes-requested');
    };

    // Baseline established with no requests; next lookup identifies Alice while Bob's state is null.
    reviewers.set('alice', 'REQUESTED_CHANGES');
    reviewers.set('bob', null);
    const partial = await refresh();

    expect(partial).toMatchObject([
      {
        kind: 'changes-requested',
        url: projectA,
        title: '@alice requested changes on !1',
        reviewers: ['alice'],
        requesterID: 'gid://gitlab/User/alice',
      },
    ]);
    // Repeating the partial lookup does not re-notify; clearing Alice waits for a complete lookup.
    expect(await refresh()).toEqual(partial);
    reviewers.set('alice', 'UNREVIEWED');
    expect(await refresh()).toEqual(partial);
    reviewers.set('bob', 'UNREVIEWED');
    expect(await refresh()).toEqual([]);
    await app.cleanup();
  });

  test('skips an obsolete queued change-request event so retrying after a newer review only notifies once', async () => {
    const { GitHubForge } = await import('./adapters/github/adapter');
    const url = 'https://github.com/group/a/pull/1';
    const account = (login: string) => ({ __typename: 'User', id: `user:${login}`, login });
    let reviewID: string | undefined;
    let failViewer = false;
    const pageInfo = { hasNextPage: false, endCursor: null };
    const forge = new GitHubForge(async () => ({
      repository: {
        pullRequest: {
          number: 1,
          title: 'A PR',
          url,
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          reviewDecision: reviewID ? 'CHANGES_REQUESTED' : 'REVIEW_REQUIRED',
          baseRepository: { nameWithOwner: 'group/a' },
          baseRefName: 'main',
          reviewRequests: { nodes: [], pageInfo },
          latestOpinionatedReviews: {
            nodes: reviewID
              ? [{ id: reviewID, state: 'CHANGES_REQUESTED', author: account('alice') }]
              : [],
            pageInfo,
          },
          reviewThreads: { nodes: [], pageInfo },
          commits: { nodes: [] },
        },
      },
    }));
    const { app } = await watchedTargets([url], {
      status: forge,
      viewerID: async () => {
        if (failViewer) throw new Error('temporary viewer lookup error');
        return 'user:pedro';
      },
    });

    const infoNotices = () =>
      (
        app.notices() as {
          variant?: string;
          title?: string;
          message?: string;
          sessionID?: string;
        }[]
      ).filter((notice) => notice.variant === 'info');

    // Queue r1 while delivery fails transiently so r1 stays pending.
    failViewer = true;
    reviewID = 'r1';
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    expect(infoNotices()).toEqual([]);

    // Alice submits r2 before delivery succeeds -> only r2 is published and only one info notice fires.
    failViewer = false;
    reviewID = 'r2';
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      {
        kind: 'changes-requested',
        url,
        title: '@alice requested changes on #1',
        reviewers: ['alice'],
        requesterID: 'user:alice',
        changeReviewID: 'r2',
      },
    ]);
    expect(infoNotices()).toEqual([
      {
        sessionID: 'one',
        title: '@alice requested changes on #1',
        message: 'New pull request update in /forge-feedback.',
        variant: 'info',
      },
    ]);
    await app.cleanup();
  });

  test('announces what its issue has wrong, once, and again when a new problem appears', async () => {
    const issueUrl = 'https://gitlab.com/group/a/-/issues/9';
    const complete: GitLabIssueSnapshot = {
      forge: 'gitlab',
      open: true,
      status: 'In review',
      assignees: ['me'],
      labels: ['group::dh', 'bug::ux'],
      milestone: '19.7',
      availableStatuses: ['In dev', 'In review'],
      hasActiveMilestones: true,
    };
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.issues.set('group/a#9', { ...complete, status: 'In dev', milestone: undefined });
    const app = await harness({
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'resume' } },
    });

    await app.set({ target: projectA, issue_url: issueUrl });
    await app.watch(['one'], 'one');
    await settle();
    const [item] = (await app.feedback()).items;

    expect(item).toMatchObject({
      kind: 'issue-outdated',
      url: projectA,
      title: 'Issue #9 may be outdated after !1',
      links: [issueUrl, projectA],
    });
    expect(item.details?.join('\n')).toContain('the status is "In dev", expected "In review"');
    expect(item.details?.join('\n')).toContain('no milestone');
    expect(app.passive[0].text).toContain('wait for their approval before editing');
    expect(app.passive[0].text).not.toContain('no milestone');
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toHaveLength(1);
    forge.issues.set('group/a#9', {
      ...complete,
      status: 'In dev',
      assignees: [],
      milestone: undefined,
    });
    forge.set('group/a', '1', { draft: true });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items.map((entry) => entry.details?.[0])).toEqual([
      expect.stringContaining('no assignee'),
      expect.stringContaining('expected "In review"'),
    ]);
    // Once all problems on the issue are fixed, refresh auto-clears the outdated items.
    forge.issues.set('group/a#9', { ...complete, status: 'In dev' });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  test('reads no issue when issue watching is off', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.issues.set('group/a#9', { forge: 'gitlab', open: true, assignees: [], labels: [] });
    const app = await harness({ status: forge, pluginOptions: { watch: { issues: false } } });

    await app.set({ target: projectA, issue_url: 'https://gitlab.com/group/a/-/issues/9' });
    await app.watch(['one'], 'one');
    await settle();
    expect(forge.issueReads).toEqual([]);
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  const issueUrl = 'https://gitlab.com/group/a/-/issues/9';
  const completeIssue: GitLabIssueSnapshot = {
    forge: 'gitlab',
    open: true,
    status: 'In review',
    assignees: ['me'],
    labels: ['group::dh', 'bug::ux'],
    milestone: '19.7',
    availableStatuses: ['In dev', 'In review'],
    hasActiveMilestones: true,
  };
  const issueUpdates = async (app: Awaited<ReturnType<typeof harness>>) =>
    (await app.feedback()).items.filter((item) => item.kind === 'issue-outdated');

  test('rediscovers merged targets after reload and backs off when the shared issue read fails', async () => {
    let clock = 1_000_000;
    const forge = new StatusForge();
    const storage = new Map<string, unknown>();
    const options = {
      status: forge,
      storage,
      now: () => clock,
      pluginOptions: { delivery: { lifecycle: 'inbox' } },
    };

    forge.set('group/a', '1');
    forge.issues.set('group/a#9', completeIssue);
    const app = await harness(options);

    try {
      await app.set({ target: projectA, issue_url: issueUrl });
      await app.watch(['one'], 'one');
      await settle();
      forge.set('group/a', '1', { state: 'merged' });
      await app.refresh();
      await settle();
      expect(await issueUpdates(app)).toHaveLength(1);
    } finally {
      await app.cleanup();
    }

    const issue = forge.issue.bind(forge);
    let attempts = 0;

    forge.issue = async (ref: ReviewRef) => {
      attempts++;
      if (attempts === 1) throw new Error('Issue lookup unavailable');
      return issue(ref);
    };

    forge.failingLookups.add('group/a!1');
    const reloaded = await harness(options);

    try {
      const recheck = async () => {
        await reloaded.pauseFeedback(true);
        await reloaded.pauseFeedback(false);
        await settle();
      };

      clock += FETCH_INTERVAL;
      await recheck();
      expect(attempts).toBe(0);
      expect(await issueUpdates(reloaded)).toHaveLength(1);

      forge.failingLookups.clear();
      await recheck();
      expect(attempts).toBe(1);
      expect(await issueUpdates(reloaded)).toHaveLength(1);

      forge.issues.set('group/a#9', { ...completeIssue, open: false });
      clock += FETCH_INTERVAL;
      await recheck();
      expect(attempts).toBe(1);
      expect(await issueUpdates(reloaded)).toHaveLength(1);

      clock += FETCH_INTERVAL;
      await recheck();
      expect(attempts).toBe(2);
      expect(await issueUpdates(reloaded)).toEqual([]);
    } finally {
      await reloaded.cleanup();
    }
  });

  test('settles terminal issue warnings using a snapshot just fetched by another session', async () => {
    let clock = 1_000_000;
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.set('group/a', '2');
    forge.set('group/a', '3');
    forge.issues.set('group/a#9', { ...completeIssue, assignees: [] });
    const app = await harness({ status: forge, now: () => clock });

    try {
      await app.set({ targets: [projectA, child], issue_url: issueUrl });
      await app.set(
        { target: 'https://gitlab.com/group/a/-/merge_requests/3', issue_url: issueUrl },
        'two',
      );
      await app.watch(['one', 'two'], 'one');
      await settle();
      expect((await issueUpdates(app)).find((item) => item.sessionID === 'one')?.url).toBe(
        projectA,
      );

      forge.set('group/a', '1', { state: 'merged' });
      forge.set('group/a', '2', { state: 'closed' });
      await app.refresh();
      await settle();
      expect((await issueUpdates(app)).some((item) => item.sessionID === 'one')).toBe(true);

      clock += 120_000;
      forge.issues.set('group/a#9', { ...completeIssue, open: false });
      await app.refresh('two');
      await settle();
      const reads = forge.issueReads.length;

      await app.pauseFeedback(true);
      await app.pauseFeedback(false);
      await settle();
      expect(await issueUpdates(app)).toEqual([]);
      expect(forge.issueReads).toHaveLength(reads);
    } finally {
      await app.cleanup();
    }
  });

  test.each([
    [projectA, child],
    [child, projectA],
  ])(
    'announces the last tracked merge once and retains the warning after refresh (%s, %s)',
    async (first, second) => {
      const forge = new StatusForge();

      forge.set('group/a', '1');
      forge.set('group/a', '2');
      forge.issues.set('group/a#9', { ...completeIssue, milestone: undefined });
      const app = await harness({ status: forge });

      try {
        await app.set({ targets: [first, second], issue_url: issueUrl });
        await app.watch(['one'], 'one');
        await settle();
        const initial = await issueUpdates(app);

        expect(initial).toHaveLength(1);
        await app.acknowledgeFeedback(initial[0].id);
        forge.set('group/a', '1', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(await issueUpdates(app)).toEqual([]);
        forge.set('group/a', '2', { state: 'merged' });
        await app.refresh();
        await settle();
        const updates = await issueUpdates(app);

        expect(updates).toHaveLength(1);
        expect(updates[0]).toMatchObject({ url: child, links: [issueUrl, child] });
        expect(updates[0].details?.[0]).toContain('all MRs this session tracks');
        await app.refresh();
        await settle();
        expect(await issueUpdates(app)).toEqual(updates);
      } finally {
        await app.cleanup();
      }
    },
  );

  test('announces a new issue after a failed first read on an existing MR record', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const app = await harness({ status: forge });

    try {
      await app.set({ target: projectA });
      await app.watch(['one'], 'one');
      await settle();
      await app.set({ target: projectA, issue_url: issueUrl });
      await app.refresh();
      await settle();
      expect(forge.issueReads).toContain('9');
      expect(await issueUpdates(app)).toEqual([]);
      const incomplete = { ...completeIssue, milestone: undefined };

      forge.issues.set('group/a#9', incomplete);
      await app.refresh();
      await settle();
      expect((await issueUpdates(app)).map((item) => item.links[0])).toEqual([issueUrl]);

      const otherUrl = issueUrl.replace('/9', '/10');

      forge.issues.set('group/a#10', incomplete);
      await app.set({ target: projectA, issue_url: otherUrl });
      await app.refresh();
      await settle();
      expect((await issueUpdates(app)).map((item) => item.links[0])).toContain(otherUrl);

      forge.issues.set('group/a#10', completeIssue);
      forge.set('group/a', '1', { draft: true });
      await app.refresh();
      await settle();
      expect((await issueUpdates(app)).filter((item) => item.links[0] === otherUrl)).toHaveLength(
        0,
      );
      forge.issues.set('group/a#10', incomplete);
      forge.set('group/a', '1', { draft: false });
      await app.refresh();
      await settle();
      expect((await issueUpdates(app)).filter((item) => item.links[0] === otherUrl)).toHaveLength(
        1,
      );
    } finally {
      await app.cleanup();
    }
  });

  test('retries a failed final-merge issue read after reload without another status refresh', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.issues.set('group/a#9', completeIssue);
    const storage = new Map<string, unknown>();
    const app = await harness({ status: forge, storage });
    const issue = forge.issue.bind(forge);

    try {
      await app.set({ target: projectA, issue_url: issueUrl });
      await app.watch(['one'], 'one');
      await settle();
      forge.issue = async () => {
        throw new Error('Issue lookup unavailable');
      };

      forge.set('group/a', '1', { state: 'merged' });
      await app.refresh();
      await settle();
      expect((await app.feedback()).items.map((item) => item.kind)).toEqual(['merged']);
    } finally {
      await app.cleanup();
    }

    forge.issue = issue;
    const reloaded = await harness({ status: forge, storage });

    try {
      await settle();
      expect((await issueUpdates(reloaded))[0]?.details?.[0]).toContain(
        'all MRs this session tracks',
      );
    } finally {
      await reloaded.cleanup();
    }
  });

  test.each(['closed', 'unresolved', 'merged'])(
    'does not announce an all-merged issue for an unconfirmed group (%s)',
    async (state) => {
      const forge = new StatusForge();

      forge.set('group/a', '1', { state: state === 'merged' ? 'merged' : 'opened' });
      if (state !== 'unresolved') forge.set('group/a', '2', { state });
      forge.issues.set('group/a#9', completeIssue);
      const app = await harness({ status: forge });

      try {
        await app.set({ targets: [projectA, child], issue_url: issueUrl });
        await app.watch(['one'], 'one');
        await settle();
        forge.set('group/a', '1', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(await issueUpdates(app)).toEqual([]);
      } finally {
        await app.cleanup();
      }
    },
  );

  const ghPr41 = 'https://github.com/acme/app/pull/41';
  const ghPr42 = 'https://github.com/acme/app/pull/42';
  const ghPr43 = 'https://github.com/acme/app/pull/43';
  const ghIssueUrl = 'https://github.com/acme/platform/issues/9';
  const ghOpenIssue = (url = ghIssueUrl): IssueSnapshot => ({ forge: 'github', open: true, url });
  const ghClosedIssue = (url = ghIssueUrl): IssueSnapshot => ({
    forge: 'github',
    open: false,
    url,
  });

  test.each([
    [ghPr41, ghPr42],
    [ghPr42, ghPr41],
  ])(
    'checks a GitHub issue only on the final tracked PR merge and retains the warning (%s, %s)',
    async (first, second) => {
      const forge = new StatusForge('github');

      forge.setPR('acme/app', '41');
      forge.setPR('acme/app', '42');
      forge.issues.set('acme/platform#9', ghOpenIssue());
      const app = await harness({ status: forge });

      try {
        await app.set({ targets: [first, second], issue_url: ghIssueUrl });
        await app.watch(['one'], 'one');
        await settle();
        expect(forge.lookups.length).toBeGreaterThan(0);
        expect(forge.issueReadTargets).toEqual([]);

        forge.setPR('acme/app', '41', { draft: true, title: 'WIP' });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual([]);

        forge.setPR('acme/app', '41', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual([]);
        expect((await app.feedback()).items.map((item) => item.kind)).toEqual(['merged']);

        forge.setPR('acme/app', '42', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
        const updates = await issueUpdates(app);

        expect(updates).toHaveLength(1);
        expect(updates[0]).toMatchObject({
          kind: 'issue-outdated',
          url: ghPr42,
          title: 'Issue acme/platform#9 may be outdated after #42',
          links: [ghIssueUrl, ghPr42],
          details: [
            'All PRs this session tracks for acme/platform#9 have merged, but the issue is still open.',
            'Tell the user what you would change in the issue, and wait for their approval before editing it.',
          ],
        });
        expect((await app.feedback()).items.filter((item) => item.kind === 'merged')).toHaveLength(
          2,
        );

        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
        expect((await issueUpdates(app)).map((item) => item.id)).toEqual([updates[0].id]);

        forge.setPR('acme/app', '43');
        await app.set({ targets: [ghPr43], operation: 'add', issue_url: ghIssueUrl });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
        expect((await issueUpdates(app)).map((item) => item.id)).toEqual([updates[0].id]);

        forge.setPR('acme/app', '43', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual(['acme/platform#9', 'acme/platform#9']);
        const followUp = await issueUpdates(app);

        expect(followUp).toHaveLength(2);
        expect(followUp.find((item) => item.id !== updates[0].id)).toMatchObject({
          kind: 'issue-outdated',
          url: ghPr43,
          title: 'Issue acme/platform#9 may be outdated after #43',
          links: [ghIssueUrl, ghPr43],
        });
      } finally {
        await app.cleanup();
      }
    },
  );

  test('stays silent when a GitHub issue is closed, already merged, or the last open PR is dropped', async () => {
    const closedForge = new StatusForge('github');

    closedForge.setPR('acme/app', '41');
    closedForge.setPR('acme/app', '42');
    closedForge.issues.set('acme/platform#9', ghClosedIssue());
    const closedApp = await harness({ status: closedForge });

    try {
      await closedApp.set({ targets: [ghPr41, ghPr42], issue_url: ghIssueUrl });
      await closedApp.watch(['one'], 'one');
      await settle();
      closedForge.setPR('acme/app', '41', { state: 'merged' });
      await closedApp.refresh();
      await settle();
      closedForge.setPR('acme/app', '42', { state: 'merged' });
      await closedApp.refresh();
      await settle();
      expect(closedForge.issueReadTargets).toEqual(['acme/platform#9']);
      expect(await issueUpdates(closedApp)).toEqual([]);
      expect(
        (await closedApp.feedback()).items.filter((item) => item.kind === 'merged'),
      ).toHaveLength(2);
    } finally {
      await closedApp.cleanup();
    }

    let clock = 1_000_000;
    const postMergeForge = new StatusForge('github');

    postMergeForge.setPR('acme/app', '41');
    postMergeForge.issues.set('acme/platform#9', ghOpenIssue());
    const postMergeApp = await harness({ status: postMergeForge, now: () => clock });

    try {
      await postMergeApp.set({ target: ghPr41, issue_url: ghIssueUrl });
      await postMergeApp.watch(['one'], 'one');
      await settle();
      postMergeForge.setPR('acme/app', '41', { state: 'merged' });
      await postMergeApp.refresh();
      await settle();
      expect(await issueUpdates(postMergeApp)).toHaveLength(1);
      // Issue is closed after merge; advancing past FETCH_INTERVAL and unpausing triggers recheckOutdatedIssues.
      postMergeForge.issues.set('acme/platform#9', ghClosedIssue());
      clock += 120_000;
      await postMergeApp.pauseFeedback(true);
      await postMergeApp.pauseFeedback(false);
      await settle();
      expect(await issueUpdates(postMergeApp)).toEqual([]);
    } finally {
      await postMergeApp.cleanup();
    }

    const discoveredForge = new StatusForge('github');

    discoveredForge.setPR('acme/app', '41', { state: 'merged' });
    discoveredForge.setPR('acme/app', '42', { state: 'merged' });
    discoveredForge.issues.set('acme/platform#9', ghOpenIssue());
    const discoveredApp = await harness({ status: discoveredForge });

    try {
      await discoveredApp.set({ targets: [ghPr41, ghPr42], issue_url: ghIssueUrl });
      await discoveredApp.watch(['one'], 'one');
      await settle();
      expect(discoveredForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(discoveredApp)).toEqual([]);
    } finally {
      await discoveredApp.cleanup();
    }

    const droppedForge = new StatusForge('github');

    droppedForge.setPR('acme/app', '41');
    droppedForge.setPR('acme/app', '42');
    droppedForge.issues.set('acme/platform#9', ghOpenIssue());
    const droppedApp = await harness({ status: droppedForge });

    try {
      await droppedApp.set({ targets: [ghPr41, ghPr42], issue_url: ghIssueUrl });
      await droppedApp.watch(['one'], 'one');
      await settle();
      droppedForge.setPR('acme/app', '41', { state: 'merged' });
      await droppedApp.refresh();
      await settle();
      await droppedApp.set({ targets: [ghPr42], operation: 'remove' });
      await droppedApp.refresh();
      await settle();
      expect(droppedForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(droppedApp)).toEqual([]);
    } finally {
      await droppedApp.cleanup();
    }
  });

  test('does not read a GitHub issue when a sibling closed unmerged or had a failed lookup, and handles recovery', async () => {
    const closedSibling = new StatusForge('github');

    closedSibling.setPR('acme/app', '41');
    closedSibling.setPR('acme/app', '42', { state: 'closed' });
    closedSibling.issues.set('acme/platform#9', ghOpenIssue());
    const closedApp = await harness({ status: closedSibling });

    try {
      await closedApp.set({ targets: [ghPr41, ghPr42], issue_url: ghIssueUrl });
      await closedApp.watch(['one'], 'one');
      await settle();
      closedSibling.setPR('acme/app', '41', { state: 'merged' });
      await closedApp.refresh();
      await settle();
      expect(closedSibling.issueReadTargets).toEqual([]);
      expect(await issueUpdates(closedApp)).toEqual([]);
    } finally {
      await closedApp.cleanup();
    }

    for (const recoveredState of ['opened', 'merged'] as const) {
      const forge = new StatusForge('github');

      forge.setPR('acme/app', '41');
      forge.setPR('acme/app', '42', { state: 'merged' });
      forge.issues.set('acme/platform#9', ghOpenIssue());
      const app = await harness({ status: forge });

      try {
        await app.set({ targets: [ghPr41, ghPr42], issue_url: ghIssueUrl });
        await app.watch(['one'], 'one');
        await settle();
        forge.failingLookups.add('acme/app!42');
        forge.setPR('acme/app', '41', { state: 'merged' });
        await app.refresh();
        await settle();
        expect(forge.issueReadTargets).toEqual([]);
        expect(await issueUpdates(app)).toEqual([]);

        forge.failingLookups.delete('acme/app!42');
        forge.setPR('acme/app', '42', { state: recoveredState });
        await app.refresh();
        await settle();
        if (recoveredState === 'opened') {
          expect(forge.issueReadTargets).toEqual([]);
          expect(await issueUpdates(app)).toEqual([]);

          await app.set({ targets: [ghPr42], operation: 'remove' });
          await app.refresh();
          await settle();
          expect(forge.issueReadTargets).toEqual([]);
          expect(await issueUpdates(app)).toEqual([]);
        } else {
          expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
          expect(await issueUpdates(app)).toMatchObject([
            { url: ghPr41, links: [ghIssueUrl, ghPr41] },
          ]);
        }
      } finally {
        await app.cleanup();
      }
    }

    const partialForge = new StatusForge('github');

    partialForge.setPR('acme/app', '41');
    partialForge.setPR('acme/app', '42', { state: 'closed' });
    partialForge.setPR('acme/app', '43', { state: 'merged' });
    partialForge.issues.set('acme/platform#9', ghOpenIssue());
    const partialApp = await harness({ status: partialForge });

    try {
      await partialApp.set({ targets: [ghPr41, ghPr42, ghPr43], issue_url: ghIssueUrl });
      await partialApp.watch(['one'], 'one');
      await settle();
      partialForge.failingLookups.add('acme/app!42');
      partialForge.failingLookups.add('acme/app!43');
      partialForge.setPR('acme/app', '41', { state: 'merged' });
      await partialApp.refresh();
      await settle();
      expect(partialForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(partialApp)).toEqual([]);

      partialForge.failingLookups.delete('acme/app!42');
      await partialApp.refresh();
      await settle();
      expect(partialForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(partialApp)).toEqual([]);

      await partialApp.set({ targets: [ghPr42, ghPr43], operation: 'remove' });
      await partialApp.refresh();
      await settle();
      expect(partialForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(partialApp)).toEqual([]);
    } finally {
      await partialApp.cleanup();
    }

    const retryPartialForge = new StatusForge('github');

    retryPartialForge.setPR('acme/app', '41');
    retryPartialForge.setPR('acme/app', '42', { state: 'closed' });
    retryPartialForge.setPR('acme/app', '43', { state: 'merged' });
    retryPartialForge.issues.set('acme/platform#9', ghOpenIssue());
    const retryPartialStorage = new Map<string, unknown>();
    const retryPartialFirst = await harness({
      status: retryPartialForge,
      storage: retryPartialStorage,
    });

    try {
      await retryPartialFirst.set({ targets: [ghPr41, ghPr42, ghPr43], issue_url: ghIssueUrl });
      await retryPartialFirst.watch(['one'], 'one');
      await settle();
      retryPartialForge.failingLookups.add('acme/app!42');
      retryPartialForge.failingLookups.add('acme/app!43');
      retryPartialForge.setPR('acme/app', '41', { state: 'merged' });
      await retryPartialFirst.refresh();
      await settle();
    } finally {
      await retryPartialFirst.cleanup();
    }

    retryPartialForge.failingLookups.delete('acme/app!42');
    const retryPartialSecond = await harness({
      status: retryPartialForge,
      storage: retryPartialStorage,
    });

    try {
      await settle();
      expect(retryPartialForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(retryPartialSecond)).toEqual([]);

      await retryPartialSecond.set({ targets: [ghPr42, ghPr43], operation: 'remove' });
      await retryPartialSecond.watch(['one'], 'one');
      await settle();
      expect(retryPartialForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(retryPartialSecond)).toEqual([]);
    } finally {
      await retryPartialSecond.cleanup();
    }
  });

  test('prefers explicit cross-repo GitHub issues, infers distinct issue numbers, and ignores PR numbers', async () => {
    const forge = new StatusForge('github');

    forge.setPR('acme/app', '41');
    forge.issues.set('acme/platform#9', ghOpenIssue());
    forge.issues.set('acme/app#9', ghOpenIssue('https://github.com/acme/app/issues/9'));
    const explicitApp = await harness({
      status: forge,
      sourceBranches: new Map([['41', '9-branch-issue']]),
    });

    try {
      await explicitApp.set({ target: ghPr41, issue_url: ghIssueUrl });
      await explicitApp.watch(['one'], 'one');
      await settle();
      forge.setPR('acme/app', '41', { state: 'merged' });
      await explicitApp.refresh();
      await settle();
      expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
      expect(await issueUpdates(explicitApp)).toMatchObject([
        {
          title: 'Issue acme/platform#9 may be outdated after #41',
          links: [ghIssueUrl, ghPr41],
        },
      ]);
    } finally {
      await explicitApp.cleanup();
    }

    const inferredForge = new StatusForge('github');
    const appIssue9 = 'https://github.com/acme/app/issues/9';

    inferredForge.setPR('acme/app', '41');
    inferredForge.issues.set('acme/app#9', ghOpenIssue(appIssue9));
    const inferredApp = await harness({
      status: inferredForge,
      sourceBranches: new Map([['41', '9-fix-bug']]),
    });

    try {
      await inferredApp.set({ target: ghPr41 });
      await inferredApp.watch(['one'], 'one');
      await settle();
      expect(inferredForge.issueReadTargets).toEqual([]);
      inferredForge.setPR('acme/app', '41', { state: 'merged' });
      await inferredApp.refresh();
      await settle();
      expect(inferredForge.issueReadTargets).toEqual(['acme/app#9']);
      expect(await issueUpdates(inferredApp)).toMatchObject([
        {
          title: 'Issue acme/app#9 may be outdated after #41',
          links: [appIssue9, ghPr41],
        },
      ]);
    } finally {
      await inferredApp.cleanup();
    }

    const unassociatedForge = new StatusForge('github');

    unassociatedForge.setPR('acme/app', '41');
    const unassociatedApp = await harness({
      status: unassociatedForge,
      sourceBranches: new Map([['41', '41-fix-bug']]),
    });

    try {
      await unassociatedApp.set({ target: ghPr41 });
      await unassociatedApp.watch(['one'], 'one');
      await settle();
      unassociatedForge.setPR('acme/app', '41', { state: 'merged' });
      await unassociatedApp.refresh();
      await settle();
      expect(unassociatedForge.issueReadTargets).toEqual([]);
      expect(await issueUpdates(unassociatedApp)).toEqual([]);
    } finally {
      await unassociatedApp.cleanup();
    }
  });

  test('retries a failed GitHub final-merge issue read after reload, and cancels stale retries on removal or reassignment', async () => {
    const forge = new StatusForge('github');

    forge.setPR('acme/app', '41');
    forge.issues.set('acme/platform#9', ghOpenIssue());
    const storage = new Map<string, unknown>();
    const issue = forge.issue.bind(forge);
    const app = await harness({ status: forge, storage });

    try {
      await app.set({ target: ghPr41, issue_url: ghIssueUrl });
      await app.watch(['one'], 'one');
      await settle();
      forge.issue = async () => {
        throw new Error('GitHub issue lookup unavailable');
      };

      forge.setPR('acme/app', '41', { state: 'merged' });
      await app.refresh();
      await settle();
      expect((await app.feedback()).items.map((item) => item.kind)).toEqual(['merged']);
    } finally {
      await app.cleanup();
    }

    forge.issue = issue;
    const reloaded = await harness({ status: forge, storage });

    try {
      await settle();
      expect(forge.issueReadTargets).toEqual(['acme/platform#9']);
      expect(await issueUpdates(reloaded)).toMatchObject([
        {
          url: ghPr41,
          title: 'Issue acme/platform#9 may be outdated after #41',
          links: [ghIssueUrl, ghPr41],
        },
      ]);
      expect(
        (await reloaded.feedback()).items.filter((item) => item.kind === 'merged'),
      ).toHaveLength(1);
    } finally {
      await reloaded.cleanup();
    }

    for (const action of ['remove', 'reassign'] as const) {
      const staleForge = new StatusForge('github');

      staleForge.setPR('acme/app', '41');
      staleForge.issues.set('acme/platform#9', ghOpenIssue());
      const staleStorage = new Map<string, unknown>();
      const readIssue = staleForge.issue.bind(staleForge);
      const firstRun = await harness({ status: staleForge, storage: staleStorage });

      try {
        await firstRun.set({ target: ghPr41, issue_url: ghIssueUrl });
        await firstRun.watch(['one'], 'one');
        await settle();
        staleForge.issue = async () => {
          throw new Error('GitHub issue lookup unavailable');
        };

        staleForge.setPR('acme/app', '41', { state: 'merged' });
        await firstRun.refresh();
        await settle();
        if (action === 'remove') await firstRun.set({ target: 'none' });
        else
          await firstRun.set({
            target: ghPr41,
            issue_url: 'https://github.com/acme/platform/issues/10',
          });
      } finally {
        await firstRun.cleanup();
      }

      staleForge.issue = readIssue;
      const retryRun = await harness({ status: staleForge, storage: staleStorage });

      try {
        await settle();
        expect(staleForge.issueReadTargets).toEqual([]);
        expect(await issueUpdates(retryRun)).toEqual([]);
      } finally {
        await retryRun.cleanup();
      }
    }
  });

  test('respects watch.issues, watch.lifecycle, and delivery.lifecycle for GitHub issues', async () => {
    const noIssuesForge = new StatusForge('github');

    noIssuesForge.setPR('acme/app', '41');
    noIssuesForge.issues.set('acme/platform#9', ghOpenIssue());
    const noIssuesApp = await harness({
      status: noIssuesForge,
      pluginOptions: { watch: { issues: false } },
    });

    try {
      await noIssuesApp.set({ target: ghPr41, issue_url: ghIssueUrl });
      await noIssuesApp.watch(['one'], 'one');
      await settle();
      noIssuesForge.setPR('acme/app', '41', { state: 'merged' });
      await noIssuesApp.refresh();
      await settle();
      expect(noIssuesForge.issueReadTargets).toEqual([]);
      expect((await noIssuesApp.feedback()).items.map((item) => item.kind)).toEqual(['merged']);
    } finally {
      await noIssuesApp.cleanup();
    }

    const noLifecycleForge = new StatusForge('github');

    noLifecycleForge.setPR('acme/app', '41');
    noLifecycleForge.issues.set('acme/platform#9', ghOpenIssue());
    const noLifecycleApp = await harness({
      status: noLifecycleForge,
      pluginOptions: { watch: { lifecycle: false } },
    });

    try {
      await noLifecycleApp.set({ target: ghPr41, issue_url: ghIssueUrl });
      await noLifecycleApp.watch(['one'], 'one');
      await settle();
      noLifecycleForge.setPR('acme/app', '41', { state: 'merged' });
      await noLifecycleApp.refresh();
      await settle();
      expect(noLifecycleForge.issueReadTargets).toEqual([]);
      expect((await noLifecycleApp.feedback()).items).toEqual([]);
    } finally {
      await noLifecycleApp.cleanup();
    }

    const summaryForge = new StatusForge('github');

    summaryForge.setPR('acme/app', '41');
    summaryForge.issues.set('acme/platform#9', ghOpenIssue());
    const summaryApp = await harness({
      status: summaryForge,
      pluginOptions: { delivery: { lifecycle: 'summary' } },
    });

    try {
      await summaryApp.set({ target: ghPr41, issue_url: ghIssueUrl });
      await summaryApp.watch(['one'], 'one');
      await settle();
      summaryForge.setPR('acme/app', '41', { state: 'merged' });
      await summaryApp.refresh();
      await settle();
      expect(summaryApp.synthetic).toHaveLength(2);
      // The delivered merge does not block retirement, but the unread
      // related-issue warning still does.
      expect(await summaryApp.target('one')).toMatchObject({ url: ghPr41 });
      const mergeSummary = await summaryApp.request();

      expect(mergeSummary.tools).toEqual({});
      expect(textOf(mergeSummary)).toContain(`<mr-event kind="merged" link="${ghPr41}">`);
      const issueSummary = await summaryApp.request();

      expect(issueSummary.tools).toEqual({});
      expect(textOf(issueSummary)).toContain(`<mr-event kind="issue-outdated" link="${ghPr41}">`);
      expect(textOf(issueSummary)).toContain(
        '<mr-detail>All PRs this session tracks for acme/platform#9 have merged, but the issue is still open.</mr-detail>',
      );
      const [warning] = await issueUpdates(summaryApp);

      await summaryApp.markFeedbackRead([warning.id]);
      await settle();
      expect(await summaryApp.target('one')).toEqual({});
    } finally {
      await summaryApp.cleanup();
    }
  });

  test('announces a failed job before its pipeline finishes, and clears it once a new pipeline runs', async () => {
    const running = (id: string, failed: string[]) => ({
      pipeline: {
        id,
        status: 'RUNNING',
        label: 'running',
        failedJobs: failed.map((name) => ({
          id: `job-${name}`,
          name,
          url: `https://gitlab.com/group/a/-/jobs/${name}`,
          stage: 'test',
        })),
        failedJobsComplete: true,
      },
    });
    const forge = new StatusForge();

    forge.set('group/a', '1', running('p1', []));
    const { app } = await watchedTargets([projectA], {
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'summary' } },
    });

    expect((await app.feedback()).items).toEqual([]);
    forge.set('group/a', '1', running('p1', ['rspec']));
    await app.refresh();
    await settle();
    const [item] = (await app.feedback()).items;

    expect(item).toMatchObject({
      kind: 'ci-failed',
      pipeline: 'p1',
      title: '!1: job rspec failed in its pipeline, which is still running',
      links: ['https://gitlab.com/group/a/-/jobs/rspec', projectA],
      details: ['rspec failed in stage test.', 'Other jobs are still running.'],
    });
    // The summary sees only the forge's facts, without tools.
    const summary = await app.request();

    expect(summary.tools).toEqual({});
    expect(textOf(summary)).toContain(`<mr-event kind="ci-failed" link="${projectA}">`);
    expect(textOf(summary)).toContain('<mr-detail>rspec failed in stage test.</mr-detail>');
    // Another job fails in the same pipeline: its update replaces the first,
    // lists both, and reaches the session again.
    forge.set('group/a', '1', running('p1', ['rspec', 'lint']));
    await app.refresh();
    await settle();
    const updates = (await app.feedback()).items;

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      title: '!1: job lint failed in its pipeline, which is still running',
      links: [
        'https://gitlab.com/group/a/-/jobs/lint',
        'https://gitlab.com/group/a/-/jobs/rspec',
        projectA,
      ],
      details: [
        'lint failed in stage test.',
        'rspec failed earlier in stage test.',
        'Other jobs are still running.',
      ],
    });
    expect(updates[0].id).not.toBe(item.id);
    expect(app.synthetic).toHaveLength(2);
    // A new pipeline, such as after a push, replaces the failed one.
    forge.set('group/a', '1', running('p2', []));
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  test("reports a failure past the jobs it reads once the pipeline's status shows it", async () => {
    // Only jobs allowed to fail were read, and more failed.
    const unread = (status: string) => ({
      pipeline: {
        id: 'p1',
        status,
        label: status.toLowerCase(),
        failedJobs: [],
        failedJobsComplete: false,
      },
    });
    const forge = new StatusForge();

    forge.set('group/a', '1', unread('RUNNING'));
    const { app } = await watchedTargets([projectA], { status: forge });

    forge.set('group/a', '1', unread('FAILED'));
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      {
        kind: 'ci-failed',
        title: '!1: its pipeline failed',
        details: [
          'A job that is not allowed to fail failed the pipeline, but it is not among the failed jobs Forgekeeper reads.',
        ],
      },
    ]);
    await app.cleanup();
  });

  test('summarizes a lifecycle event from forge facts in a tool-free turn', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const { app } = await watchedTargets([projectA], {
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'summary' } },
    });

    forge.set('group/a', '1', { conflicts: true });
    await app.refresh();
    await settle();
    expect(app.synthetic).toHaveLength(1);
    expect(app.passive[0].text).toContain('!1 can no longer merge');
    expect(app.passive[0].text).toContain(
      'Forgekeeper summarizes this merge request change without tools.',
    );
    const summary = await app.request();

    expect(summary.tools).toEqual({});
    expect(summary.system[0].text).toContain('change to one of their merge requests');
    expect(summary.messages).toHaveLength(1);
    expect(textOf(summary)).toContain(`<mr-event kind="conflict" link="${projectA}">`);
    expect(await app.toolCall()).toContain('Tools are disabled');
    await app.cleanup();

    const passiveForge = new StatusForge();

    passiveForge.set('group/a', '1');
    const { app: passiveApp } = await watchedTargets([projectA], {
      status: passiveForge,
      pluginOptions: { delivery: { lifecycle: 'passive' } },
    });

    passiveForge.set('group/a', '1', { conflicts: true });
    await passiveApp.refresh();
    await settle();
    expect(passiveApp.passive).toEqual([]);
    expect((await passiveApp.feedback()).items[0].passiveContext).toBe(true);
    await passiveApp.cleanup();
  });

  test('resumes the session with an ordinary message before retiring the merged target', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const { app } = await watchedTargets([projectA], {
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'resume' } },
    });

    forge.set('group/a', '1', { state: 'merged' });
    await app.refresh();
    await settle();
    expect(app.synthetic).toHaveLength(1);
    expect(app.passive[0].id?.startsWith('msg_fkresume_')).toBe(true);
    expect(app.passive[0].resume).toBe(true);
    expect(app.passive[0].text).toContain('!1 merged');
    expect(app.passive[0].text).toContain(projectA);
    expect(app.passive[0].text).not.toContain('merged into');
    expect(app.passive[0].text).not.toContain('without tools');
    expect(app.sessions.get('one')?.title).toBe('[✓ !1] Review changes');
    expect((await app.feedback()).items).toEqual([]);
    expect((await app.cleanupCandidates()).candidates.map(({ sessionID }) => sessionID)).toEqual([
      'one',
    ]);
    await app.cleanup();
  });

  test("leads a review feedback resume notice with the PR/MR's reference", async () => {
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: projectA }] }],
      [
        'feedback-inbox/%2Frepo',
        {
          paused: false,
          items: [
            {
              id: 'review',
              sessionID: 'one',
              url: projectA,
              title: 'New review feedback on !1',
              links: [`${projectA}#note_7`],
              commentIDs: ['7'],
              delivery: 'resume',
              at: 0,
            },
          ],
        },
      ],
    ]);
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const app = await harness({
      storage,
      status: forge,
      pluginOptions: { delivery: { reviews: 'resume' } },
    });

    await settle();
    expect(app.synthetic).toHaveLength(1);
    expect(app.synthetic[0].resume).toBe(true);
    expect(app.synthetic[0].text).toContain('New review feedback on !1');
    await app.cleanup();
  });

  test('a resume notice whose URL names no PR/MR keeps its standalone phrase', () => {
    const item = {
      id: 'merged',
      sessionID: 'one',
      url: 'https://example.com/pull/1',
      title: '!1 merged',
      links: [],
      at: 0,
    } as FeedbackItem;

    expect(resumeLabel({ ...item, kind: 'merged' }, undefined)).toBe('Merged');
    expect(resumeLabel({ ...item, kind: undefined }, '!1')).toBe('New review feedback on !1');
    expect(resumeLabel({ ...item, kind: 'merged' }, '!1')).toBe('!1 merged');
  });

  test('summarizes a lifecycle event recorded in inbox mode when asked to', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const { app } = await watchedTargets([projectA], { status: forge });

    forge.set('group/a', '1', { state: 'merged' });
    await app.refresh();
    await settle();
    expect(app.passive).toEqual([]);
    const [item] = (await app.feedback()).items;

    await app.summarizeFeedback(item.id);
    expect(app.synthetic).toHaveLength(1);
    const summary = await app.request();

    expect(summary.tools).toEqual({});
    expect(textOf(summary)).toContain(`<mr-event kind="merged" link="${projectA}">`);
    expect(app.sessions.get('one')?.title).toBe('[○ !1] Review changes');
    await app.markFeedbackRead([item.id]);
    await settle();
    expect(app.sessions.get('one')?.title).toBe('[✓ !1] Review changes');
    await app.cleanup();
  });

  test('records no lifecycle events while monitoring is paused', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const { app } = await watchedTargets([projectA], { status: forge });

    await app.pauseFeedback(true);
    forge.set('group/a', '1', { conflicts: true });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toEqual([]);
    await app.cleanup();
  });

  test('proposes retargeting a dependent target once its parent merges, when enabled', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.set('group/a', '2', { targetBranch: 'branch-1' });
    const { app } = await watchedTargets([projectA, child], {
      status: forge,
      pluginOptions: {
        lifecycleExecution: { parentMerged: { mode: 'prepare', actions: ['retarget'] } },
      },
    });

    forge.set('group/a', '1', { state: 'merged' });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      {
        kind: 'merged',
        title: '!1 merged into main',
        details: ['Proposed: retarget !2 from branch-1 to main.'],
      },
    ]);
    await app.cleanup();
  });

  test('leaves out targets that the session drops while it reads their dependents', async () => {
    for (const dropped of [projectA, child]) {
      const forge = new StatusForge();

      forge.set('group/a', '1');
      forge.set('group/a', '2', { targetBranch: 'branch-1' });
      const { app } = await watchedTargets([projectA, child], {
        status: forge,
        pluginOptions: {
          lifecycleExecution: { parentMerged: { mode: 'prepare', actions: ['retarget'] } },
        },
      });
      // The proposal's read of the dependent, after the lookup's own.
      const reading = deferred();
      const release = deferred();
      const lookup = forge.findByNumber.bind(forge);
      let reads = 0;

      forge.findByNumber = async (projects, number) => {
        if (number === '2' && ++reads === 2) {
          reading.resolve();
          await release.promise;
        }

        return lookup(projects, number);
      };

      forge.set('group/a', '1', { state: 'merged' });
      void app.refresh();
      await reading.promise;
      await app.set({ targets: [dropped], operation: 'remove' });
      release.resolve();
      await settle();
      const items = (await app.feedback()).items;

      if (dropped === projectA) expect(items).toEqual([]);
      else {
        expect(items).toMatchObject([{ kind: 'merged', url: projectA }]);
        expect(items[0].details).toBeUndefined();
      }

      await app.cleanup();
    }
  });

  test('only describes the dependents by default', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.set('group/a', '2', { targetBranch: 'branch-1' });
    const { app } = await watchedTargets([projectA, child], { status: forge });

    forge.set('group/a', '1', { state: 'merged' });
    await app.refresh();
    await settle();
    expect((await app.feedback()).items).toMatchObject([
      { kind: 'merged', details: ['!2 builds on !1: it targets branch-1.'] },
    ]);
    await app.cleanup();
  });

  test('does not propose retargets when enabled only after the merge', async () => {
    const forge = new StatusForge();

    forge.set('group/a', '1', { state: 'merged' });
    forge.set('group/a', '2', { targetBranch: 'branch-1' });
    const record = (iid: string, overrides: Record<string, unknown>) => ({
      sessionID: 'one',
      url: `https://gitlab.com/group/a/-/merge_requests/${iid}`,
      reference: `!${iid}`,
      state: 'opened',
      cycles: 0,
      targetProject: 'group/a',
      targetBranch: 'main',
      sourceProject: 'group/a',
      sourceBranch: `branch-${iid}`,
      pending: [],
      at: 0,
      ...overrides,
    });
    const key = (url: string) => `status/lifecycle/one/${encodeURIComponent(url)}`;
    const id = JSON.stringify(['one', projectA, 'merged']);
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: projectA }, { url: child }] }],
      [
        key(projectA),
        record('1', {
          state: 'merged',
          pending: [{ kind: 'merged', id, detectedAt: 5, policy: { mode: 'notify', actions: [] } }],
        }),
      ],
      [key(child), record('2', { targetBranch: 'branch-1', parent: projectA })],
    ]);
    // Preparing was enabled after the merge, which nothing polls anymore.
    const app = await harness({ storage, status: forge, pluginOptions: preparing });

    await settle();
    expect((await app.feedback()).items).toMatchObject([
      { id, kind: 'merged', at: 5, details: ['!2 builds on !1: it targets branch-1.'] },
    ]);
    expect((storage.get(key(projectA)) as { pending: unknown[] }).pending).toEqual([]);
    await app.cleanup();
  });

  // Storage after the parent of a stack merged, with the merge waiting for
  // delivery, as a reload finds it. `targets` are the session's targets now.
  // The records are recent, so housekeeping keeps them.
  const mergedStack = (
    targets: string[],
    event: Record<string, unknown> = { policy: { mode: 'prepare', actions: ['retarget'] } },
    storage = new Map<string, unknown>(),
  ) => {
    const record = (iid: string, overrides: Record<string, unknown>) => ({
      sessionID: 'one',
      url: `https://gitlab.com/group/a/-/merge_requests/${iid}`,
      reference: `!${iid}`,
      state: 'opened',
      cycles: 0,
      targetProject: 'group/a',
      targetBranch: 'main',
      sourceProject: 'group/a',
      sourceBranch: `branch-${iid}`,
      pending: [],
      at: Date.now(),
      ...overrides,
    });
    const id = JSON.stringify(['one', projectA, 'merged']);

    storage.set('sessions/one', { targets: targets.map((url) => ({ url })) });
    storage.set(
      lifecycleRecord(projectA),
      record('1', { state: 'merged', pending: [{ kind: 'merged', id, detectedAt: 5, ...event }] }),
    );
    storage.set(
      lifecycleRecord(child),
      record('2', { targetBranch: 'branch-1', parent: projectA }),
    );
    const forge = new StatusForge();

    forge.set('group/a', '1', { state: 'merged' });
    forge.set('group/a', '2', { targetBranch: 'branch-1' });
    return { storage, forge, id };
  };

  const lifecycleRecord = (url: string) => `status/lifecycle/one/${encodeURIComponent(url)}`;
  const preparing = {
    lifecycleExecution: { parentMerged: { mode: 'prepare', actions: ['retarget'] } },
  };

  test('stops proposing retargets for a pending merge when proposals are disabled', async () => {
    const { storage, forge } = mergedStack([projectA, child]);
    const app = await harness({
      storage,
      status: forge,
      pluginOptions: { lifecycleExecution: { parentMerged: { mode: 'notify' } } },
    });

    await settle();
    expect((await app.feedback()).items).toMatchObject([
      { kind: 'merged', details: ['!2 builds on !1: it targets branch-1.'] },
    ]);
    await app.cleanup();
  });

  test('proposes nothing for a dependent the session no longer targets', async () => {
    // The child's record outlives its removal from the targets.
    const { storage, forge } = mergedStack([projectA]);
    const app = await harness({ storage, status: forge, pluginOptions: preparing });

    await settle();
    expect(storage.has(lifecycleRecord(child))).toBe(true);
    const [item] = (await app.feedback()).items;

    expect(item).toMatchObject({ kind: 'merged' });
    expect(item.details).toBeUndefined();
    await app.cleanup();
  });

  test('reads the dependent again, so one GitLab already retargeted gets no proposal', async () => {
    // GitLab retargets dependents itself when the merge deletes the branch.
    const { storage, forge } = mergedStack([projectA, child]);

    forge.set('group/a', '2', { targetBranch: 'main' });
    const app = await harness({ storage, status: forge, pluginOptions: preparing });

    await settle();
    expect((await app.feedback()).items).toMatchObject([
      { kind: 'merged', details: ['!2 already targets main.'] },
    ]);
    await app.cleanup();
  });

  test('never changes a dependent on the forge, since applying is no mode', async () => {
    const { storage, forge } = mergedStack([projectA, child], {
      policy: { mode: 'apply', actions: ['retarget'] },
    });
    const app = await harness({
      storage,
      status: forge,
      pluginOptions: {
        lifecycleExecution: { parentMerged: { mode: 'apply', actions: ['retarget'] } },
      },
    });

    await settle();
    expect(forge.requests.get('group/a!2')?.targetBranch).toBe('branch-1');
    expect((await app.feedback()).items).toMatchObject([
      { kind: 'merged', details: ['!2 builds on !1: it targets branch-1.'] },
    ]);
    expect(app.notices()).toContainEqual(
      expect.objectContaining({
        variant: 'error',
        message: expect.stringContaining(
          'lifecycleExecution.parentMerged mode must be one of "notify", "prepare"; using "notify"',
        ),
      }),
    );
    await app.cleanup();
  });

  test('delivers a lifecycle event in the mode it was detected in', async () => {
    // Detected in inbox mode, then summaries were turned on.
    const { storage, forge } = mergedStack([projectA], {});
    const app = await harness({
      storage,
      status: forge,
      pluginOptions: { delivery: { lifecycle: 'summary' } },
    });

    await settle();
    const [item] = (await app.feedback()).items;

    expect(item).toMatchObject({ kind: 'merged' });
    expect(item.delivery).toBeUndefined();
    expect(app.passive).toEqual([]);
    await app.cleanup();
  });

  test("stops one kind of update's automatic delivery without the other's", async () => {
    const storage = new Map<string, unknown>([
      ['sessions/one', { targets: [{ url: projectA }] }],
      [
        'feedback-inbox/%2Frepo',
        {
          paused: false,
          items: [
            {
              id: 'review',
              sessionID: 'one',
              url: projectA,
              title: 'New review feedback on !1',
              links: [`${projectA}#note_7`],
              commentIDs: ['7'],
              delivery: 'summary',
              at: 0,
            },
          ],
        },
      ],
    ]);
    const forge = new StatusForge();

    forge.set('group/a', '1');
    const off = await harness({
      storage,
      status: forge,
      pluginOptions: { delivery: { reviews: 'inbox', lifecycle: 'summary' } },
    });

    await settle();
    expect(off.passive).toEqual([]);
    // It waits, undelivered, rather than counting as delivered.
    expect((await off.feedback()).items[0].notifiedAt).toBeUndefined();
    await off.cleanup();

    const on = await harness({
      storage,
      status: forge,
      pluginOptions: { delivery: { reviews: 'summary' } },
    });

    await settle();
    expect(on.synthetic).toHaveLength(1);
    await on.cleanup();
  });

  test('warns about invalid proposal options and leaves proposals disabled', async () => {
    const app = await harness({
      status: new StatusForge(),
      pluginOptions: {
        lifecycleExecution: { parentMerged: { mode: 'prepare', actions: ['push'] } },
      },
    });

    await settle();
    expect(app.notices()).toContainEqual(
      expect.objectContaining({
        variant: 'error',
        message: expect.stringContaining(
          'lifecycleExecution.parentMerged actions has ["push"], but supports only "retarget"; using "notify"',
        ),
      }),
    );
    await app.cleanup();
  });

  test('warns about ignored options even with status off', async () => {
    const app = await harness({
      status: new StatusForge(),
      pluginOptions: { status: false, delivery: { reviews: 'invalid' } },
    });

    await settle();
    expect(app.notices()).toContainEqual(
      expect.objectContaining({
        variant: 'error',
        message: expect.stringContaining('delivery.reviews must be one of'),
      }),
    );
    await app.cleanup();
  });

  test('keeps updates across a reload until a finished lookup shows them stale', async () => {
    const { app, reader } = await watchedFeedback();

    await app.refresh();
    await settle();
    await app.cleanup();
    const forge = new StatusForge();

    forge.set('group/a', '1');
    forge.gated = true;
    const reloaded = await harness({
      storage: app.storage,
      status: forge,
      feedback: reader.read,
      now: reader.now,
    });

    await reloaded.watch(['one'], 'one');
    await settle();
    // The lookup is still running, so the targets aren't known yet.
    expect((await reloaded.feedback()).items).toHaveLength(1);
    forge.open();
    await settle();
    expect((await reloaded.feedback()).items).toHaveLength(1);
    await reloaded.cleanup();
  });

  test('records passive review feedback without admitting a session message', async () => {
    const { app } = await watchedFeedback({ pluginOptions: { delivery: { reviews: 'passive' } } });

    await app.refresh();
    await settle();
    expect(app.syntheticStarted()).toBe(0);
    expect(app.passive).toEqual([]);
    expect((await app.feedback()).items[0].links).toContain(`${projectA}#note_7`);
    await app.cleanup();
  });
});
