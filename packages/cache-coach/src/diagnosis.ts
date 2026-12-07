// What changed in a request's prefix since the session's previous request. The
// server computes it in the `context` hook; the clients only render it.
export type Diagnosis =
  | { kind: 'model'; from: string; to: string }
  | { kind: 'tools'; added: string[]; removed: string[]; changed: string[]; reordered: boolean }
  | {
      kind: 'system';
      change: 'added' | 'removed' | 'changed';
      index: number;
      // Instruction sources that changed, such as `core/date`, when known.
      sources: string[];
    }
  | { kind: 'message'; change: 'removed' | 'changed'; index: number; role?: string; count: number }
  | { kind: 'none' };

const code = (names: readonly string[]) => names.map((name) => `\`${name}\``).join(', ');

function toolsText(diagnosis: Extract<Diagnosis, { kind: 'tools' }>): string {
  const parts = [
    diagnosis.added.length ? `added ${code(diagnosis.added)}` : '',
    diagnosis.removed.length ? `removed ${code(diagnosis.removed)}` : '',
    diagnosis.changed.length ? `changed ${code(diagnosis.changed)}` : '',
  ].filter(Boolean);

  return parts.length ? `The tools changed: ${parts.join('; ')}.` : 'The tool order changed.';
}

function systemText(diagnosis: Extract<Diagnosis, { kind: 'system' }>): string {
  const sources = diagnosis.sources.length ? ` (instructions from ${code(diagnosis.sources)})` : '';

  switch (diagnosis.change) {
    case 'added':
      return `A system prompt part was added${sources}.`;
    case 'removed':
      return `A system prompt part was removed${sources}.`;
    default:
      return `The system prompt changed${sources}.`;
  }
}

function messageText(diagnosis: Extract<Diagnosis, { kind: 'message' }>): string {
  if (diagnosis.change === 'removed') return 'Earlier messages were removed from the request.';

  const role = diagnosis.role ? ` (${diagnosis.role})` : '';

  return `An earlier message changed: message ${diagnosis.index + 1} of ${diagnosis.count}${role}.`;
}

export function diagnosisText(diagnosis: Diagnosis): string {
  switch (diagnosis.kind) {
    case 'model':
      return `The model changed from ${diagnosis.from} to ${diagnosis.to}.`;
    case 'tools':
      return toolsText(diagnosis);
    case 'system':
      return systemText(diagnosis);
    case 'message':
      return messageText(diagnosis);
    default:
      return "OpenCode sent the same prefix, so the provider dropped the cache, or something changed the request after OpenCode's hooks.";
  }
}

// Identifies a cause, so the same cause shows its tip once per session.
export function diagnosisKey(diagnosis: Diagnosis): string {
  switch (diagnosis.kind) {
    case 'model':
      return `model:${diagnosis.to}`;
    case 'tools':
      return `tools:+${diagnosis.added.join(',')}-${diagnosis.removed.join(',')}~${diagnosis.changed.join(',')}`;
    case 'system':
      return `system:${diagnosis.change}:${diagnosis.sources.join(',') || diagnosis.index}`;
    case 'message':
      return `message:${diagnosis.change}`;
    default:
      return 'none';
  }
}
