import { expect, test } from 'bun:test';
import { findModel, flattenProviders } from './gui-views.ts';

test('flattenProviders maps the provider catalog to ModelLike entries', () => {
  const models = flattenProviders({
    providers: [
      {
        id: 'google',
        models: {
          neon: { id: 'neon', name: 'Gemini Neon', cost: { input: 2, output: 10 } },
          keyed: { name: 'Keyed Model' },
        },
      },
      { id: 'gitlab', models: {} },
    ],
  });

  expect(models).toHaveLength(2);
  expect(models[0]).toEqual({
    providerID: 'google',
    modelID: 'neon',
    id: 'neon',
    name: 'Gemini Neon',
    cost: [{ input: 2, output: 10 }],
  });
  // Without a model id the catalog key stands in, and an absent cost stays
  // undefined so findModel can report the missing pricing.
  expect(models[1]).toEqual({
    providerID: 'google',
    modelID: 'keyed',
    id: undefined,
    name: 'Keyed Model',
    cost: undefined,
  });
  expect(findModel(models, 'google', 'keyed')?.name).toBe('Keyed Model');
  expect(findModel(models, 'gitlab', 'anything')).toBeUndefined();
});

test('flattenProviders tolerates a missing response', () => {
  expect(flattenProviders(undefined)).toEqual([]);
});
