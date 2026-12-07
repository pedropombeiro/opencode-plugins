// The bottom pane of the forgekeeper demos: a simulated GitHub for the fictional pull request in
// fake-forge.ts. Press a number to make something happen on the PR. The pane also lists the gh
// commands the agent runs against the fake gh CLI (fake-gh.ts).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PROJECT, NUMBER, REVIEWER, TITLE, readState, updateState } from './fake-forge';

// Back-date the review past forgekeeper's four-minute settle time, so it's delivered at once.
const SETTLED_AGO = 6 * 60_000;
const logPath = process.env.FAKE_GH_LOG ?? '';

if (logPath && !existsSync(logPath)) writeFileSync(logPath, '');
let logged = 0;

const ACTIONS: Record<string, { label: string; run: () => string }> = {
  '1': {
    label: `@${REVIEWER.login} reviews`,
    run: () => {
      updateState({ reviewAt: new Date(Date.now() - SETTLED_AGO).toISOString() });
      return `\x1b[33m@${REVIEWER.login}\x1b[0m commented on hello.sh`;
    },
  },
  '2': {
    label: 'CI fails',
    run: () => {
      updateState({ ci: 'failure' });
      return '\x1b[31m✗ CI\x1b[0m test failed';
    },
  },
  '3': {
    label: 'merge',
    run: () => {
      updateState({ merged: true });
      return `\x1b[35m⇄ merged\x1b[0m #${NUMBER} into main`;
    },
  },
};

const menu = Object.entries(ACTIONS)
  .map(([key, action]) => `\x1b[1m${key}\x1b[0m ${action.label}`)
  .join('  ');

process.stdout.write(
  `\x1b[2J\x1b[H\x1b[1m${PROJECT}#${NUMBER}\x1b[0m ${TITLE}  \x1b[90m(simulated)\x1b[0m\n${menu}\n`,
);

const ciLabel = () => {
  const { ci } = readState();

  return { running: 'CI running', success: 'CI passed', failure: 'CI failed' }[ci];
};

process.stdout.write(`\x1b[90m${ciLabel()}\x1b[0m\n`);

process.stdin.setRawMode?.(true);
process.stdin.on('data', (data) => {
  const key = data.toString();

  if (key === '\x03') process.exit(0);
  const action = ACTIONS[key];

  if (action) process.stdout.write(`${action.run()}\n`);
});

setInterval(() => {
  if (!logPath) return;

  const lines = readFileSync(logPath, 'utf8').split('\n').filter(Boolean);

  for (const line of lines.slice(logged)) process.stdout.write(`\x1b[90m$ ${line}\x1b[0m\n`);
  logged = lines.length;
}, 300);
