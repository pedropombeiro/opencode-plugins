// A stand-in for Home Assistant in the demo recording. Logs the plugin's webhooks and serves the
// input_text entity it polls. Press an option number to "tap" a notification action.
// Usage: bun mock-ha.ts <port>
const port = Number(process.argv[2] ?? 18123);
const ENTITY = 'input_text.opencode_permission_response';

type Option = { label: string };
type Payload = {
  state: string;
  project?: string;
  durationMs?: number;
  waiting?: {
    reason: string;
    id: string;
    title?: string;
    questions?: { question: string; options: Option[] }[];
  };
};

const COLORS: Record<string, string> = { busy: '32', idle: '90', waiting: '33', error: '31' };
let entityState = '';
let pending: { id: string; options: Option[] } | undefined;

const time = (): string => new Date().toTimeString().slice(0, 8);
const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const event = (kind: string, text: string): void => {
  print(`\x1b[90m${time()}\x1b[0m  \x1b[1m${kind.padEnd(8)}\x1b[0m ${text}`);
};

function onWebhook(payload: Payload): void {
  const color = COLORS[payload.state] ?? '0';
  const duration =
    payload.durationMs === undefined || payload.state === 'busy'
      ? ''
      : `  after ${(payload.durationMs / 1000).toFixed(1)}s`;

  event(
    'webhook',
    `\x1b[${color}m${payload.state.padEnd(8)}\x1b[0m project=${payload.project}${duration}`,
  );
  const question = payload.waiting?.questions?.[0];

  if (payload.waiting?.reason === 'question' && question) {
    pending = { id: payload.waiting.id, options: question.options };
    const buttons = question.options.map((o, i) => `\x1b[7m ${i + 1} ${o.label} \x1b[0m`).join(' ');

    print(`          \x1b[33m📱 opencode is waiting for input:\x1b[0m ${question.question}`);
    print(`          ${buttons}  \x1b[90m← press a number to tap\x1b[0m`);
  } else if (payload.state !== 'waiting') {
    pending = undefined;
  }
}

Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const { pathname } = new URL(request.url);

    if (pathname.startsWith('/api/webhook/')) {
      onWebhook((await request.json()) as Payload);
      return new Response('');
    }

    if (pathname === `/api/states/${ENTITY}`) {
      if (request.method === 'POST') {
        const { state } = (await request.json()) as { state: string };

        if (!state && entityState) event('entity', 'plugin read the reply and cleared the entity');
        entityState = state;
      }

      return Response.json({ entity_id: ENTITY, state: entityState });
    }

    return new Response('not found', { status: 404 });
  },
});

print(`\x1b[1;36mHome Assistant (mock)\x1b[0m listening on :${port}, entity ${ENTITY}\n`);

process.stdin.setRawMode(true);
process.stdin.on('data', (data) => {
  const key = data.toString();

  if (key === '\x03') process.exit(0);
  const index = Number(key) - 1;
  const option = pending?.options[index];

  if (!pending || !option) return;

  entityState = `question:${pending.id}:${index}`;
  event('tap', `"${option.label}" → ${ENTITY} = ${entityState}`);
  pending = undefined;
});
