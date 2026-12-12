import type { ComposerPillTone, ComposerPillView } from '@opencode/plugin/gui';
import type { ForgeKind } from './forge';
import { requestNoun, shortReference } from './forges';
import { footerSegments, hasStaleIssues, issueState, type Segment, type Tone } from './format';
import { cleanupReadyOf } from './session-cleanup';
import { snapshotForge, type IssueTargetStatus, type Snapshot } from './store';

type PillRows = NonNullable<ComposerPillView['rows']>;

export function statusPill(
  snapshot: Snapshot,
  updates: string | undefined,
  actions: { external(url: string): void; status(): void; feedback(): void; cleanup?(): void },
  defaultForge?: ForgeKind,
): ComposerPillView | undefined {
  const segments = footerSegments(snapshot, defaultForge);
  const ready = cleanupReadyOf(snapshot);
  const cleanupOnly = !segments.length && !!ready;

  if (!segments.length && !updates && !cleanupOnly) return undefined;

  // Retired issues render in the details, not the pill: they left the
  // session's targets, so they must not read as active or block the
  // closed-issues cleanup state.
  const issues =
    snapshot.lookup?.kind === 'none' && !snapshot.lookup.explicitTarget
      ? snapshot.lookup.issues?.filter((issue) => !issue.retired)
      : undefined;
  const issueOnly = !!issues?.length || (cleanupOnly && ready?.kind === 'closed-issues');
  const noun = requestNoun(snapshotForge(snapshot, defaultForge));
  const title = issueOnly ? 'Issue status' : `${noun} status`;
  const detailsLabel = issueOnly ? 'Show issue status' : `Show ${noun} status`;
  const firstStatus = segments.findIndex((segment) => !segment.essential || !segment.url);
  const referenceCount = firstStatus < 0 ? segments.length : Math.max(1, firstStatus);
  const pending =
    snapshot.lookup?.kind === 'found' && snapshot.lookup.requests.length === 1
      ? snapshot.lookup.requests[0].awaitingReviewers
      : undefined;
  const tones = [
    ...segments.map((segment) => segment.tone),
    ...(cleanupOnly ? (['success'] as const) : []),
  ];
  const summaryRows: PillRows =
    issues && issues.length > 1
      ? multiIssueRows(issues, hasStaleIssues(snapshot), actions.external)
      : segments.map((segment, index) => {
          const tone = rowTone(segment.tone);

          return {
            id: `segment-${index}`,
            label:
              segment.text.startsWith('awaiting ') && pending?.length
                ? `awaiting ${pending.map((username) => `@${username}`).join(', ')}`
                : segment.text,
            ...(segment.url ? { icon: 'outline-arrow-up-right' as const } : {}),
            ...(tone ? { tone } : {}),
            ...(segment.url ? { run: () => actions.external(segment.url!) } : {}),
          };
        });

  return {
    icon: 'review',
    label: [
      ...segments
        .map((segment, index) => ({
          segment,
          priority: index < referenceCount ? -1 : priority(segment),
        }))
        .sort((a, b) => a.priority - b.priority)
        .map(({ segment }) => compactLabel(segment, pending)),
      ...(cleanupOnly ? [`✓ ${ready.reason}`] : []),
      updates?.replace(/^(\d+) review updates?/, '📥 $1'),
    ]
      .filter(Boolean)
      .join(' · '),
    tone: pillTone(tones),
    title,
    rows: [
      ...summaryRows,
      {
        id: 'details',
        label: detailsLabel,
        icon: 'status',
        run: actions.status,
      },
      ...(updates
        ? [
            {
              id: 'feedback',
              label: updates,
              icon: 'comment' as const,
              run: actions.feedback,
            },
          ]
        : []),
      ...(ready && actions.cleanup
        ? [
            {
              id: 'cleanup',
              label: `${ready.reason} · /forge-cleanup`,
              icon: 'archive' as const,
              tone: 'success' as const,
              run: actions.cleanup,
            },
          ]
        : []),
    ],
  };
}

function rowTone(tone: Tone): 'success' | 'warning' | 'danger' | undefined {
  if (tone === 'success' || tone === 'warning') return tone;
  if (tone === 'error') return 'danger';

  return undefined;
}

function multiIssueRows(
  issues: readonly IssueTargetStatus[],
  stale: boolean,
  external: (url: string) => void,
): PillRows {
  return [
    ...issues.map((issue, index) => {
      const state = issueState(issue);
      const tone = rowTone(state.tone);
      const ref = shortReference(issue.url) ?? 'issue';

      return {
        id: `issue-${index}`,
        label: `${ref} · ${state.text}`,
        icon: 'outline-arrow-up-right' as const,
        ...(tone ? { tone } : {}),
        run: () => external(issue.url),
      };
    }),
    ...(stale ? [{ id: 'stale', label: 'stale', tone: 'warning' as const }] : []),
  ];
}

function priority(segment: Segment): number {
  if (segment.text === 'mergeability unknown') return 4;
  if (segment.tone === 'error') return 0;
  if (/unresolved threads?$/.test(segment.text)) return 1;
  if (segment.tone === 'warning') return 2;

  return 3;
}

function compactLabel(segment: Segment, pending?: readonly string[]): string {
  const threads = segment.text.match(/^(\d+\+?) unresolved threads?$/);

  if (threads) return `💬 ${threads[1]}`;

  if (segment.text.startsWith('awaiting ') && pending?.length)
    return `◷ @${pending[0]}${pending.length > 1 ? ` +${pending.length - 1}` : ''}`;

  if (segment.text === 'approved') return '✓ approved';
  if (segment.compact?.startsWith('CI ')) return segment.compact.replace(/^CI ([✓✗…])/, '$1 CI');

  return segment.compact ?? segment.text;
}

function pillTone(tones: readonly Tone[]): ComposerPillTone | undefined {
  if (tones.includes('error')) return 'danger';
  if (tones.includes('warning')) return 'warning';
  if (tones.includes('success')) return 'success';

  return undefined;
}
