// Two-tier merge readiness inspection over a read-only forge source.
import { evaluateMergeReadiness } from './evaluate.ts';
import type { MergeReadinessSource, SourceMap } from './sources.ts';
import {
  ForgeError,
  parseReviewUrl,
  type MergeReadiness,
  type ReadinessTier,
  type ReviewRef,
  type UnresolvedDiscussion,
  type ViewerIdentity,
  type ViewerPerspective,
} from './types.ts';

export interface InspectOptions {
  /** 'summary' (Tier 1, default) or 'deep' (Tier 2, loads unresolved discussion threads). */
  tier?: ReadinessTier;
  /** Optional explicit viewer identity; defaults to `source.viewer(ref.host)`. */
  viewer?: ViewerIdentity;
  /** Optional presentation perspective override (`author` | `reviewer` | `observer`). */
  role?: ViewerPerspective;
  /** Optional local git HEAD SHA for advisory checkout drift detection. */
  localHeadSha?: string;
}

function isSingleSource(input: MergeReadinessSource | SourceMap): input is MergeReadinessSource {
  return 'forge' in input && typeof input.fetchRequest === 'function';
}

function resolveSource(
  sourceOrMap: MergeReadinessSource | SourceMap,
  ref: ReviewRef,
): MergeReadinessSource {
  if (isSingleSource(sourceOrMap)) {
    if (sourceOrMap.forge !== ref.forge) {
      throw new ForgeError(
        'request',
        `Source forge "${sourceOrMap.forge}" does not match target URL forge "${ref.forge}"`,
      );
    }

    return sourceOrMap;
  }

  const source = sourceOrMap[ref.forge];

  if (!source) {
    throw new ForgeError('request', `No readiness source configured for forge "${ref.forge}"`);
  }

  return source;
}

function sameViewer(a: ViewerIdentity | undefined, b: ViewerIdentity | undefined): boolean {
  if (!a || !b) return false;
  if (a.id && b.id) return a.id === b.id;
  if (a.username && b.username) return a.username.toLowerCase() === b.username.toLowerCase();

  return false;
}

export async function inspectMergeReadiness(
  sourceOrMap: MergeReadinessSource | SourceMap,
  refOrUrl: ReviewRef | string,
  options: InspectOptions = {},
): Promise<MergeReadiness | undefined> {
  let ref: ReviewRef;

  if (typeof refOrUrl === 'string') {
    const parsed = parseReviewUrl(refOrUrl);

    if (!parsed) {
      throw new ForgeError('request', `Unsupported merge/pull request URL: ${refOrUrl}`);
    }

    ref = parsed;
  } else {
    ref = refOrUrl;
  }

  const source = resolveSource(sourceOrMap, ref);
  const tier: ReadinessTier = options.tier ?? 'summary';

  const [request, authViewer] = await Promise.all([
    source.fetchRequest(ref),
    source.viewer(ref.host).catch(() => undefined),
  ]);

  if (!request) return undefined;

  let viewer: ViewerIdentity | undefined = authViewer;
  let viewerMatchesAuthenticated: boolean | undefined;

  if (options.viewer) {
    viewerMatchesAuthenticated = sameViewer(options.viewer, authViewer);
    viewer = viewerMatchesAuthenticated ? { ...authViewer, ...options.viewer } : options.viewer;
  } else if (authViewer) {
    viewerMatchesAuthenticated = true;
  }

  let discussions: { complete: boolean; items: readonly UnresolvedDiscussion[] } | undefined;

  if (tier === 'deep') {
    if (request.unresolvedThreads > 0 || request.threadsComplete === false) {
      // Deep thread details are advisory; fall back to incomplete discussions if hydration fails.
      const loaded = await source.unresolvedDiscussions(ref).catch(() => undefined);

      discussions = loaded
        ? { complete: loaded.complete, items: loaded.discussions }
        : { complete: false, items: [] };
    } else {
      discussions = { complete: true, items: [] };
    }
  }

  return evaluateMergeReadiness(request, {
    tier,
    viewer,
    viewerMatchesAuthenticated,
    role: options.role,
    localHeadSha: options.localHeadSha,
    discussions,
  });
}
