import { expect, test } from 'bun:test';
import type { Result } from './db.ts';
import { createDesktopSearch, type DesktopSearchState } from './gui-views.ts';
import type { SearchRequest } from './rpc.ts';

function setup() {
  const states: DesktopSearchState[] = [];
  const calls: (SearchRequest & {
    complete: (result: Result) => void;
    fail: (error: unknown) => void;
  })[] = [];
  const search = createDesktopSearch(
    (request) => {
      const { promise, resolve, reject } = Promise.withResolvers<Result>();

      calls.push({ ...request, complete: resolve, fail: reject });
      return promise;
    },
    (state) => states.push(state),
  );

  return { search, calls, states };
}

function result(...ids: string[]): Result {
  return {
    query: 'term',
    mode: 'phrase',
    include: [],
    searches: [],
    total_sessions: ids.length,
    sessions: ids.map((id) => ({
      id,
      title: id,
      directory: '/repo',
      parent_id: null,
      project_id: 'project',
      same_project: true,
      archived: false,
      created: '',
      updated: '',
      match_count: 1,
      last_match: '',
      matches: [],
    })),
  };
}

test('shows title matches while searching, then keeps them first in the full results', async () => {
  const { search, states, calls } = setup();
  const pending = search.run(' term ');

  expect(calls[0]).toMatchObject({ query: 'term', limit: 30, titles: true });
  expect(calls[1]).toMatchObject({ query: 'term', limit: 30 });
  calls[0].complete(result('title'));
  await Bun.sleep(0);
  expect(states.at(-1)).toMatchObject({ searching: true, titleCount: 1 });
  expect(states.at(-1)?.result?.sessions.map(({ id }) => id)).toEqual(['title']);

  calls[1].complete(result('message', 'title'));
  await pending;
  expect(states.at(-1)).toMatchObject({ searching: false, titleCount: 1 });
  expect(states.at(-1)?.result?.sessions.map(({ id }) => id)).toEqual(['title', 'message']);
});

test('a newer run supersedes an older one and ignores its late responses', async () => {
  const { search, states, calls } = setup();
  const stale = search.run('old');
  const fresh = search.run('new');

  expect(calls).toHaveLength(4);

  // The superseded run's responses arrive late and change nothing.
  calls[0].complete(result('old title'));
  calls[1].complete(result('old message'));
  await stale;
  expect(states.at(-1)).toEqual({ query: 'new', titleCount: 0, searching: true });
  expect(states).toHaveLength(2);

  search.cancel();
  calls[2].fail(new Error('aborted'));
  calls[3].complete(result('new title'));
  await fresh;
  expect(states).toHaveLength(2);
});

test('shows the RPC error without dropping available title matches', async () => {
  const { search, states, calls } = setup();
  const pending = search.run('term');

  calls[0].complete(result('title'));
  await Bun.sleep(0);
  calls[1].fail(new Error('Search database unavailable'));
  await pending;
  expect(states.at(-1)).toMatchObject({
    searching: false,
    titleCount: 1,
    error: 'Search database unavailable',
  });
});

test('formats failures with a custom formatError callback', async () => {
  const states: DesktopSearchState[] = [];
  const search = createDesktopSearch(
    async () => {
      throw new Error('RPC is unavailable');
    },
    (state) => states.push(state),
    () => 'Session search is not installed.',
  );

  await search.run('term');
  expect(states.at(-1)).toMatchObject({
    searching: false,
    titleCount: 0,
    error: 'Session search is not installed.',
  });
});
