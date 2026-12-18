// The composer pill's view model for the Psychoscript GUI part. The GUI loads
// plain JavaScript, so this module bundles to gui/pill.js and carries its own
// view types instead of a GUI SDK import. The host-facing wiring lives in
// gui/init.js.
import type { ForgeKind } from './forge';
import { requestNoun, shortReference } from './forges';
import { footerSegments, hasStaleIssues, issueState, type Segment, type Tone } from './format';
import { cleanupReadyOf } from './session-cleanup';
import { snapshotForge, type IssueTargetStatus, type Snapshot } from './store';

export type PillTone = 'success' | 'warning' | 'danger';

export interface PillRow {
  id: string;
  label: string;
  icon?: string;
  tone?: PillTone;
  run?: () => void;
}

export interface PillView {
  icon: string;
  label: string;
  tone?: PillTone;
  title: string;
  rows: PillRow[];
}

export interface PillActions {
  external(url: string): void;
}

export function statusPill(
  snapshot: Snapshot,
  actions: PillActions,
  defaultForge?: ForgeKind,
): PillView | undefined {
  const segments = footerSegments(snapshot, defaultForge);
  const ready = cleanupReadyOf(snapshot);
  const cleanupOnly = !segments.length && !!ready;

  if (!segments.length && !cleanupOnly) return undefined;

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
  const firstStatus = segments.findIndex((segment) => !segment.essential || !segment.url);
  const referenceCount = firstStatus < 0 ? segments.length : Math.max(1, firstStatus);
  const pending =
    snapshot.lookup?.kind === 'found' && snapshot.lookup.requests.length === 1
      ? snapshot.lookup.requests[0].awaitingReviewers
      : undefined;
  const requests = snapshot.lookup?.kind === 'found' ? snapshot.lookup.requests : [];
  // The menu names each request with its title, the way the status panel does.
  const titles = new Map(requests.map((request) => [request.url, request.title]));
  const tones = [
    ...segments.map((segment) => segment.tone),
    ...(cleanupOnly ? (['success'] as const) : []),
  ];

  // The segment row shared by the menu branches. A request reference names
  // the request with its title, the way the status panel does.
  const segmentRow = (segment: Segment, index: number): PillRow => {
    const tone = rowTone(segment.tone);
    let label = segment.text;

    if (segment.text.startsWith('awaiting ') && pending?.length)
      label = `awaiting ${pending.map((username) => `@${username}`).join(', ')}`;
    else {
      const title = segment.url ? titles.get(segment.url) : undefined;

      if (title) label = `${segment.text} · ${title}`;
    }

    return {
      id: `segment-${index}`,
      label,
      ...(segment.url ? { icon: 'outline-arrow-up-right' } : {}),
      ...(tone ? { tone } : {}),
      ...(segment.url ? { run: () => actions.external(segment.url!) } : {}),
    };
  };

  let rows: PillRow[];

  if (issues && issues.length > 1) {
    rows = multiIssueRows(issues, hasStaleIssues(snapshot), actions.external);
  } else if (snapshot.lookup?.explicitTarget && requests.length > 1) {
    // The pill's label shows the target count; the menu lists each request
    // with its title, and keeps the stale segments after them.
    rows = [
      ...requests.map((request, index) => ({
        id: `request-${index}`,
        label: `${shortReference(request.url) ?? request.iid} · ${request.title}`,
        icon: 'outline-arrow-up-right',
        run: () => actions.external(request.url),
      })),
      ...segments.slice(1).map(segmentRow),
    ];
  } else {
    rows = segments.map(segmentRow);
  }

  // The cleanup-ready pill has no segments, so its menu would be empty.
  // It lists the merged requests, each opening its own PR/MR; a display-only
  // row keeps the menu from opening blank when no request is known. Retired
  // lookups carry no requests, so the readiness's own targets come first.
  if (!rows.length && ready) {
    const merged =
      ready.targets ??
      (snapshot.lookup?.kind === 'found'
        ? snapshot.lookup.requests.filter((request) => request.state === 'merged')
        : undefined);

    if (merged?.length) {
      rows = merged.map((request, index) => ({
        id: `merged-${index}`,
        label: [
          shortReference(request.url) ?? `PR ${index + 1}`,
          ...(request.title ? [request.title] : []),
        ].join(' · '),
        icon: 'outline-arrow-up-right',
        run: () => actions.external(request.url),
      }));
    } else {
      rows.push({ id: 'ready', label: ready.reason });
    }
  }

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
    ].join(' · '),
    tone: pillTone(tones),
    title,
    rows,
  };
}

function rowTone(tone: Tone): PillTone | undefined {
  if (tone === 'success' || tone === 'warning') return tone;
  if (tone === 'error') return 'danger';

  return undefined;
}

function multiIssueRows(
  issues: readonly IssueTargetStatus[],
  stale: boolean,
  external: (url: string) => void,
): PillRow[] {
  return [
    ...issues.map((issue, index) => {
      const state = issueState(issue);
      const tone = rowTone(state.tone);
      const ref = shortReference(issue.url) ?? 'issue';

      return {
        id: `issue-${index}`,
        label: `${ref} · ${state.text}`,
        icon: 'outline-arrow-up-right',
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

function pillTone(tones: readonly Tone[]): PillTone | undefined {
  if (tones.includes('error')) return 'danger';
  if (tones.includes('warning')) return 'warning';
  if (tones.includes('success')) return 'success';

  return undefined;
}
