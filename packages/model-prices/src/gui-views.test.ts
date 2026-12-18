import { expect, test } from 'bun:test';
import { findModel, flattenModels } from './gui-views.ts';

test('flattenModels maps the model catalog to ModelLike entries', () => {
  const models = flattenModels({
    data: [
      {
        providerID: 'google',
        id: 'neon',
        name: 'Gemini Neon',
        cost: { input: 2, output: 10 },
      },
      { providerID: 'google', id: 'uncached', name: 'Uncached Model' },
      { id: 'orphan', name: 'Orphan' },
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
  // An absent cost stays undefined so findModel can report the missing
  // pricing, and an entry without a provider is skipped.
  expect(models[1]).toEqual({
    providerID: 'google',
    modelID: 'uncached',
    id: 'uncached',
    name: 'Uncached Model',
    cost: undefined,
  });
  expect(findModel(models, 'google', 'uncached')?.name).toBe('Uncached Model');
  expect(findModel(models, 'gitlab', 'anything')).toBeUndefined();
});

test('flattenModels tolerates a missing response', () => {
  expect(flattenModels(undefined)).toEqual([]);
});
