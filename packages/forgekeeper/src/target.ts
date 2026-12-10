import type { ReviewRef } from './forge';
import { parseReference, parseUrl, shortReference, traits } from './forges';
import type { TargetOutput } from './rpc';

// One of a session's explicit targets, as set_session_target stores it.
// `branchIssue` is the issue number in the PR/MR's source branch name, which
// the title shows when no `issueUrl` was given.
// A type alias rather than an interface, so it is assignable to plugin storage's JSON type.
export type Target = {
  url: string;
  issueUrl?: string;
  branchIssue?: string;
};

// The most targets a session can have, so that a runaway call can't make
// every status poll query hundreds of PRs/MRs.
export const MAX_TARGETS = 50;
// A title prefix with more targets lists the first few and counts the rest.
const PREFIX_REFERENCES = 4;

// The heads of a title prefix: one before the active references and one
// before the retired ones, so every prefix reads the same way. An empty mark
// omits its head. The defaults are single-width characters, because wide
// emojis render badly in OpenCode's vertical session tabs.
export type TitleMarks = { active: string; retired: string };
export const DEFAULT_TITLE_MARKS: TitleMarks = { active: '○', retired: '✓' };

// Earlier default marks. Forks can inherit titles with these marks from before
// the defaults changed, so prefix matching still recognizes them.
const LEGACY_TITLE_MARKS: readonly string[] = ['🟡', '✔️'];

interface Reference {
  url: string;
  ref: ReviewRef;
  issue: boolean;
}

const INVALID_URL = 'Use a full HTTP(S) issue, pull request, or merge request URL.';

// Validates a target URL and normalizes it, dropping the query, the fragment,
// and a trailing slash, so equivalent links store the same target.
function parseTargetUrl(value: string): Reference {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error(INVALID_URL);
  }

  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error(INVALID_URL);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/$/, '');
  const parsed = parseReference(url.href);

  if (!parsed) throw new Error('Use a GitHub or GitLab issue, pull request, or merge request URL.');
  return { url: url.href, ...parsed };
}

// Parses a single `target` and its `issue_url`. Undefined means clear all targets.
export function parseTarget(input: unknown): Target | undefined {
  if (
    !input ||
    typeof input !== 'object' ||
    !('target' in input) ||
    typeof input.target !== 'string'
  ) {
    throw new Error('Provide a target URL or "none".');
  }

  const issueUrl = 'issue_url' in input ? input.issue_url : undefined;

  if (input.target === 'none') {
    if (issueUrl !== undefined) throw new Error('Clearing targets does not accept issue_url.');
    return undefined;
  }

  return relate(parseTargetUrl(input.target), issueUrl);
}

function parseIssueUrl(issueUrl: unknown): string {
  if (typeof issueUrl !== 'string') throw new Error('issue_url must be a full issue URL.');
  const issue = parseTargetUrl(issueUrl);

  if (!issue.issue) {
    throw new Error('Only a pull or merge request can have a related issue.');
  }

  return issue.url;
}

// Only a PR/MR can have a related issue.
function relate(target: Reference, issueUrl: unknown): Target {
  if (issueUrl === undefined) return { url: target.url };

  if (target.issue) throw new Error('Only a pull or merge request can have a related issue.');

  return { url: target.url, issueUrl: parseIssueUrl(issueUrl) };
}

export type Operation = 'replace' | 'add' | 'remove' | 'prune';
export type TargetChange =
  | { operation: 'replace' | 'add' | 'remove'; targets: Target[] }
  | { operation: 'none' }
  | { operation: 'prune' };
export type PendingTargetFields = {
  operation?: Exclude<Operation, 'prune'>;
  issue_url?: string;
};

const isSavedOperation = (value: unknown): value is Exclude<Operation, 'prune'> =>
  value === 'replace' || value === 'add' || value === 'remove';

export class DroppedTargetError extends Error {
  readonly saved: PendingTargetFields;

  constructor(message: string, saved: PendingTargetFields) {
    super(message);
    this.name = 'DroppedTargetError';
    this.saved = saved;
  }
}

const OPERATIONS = new Set<unknown>(['replace', 'add', 'remove', 'prune']);

// Keeps the first position of each URL and its last details.
export const dedupeTargets = (targets: readonly Target[]): Target[] => [
  ...new Map(targets.map((target) => [target.url, target])).values(),
];

function effectiveOperation(
  value: Record<string, unknown>,
  saved?: PendingTargetFields,
): Operation {
  if (value.operation !== undefined) return value.operation as Operation;
  if (value.target === 'none') return 'replace';

  return saved?.operation ?? 'replace';
}

function buildPendingTargetFields(value: Record<string, unknown>): PendingTargetFields {
  const next: PendingTargetFields = {};

  if (isSavedOperation(value.operation)) next.operation = value.operation;
  if (value.issue_url !== undefined) next.issue_url = parseIssueUrl(value.issue_url);

  return next;
}

function describeDroppedTarget(
  arrived: readonly string[],
  savedKeys: readonly string[],
): { arrivedNote: string; retryHint: string } {
  if (arrived.length === 0) return { arrivedNote: ', which carried no arguments', retryHint: '' };

  if (savedKeys.length === 0) {
    return { arrivedNote: `; only ${arrived.join(', ')} arrived`, retryHint: '' };
  }

  const verb = savedKeys.length === 1 ? 'was' : 'were';
  const savedSummary =
    savedKeys.length === 1 ? 'the saved value applies' : 'the saved values apply';
  const retryHint = ` (omit ${savedKeys.join(' and ')}; ${savedSummary} automatically)`;

  if (savedKeys.length === arrived.length) {
    return {
      arrivedNote: `; only ${arrived.join(', ')} arrived and ${verb} saved for your retry`,
      retryHint,
    };
  }

  return {
    arrivedNote: `; only ${arrived.join(', ')} arrived (${savedKeys.join(', ')} ${verb} saved for your retry)`,
    retryHint,
  };
}

function targetInputWithSavedIssue(
  value: Record<string, unknown>,
  savedIssueUrl: string | undefined,
): Record<string, unknown> {
  if (!savedIssueUrl || typeof value.target !== 'string' || value.target === 'none') return value;
  if (parseTargetUrl(value.target).issue) return value;

  return { ...value, issue_url: savedIssueUrl };
}

// Parses set_session_target's input: one `target` or several `targets`, and
// how they change the session's current targets. With `targets`, `issue_url`
// relates every one of them, which must all be PRs/MRs, to the same issue.
// `prune` takes no URLs: it drops targets that merged or closed.
export function parseTargetChange(input: unknown, saved?: PendingTargetFields): TargetChange {
  if (!input || typeof input !== 'object')
    throw new Error('Provide a target URL, "none", or a list of targets.');
  const value = input as Record<string, unknown>;
  const operation = effectiveOperation(value, saved);

  if (!OPERATIONS.has(operation))
    throw new Error('operation must be "replace", "add", "remove", or "prune".');

  if (operation === 'prune') {
    if (value.issue_url !== undefined) throw new Error('Pruning does not accept issue_url.');
    if (value.targets !== undefined || value.target !== undefined)
      throw new Error('Pruning takes no target or targets.');
    return { operation: 'prune' };
  }

  if (operation === 'remove' && value.issue_url !== undefined)
    throw new Error('Removing a target does not accept issue_url.');

  let savedIssueUrl: string | undefined;

  if (value.issue_url === undefined && operation !== 'remove') {
    savedIssueUrl = saved?.issue_url;
  }

  if (value.targets !== undefined) {
    if (value.target !== undefined) throw new Error('Use either target or targets, not both.');
    const urls = value.targets;

    if (
      !Array.isArray(urls) ||
      urls.length === 0 ||
      !urls.every((url) => typeof url === 'string')
    ) {
      throw new Error('targets must be a non-empty list of full URLs.');
    }

    if (urls.includes('none')) throw new Error('Use target: "none" to clear all targets.');
    if (urls.length > MAX_TARGETS)
      throw new Error(`A session can have at most ${MAX_TARGETS} targets.`);
    return {
      operation,
      targets: dedupeTargets(
        urls.map((url) => {
          const ref = parseTargetUrl(url);
          // Explicit `issue_url` still rejects issue targets via `relate`, while a saved
          // `issue_url` from a prior dropped call applies only to PR/MR targets.
          const issueUrl = value.issue_url ?? (ref.issue ? undefined : savedIssueUrl);

          return relate(ref, issueUrl);
        }),
      ),
    };
  }

  if (value.target === 'none' && operation !== 'replace')
    throw new Error('"none" clears every target and only supports the default replace operation.');
  // A call can arrive without its URL field: the model's tool-call generation
  // sometimes drops it (vent #75, vent #133), and then repeats the same broken
  // shape. Save any operation and issue_url that arrived for one retry, name
  // what arrived, ask for a retry with only `target`, and tell the model to
  // give up if `target` drops again, because this update only renames the
  // session and shows PR/MR status.
  if (value.target === undefined) {
    if (saved) {
      throw new Error(
        'The target or targets field did not arrive again. ' +
          'Skip this update: it only renames the session and shows PR/MR status.',
      );
    }

    const nextSaved = buildPendingTargetFields(value);
    const arrived = Object.keys(value).filter((key) => value[key] !== undefined);
    const savedKeys = (['operation', 'issue_url'] as const).filter(
      (key) => value[key] !== undefined,
    );
    const { arrivedNote, retryHint } = describeDroppedTarget(arrived, savedKeys);

    throw new DroppedTargetError(
      `The target or targets field did not arrive in this call${arrivedNote}. ` +
        `Send one new call with only {"target": "<full issue, pull request, or merge request URL>"}${retryHint}, ` +
        'or {"target": "none"} to clear every target. ' +
        'If the URL field drops again, skip this update: it only renames the session and shows PR/MR status.',
      nextSaved,
    );
  }

  const target = parseTarget(targetInputWithSavedIssue(value, savedIssueUrl));

  return target ? { operation, targets: [target] } : { operation: 'none' };
}

// Applies a change to the session's targets. `missing` lists the URLs that a
// removal named but the session didn't have. `retired` starts as the session's
// retired targets: a removal drops the URLs it names from the list, clearing
// all targets clears it, and a target that becomes active again leaves it.
export function applyTargetChange(
  current: readonly Target[],
  change: TargetChange,
  retired: readonly Target[] = [],
): { targets: Target[]; retired: Target[]; missing: string[] } {
  // The server turns `prune` into a removal of the URLs its lookups closed,
  // so this branch only keeps the types honest.
  if (change.operation === 'prune')
    return { targets: [...current], retired: [...retired], missing: [] };

  if (change.operation === 'none') return { targets: [], retired: [], missing: [] };

  const known = new Map(current.map((target) => [target.url, target]));

  if (change.operation === 'remove') {
    const removed = new Set(change.targets.map((target) => target.url));
    const retiredUrls = new Set(retired.map((target) => target.url));

    return {
      targets: current.filter((target) => !removed.has(target.url)),
      retired: retired.filter((target) => !removed.has(target.url)),
      missing: [...removed].filter((url) => !known.has(url) && !retiredUrls.has(url)),
    };
  }

  // A target that the session already has keeps its inferred issue, so its
  // source branch isn't looked up again. Adding it again also keeps its
  // explicit issue. An explicit issue in the change always wins.
  const merge = (target: Target): Target => {
    const existing = known.get(target.url);

    if (!existing || target.issueUrl) return target;
    if (change.operation === 'add') return { ...existing };

    return {
      url: target.url,
      ...(existing.branchIssue ? { branchIssue: existing.branchIssue } : {}),
    };
  };

  const targets =
    change.operation === 'replace'
      ? change.targets.map(merge)
      : dedupeTargets([...current.map((target) => ({ ...target })), ...change.targets.map(merge)]);

  if (targets.length > MAX_TARGETS)
    throw new Error(`A session can have at most ${MAX_TARGETS} targets.`);
  const active = new Set(targets.map((target) => target.url));

  return { targets, retired: retired.filter((target) => !active.has(target.url)), missing: [] };
}

// The PR/MR a target names, or undefined for an issue.
export function targetRequest(target: Target): ReviewRef | undefined {
  const { ref, issue } = parseTargetUrl(target.url);

  return issue ? undefined : ref;
}

// Whether two references name the same PR/MR. Forges ignore the case of
// project paths, so a forge's URL can differ from the target's.
export const sameRef = (a: ReviewRef, b: ReviewRef) =>
  a.forge === b.forge &&
  a.host === b.host &&
  a.iid === b.iid &&
  a.project.toLowerCase() === b.project.toLowerCase();

// Whether a PR/MR URL, as a forge reports it, is one of the targets.
export function includesRequest(targets: readonly Target[], url: string): boolean {
  const ref = parseUrl(url);

  if (!ref) return false;

  return targets.some((target) => {
    const request = targetRequest(target);

    return request !== undefined && sameRef(request, ref);
  });
}

// The target's own reference, such as `!45` or `#12`.
function mainReference(target: Target): string {
  const reference = shortReference(target.url);

  if (!reference) throw new Error(INVALID_URL);
  return reference;
}

// A PR/MR's related issue: the explicit `issueUrl`, or else the issue in its
// source branch name, which is in the PR/MR's own project.
export function relatedIssueRef(target: Target): ReviewRef | undefined {
  const { ref, issue } = parseTargetUrl(target.url);

  if (target.issueUrl) return parseTargetUrl(target.issueUrl).ref;
  if (issue || !target.branchIssue) return undefined;

  // GitHub shares numbering between issues and pull requests within a repository.
  if (
    ref.forge === 'github' &&
    target.branchIssue.replace(/^0+/, '') === ref.iid.replace(/^0+/, '')
  )
    return undefined;

  return { ...ref, iid: target.branchIssue };
}

// `id` tells issues with the same number in different projects apart.
function relatedIssue(target: Target): { id: string; reference: string } | undefined {
  const related = relatedIssueRef(target);

  if (!related) return undefined;

  return {
    id: `${related.forge} ${related.host} ${related.project.toLowerCase()} ${related.iid}`,
    reference: traits(related.forge).issueReference(related.iid),
  };
}

// The title prefix for a target, such as `[○ !45]`.
export const targetPrefix = (target: Target): string => targetsPrefix([target])!;

// The title prefix for a session's targets, such as `[○ #12, !45]`. The
// related issue comes first when every active target has the same one.
// Otherwise the prefix lists only the targets' own references, such as
// `[○ !45, #7]`. Retired targets keep their references after the active
// ones, under the retired mark, such as `[○ !45, ✓ !44]`. Long lists end
// with a count over active and retired together, such as `[○ !45, !46, !47, +3]`.
export function targetsPrefix(
  targets: readonly Target[],
  retired: readonly Target[] = [],
  marks: TitleMarks = DEFAULT_TITLE_MARKS,
): string | undefined {
  if (targets.length === 0 && retired.length === 0) return undefined;

  const issues = targets.map(relatedIssue);
  const shared = issues.every((issue) => issue && issue.id === issues[0]?.id)
    ? issues[0]?.reference
    : undefined;
  const combined = [
    ...targets.map((target) => ({ reference: mainReference(target), retired: false })),
    ...retired.map((target) => ({ reference: mainReference(target), retired: true })),
  ];
  const overflowing = combined.length > PREFIX_REFERENCES;
  const shown = overflowing ? combined.slice(0, PREFIX_REFERENCES - 1) : combined;
  const active = shown.filter((entry) => !entry.retired).map((entry) => entry.reference);
  const retiredRefs = shown.filter((entry) => entry.retired).map((entry) => entry.reference);
  // Each group's mark heads its first shown reference: the shared issue when
  // the active group has one, else its first target.
  const activeTokens = shared ? [shared, ...active] : active;
  const parts: string[] = [];

  if (marks.active && activeTokens.length)
    parts.push(`${marks.active} ${activeTokens[0]}`, ...activeTokens.slice(1));
  else parts.push(...activeTokens);
  if (marks.retired && retiredRefs.length)
    parts.push(`${marks.retired} ${retiredRefs[0]}`, ...retiredRefs.slice(1));
  else parts.push(...retiredRefs);
  if (overflowing) parts.push(`+${combined.length - PREFIX_REFERENCES + 1}`);
  return `[${parts.join(', ')}]`;
}

// Extracts the leading bracketed prefix token (`[...]`) if `title` starts with
// one (either the whole title or followed by a space).
function leadingBracketPrefix(title: string): string | undefined {
  if (!title.startsWith('[')) return undefined;

  const end = title.indexOf(']');

  if (end <= 1) return undefined;

  const candidate = title.slice(0, end + 1);

  return title === candidate || title.startsWith(`${candidate} `) ? candidate : undefined;
}

function stripKnownMark(token: string, knownMarks: readonly string[]): string {
  for (const mark of knownMarks) {
    if (mark && token.startsWith(`${mark} `)) return token.slice(mark.length + 1);
  }

  return token;
}

// Whether `candidate` (`[...]`) is a Forgekeeper-formatted prefix whose items
// all belong to `targets` + `retired` (plus any related issue they carry and
// an optional trailing `+N` overflow count), regardless of reference order.
function matchesTargetReferences(
  candidate: string,
  targets: readonly Target[],
  retired: readonly Target[],
  marks: TitleMarks,
  previousMarks?: TitleMarks,
): boolean {
  const all = [...targets, ...retired];

  if (all.length === 0) return false;

  const knownRefs = new Set<string>();

  for (const target of all) {
    knownRefs.add(mainReference(target));
    const related = relatedIssue(target);

    if (related) knownRefs.add(related.reference);
  }

  const knownMarks = [
    marks.active,
    marks.retired,
    previousMarks?.active ?? '',
    previousMarks?.retired ?? '',
    DEFAULT_TITLE_MARKS.active,
    DEFAULT_TITLE_MARKS.retired,
    ...LEGACY_TITLE_MARKS,
  ];
  const parts = candidate.slice(1, -1).split(', ');
  let hasReference = false;

  for (let index = 0; index < parts.length; index++) {
    const raw = parts[index];

    if (index === parts.length - 1 && /^\+\d+$/.test(raw)) continue;
    const ref = stripKnownMark(raw, knownMarks);

    if (!knownRefs.has(ref)) return false;

    hasReference = true;
  }

  return hasReference;
}

// Picks the prefix to strip from `title` before applying the next prefix. For
// a session with its own record, `state.prefix` is authoritative. A fork that
// inherited its ancestor's record may still carry an older prefix from before
// the ancestor was renamed, pruned, or retargeted; check recorded ancestor
// prefixes first, then fall back to known Forgekeeper prefix shapes for the
// same targets so the fork doesn't accumulate duplicate prefixes.
export function matchedPreviousPrefix(
  title: string,
  state: {
    targets: readonly Target[];
    retired: readonly Target[];
    prefix?: string | null;
    own?: boolean;
  },
  marks: TitleMarks,
  previousMarks?: TitleMarks,
  previousPrefixes?: readonly string[],
): string | null | undefined {
  const matches = (candidate: string | undefined) =>
    candidate !== undefined && (title === candidate || title.startsWith(`${candidate} `));

  if (state.prefix === undefined || matches(state.prefix ?? undefined)) return state.prefix;
  if (state.own !== false) return state.prefix;

  const recorded = previousPrefixes?.find(matches);

  if (recorded) return recorded;
  if (state.prefix === null) return state.prefix;

  const leading = leadingBracketPrefix(title);

  if (
    leading &&
    matchesTargetReferences(leading, state.targets, state.retired, marks, previousMarks)
  )
    return leading;

  return state.prefix;
}

const urlsOf = (target: Target) => ({
  url: target.url,
  ...(target.issueUrl ? { issueUrl: target.issueUrl } : {}),
});

// `url` and `issueUrl` describe the first target, for callers that expect one.
export const targetOutput = (targets: readonly Target[] | undefined): TargetOutput =>
  targets?.length ? { ...urlsOf(targets[0]), targets: targets.map(urlsOf) } : {};

export type SessionTarget =
  { kind: 'merge-request'; ref: ReviewRef; url: string } | { kind: 'other'; url: string };

const classify = (url: string): SessionTarget => {
  const ref = parseUrl(url);

  return ref ? { kind: 'merge-request', ref, url } : { kind: 'other', url };
};

// Classifies the `target` RPC output. Undefined means the session has no
// explicit target; "other" is an explicit target that isn't a PR/MR, such as
// an issue. Output without `targets` comes from a server that predates them.
export function classifyTargets(output: unknown): SessionTarget[] | undefined {
  const value = output as { url?: unknown; targets?: unknown } | undefined;
  const urls = (
    Array.isArray(value?.targets)
      ? value.targets.map((target: unknown) =>
          target && typeof target === 'object' && 'url' in target ? target.url : undefined,
        )
      : [value?.url]
  ).filter((url): url is string => typeof url === 'string' && url !== '');

  return urls.length ? urls.map(classify) : undefined;
}
