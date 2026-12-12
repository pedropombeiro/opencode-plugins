// The search tool's wire schemas. A leaf module on purpose: rpc.ts feeds the
// Desktop bundle, and db.ts runs only in the server process, so anything
// rpc.ts reaches must stay free of bun:sqlite.

export const SOURCES = ['tools', 'reasoning', 'system'] as const;
export type Source = (typeof SOURCES)[number];

export const searchOutput = {
  type: 'object',
  required: ['query', 'mode', 'include', 'searches', 'total_sessions', 'sessions'],
  additionalProperties: false,
  properties: {
    query: { type: 'string' },
    mode: { type: 'string', enum: ['phrase', 'words'] },
    include: { type: 'array', items: { type: 'string', enum: [...SOURCES] } },
    searches: {
      type: 'array',
      items: {
        type: 'object',
        required: ['mode', 'include', 'total_sessions'],
        additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: ['phrase', 'words'] },
          include: { type: 'array', items: { type: 'string', enum: [...SOURCES] } },
          total_sessions: { type: 'integer', minimum: 0 },
        },
      },
    },
    total_sessions: { type: 'integer', minimum: 0 },
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'id',
          'title',
          'directory',
          'parent_id',
          'project_id',
          'same_project',
          'archived',
          'created',
          'updated',
          'match_count',
          'last_match',
          'matches',
        ],
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          directory: { type: 'string' },
          parent_id: { type: ['string', 'null'] },
          project_id: { type: ['string', 'null'] },
          same_project: { type: ['boolean', 'null'] },
          archived: { type: 'boolean' },
          created: { type: 'string' },
          updated: { type: 'string' },
          match_count: { type: 'integer', minimum: 0 },
          last_match: { type: 'string' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              required: ['time', 'message_id', 'source', 'excerpt'],
              additionalProperties: false,
              properties: {
                term: { type: 'string' },
                time: { type: 'string' },
                message_id: { type: ['string', 'null'] },
                source: { type: 'string' },
                excerpt: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
} as const;
