interface Page<T> {
  nodes: T[];
  pageInfo?: { hasNextPage: boolean; endCursor?: string | null } | null;
}

// Bound discovery work before downloading reply bodies for individual threads.
export const MAX_REVIEW_THREADS = 30;

export async function discussionPages<T>(
  limit: number,
  read: (after?: string) => Promise<Page<T> | null | undefined>,
) {
  const nodes: T[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < limit; page++) {
    const result = await read(after);
    if (!result) break;
    nodes.push(...result.nodes);
    const info = result.pageInfo;
    if (!info) break;
    if (!info.hasNextPage) return { nodes, complete: true };
    const cursor = info.endCursor;
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
    after = cursor;
  }
  return { nodes, complete: false };
}
