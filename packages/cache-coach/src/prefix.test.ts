import { describe, expect, test } from 'bun:test';
import { createRecorder, diagnose, fingerprint, type RequestLike } from './prefix';

const opus = { providerID: 'anthropic', id: 'opus' };
const tool = (description: string) => ({ description, input: { type: 'object' } });
const text = (role: string, value: string, extra: object = {}) => ({
  role,
  content: [{ type: 'text', text: value, ...extra }],
});

function request(overrides: Partial<RequestLike> = {}): RequestLike {
  return {
    model: opus,
    system: [
      { text: 'You are an agent.' },
      {
        text: 'Instructions',
        metadata: {
          experimental: {
            instructions: [
              { key: 'core/date', text: 'Today is Monday.' },
              { key: 'AGENTS.md', text: 'Be brief.' },
            ],
          },
        },
      },
    ],
    tools: { read: tool('Read a file'), bash: tool('Run a command') },
    messages: [text('user', 'Fix the bug'), text('assistant', 'Done')],
    ...overrides,
  };
}

const compare = (next: Partial<RequestLike>, previous: Partial<RequestLike> = {}) =>
  diagnose(fingerprint(request(previous)), fingerprint(request(next)));

describe('fingerprint', () => {
  test('keeps hashes and tool names only', () => {
    const value = fingerprint(request());

    expect(value.model).toBe('anthropic/opus');
    expect(value.tools.map(([name]) => name)).toEqual(['read', 'bash']);
    expect(Object.keys(value.system[1].sources ?? {})).toEqual(['core/date', 'AGENTS.md']);
    expect(value.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(JSON.stringify(value)).not.toContain('Fix the bug');
  });

  test('ignores metadata and cache hints', () => {
    const marked = {
      ...text('user', 'Fix the bug', { cache: { type: 'ephemeral' } }),
      metadata: { id: 'x' },
      cache: { type: 'ephemeral' },
    };

    expect(compare({ messages: [marked, text('assistant', 'Done')] })).toEqual({ kind: 'none' });
  });

  test('includes the model variant', () => {
    expect(fingerprint(request({ model: { ...opus, variant: 'high' } })).model).toBe(
      'anthropic/opus (high)',
    );
  });
});

describe('diagnose', () => {
  test('finds no difference when the previous request is a prefix', () => {
    const messages = [...request().messages, text('user', 'Thanks')];

    expect(compare({ messages })).toEqual({ kind: 'none' });
  });

  test('reports a model change first', () => {
    expect(compare({ model: { providerID: 'openai', id: 'gpt' }, tools: {} })).toEqual({
      kind: 'model',
      from: 'anthropic/opus',
      to: 'openai/gpt',
    });
  });

  test('reports added, removed, and changed tools by name', () => {
    expect(
      compare({ tools: { read: tool('Read any file'), note: tool('Post a note') }, system: [] }),
    ).toEqual({
      kind: 'tools',
      added: ['note'],
      removed: ['bash'],
      changed: ['read'],
      reordered: true,
    });
  });

  test('reports a tool order change', () => {
    expect(compare({ tools: { bash: tool('Run a command'), read: tool('Read a file') } })).toEqual({
      kind: 'tools',
      added: [],
      removed: [],
      changed: [],
      reordered: true,
    });
  });

  test('reports a changed system part by instruction source', () => {
    const system = request().system.map((part, index) =>
      index === 1
        ? {
            text: 'Instructions, later',
            metadata: {
              experimental: {
                instructions: [
                  { key: 'core/date', text: 'Today is Tuesday.' },
                  { key: 'AGENTS.md', text: 'Be brief.' },
                ],
              },
            },
          }
        : part,
    );

    expect(compare({ system })).toEqual({
      kind: 'system',
      change: 'changed',
      index: 1,
      sources: ['core/date'],
    });
  });

  test('reports added and removed system parts', () => {
    const system = request().system;

    expect(compare({ system: [...system, { text: 'Extra' }] })).toEqual({
      kind: 'system',
      change: 'added',
      index: 2,
      sources: [],
    });
    expect(compare({ system: system.slice(0, 1) })).toMatchObject({
      kind: 'system',
      change: 'removed',
      index: 1,
      sources: ['core/date', 'AGENTS.md'],
    });
  });

  test('reports a changed earlier message', () => {
    expect(
      compare({
        messages: [text('user', 'Fix the bug'), text('assistant', 'Edited'), text('user', 'Go')],
      }),
    ).toEqual({ kind: 'message', change: 'changed', index: 1, count: 3, role: 'assistant' });
  });

  test('reports removed messages', () => {
    expect(compare({ messages: [text('user', 'Fix the bug')] })).toEqual({
      kind: 'message',
      change: 'removed',
      index: 1,
      count: 1,
    });
  });
});

describe('createRecorder', () => {
  test('diagnoses each request against the previous one', () => {
    let time = 0;
    const recorder = createRecorder({ now: () => time });

    recorder.record('one', request());
    expect(recorder.diagnosis('one')).toBeUndefined();

    time = 10_000;
    recorder.record('one', request({ tools: { read: tool('Read a file') } }));
    time = 20_000;
    recorder.record('one', request({ tools: { read: tool('Read a file') } }));

    expect(recorder.diagnosis('one')).toEqual({ kind: 'none' });
    time = 25_000;
    expect(recorder.diagnosis('one', 15_000)).toMatchObject({ kind: 'tools', removed: ['bash'] });
    expect(recorder.diagnosis('one', 5000)).toEqual({ kind: 'none' });
    expect(recorder.diagnosis('two')).toBeUndefined();
  });

  test('finds no diagnosis for the first request after a restart', () => {
    let time = 0;
    const recorder = createRecorder({ now: () => time });

    recorder.record('one', request());
    time = 20_000;
    recorder.record('one', request({ tools: {} }));
    time = 21_000;

    expect(recorder.diagnosis('one', 21_000)).toBeUndefined();
    expect(recorder.diagnosis('one', 1000)).toMatchObject({ kind: 'tools' });
  });

  test('declines a match between two close requests', () => {
    let time = 0;
    const recorder = createRecorder({ now: () => time });

    recorder.record('one', request());
    time = 10_000;
    recorder.record('one', request({ tools: {} }));
    time = 13_000;
    recorder.record('one', request({ tools: {}, system: [] }));
    time = 14_000;

    expect(recorder.diagnosis('one', 2500)).toBeUndefined();
    expect(recorder.diagnosis('one', 14_000)).toBeUndefined();
  });

  test('finds nothing far from the asked time', () => {
    let time = 0;
    const recorder = createRecorder({ now: () => time });

    recorder.record('one', request());
    recorder.record('one', request());
    time = 10 * 60_000;
    expect(recorder.diagnosis('one', 0)).toBeUndefined();
  });

  test('keeps a bounded number of sessions', () => {
    const recorder = createRecorder({ now: () => 0 });

    for (let index = 0; index <= 100; index += 1) {
      recorder.record(`s${index}`, request());
      recorder.record(`s${index}`, request());
    }

    expect(recorder.diagnosis('s0')).toBeUndefined();
    expect(recorder.diagnosis('s100')).toEqual({ kind: 'none' });
  });
});
