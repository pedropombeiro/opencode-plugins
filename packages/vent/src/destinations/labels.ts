import { sanitizeRemote, type GitHubDestination, type GitLabDestination } from '../options.ts';
import type { VentInput } from './types.ts';

type IssueDestination = GitHubDestination | GitLabDestination;

/**
 * Derives the `repo::<name>` scope label from the checkout remote, when the
 * destination's label scheme allows the `repo::` prefix. Returns the label only
 * when the derived repository name (or `*`) is a listed allowed value, so
 * prefix-only schemes without `repo::` in `allowed` stay unaffected.
 *
 * Checkouts without a remote (local-only repositories) fall back to the main
 * checkout's directory name.
 */
export function repoScopeLabel(
  destination: IssueDestination,
  remote: string | undefined,
  directoryName?: string,
): string | undefined {
  const values = destination.allowedLabelPrefixes?.['repo::'];

  if (!values) return undefined;

  const sanitized = remote ? sanitizeRemote(remote) : undefined;
  const name = sanitized ? sanitized.slice(sanitized.lastIndexOf('/') + 1) : directoryName;

  if (!name) return undefined;
  if (!values.includes('*') && !values.includes(name)) return undefined;

  return `repo::${name}`;
}

export function mergeLabels(
  base: readonly string[],
  extra: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];

  for (const label of [...base, ...(extra ?? [])]) {
    const trimmed = label.trim();

    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }

  return merged;
}

function splitLabel(label: string, prefix: string): string | undefined {
  if (!label.startsWith(prefix)) return undefined;

  return label.slice(prefix.length);
}

function isLabelAllowed(
  label: string,
  destination: IssueDestination,
  allowed: Record<string, string[]> | undefined,
): boolean {
  const always = destination.labels;

  if (always.includes(label)) return true;
  if (!allowed) return true;

  for (const [prefix, values] of Object.entries(allowed)) {
    const rest = splitLabel(label, prefix);

    if (rest === undefined || rest === '') continue;
    if (values.includes('*') || values.includes(rest)) return true;
  }

  return false;
}

function describeLabelScheme(destination: IssueDestination): string {
  const allowed = destination.allowedLabelPrefixes;

  if (!allowed || Object.keys(allowed).length === 0) return '';

  const entries = Object.entries(allowed).map(([prefix, values]) =>
    values.includes('*') ? prefix : `${prefix}<${values.join('|')}>`,
  );

  return ` Allowed prefixes: ${entries.join(', ')}.`;
}

/**
 * Builds the label list for issue creation (and `onClosedMatch: "create"`).
 * Runs after the match lookups, right before the creation request. Applies the
 * destination's `categoryLabelPrefix` to `input.category`, then validates the
 * scoped category and the caller labels against `allowedLabelPrefixes`.
 * Config-owned labels (`labels` on the destination) are trusted and never
 * validated.
 */
export function buildCreationLabels(
  destinationName: string,
  destination: IssueDestination,
  input: Pick<VentInput, 'category' | 'labels'>,
): string[] {
  const scopedCategory =
    input.category && destination.categoryLabelPrefix
      ? `${destination.categoryLabelPrefix}${input.category}`
      : input.category;

  const callerLabels = [...(scopedCategory ? [scopedCategory] : []), ...(input.labels ?? [])]
    .map((label) => label.trim())
    .filter(Boolean);

  for (const label of callerLabels) {
    if (!isLabelAllowed(label, destination, destination.allowedLabelPrefixes)) {
      throw new Error(
        `Label "${label}" is outside the label scheme of destination "${destinationName}".${describeLabelScheme(destination)}`,
      );
    }
  }

  return mergeLabels(destination.labels, callerLabels);
}
