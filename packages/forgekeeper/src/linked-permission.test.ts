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

test('omits unrecognized command text and limits the number of names', () => {
  const message = linkedPermissionDenial('shell', [
    'OPTION=fixture-value glab api user',
    ...Array<string>(7).fill('rg failed'),
    'awk {print}',
  ]);
  expect(message).toContain('Shell commands checked: (unrecognized command), rg');
  expect(message).toContain(', ….');
  expect(message).not.toContain('fixture-value');
  expect(message).not.toContain('awk');
});

test('keeps the generic denial for other permission actions and empty resource lists', () => {
  const message = linkedPermissionDenial('read', ['/private/path']);
  expect(message).toContain('without interactive permission prompts');
  expect(message).not.toContain('/private/path');
  expect(linkedPermissionDenial('shell', [])).toBe(message);
});
