// Contract between the server, which fingerprints each request in the
// `context` hook, and the clients, which explain unexpected cache misses.
import type { Diagnosis } from './diagnosis';

export const CacheCoachRpc = {
  id: 'opencode-cache-coach',
  methods: {
    // What changed in the session's request that started about `age` ms ago,
    // or in its latest request without `age`. No `diagnosis` when the server
    // has no earlier request to compare it with.
    diagnose: {
      input: {
        type: 'object',
        properties: { sessionID: { type: 'string' }, age: { type: 'number', minimum: 0 } },
        required: ['sessionID'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { diagnosis: { type: 'object' } },
        additionalProperties: false,
      },
    },
  },
  events: {},
} as const;

export interface DiagnoseInput {
  sessionID: string;
  age?: number;
}

export interface DiagnoseOutput {
  diagnosis?: Diagnosis;
}
