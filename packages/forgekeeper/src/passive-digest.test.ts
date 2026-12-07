import { expect, test } from 'bun:test';
import type { FeedbackItem } from './feedback-inbox';
import { passiveDigest } from './passive-digest';

const delivery = { reviews: 'passive', lifecycle: 'inbox' } as const;

function update(at: number): FeedbackItem {
  const url = `https://gitlab.com/group/project/-/merge_requests/${at}`;

  return {
    id: String(at),
    at,
    url,
    sessionID: 'one',
    title: 'Private title',
    passiveContext: true,
    links: [url, ...[1, 2, 3].map((n) => `${url}#note_${n}`)],
    commentIDs: ['1', '2', '3'],
  };
}

test('groups updates by recency and counts omitted targets and links', () => {
  const items = Array.from({ length: 7 }, (_, n) => update(n));

  items.push({ ...items[6], id: 'another' });
  const digest = passiveDigest({ items, paused: false }, 'one', delivery)!;

  expect(digest).toContain('8 unread updates across 7 targets');
  expect(digest).toContain('2 updates (review; 3 identified review comments)');
  expect(digest).toContain('2 targets, 11 detail links');
  expect(digest).not.toContain(items[0].url);
  expect(digest).not.toContain('#note_3');
  expect(digest).not.toContain('Private title');
});
test('counts oversized links without splitting them or leaking other sessions and sources', () => {
  const item = update(1);

  item.links.unshift(`${item.url}#${'字'.repeat(1400)}`);
  const items: FeedbackItem[] = [
    item,
    { ...update(2), read: true },
    { ...update(3), sessionID: 'two' },
    { ...update(4), kind: 'conflict' },
    { ...update(5), passiveContext: undefined },
    { ...update(6), waitingForReviewer: true },
  ];
  const digest = passiveDigest({ items, paused: false }, 'one', delivery)!;

  expect(digest).toContain('1 unread update across 1 target');
  expect(digest).not.toContain('字');
  expect(Buffer.byteLength(digest)).toBeLessThanOrEqual(4096);
  expect(passiveDigest({ items, paused: true }, 'one', delivery)).toBeUndefined();
});
