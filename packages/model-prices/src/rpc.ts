// Contract between the server, which fetches and caches GitLab Duo credit
// rates on disk, and the Desktop GUI, which reads them without Node I/O.
import type { DuoCreditCatalog } from './pricing.ts';

const emptySchema = {
  type: 'object',
  additionalProperties: false,
} as const;

const tierSchema = {
  type: 'object',
  properties: {
    tokenLimit: { type: ['number', 'null'] },
    credits: { type: 'number' },
  },
  required: ['tokenLimit', 'credits'],
  additionalProperties: false,
} as const;

const rateSchema = {
  oneOf: [
    {
      type: 'object',
      properties: {
        type: { const: 'flat' },
        credits: { type: 'number' },
      },
      required: ['type', 'credits'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        type: { const: 'tiered' },
        tiers: { type: 'array', items: tierSchema },
      },
      required: ['type', 'tiers'],
      additionalProperties: false,
    },
  ],
} as const;

const catalogSchema = {
  type: 'object',
  properties: {
    source: { type: 'string', enum: ['gitlab-docs', 'fallback'] },
    fetchedAt: { type: 'number' },
    resolvedFor: { type: 'string' },
    rates: { type: 'object', additionalProperties: rateSchema },
    fresh: { type: 'boolean' },
  },
  required: ['source', 'fetchedAt', 'resolvedFor', 'rates', 'fresh'],
  additionalProperties: false,
} as const;

export const ModelPricesRpc = {
  id: 'opencode-model-prices',
  methods: {
    duoCredits: { input: emptySchema, output: catalogSchema },
    refreshDuoCredits: { input: emptySchema, output: catalogSchema },
  },
  events: {},
} as const;

export interface DuoCreditsSnapshot extends DuoCreditCatalog {
  readonly fresh: boolean;
}
