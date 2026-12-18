import { expect, test } from 'bun:test';
import {
  createCoachData,
  createDesktopCoach,
  mapMessages,
  mapModels,
  mapProviders,
  mapSession,
  pillLabel,
} from './gui-views.ts';

test('mapSession maps a host snapshot to the SessionInfo shape the coach reads', () => {
  const session = mapSession({
    id: 'ses_1',
    parentId: 'ses_0',
    projectId: 'proj',
    directory: '/repo',
    cost: 0.42,
    providerId: 'google',
    modelId: 'neon',
    busy: true,
  });

  expect(session).toMatchObject({
    id: 'ses_1',
    parentID: 'ses_0',
    location: { directory: '/repo' },
    model: { providerID: 'google', id: 'neon' },
    cost: 0.42,
  });
  expect(mapSession(undefined)).toBeUndefined();
});

test('mapSession omits the model when either id is missing', () => {
  expect(mapSession({ id: 's', directory: '/repo', cost: 0, busy: false })?.model).toBeUndefined();
});

test('mapMessages flattens a page into oldest-first order', () => {
  expect(mapMessages({ data: [{ id: 'a' }, { id: 'b' }] }).map(({ id }) => id)).toEqual(['b', 'a']);
  expect(mapMessages(undefined)).toEqual([]);
  expect(mapMessages({ data: 'nope' })).toEqual([]);
});

test('mapModels and mapProviders extract the response arrays', () => {
  const models = [{ id: 'a', providerID: 'google' }];
  const providers = [{ id: 'google' }];

  expect(mapModels({ data: models })).toBe(models as never);
  expect(mapModels({})).toBeUndefined();
  expect(mapProviders({ data: providers })).toBe(providers as never);
  expect(mapProviders(null)).toBeUndefined();
});

function input() {
  const messages = [
    { id: 'u1', type: 'user', time: { created: 1 } },
    {
      id: 'a1',
      type: 'assistant',
      agent: 'build',
      model: { providerID: 'google', id: 'neon' },
      tokens: { input: 60_000, output: 1_000, reasoning: 0, cache: { read: 10_000, write: 5_000 } },
      time: { created: 2, completed: 3 },
      content: [],
      finish: 'stop',
    },
  ];
  const models = [
    {
      id: 'neon',
      modelID: 'neon',
      providerID: 'google',
      name: 'Gemini Neon',
      cost: [{ input: 2, output: 10, cache: { read: 0.1, write: 2 } }],
      limit: { context: 200_000, output: 8192 },
    },
  ];
  const providers = [{ id: 'google', name: 'Google' }];
  const sessions = new Map([
    [
      'ses_1',
      {
        id: 'ses_1',
        directory: '/repo',
        cost: 0.5,
        providerId: 'google',
        modelId: 'neon',
        busy: false,
      },
    ],
  ]);
  const configCalls: (string | undefined)[] = [];
  const accessors = {
    session: (sessionID: string) => mapSession(sessions.get(sessionID)),
    status: (sessionID: string) => (sessions.get(sessionID)?.busy ? 'running' : 'idle'),
    cost: (sessionID: string) => sessions.get(sessionID)?.cost ?? 0,
    messages: () => messages as never,
    models: (location: { directory: string } | undefined) =>
      location?.directory === '/repo' ? (models as never) : undefined,
    providers: (location: { directory: string } | undefined) =>
      location?.directory === '/repo' ? (providers as never) : undefined,
    sync: async () => {},
    config: async (location: { directory?: string } | undefined) => {
      configCalls.push(location?.directory);
      return [
        {
          type: 'document',
          info: { compaction: { auto: true, buffer: '5%' } },
        },
      ] as never;
    },
  };

  return {
    ...accessors,
    configCalls,
    adapter: createCoachData(accessors),
  };
}

test('createCoachData wires message reads and the config client', async () => {
  const { adapter, configCalls } = input();

  expect(adapter.data.session.status('ses_1')).toBe('idle');
  expect(adapter.data.session.cost('ses_1')).toBe(0.5);
  expect(adapter.data.session.get('ses_1')?.location.directory).toBe('/repo');
  expect(adapter.data.session.message.get('ses_1', 'a1')?.id).toBe('a1');
  expect(adapter.data.session.message.list('ses_1')).toHaveLength(2);

  const client = createCoachData({
    session: () => undefined,
    status: () => 'idle',
    cost: () => 0,
    messages: () => [],
    models: () => undefined,
    providers: () => undefined,
    sync: async () => {},
    config: async (location) => {
      configCalls.push(location?.directory);
      return [] as never;
    },
  }).client();

  await client.config.get({ location: { directory: '/repo' } });
  expect(configCalls).toEqual(['/repo']);

  // The config client keeps the full shape; the coach uses neither stub.
  expect(await client.config.shells()).toEqual([]);
  await client.config.update();
});

test('pillLabel strips the indicator glyph the host draws separately', () => {
  expect(pillLabel('● cache warm')).toBe('cache warm');
  expect(pillLabel('plain text')).toBe('plain text');
});

test('createDesktopCoach builds a working coach over the adapter', async () => {
  const fixture = input();

  const coach = createDesktopCoach({
    ...fixture,
    settings: {
      tips: true,
      notices: true,
      health: true,
      compactionModels: [],
      ttl: [],
      contextRatio: 0.8,
      minTokens: 50_000,
      minCost: 0.1,
      largeOutput: 20_000,
    },
    selectedModel: () => ({ providerID: 'google', id: 'neon' }),
    startedAt: () => undefined,
  });

  const view = coach.view('ses_1', 4);

  // The step just completed, so the cache reads as warm.
  expect(view.indicator?.text).toContain('cache');
  expect(view.stepModel).toBe('Gemini Neon');

  const result = coach.stepEnded(
    {
      sessionID: 'ses_1',
      assistantMessageID: 'a1',
      tokens: { input: 60_000, output: 1_000, reasoning: 0, cache: { read: 10_000, write: 5_000 } },
    },
    true,
  );

  expect(result).toBeDefined();

  // The coach reads the config document through the client on demand.
  await Bun.sleep(0);
  expect(fixture.configCalls).toContain('/repo');
});
