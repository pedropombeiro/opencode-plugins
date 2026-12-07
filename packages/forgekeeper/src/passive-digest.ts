import { feedbackLinks, isLifecycle, type FeedbackItem, type InboxState } from './feedback-inbox';
import type { Delivery } from './options';

const LIMIT = 4096;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// Only receipts from the new passive delivery path qualify. A legacy receipt
// may already have queued a notice; an inbox item alone doesn't imply delivery.
export function passiveDigest(state: InboxState, sessionID: string, delivery: Delivery) {
  if (state.paused) return;

  const items = state.items.filter(
    (item) =>
      item.sessionID === sessionID &&
      !item.read &&
      !item.waitingForReviewer &&
      item.passiveContext &&
      (isLifecycle(item) ? delivery.lifecycle : delivery.reviews) !== 'inbox' &&
      (!item.automation ||
        item.automation.state === 'skipped' ||
        item.automation.state === 'failed'),
  );

  if (!items.length) return;

  const groups = new Map<string, FeedbackItem[]>();

  for (const item of items.sort((a, b) => b.at - a.at)) {
    const group = groups.get(item.url) ?? [];

    group.push(item);
    groups.set(item.url, group);
  }

  const lines = [
    `Forgekeeper: ${count(items.length, 'unread update')} across ${count(groups.size, 'target')}. Use only if relevant to the user's request. No acknowledgement or action is requested.`,
  ];
  let targets = 0;
  let omitted = 0;
  // Reserve room for both overflow counts. Never truncate a link or identity.
  const add = (line: string) => {
    if (Buffer.byteLength([...lines, line].join('\n')) > LIMIT - 100) return false;

    lines.push(line);
    return true;
  };

  for (const [url, group] of groups) {
    const links = new Set(
      group.flatMap((item) => feedbackLinks(item)).filter((link) => link !== url),
    );
    const comments = new Set(
      group.filter((item) => !item.kind).flatMap((item) => item.commentIDs ?? []),
    );
    const kinds = [...new Set(group.map((item) => item.kind ?? 'review'))];

    if (
      targets >= 5 ||
      !feedbackLinks({ url, links: [] }).length ||
      !add(
        `${url}: ${count(group.length, 'update')} (${kinds.join(', ')}; ${count(comments.size, 'identified review comment')})`,
      )
    ) {
      omitted += links.size;
      continue;
    }

    targets++;
    let shown = 0;

    for (const link of links) {
      if (shown < 2 && add(link)) shown++;
    }

    omitted += links.size - shown;
  }

  if (targets < groups.size || omitted)
    lines.push(
      `Omitted: ${count(groups.size - targets, 'target')}, ${count(omitted, 'detail link')}.`,
    );
  return lines.join('\n');
}
