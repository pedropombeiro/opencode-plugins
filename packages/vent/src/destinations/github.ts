import {
  describeClosedMatch,
  parseConcatenatedJson,
  relatedToClosed,
  withoutResolutionLabels,
} from '../closed.ts';
import type { Exec } from '../exec.ts';
import { formatCommentBody, formatIssueBody } from '../format.ts';
import { buildCreationLabels } from './labels.ts';
import { buildMatchQuery, findBestMatch } from '../match.ts';
import type { DestinationConfig, GitHubDestination } from '../options.ts';
import type { VentInput, VentMetadata, VentResult } from './types.ts';

interface GitHubIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  state?: string;
  pull_request?: unknown;
  labels?: (string | { name?: string })[];
}

interface GitHubComment {
  html_url?: string;
}

function issueLabelNames(issue: GitHubIssue): string[] {
  return (issue.labels ?? [])
    .map((label) => (typeof label === 'string' ? label : label.name))
    .filter((label): label is string => Boolean(label));
}

async function ghApi<T>(
  run: Exec,
  host: string,
  endpoint: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH';
    paginate?: boolean;
    body?: Record<string, unknown>;
    cwd: string;
    signal?: AbortSignal;
  },
): Promise<T> {
  const args = ['api', '--hostname', host];

  if (options.paginate) args.push('--paginate');
  if (options.method && options.method !== 'GET') {
    args.push('--method', options.method);
  }

  let stdin: string | undefined;

  if (options.body !== undefined) {
    args.push('--input', '-');
    stdin = JSON.stringify(options.body);
  }

  args.push(endpoint);

  const result = await run('gh', args, {
    cwd: options.cwd,
    stdin,
    signal: options.signal,
  });

  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();

    throw new Error(`gh api ${options.method ?? 'GET'} ${endpoint} failed: ${detail}`);
  }

  return parseConcatenatedJson<T>(result.stdout);
}

const REPO_LABEL_COLOR = 'ededed';

/**
 * GitHub rejects labels the repository does not have (422), so a derived
 * `repo::` label must exist before issue creation. Create it with the `repo::`
 * standard color when missing.
 */
async function ensureRepoLabelExists(
  run: Exec,
  host: string,
  repo: string,
  label: string,
  deps: { cwd: string; signal?: AbortSignal },
): Promise<void> {
  const endpoint = `repos/${repo}/labels/${encodeURIComponent(label)}`;
  const existing = await run('gh', ['api', '--hostname', host, endpoint], {
    cwd: deps.cwd,
    signal: deps.signal,
  });

  if (existing.code === 0) return;

  const detail = (existing.stderr || existing.stdout).trim();

  // `gh api` reports HTTP errors on stderr; only a missing label may fall
  // through to creation, so any other failure surfaces instead.
  if (!/\b404\b/.test(detail)) {
    throw new Error(`gh api GET ${endpoint} failed: ${detail}`);
  }

  await ghApi<unknown>(run, host, `repos/${repo}/labels`, {
    ...deps,
    method: 'POST',
    body: { name: label, color: REPO_LABEL_COLOR },
  });
}

export async function closeGitHubVent(
  input: { issueUrl: string; resolutionLabel?: string },
  destinations: Record<string, DestinationConfig>,
  deps: { exec: Exec; cwd: string; signal?: AbortSignal },
): Promise<string> {
  const url = URL.parse(input.issueUrl);

  if (!url) throw new Error('Use a GitHub issue URL from a configured vent destination.');

  const match = /^\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)\/?$/.exec(url.pathname);
  const repo = match?.[1];
  const issueNumber = match?.[2];
  const normalizedHost = url.host.toLowerCase();
  const normalizedRepo = repo?.toLowerCase();
  const destinationsForRepo = Object.values(destinations).filter(
    (config): config is GitHubDestination =>
      config.type === 'github' &&
      config.host.toLowerCase() === normalizedHost &&
      config.repo.toLowerCase() === normalizedRepo,
  );

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !repo ||
    !issueNumber ||
    !destinationsForRepo.length
  ) {
    throw new Error('Use a GitHub issue URL from a configured vent destination.');
  }

  const label = input.resolutionLabel;

  if (label !== undefined && (!label.trim() || label !== label.trim() || label.includes(','))) {
    throw new Error('Pass one resolution label with no leading or trailing whitespace or commas.');
  }

  const endpoint = `repos/${repo}/issues/${issueNumber}`;
  const current = await ghApi<GitHubIssue>(deps.exec, url.host, endpoint, deps);
  const currentLabels = issueLabelNames(current);
  const matchingDestinations = destinationsForRepo.filter((config) =>
    config.labels.every((name) => currentLabels.includes(name)),
  );

  if (matchingDestinations.length === 0) {
    throw new Error(`Issue #${issueNumber} does not match the configured vent destination.`);
  }

  if (
    label !== undefined &&
    !matchingDestinations.some(
      (config) =>
        !config.resolutionLabelPrefix ||
        (label.startsWith(config.resolutionLabelPrefix) &&
          label.length > config.resolutionLabelPrefix.length),
    )
  ) {
    const prefixes = [
      ...new Set(
        matchingDestinations
          .map((config) => config.resolutionLabelPrefix)
          .filter((prefix): prefix is string => Boolean(prefix)),
      ),
    ];

    throw new Error(
      `Resolution label ${JSON.stringify(label)} must start with ${prefixes.map((prefix) => JSON.stringify(prefix)).join(' or ')}.`,
    );
  }

  const closed = await ghApi<GitHubIssue>(deps.exec, url.host, endpoint, {
    ...deps,
    method: 'PATCH',
    body: {
      state: 'closed',
      state_reason: 'completed',
      ...(label === undefined ? {} : { labels: [...currentLabels, label] }),
    },
  });

  if (closed.state !== 'closed') {
    throw new Error(`GitHub did not confirm closure of issue #${issueNumber}.`);
  }

  if (label !== undefined && !issueLabelNames(closed).includes(label)) {
    throw new Error(
      `GitHub closed issue #${issueNumber} but did not apply the label ${JSON.stringify(label)}.`,
    );
  }

  return closed.html_url;
}

export async function ventToGitHub(
  destinationName: string,
  destination: GitHubDestination,
  input: VentInput,
  metadata: VentMetadata,
  deps: {
    exec: Exec;
    threshold: number;
    cwd?: string;
    signal?: AbortSignal;
    derivedRepoLabel?: string;
  },
): Promise<VentResult> {
  const cwd = deps.cwd ?? metadata.directory ?? process.cwd();
  const labelFilter =
    destination.labels.length > 0
      ? `&labels=${encodeURIComponent(destination.labels.join(','))}`
      : '';
  const issues = await ghApi<GitHubIssue[]>(
    deps.exec,
    destination.host,
    `repos/${destination.repo}/issues?state=open&per_page=100${labelFilter}`,
    {
      cwd,
      signal: deps.signal,
      paginate: true,
    },
  );

  if (!Array.isArray(issues)) {
    throw new Error('GitHub open issue lookup did not return a list.');
  }

  const openCandidates = issues
    .filter((issue) => !issue.pull_request)
    .map((issue) => ({
      id: `#${issue.number}`,
      title: issue.title,
      body: issue.body ?? '',
      issue,
    }));

  const match = findBestMatch(buildMatchQuery(input), openCandidates, deps.threshold);

  if (match) {
    const matchedIssue = match.item.issue;
    const comment = await ghApi<GitHubComment>(
      deps.exec,
      destination.host,
      `repos/${destination.repo}/issues/${matchedIssue.number}/comments`,
      {
        method: 'POST',
        body: { body: formatCommentBody(input, metadata) },
        cwd,
        signal: deps.signal,
      },
    );

    return {
      action: 'commented',
      destination: destinationName,
      destinationType: 'github',
      url: comment.html_url ?? matchedIssue.html_url,
      title: input.title,
      matchedTitle: matchedIssue.title,
      matchScore: Number(match.score.toFixed(2)),
    };
  }

  let body = formatIssueBody(input, metadata);
  let note: string | undefined;

  const closed = await ghApi<GitHubIssue[]>(
    deps.exec,
    destination.host,
    `repos/${destination.repo}/issues?state=closed&per_page=100${labelFilter}`,
    {
      cwd,
      signal: deps.signal,
      paginate: true,
    },
  );

  if (!Array.isArray(closed)) {
    throw new Error('GitHub closed issue lookup did not return a list.');
  }

  const closedCandidates = closed
    .filter((issue) => !issue.pull_request)
    .map((issue) => ({
      id: `#${issue.number}`,
      title: issue.title,
      body: issue.body ?? '',
      issue,
    }));
  const bestClosedMatch = findBestMatch(buildMatchQuery(input), closedCandidates, deps.threshold);
  const pinnedCandidate = input.closedMatchUrl
    ? closedCandidates.find((candidate) => candidate.issue.html_url === input.closedMatchUrl)
    : undefined;

  if (input.closedMatchUrl && !pinnedCandidate) {
    if (bestClosedMatch) {
      throw new Error(
        `Matched closed GitHub issue "${bestClosedMatch.item.issue.html_url}" does not match approved closedMatchUrl "${input.closedMatchUrl}".`,
      );
    }

    throw new Error(
      `Approved closedMatchUrl "${input.closedMatchUrl}" was not found among closed GitHub issues.`,
    );
  }

  const closedMatch = pinnedCandidate
    ? {
        item: pinnedCandidate,
        score: bestClosedMatch?.item === pinnedCandidate ? bestClosedMatch.score : 1,
      }
    : bestClosedMatch;

  if (input.onClosedMatch && !closedMatch) {
    throw new Error(
      `No matching closed GitHub issue was found for onClosedMatch: "${input.onClosedMatch}".`,
    );
  }

  if (closedMatch) {
    const closedIssue = closedMatch.item.issue;
    const closedLabels = issueLabelNames(closedIssue);

    if (input.onClosedMatch === 'reopen') {
      const kept = withoutResolutionLabels(closedLabels, destination.resolutionLabelPrefix);

      await ghApi<GitHubIssue>(
        deps.exec,
        destination.host,
        `repos/${destination.repo}/issues/${closedIssue.number}`,
        {
          method: 'PATCH',
          body: {
            state: 'open',
            state_reason: 'reopened',
            ...(kept.length < closedLabels.length ? { labels: kept } : {}),
          },
          cwd,
          signal: deps.signal,
        },
      );
      let comment: GitHubComment;

      try {
        comment = await ghApi<GitHubComment>(
          deps.exec,
          destination.host,
          `repos/${destination.repo}/issues/${closedIssue.number}/comments`,
          {
            method: 'POST',
            body: { body: formatCommentBody(input, metadata) },
            cwd,
            signal: deps.signal,
          },
        );
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);

        throw new Error(
          `Reopened ${closedIssue.html_url}, but adding the occurrence comment failed: ${detail}`,
          { cause: error },
        );
      }

      return {
        action: 'reopened',
        destination: destinationName,
        destinationType: 'github',
        url: comment.html_url ?? closedIssue.html_url,
        title: input.title,
        matchedTitle: closedIssue.title,
        matchScore: Number(closedMatch.score.toFixed(2)),
      };
    }

    if (input.onClosedMatch === 'create') {
      body = `${body}\n\n${relatedToClosed(closedIssue.html_url)}`;
      note = `Linked the closed issue ${closedIssue.html_url}.`;
    } else {
      return {
        action: 'closed-match',
        destination: destinationName,
        destinationType: 'github',
        url: closedIssue.html_url,
        title: input.title,
        matchedTitle: closedIssue.title,
        matchScore: Number(closedMatch.score.toFixed(2)),
        closedLabels,
        note: describeClosedMatch(closedLabels, destination.reopenLabels, closedIssue.html_url),
      };
    }
  }

  const labels = buildCreationLabels(destinationName, destination, input);

  if (deps.derivedRepoLabel !== undefined && labels.includes(deps.derivedRepoLabel)) {
    await ensureRepoLabelExists(
      deps.exec,
      destination.host,
      destination.repo,
      deps.derivedRepoLabel,
      { cwd, signal: deps.signal },
    );
  }

  const created = await ghApi<GitHubIssue>(
    deps.exec,
    destination.host,
    `repos/${destination.repo}/issues`,
    {
      method: 'POST',
      body: {
        title: input.title.trim(),
        body,
        ...(labels.length > 0 ? { labels } : {}),
      },
      cwd,
      signal: deps.signal,
    },
  );

  return {
    action: 'created',
    destination: destinationName,
    destinationType: 'github',
    url: created.html_url,
    title: input.title,
    ...(note ? { note } : {}),
  };
}
