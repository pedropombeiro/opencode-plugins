// Draws the OSC 9;4 progress reports found in a `script` log the way a terminal tab would, because
// the xterm.js terminal that VHS records doesn't render them. Usage: bun osc-monitor.ts <log>
import { openSync, readSync } from 'node:fs';

const log = process.argv[2];

if (!log) throw new Error('usage: osc-monitor.ts <log>');

type State = { code: string; label: string; color: string };
const STATES: Record<string, State> = {
  '0': { code: '0', label: 'idle: progress cleared', color: '90' },
  '2': { code: '2', label: 'error', color: '31' },
  '3': { code: '3', label: 'busy: indeterminate', color: '36' },
  '4': { code: '4', label: 'waiting for input: paused at 50%', color: '33' },
};
const WIDTH = 24;

let state: State = STATES['0']!;
let tick = 0;
const history: string[] = [];

function bar(): string {
  switch (state.code) {
    case '3': {
      const span = WIDTH - 6;
      const pos = Math.abs((tick % (span * 2)) - span);

      return ' '.repeat(pos) + '█'.repeat(6) + ' '.repeat(WIDTH - 6 - pos);
    }

    case '4':
      return '█'.repeat(WIDTH / 2) + '░'.repeat(WIDTH / 2);
    case '2':
      return '█'.repeat(WIDTH);
    default:
      return ' '.repeat(WIDTH);
  }
}

function render(): void {
  const lines = [
    `  \x1b[1m▍ opencode\x1b[0m  \x1b[${state.color}m▕${bar()}▏\x1b[0m  ${state.label}`,
    '',
    ...history.slice(-3).map((line) => `  \x1b[90m${line}\x1b[0m`),
  ];

  process.stdout.write(`\x1b[H\x1b[2J${lines.join('\n')}`);
}

const fd = openSync(log, 'r');
const buffer = Buffer.alloc(65536);
let pending = '';

process.stdout.write('\x1b[?25l');
setInterval(() => {
  let read: number;

  while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
    pending += buffer.toString('latin1', 0, read);
  }

  for (const match of pending.matchAll(/\]9;4;(\d)(?:;(\d+))?/g)) {
    const next = STATES[match[1]!];

    if (!next || next.code === state.code) continue;
    state = next;
    const time = new Date().toTimeString().slice(0, 8);

    history.push(`${time}  ESC]9;4;${match[1]}${match[2] ? `;${match[2]}` : ''}  ${next.label}`);
  }

  pending = pending.slice(-32);
  tick += 1;
  render();
}, 80);
