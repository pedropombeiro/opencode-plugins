import type { WaitingDetail } from '../../_shared/src/index.ts';

export const OSC_7501_APP = 'opencode';
export const OSC_7501_MAX_MSG_BYTES = 200;

const OSC_7501_SPEC_MAX_MSG_BYTES = 2048;

export type Osc7501BlockedKind = 'permission' | 'question';

export type Osc7501Status =
  | { state: 'working' }
  | { state: 'blocked'; kind: Osc7501BlockedKind; msg?: string }
  | { state: 'done' }
  | { state: 'error' }
  | { state: 'idle' }
  | { state: 'clear' };

function isControlCodePoint(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
}

export function sanitizeOsc7501Message(
  text: string,
  maxBytes = OSC_7501_MAX_MSG_BYTES,
): string | undefined {
  const limit = Math.min(maxBytes, OSC_7501_SPEC_MAX_MSG_BYTES);
  let cleaned = '';
  let bytes = 0;
  let pendingSpace = false;

  for (const char of text) {
    const codePoint = char.codePointAt(0)!;

    if (isControlCodePoint(codePoint) || char === ' ') {
      if (cleaned.length > 0) pendingSpace = true;
      continue;
    }

    const prefix = pendingSpace ? ' ' : '';
    const nextBytes = (pendingSpace ? 1 : 0) + Buffer.byteLength(char, 'utf8');

    if (bytes + nextBytes > limit) break;

    cleaned += prefix + char;
    bytes += nextBytes;
    pendingSpace = false;
  }

  return cleaned.length > 0 ? cleaned : undefined;
}

export function waitingDetailMessage(detail: WaitingDetail): string | undefined {
  const candidates = [detail.title, detail.questions?.[0]?.header, detail.questions?.[0]?.question];

  for (const candidate of candidates) {
    if (!candidate) continue;

    const sanitized = sanitizeOsc7501Message(candidate);

    if (sanitized) return sanitized;
  }

  return undefined;
}

export function blockedStatus(detail: WaitingDetail): Extract<Osc7501Status, { state: 'blocked' }> {
  const msg = waitingDetailMessage(detail);

  return msg
    ? { state: 'blocked', kind: detail.reason, msg }
    : { state: 'blocked', kind: detail.reason };
}

export function formatOsc7501Pairs(status: Osc7501Status): string {
  switch (status.state) {
    case 'clear':
      return 'state=clear';
    case 'blocked': {
      const pairs = ['state=blocked', `kind=${status.kind}`, `app=${OSC_7501_APP}`];
      const msg = status.msg ? sanitizeOsc7501Message(status.msg) : undefined;

      if (msg) pairs.push(`msg=${Buffer.from(msg, 'utf8').toString('base64')}`);
      return pairs.join(':');
    }

    case 'working':
    case 'done':
    case 'error':
    case 'idle':
      return `state=${status.state}:app=${OSC_7501_APP}`;
  }
}

export function formatOsc7501(status: Osc7501Status): string {
  return `\x1b]7501;${formatOsc7501Pairs(status)}\x1b\\`;
}
