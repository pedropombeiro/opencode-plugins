// A stand-in for the gh CLI in the forgekeeper demos. It answers forgekeeper's GraphQL queries and
// the commands the agent is likely to run for one fictional pull request (fake-forge.ts), so the
// recordings never touch GitHub.
import {
  BRANCH,
  INLINE_BODY,
  ISSUE,
  ISSUE_TITLE,
  ISSUE_URL,
  JOB_ID,
  JOB_URL,
  NUMBER,
  OWNER,
  PROJECT,
  PR_URL,
  REPO,
  REVIEWER,
  REVIEW_BODY,
  RUN_ID,
  TITLE,
  VIEWER,
  logCommand,
  readState,
  type State,
} from './fake-forge';

const args = process.argv.slice(2);
const state = readState();
const now = new Date().toISOString();

const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const text = (value: string) => process.stdout.write(`${value}\n`);
const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const REVIEW_URL = `${PR_URL}#pullrequestreview-1`;
const INLINE_URL = `${PR_URL}#discussion_r1`;
const DIFF_HUNK =
  '@@ -1,2 +1,2 @@\n #!/usr/bin/env bash\n-echo "Hello, World!"\n+echo "Hello, $1!"';
const LOG = [
  'test\tRun ./test.sh\t++ ./hello.sh',
  'test\tRun ./test.sh\tHello, !',
  'test\tRun ./test.sh\tFAIL: expected "Hello, World!" when no name is given, got "Hello, !"',
  'test\tRun ./test.sh\t##[error]Process completed with exit code 1.',
].join('\n');

const reviewed = (s: State) => s.reviewAt !== undefined;
const open = (s: State) => !s.merged;

function checks(s: State) {
  const run = (name: string, id: string, conclusion: string | null) => ({
    __typename: 'CheckRun',
    id,
    name,
    status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
    conclusion,
    detailsUrl: name === 'test' ? JOB_URL : `https://github.com/${PROJECT}/actions/runs/${RUN_ID}`,
    startedAt: now,
    checkSuite: {
      createdAt: now,
      app: { id: 'A_actions' },
      workflowRun: { workflow: { id: 'W_ci' } },
    },
  });
  const test = { running: null, success: 'SUCCESS', failure: 'FAILURE' }[s.ci];

  return [run('lint', 'CR_lint', 'SUCCESS'), run('test', 'CR_test', test)];
}

const review = (s: State) => ({
  id: 'PRR_1',
  url: REVIEW_URL,
  state: 'COMMENTED',
  body: REVIEW_BODY,
  submittedAt: s.reviewAt,
  lastEditedAt: null,
  isMinimized: false,
  author: REVIEWER,
});

const inline = (s: State) => ({
  id: 'PRRC_1',
  url: INLINE_URL,
  state: 'SUBMITTED',
  createdAt: s.reviewAt,
  publishedAt: s.reviewAt,
  lastEditedAt: null,
  isMinimized: false,
  pullRequestReview: { state: 'COMMENTED' },
  author: REVIEWER,
});

const connection = (nodes: unknown[]) => ({
  pageInfo: { hasPreviousPage: false, startCursor: null, hasNextPage: false, endCursor: null },
  nodes,
});

function pull(s: State) {
  const opinions = reviewed(s) ? [{ id: 'PRR_1', state: 'COMMENTED', author: REVIEWER }] : [];

  return {
    number: NUMBER,
    title: TITLE,
    url: PR_URL,
    state: s.merged ? 'MERGED' : 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    reviewDecision: 'REVIEW_REQUIRED',
    headRefOid: s.head,
    headRefName: BRANCH,
    autoMergeRequest: null,
    headRepository: { nameWithOwner: PROJECT },
    baseRepository: { nameWithOwner: PROJECT },
    baseRefName: 'main',
    updatedAt: now,
    author: VIEWER,
    reviewThreads: connection(reviewed(s) ? [{ isResolved: false }] : []),
    reviewRequests: connection(reviewed(s) ? [] : [{ requestedReviewer: REVIEWER }]),
    latestReviews: { nodes: opinions },
    latestOpinionatedReviews: connection(opinions),
    copilotReviews: { nodes: [] },
    commits: {
      nodes: [{ commit: { statusCheckRollup: { contexts: connection(checks(s)) } } }],
    },
  };
}

function details(ids: string[], s: State) {
  const nodes = ids.map((id) => {
    if (!reviewed(s)) return null;
    if (id === 'PRR_1') return { __typename: 'PullRequestReview', ...review(s) };

    if (id === 'PRRC_1') {
      return {
        __typename: 'PullRequestReviewComment',
        id,
        url: INLINE_URL,
        body: INLINE_BODY,
        path: 'hello.sh',
        line: 2,
        originalLine: 2,
        diffHunk: DIFF_HUNK,
        author: REVIEWER,
        pullRequestReview: { state: 'COMMENTED' },
        replyTo: null,
      };
    }

    return null;
  });

  return { nodes };
}

const notFound = (data: unknown, message: string) => {
  out({ data, errors: [{ type: 'NOT_FOUND', message }] });
  process.exit(1);
};

function graphql(query: string, vars: Record<string, string | number>) {
  if (vars.owner !== undefined && (vars.owner !== OWNER || vars.repo !== REPO)) {
    notFound(
      { repository: null },
      `Could not resolve to a Repository with the name '${vars.owner}/${vars.repo}'.`,
    );
  }

  const ours = vars.number === undefined || Number(vars.number) === NUMBER;
  const missingPull = () =>
    notFound({ repository: { pullRequest: null } }, 'Could not resolve to a PullRequest.');

  if (query.includes('nodes(ids:')) {
    const ids = JSON.parse(/nodes\(ids: (\[[^\]]*\])/.exec(query)?.[1] ?? '[]') as string[];

    return details(ids, state);
  }

  if (query.includes('pr0:pullRequest')) {
    const repository: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(vars)) {
      if (!/^n\d+$/.test(key)) continue;
      repository[`pr${key.slice(1)}`] =
        Number(value) === NUMBER
          ? {
              number: NUMBER,
              title: TITLE,
              url: PR_URL,
              state: state.merged ? 'MERGED' : 'OPEN',
              baseRepository: { nameWithOwner: PROJECT },
            }
          : null;
    }

    return { repository };
  }

  if (query.includes('i0:issue')) {
    const repository: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(vars)) {
      if (!/^n\d+$/.test(key)) continue;
      repository[`i${key.slice(1)}`] =
        Number(value) === ISSUE
          ? { number: ISSUE, state: state.merged ? 'CLOSED' : 'OPEN', url: ISSUE_URL }
          : null;
    }

    return { repository };
  }

  if (query.includes('reviewThreads(last: 100')) {
    if (!ours) missingPull();
    const threads = reviewed(state)
      ? [{ id: 'PRRT_1', isResolved: false, comments: connection([inline(state)]) }]
      : [];

    return {
      viewer: { id: VIEWER.id },
      repository: { pullRequest: { reviewThreads: connection(threads) } },
    };
  }

  if (query.includes('reviews(last: 100')) {
    if (!ours) missingPull();
    return {
      viewer: { id: VIEWER.id },
      repository: { pullRequest: { reviews: connection(reviewed(state) ? [review(state)] : []) } },
    };
  }

  if (query.includes('comments(last: 100')) {
    if (!ours) missingPull();
    return { viewer: { id: VIEWER.id }, repository: { pullRequest: { comments: connection([]) } } };
  }

  if (query.includes('branchProtectionRule')) {
    return {
      repository: {
        ref: {
          branchProtectionRule: null,
          rules: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
        },
      },
    };
  }

  if (query.includes('orderBy:{field:UPDATED_AT')) {
    const nodes =
      vars.branch === BRANCH && open(state)
        ? [{ number: NUMBER, updatedAt: now, headRepository: { nameWithOwner: PROJECT } }]
        : [];

    return { repository: { pullRequests: { nodes } } };
  }

  if (query.includes('pullRequests(first:100')) {
    const nodes = vars.branch === BRANCH && open(state) ? [pull(state)] : [];

    return {
      repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } },
    };
  }

  if (/pullRequest\(number:\$number\)\s*\{\s*headRefName\s*\}/.test(query)) {
    if (!ours) missingPull();
    return { repository: { pullRequest: { headRefName: BRANCH } } };
  }

  if (query.includes('latestOpinionatedReviews(first:100)')) {
    if (!ours) missingPull();
    return { repository: { pullRequest: pull(state) } };
  }

  if (query.includes('issue(number:')) {
    if (Number(vars.number) !== ISSUE) {
      notFound({ repository: { issue: null } }, 'Could not resolve to an Issue.');
    }

    return { repository: { issue: { state: state.merged ? 'CLOSED' : 'OPEN', url: ISSUE_URL } } };
  }

  if (query.includes('viewer')) return { viewer: { id: VIEWER.id, login: VIEWER.login } };

  return fail(`fake gh: unsupported GraphQL query:\n${query}`);
}

function parseApi(rest: string[]) {
  const vars: Record<string, string | number> = {};
  let query = '';
  const positional: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];

    switch (arg) {
      case '--hostname':
        i++;
        break;
      case '-f':
      case '-F':
      case '--raw-field':
      case '--field': {
        const [key, ...value] = rest[++i].split('=');
        const joined = value.join('=');

        if (key === 'query') query = joined;
        else vars[key] = arg === '-F' || arg === '--field' ? Number(joined) : joined;
        break;
      }

      default:
        positional.push(arg);
    }
  }

  return { query, vars, positional };
}

const prJSON = (fields: string[]) => {
  const all: Record<string, unknown> = {
    number: NUMBER,
    title: TITLE,
    url: PR_URL,
    state: state.merged ? 'MERGED' : 'OPEN',
    headRefName: BRANCH,
    baseRefName: 'main',
    author: { login: VIEWER.login },
    body: 'Lets `hello.sh` greet whoever is named on the command line.',
    isDraft: false,
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    headRefOid: state.head,
    statusCheckRollup: checks(state).map(({ name, status, conclusion, detailsUrl }) => ({
      name,
      status,
      conclusion,
      detailsUrl,
    })),
    reviews: reviewed(state)
      ? [{ author: { login: REVIEWER.login }, state: 'COMMENTED', body: REVIEW_BODY }]
      : [],
    comments: [],
    files: [{ path: 'hello.sh', additions: 1, deletions: 1 }],
  };

  return Object.fromEntries(fields.map((field) => [field, all[field]]));
};

function checkResult(conclusion: string | null) {
  switch (conclusion) {
    case null:
      return 'pending';
    case 'FAILURE':
      return 'fail';
    default:
      return 'pass';
  }
}

const reviewText = () =>
  reviewed(state)
    ? `\n\n${REVIEWER.login} commented:\n${REVIEW_BODY}\n\nhello.sh:2\n${INLINE_BODY}`
    : '';

function cli() {
  const [command, sub, ...rest] = args;
  const jsonIndex = rest.indexOf('--json');
  const fields = jsonIndex >= 0 ? rest[jsonIndex + 1].split(',') : undefined;

  switch (`${command} ${sub}`) {
    case 'auth status':
      return text(`github.com\n  ✓ Logged in to github.com account ${VIEWER.login}`);
    case 'auth token':
      return text('gho_demo');
    case 'issue view':
      if (rest[0] === String(ISSUE)) {
        if (fields) {
          const issue: Record<string, unknown> = {
            number: ISSUE,
            title: ISSUE_TITLE,
            url: ISSUE_URL,
            state: state.merged ? 'CLOSED' : 'OPEN',
            body: 'hello.sh always greets the World. Let it greet whoever is named.',
          };

          return out(Object.fromEntries(fields.map((field) => [field, issue[field]])));
        }

        return text(
          `${ISSUE_TITLE} #${ISSUE}\n${state.merged ? 'Closed' : 'Open'} • ${VIEWER.login} opened\n\nhello.sh always greets the World. Let it greet whoever is named.`,
        );
      }

    // A PR number also names the PR in `gh issue view`.
    // falls through
    case 'pr view':
      if (fields) return out(prJSON(fields));

      return text(
        `${TITLE} #${NUMBER}\n${state.merged ? 'Merged' : 'Open'} • ${VIEWER.login} wants to merge 1 commit into main from ${BRANCH}\n\nLets \`hello.sh\` greet whoever is named on the command line.${reviewText()}\n\nView this pull request on GitHub: ${PR_URL}`,
      );
    case 'pr diff':
      return text(`diff --git a/hello.sh b/hello.sh\n--- a/hello.sh\n+++ b/hello.sh\n${DIFF_HUNK}`);
    case 'pr checks':
      return text(
        checks(state)
          .map(
            (check) => `${check.name}\t${checkResult(check.conclusion)}\t12s\t${check.detailsUrl}`,
          )
          .join('\n'),
      );
    case 'pr list':
      return text(`#${NUMBER}\t${TITLE}\t${BRANCH}\t${state.merged ? 'MERGED' : 'OPEN'}`);
    case 'run list':
      return text(
        `${state.ci === 'failure' ? 'X' : '✓'}  ${TITLE}  CI  ${BRANCH}  pull_request  ${RUN_ID}`,
      );
    case 'run view':
      if (rest.includes('--log-failed') || rest.includes('--log')) return text(LOG);

      return text(
        `X ${BRANCH} CI · ${RUN_ID}\n\nJOBS\n✓ lint in 8s (ID 2000)\nX test in 12s (ID ${JOB_ID})\n\nTo see the failed logs, run gh run view ${RUN_ID} --log-failed`,
      );
    default:
      return fail(`fake gh: unsupported command: gh ${args.join(' ')}`);
  }
}

function api() {
  const { query, vars, positional } = parseApi(args.slice(1));
  const path = positional[0] ?? '';

  if (path === 'graphql') return out({ data: graphql(query, vars) });

  const user = /^users\/([^/]+)$/.exec(path);

  if (user) {
    const login = decodeURIComponent(user[1]);
    const known = [VIEWER, REVIEWER].find((account) => account.login === login);

    if (!known) fail('gh: Not Found (HTTP 404)');
    return out({ login: known?.login, node_id: known?.id });
  }

  if (path.endsWith('/logs')) return text(LOG);
  if (path === 'user') return out({ login: VIEWER.login, node_id: VIEWER.id });

  if (path.endsWith(`/pulls/${NUMBER}/comments`)) {
    return out(
      reviewed(state)
        ? [
            {
              user: { login: REVIEWER.login },
              path: 'hello.sh',
              line: 2,
              body: INLINE_BODY,
              html_url: INLINE_URL,
            },
          ]
        : [],
    );
  }

  if (path.endsWith(`/pulls/${NUMBER}/reviews`)) {
    return out(
      reviewed(state)
        ? [{ user: { login: REVIEWER.login }, state: 'COMMENTED', body: REVIEW_BODY }]
        : [],
    );
  }

  if (path.endsWith(`/pulls/${NUMBER}`))
    return out({
      number: NUMBER,
      title: TITLE,
      html_url: PR_URL,
      state: state.merged ? 'closed' : 'open',
      merged: state.merged,
      head: { ref: BRANCH, sha: state.head },
    });

  return fail(`gh: Not Found (HTTP 404): ${path}`);
}

// forgekeeper's own lookups go through `gh api graphql`; anything else comes from the agent.
const internal =
  args[0] === 'api' && (args.includes('graphql') || /^users\//.test(args.at(-1) ?? ''));

if (!internal) logCommand(['gh', ...args]);
if (args[0] === 'api') api();
else cli();
