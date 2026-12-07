import { expect, test } from 'bun:test';
import { diagnosisKey, diagnosisText, type Diagnosis } from './diagnosis';

const cases: [Diagnosis, string, string][] = [
  [{ kind: 'model', from: 'a/x', to: 'a/y' }, 'The model changed from a/x to a/y.', 'model:a/y'],
  [
    { kind: 'tools', added: ['a'], removed: ['b', 'c'], changed: ['d'], reordered: true },
    'The tools changed: added `a`; removed `b`, `c`; changed `d`.',
    'tools:+a-b,c~d',
  ],
  [
    { kind: 'tools', added: [], removed: [], changed: [], reordered: true },
    'The tool order changed.',
    'tools:+-~',
  ],
  [
    { kind: 'system', change: 'changed', index: 1, sources: ['core/date'] },
    'The system prompt changed (instructions from `core/date`).',
    'system:changed:core/date',
  ],
  [
    { kind: 'system', change: 'added', index: 2, sources: [] },
    'A system prompt part was added.',
    'system:added:2',
  ],
  [
    { kind: 'system', change: 'removed', index: 2, sources: [] },
    'A system prompt part was removed.',
    'system:removed:2',
  ],
  [
    { kind: 'message', change: 'changed', index: 3, count: 10, role: 'user' },
    'An earlier message changed: message 4 of 10 (user).',
    'message:changed',
  ],
  [
    { kind: 'message', change: 'removed', index: 3, count: 3 },
    'Earlier messages were removed from the request.',
    'message:removed',
  ],
  [
    { kind: 'none' },
    "OpenCode sent the same prefix, so the provider dropped the cache, or something changed the request after OpenCode's hooks.",
    'none',
  ],
];

test.each(cases)('describes %o', (diagnosis, text, key) => {
  expect(diagnosisText(diagnosis)).toBe(text);
  expect(diagnosisKey(diagnosis)).toBe(key);
});
