const LINKED_DENIAL =
  'Forgekeeper linked sessions run in the background without interactive permission prompts.';
const NEXT_STEP =
  'Use allowed tools or commands, or report what needs to be run so the owning session can handle it with the user.';
const MAX_COMMANDS = 8;

export function linkedPermissionDenial(action: string, resources: readonly string[]): string {
  if (action !== 'shell') return `${LINKED_DENIAL} ${NEXT_STEP}`;

  // The hook gets the entire set of checked segments, not a decision per segment.
  // Omit arguments: they may contain credentials or other sensitive values.
  const commands = new Set<string>();
  let truncated = false;

  for (const resource of resources) {
    const match = /^([\w-]{1,40})(?:\s|$)/.exec(resource);
    const command = match?.[1] ?? '(unrecognized command)';

    if (commands.has(command)) continue;
    if (commands.size >= MAX_COMMANDS) {
      truncated = true;
      break;
    }

    commands.add(command);
  }

  const displayed = [...commands].join(', ');
  const remaining = truncated ? ', …' : '';
  const detail = displayed ? ` Shell commands checked: ${displayed}${remaining}.` : '';

  return `${LINKED_DENIAL}${detail} ${NEXT_STEP}`;
}
