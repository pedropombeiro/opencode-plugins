import type { ComposerPillTone, ComposerPillView } from '@opencode/plugin/gui';
import type { ForgeKind } from './forge';
import { requestNoun } from './forges';
import { footerSegments, type Segment, type Tone } from './format';
import { cleanupReadyOf } from './session-cleanup';
import { snapshotForge, type Snapshot } from './store';

export function statusPill(
  snapshot: Snapshot,
  updates: string | undefined,
  actions: { external(url: string): void; status(): void; feedback(): void; cleanup?(): void },
  defaultForge?: ForgeKind,
): ComposerPillView | undefined {
  const segments = footerSegments(snapshot, defaultForge);
  const ready = cleanupReadyOf(snapshot);
  const issueClosed = !segments.length && ready?.kind === 'closed-issues';

  if (!segments.length && !updates && !issueClosed) return undefined;

  const noun = requestNoun(snapshotForge(snapshot, defaultForge));
  const firstStatus = segments.findIndex((segment) => !segment.essential || !segment.url);
  const referenceCount = firstStatus < 0 ? segments.length : Math.max(1, firstStatus);
  const pending =
    snapshot.lookup?.kind === 'found' && snapshot.lookup.requests.length === 1
      ? snapshot.lookup.requests[0].awaitingReviewers
      : undefined;
  const tones = [
    ...segments.map((segment) => segment.tone),
    ...(issueClosed ? (['success'] as const) : []),
  ];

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
      ...(issueClosed ? [`✓ ${ready.reason}`] : []),
      updates?.replace(/^(\d+) review updates?/, '📥 $1'),
    ]
      .filter(Boolean)
      .join(' · '),
    tone: pillTone(tones),
    title: `${noun} status`,
    rows: [
      ...segments.map((segment, index) => {
        let tone: 'success' | 'warning' | 'danger' | undefined;

        if (segment.tone === 'success' || segment.tone === 'warning') {
          tone = segment.tone;
        } else if (segment.tone === 'error') {
          tone = 'danger';
        }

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
      }),
      {
        id: 'details',
        label: `Show ${noun} status`,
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
