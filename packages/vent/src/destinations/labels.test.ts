import { describe, expect, test } from 'bun:test';
import type { GitHubDestination } from '../options.ts';
import { buildCreationLabels, repoScopeLabel } from './labels.ts';

const baseDestination: GitHubDestination = {
  type: 'github',
  repo: 'owner/repo',
  host: 'github.com',
  labels: ['agent-friction'],
};

const destination = (overrides: Partial<GitHubDestination>): GitHubDestination => ({
  ...baseDestination,
  ...overrides,
});

describe('repoScopeLabel', () => {
  test('derives the repo name from an HTTPS remote with a .git suffix', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['opencode-plugins'] } }),
      'https://github.com/pedropombeiro/opencode-plugins.git',
    );

    expect(label).toBe('repo::opencode-plugins');
  });

  test('derives the repo name from an SSH remote', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['*'] } }),
      'git@github.com:pedropombeiro/opencode-plugins.git',
    );

    expect(label).toBe('repo::opencode-plugins');
  });

  test('returns undefined when the derived name is not listed', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['nas', 'dotfiles'] } }),
      'https://github.com/pedropombeiro/opencode-plugins.git',
    );

    expect(label).toBeUndefined();
  });

  test('returns undefined without a repo:: entry in the scheme', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'type::': ['*'] } }),
      'https://github.com/pedropombeiro/opencode-plugins.git',
    );

    expect(label).toBeUndefined();
  });

  test('returns undefined without a scheme or a remote', () => {
    expect(repoScopeLabel(baseDestination, 'https://github.com/o/r.git')).toBeUndefined();
    expect(
      repoScopeLabel(destination({ allowedLabelPrefixes: { 'repo::': ['*'] } }), undefined),
    ).toBeUndefined();
  });

  test('falls back to the checkout directory name without a remote', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['*'] } }),
      undefined,
      'family-finance',
    );

    expect(label).toBe('repo::family-finance');
  });

  test('prefers the remote over the directory name', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['*'] } }),
      'https://github.com/pedropombeiro/opencode-plugins.git',
      'family-finance',
    );

    expect(label).toBe('repo::opencode-plugins');
  });

  test('does not fall back when a remote name is not listed', () => {
    const label = repoScopeLabel(
      destination({ allowedLabelPrefixes: { 'repo::': ['nas'] } }),
      'https://github.com/pedropombeiro/opencode-plugins.git',
      'nas',
    );

    expect(label).toBeUndefined();
  });

  test('applies the known-value list to the directory-name fallback', () => {
    const listed = destination({ allowedLabelPrefixes: { 'repo::': ['nas'] } });

    expect(repoScopeLabel(listed, undefined, 'nas')).toBe('repo::nas');
    expect(repoScopeLabel(listed, undefined, 'other')).toBeUndefined();
  });
});

describe('buildCreationLabels', () => {
  test('merges always labels, category, and caller labels with dedupe', () => {
    const labels = buildCreationLabels('agent-friction', baseDestination, {
      category: 'permissions',
      labels: ['machine::nas', 'agent-friction'],
    });

    expect(labels).toEqual(['agent-friction', 'permissions', 'machine::nas']);
  });

  test('scopes category with categoryLabelPrefix before merging', () => {
    const labels = buildCreationLabels(
      'agent-friction',
      destination({ categoryLabelPrefix: 'type::' }),
      { category: 'workflow', labels: [] },
    );

    expect(labels).toEqual(['agent-friction', 'type::workflow']);
  });

  test('pins the scope-then-dedupe order', () => {
    const labels = buildCreationLabels(
      'agent-friction',
      destination({ categoryLabelPrefix: 'type::', allowedLabelPrefixes: { 'type::': ['*'] } }),
      { category: 'workflow', labels: ['type::workflow'] },
    );

    expect(labels).toEqual(['agent-friction', 'type::workflow']);
  });

  test('keeps the flat category when no prefix is configured', () => {
    const labels = buildCreationLabels('agent-friction', baseDestination, {
      category: 'workflow',
    });

    expect(labels).toEqual(['agent-friction', 'workflow']);
  });

  test('accepts labels under allowed prefixes', () => {
    const labels = buildCreationLabels(
      'agent-friction',
      destination({ allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['nas', 'dotfiles'] } }),
      { labels: ['type::tooling', 'repo::nas'] },
    );

    expect(labels).toEqual(['agent-friction', 'type::tooling', 'repo::nas']);
  });

  test('rejects labels outside the allowed prefixes', () => {
    expect(() =>
      buildCreationLabels(
        'agent-friction',
        destination({ allowedLabelPrefixes: { 'type::': ['*'], 'repo::': ['*'] } }),
        { labels: ['nas'] },
      ),
    ).toThrow(
      'Label "nas" is outside the label scheme of destination "agent-friction". Allowed prefixes: type::, repo::.',
    );
  });

  test('rejects known-value violations with the known values named', () => {
    expect(() =>
      buildCreationLabels(
        'agent-friction',
        destination({ allowedLabelPrefixes: { 'repo::': ['nas'] } }),
        { labels: ['repo::laptop'] },
      ),
    ).toThrow('Allowed prefixes: repo::<nas>.');
  });

  test('passes the always labels through validation without a scheme', () => {
    const labels = buildCreationLabels('agent-friction', baseDestination, {
      labels: ['anything-goes'],
    });

    expect(labels).toEqual(['agent-friction', 'anything-goes']);
  });

  test('requires scoped categories to match the scheme too', () => {
    expect(() =>
      buildCreationLabels(
        'agent-friction',
        destination({ categoryLabelPrefix: 'kind::', allowedLabelPrefixes: { 'type::': ['*'] } }),
        { category: 'workflow' },
      ),
    ).toThrow('Label "kind::workflow" is outside the label scheme');
  });

  test('rejects bare prefixes with no value', () => {
    expect(() =>
      buildCreationLabels(
        'agent-friction',
        destination({ allowedLabelPrefixes: { 'type::': ['*'] } }),
        { labels: ['type::'] },
      ),
    ).toThrow('Label "type::" is outside the label scheme');
  });

  test('trims caller labels before validation and merge', () => {
    const labels = buildCreationLabels(
      'agent-friction',
      destination({ allowedLabelPrefixes: { 'repo::': ['nas'] } }),
      { labels: [' repo::nas  '] },
    );

    expect(labels).toEqual(['agent-friction', 'repo::nas']);
  });
});
