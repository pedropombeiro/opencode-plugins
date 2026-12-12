import type { FromSchema, JSONSchema } from 'json-schema-to-ts';
import { searchOutput } from './search-schema.ts';

const requestSchema = {
  type: 'object',
  properties: {
    requestID: { type: 'string' },
    sourceSessionIDs: { type: 'array', items: { type: 'string' } },
    sessionID: { type: 'string' },
    rootSessionID: { type: 'string' },
    root: { type: 'boolean' },
    closeSource: { type: 'boolean' },
  },
  required: ['requestID', 'sourceSessionIDs', 'sessionID', 'rootSessionID', 'root', 'closeSource'],
  additionalProperties: false,
} as const;

const handledSchema = {
  type: 'object',
  properties: {
    requestID: { type: 'string' },
    action: { type: 'string', enum: ['tab', 'route'] },
  },
  required: ['requestID', 'action'],
  additionalProperties: false,
} as const;

const searchSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', minLength: 1 },
    sessionID: { type: 'string' },
    directory: { type: 'string' },
    limit: { type: 'integer', minimum: 1 },
    titles: { type: 'boolean' },
  },
  required: ['query'],
  additionalProperties: false,
} as const;

export const SessionSearchRpc = {
  id: 'opencode-session-finder',
  methods: {
    handled: {
      input: handledSchema,
      // An empty ack: the handler only records which action the GUI took.
      output: { type: 'object', properties: {}, additionalProperties: false },
    },
    search: { input: searchSchema, output: searchOutput },
  },
  events: {
    requested: { schema: requestSchema },
  },
} as const;

type Methods = typeof SessionSearchRpc.methods;
type Events = typeof SessionSearchRpc.events;
// The declared schemas are the single source of truth for the wire shapes;
// FromSchema turns them into the types handlers return and clients read.
type Typed<S extends JSONSchema> = FromSchema<S>;

export type MethodName = keyof Methods;
export type Input<M extends MethodName> = Typed<Methods[M]['input']>;
export type Output<M extends MethodName> = Typed<Methods[M]['output']>;
export type EventData<E extends keyof Events> = Typed<Events[E]['schema']>;

export type OpenAction = Input<'handled'>['action'];
export type OpenRequest = EventData<'requested'>;
export type SearchRequest = Input<'search'>;

export interface HandlerContext {
  readonly signal?: AbortSignal;
}

export type Handlers = {
  [M in MethodName]: (input: Input<M>, context?: HandlerContext) => Promise<Output<M>>;
};

// OpenCode checks each call against the schemas before it reaches a handler,
// and types the input as `unknown`. This is the one place that narrows it.
export const implement = (handlers: Handlers) => ({
  handled: (input: unknown, context?: HandlerContext) =>
    handlers.handled(input as Input<'handled'>, context),
  search: (input: unknown, context?: HandlerContext) =>
    handlers.search(input as Input<'search'>, context),
});
