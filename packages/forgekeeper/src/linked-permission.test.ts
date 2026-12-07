import { expect, test } from 'bun:test';
import { linkedPermissionDenial } from './linked-permission';

test('lists checked shell commands without echoing arguments', () => {
  const message = linkedPermissionDenial('shell', [
    'set -o pipefail',
    'glab api projects/1/jobs/2/trace',
    'rg --color never -e failed',
  ]);

  expect(message).toContain('Shell commands checked: set, glab, rg.');
  expect(message).not.toContain('pipefail');
  expect(message).not.toContain('projects/1');
});

test('deduplicates repeated commands and omits unrecognized command text', () => {
  const message = linkedPermissionDenial('shell', [
    'OPTION=fixture-value glab api user',
    ...Array<string>(7).fill('rg failed'),
    'awk {print}',
  ]);

  expect(message).toContain('Shell commands checked: (unrecognized command), rg, awk.');
  expect(message).not.toContain('fixture-value');
  expect(message).not.toContain('…');
});

test('limits the number of distinct command names', () => {
  const eight = [
    'set -e',
    'git status',
    'glab mr view',
    'rg a',
    'sed p',
    'cut -f1',
    'sort',
    'uniq',
  ];
  const atLimit = linkedPermissionDenial('shell', [...eight, 'rg b']);

  expect(atLimit).toContain('Shell commands checked: set, git, glab, rg, sed, cut, sort, uniq.');
  expect(atLimit).not.toContain('…');

  const overLimit = linkedPermissionDenial('shell', [...eight, 'awk {print}']);

  expect(overLimit).toContain(
    'Shell commands checked: set, git, glab, rg, sed, cut, sort, uniq, ….',
  );
  expect(overLimit).not.toContain('awk');
});

test('keeps the generic denial for other permission actions and empty resource lists', () => {
  const message = linkedPermissionDenial('read', ['/private/path']);

  expect(message).toContain('without interactive permission prompts');
  expect(message).not.toContain('/private/path');
  expect(linkedPermissionDenial('shell', [])).toBe(message);
});
