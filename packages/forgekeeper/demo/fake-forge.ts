// The fictional pull request behind the forgekeeper demos, shared by fake-gh.ts and
// mock-github.ts. The state file holds what has happened on it so far.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

export const HOST = 'github.com';
export const OWNER = 'demo-org';
export const REPO = 'greeter';
export const PROJECT = `${OWNER}/${REPO}`;
export const NUMBER = 42;
export const ISSUE = 17;
export const ISSUE_TITLE = 'Greet people by name';
export const ISSUE_URL = `https://${HOST}/${PROJECT}/issues/${ISSUE}`;
// Forgekeeper links the issue in the branch name to the PR.
export const BRANCH = `${ISSUE}-greet-by-name`;
export const TITLE = 'feat: greet people by name';
export const PR_URL = `https://${HOST}/${PROJECT}/pull/${NUMBER}`;
export const RUN_ID = 1001;
export const JOB_ID = 2001;
export const JOB_URL = `https://${HOST}/${PROJECT}/actions/runs/${RUN_ID}/job/${JOB_ID}`;

export const VIEWER = { __typename: 'User', login: 'demo-user', id: 'U_demo' };
export const REVIEWER = { __typename: 'User', login: 'alice', id: 'U_alice' };

export const REVIEW_BODY = 'Nice start! One edge case before this can merge.';
export const INLINE_BODY =
  'Running `./hello.sh` without a name prints `Hello, !`. Default to `World` when no name is given.';

export type CI = 'running' | 'success' | 'failure';

export interface State {
  head: string;
  ci: CI;
  // ISO time of the review, backdated past forgekeeper's four-minute settle time.
  reviewAt?: string;
  merged: boolean;
}

const statePath = () => {
  const path = process.env.FAKE_GH_STATE;

  if (!path) throw new Error('FAKE_GH_STATE is not set');
  return path;
};

export const readState = (): State => JSON.parse(readFileSync(statePath(), 'utf8')) as State;

export function updateState(change: Partial<State>): State {
  const next = { ...readState(), ...change };

  writeFileSync(statePath(), JSON.stringify(next));
  return next;
}

// Commands the agent runs show up in the mock GitHub pane.
export function logCommand(args: string[]) {
  const path = process.env.FAKE_GH_LOG;

  if (path) appendFileSync(path, `${args.join(' ')}\n`);
}
