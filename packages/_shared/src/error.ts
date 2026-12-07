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
