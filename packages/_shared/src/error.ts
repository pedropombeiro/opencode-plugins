export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;

  if (error && typeof error === 'object') {
    if ('message' in error && typeof error.message === 'string') return error.message;

    try {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- checks for a custom toString() before JSON fallback
      const text = String(error);

      if (text !== '[object Object]') return text;
    } catch {
      // Ignore objects without a string coercion (such as Object.create(null)).
    }

    try {
      const json = JSON.stringify(error);

      if (typeof json === 'string') return json;
    } catch {
      // Fall back for unserializable values (such as circular references).
    }

    return 'Unknown error';
  }

  try {
    return String(error);
  } catch {
    return 'Unknown error';
  }
}

// Describes an error for a notice. A failure that carries no message would
// render an empty reason, so the description falls back to the shape of the
// value: its type name, tag, RPC type, and own keys.
export function errorDetail(error: unknown): string {
  const message = errorMessage(error);

  if (message && message !== 'Unknown error') return message;

  const parts: string[] = [];

  if (error instanceof Error) {
    parts.push(`${error.constructor?.name || 'Error'} with no message`);
  } else if (typeof error === 'string') {
    parts.push('empty string');
  } else {
    // Only objects reach here without a usable message, including values
    // whose string and JSON forms both fail, such as circular references.
    const name =
      error && typeof error === 'object'
        ? (error as { constructor?: { name?: string } }).constructor?.name
        : undefined;

    parts.push(name ? `${name} with no message` : 'object with no message');
  }

  if (error && typeof error === 'object') {
    const tagged = error as { _tag?: unknown; type?: unknown };

    if (typeof tagged._tag === 'string') parts.push(`tag=${tagged._tag}`);
    if (typeof tagged.type === 'string') parts.push(`type=${tagged.type}`);

    const keys = Object.keys(error).filter(
      (key) => !['message', 'stack', '_tag', 'type'].includes(key),
    );

    if (keys.length) parts.push(keys.join(', '));
  }

  return parts.join('; ');
}
