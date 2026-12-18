// The desktop view model: the search orchestration plus the presentation
// helpers the search dialog renders, so setup.js only wires them to the host.
import { errorMessage } from '../../_shared/src/error.ts';
import type { Result } from './db.ts';
import { LIMIT, withTitleMatches } from './present.ts';
import type { SearchRequest } from './rpc.ts';

export { LIMIT, stateTitle, toOptions, withTitleMatches } from './present.ts';

export interface DesktopSearchState {
  query: string;
  result?: Result;
  titleCount: number;
  searching: boolean;
  error?: string;
}

// Runs one search: a titles-only preview lands first and shows while the full
// message search runs, then title matches stay first in the merged results. A
// newer run supersedes an older one, and every update checks its generation,
// so late responses from a superseded run change nothing.
export function createDesktopSearch(
  search: (request: SearchRequest) => Promise<Result>,
  update: (state: DesktopSearchState) => void,
  formatError: (error: unknown) => string = errorMessage,
) {
  let generation = 0;

  function cancel() {
    generation += 1;
  }

  async function run(input: string) {
    cancel();
    const current = generation;
    const query = input.trim();

    update({ query, titleCount: 0, searching: !!query });
    if (!query) return;

    let preview: Result | undefined;
    const titles = search({ query, limit: LIMIT, titles: true }).then(
      (result) => {
        if (current !== generation || !result?.sessions.length) return;

        preview = result;
        update({ query, result, titleCount: result.sessions.length, searching: true });
      },
      () => {},
    );

    try {
      const full = await search({ query, limit: LIMIT });

      if (current !== generation) return;

      await titles;
      if (current !== generation) return;

      const result = preview ? withTitleMatches(full, preview) : full;

      update({ query, result, titleCount: preview?.sessions.length ?? 0, searching: false });
    } catch (error) {
      if (current !== generation) return;

      update({
        query,
        result: preview,
        titleCount: preview?.sessions.length ?? 0,
        searching: false,
        error: formatError(error),
      });
    }
  }

  return { cancel, run };
}
