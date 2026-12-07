export const NOTICE_TEXT = '[cache-coach: a prompt cache notice for the user. Ignore it.]';

interface MessageLike {
  role: string;
  content: readonly unknown[];
}

const isNotice = (message: MessageLike) => {
  if (message.role !== 'user' || message.content.length !== 1) return false;

  const part = message.content[0] as { type?: unknown; text?: unknown } | undefined;

  return part?.type === 'text' && part.text === NOTICE_TEXT;
};

export const withoutNotices = <T extends MessageLike>(messages: readonly T[]): T[] => {
  const filtered = messages.filter((message) => !isNotice(message));
  const last = messages.at(-1);

  // Keep a trailing legacy notice if stripping it would leave the request empty or ending with
  // an assistant turn, which providers such as Vertex AI reject.
  if (last && isNotice(last) && filtered.at(-1)?.role !== 'user') {
    filtered.push(last);
  }

  return filtered;
};
