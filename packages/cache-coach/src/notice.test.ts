import { expect, test } from 'bun:test';
import { NOTICE_TEXT, withoutNotices } from './notice';

const text = (role: string, value: string) => ({ role, content: [{ type: 'text', text: value }] });

test('removes only the notices', () => {
  const messages = [
    text('user', 'Fix the bug'),
    text('assistant', 'Done'),
    text('user', NOTICE_TEXT),
    text('assistant', NOTICE_TEXT),
    { role: 'user', content: [{ type: 'text', text: NOTICE_TEXT }, { type: 'file' }] },
    text('user', 'Thanks'),
  ];

  expect(withoutNotices(messages)).toEqual([
    messages[0],
    messages[1],
    messages[3],
    messages[4],
    messages[5],
  ]);
});

test('keeps a trailing notice when removing it would leave a model turn last', () => {
  const messages = [
    text('user', 'Fix the bug'),
    text('assistant', 'Done'),
    text('user', NOTICE_TEXT),
  ];

  expect(withoutNotices(messages)).toEqual(messages);
});

test('keeps only the final trailing notice when several sit after an assistant turn', () => {
  const first = text('user', NOTICE_TEXT);
  const second = text('user', NOTICE_TEXT);
  const messages = [text('user', 'Fix the bug'), text('assistant', 'Done'), first, second];

  expect(withoutNotices(messages)).toEqual([messages[0], messages[1], second]);
});

test('keeps a sole notice rather than returning an empty message list', () => {
  const messages = [text('user', NOTICE_TEXT)];

  expect(withoutNotices(messages)).toEqual(messages);
});

test('removes a trailing notice when another user message precedes it', () => {
  const messages = [
    text('user', 'Fix the bug'),
    text('assistant', 'Done'),
    text('user', 'System instructions updated'),
    text('user', NOTICE_TEXT),
  ];

  expect(withoutNotices(messages)).toEqual(messages.slice(0, 3));
});
