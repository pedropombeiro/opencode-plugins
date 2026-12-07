import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type SelectSession = (sessionID: string) => Promise<boolean> | boolean;
export type OpenSessionResult = 'ok' | 'not-found' | 'wrong-directory';
export type OpenSession = (sessionID: string) => Promise<OpenSessionResult> | OpenSessionResult;

export interface NavigationOptions {
  directory?: () => string | undefined;
  open?: OpenSession;
}

const SESSION_ID_PATTERN = /^ses[a-zA-Z0-9_-]+$/;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status).end(JSON.stringify(body));
}

export async function createNavigation(
  select: SelectSession,
  waiting: Set<string>,
  options?: NavigationOptions,
) {
  const folder = mkdtempSync(join(tmpdir(), 'oc-tmux-'));
  const socket = join(folder, 's');
  const handleRequest = async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader('Content-Type', 'application/json');
    const url = request.url ?? '';

    if (request.method === 'GET' && url === '/waiting') {
      sendJson(response, 200, [...waiting].sort());
      return;
    }

    if (request.method === 'GET' && url === '/info') {
      sendJson(response, 200, {
        directory: options?.directory?.() ?? null,
        waiting: [...waiting].sort(),
      });
      return;
    }

    if (url.startsWith('/open/')) {
      if (request.method !== 'POST') {
        sendJson(response, 405, false);
        return;
      }

      const rawID = url.slice('/open/'.length);

      if (!SESSION_ID_PATTERN.test(rawID)) {
        sendJson(response, 400, false);
        return;
      }

      try {
        if (options?.open) {
          const outcome = await options.open(rawID);

          switch (outcome) {
            case 'ok':
              sendJson(response, 200, true);
              return;
            case 'not-found':
              sendJson(response, 404, false);
              return;
            case 'wrong-directory':
              sendJson(response, 422, false);
              return;
          }
        }

        const selected = (await select(rawID)) === true;

        sendJson(response, selected ? 200 : 502, selected);
      } catch {
        sendJson(response, 502, false);
      }

      return;
    }

    const sessionID = url.match(/^\/select\/(ses[a-zA-Z0-9_-]+)$/)?.[1];

    if (request.method !== 'POST' || !sessionID || !waiting.has(sessionID)) {
      sendJson(response, 404, false);
      return;
    }

    try {
      const selected = (await select(sessionID)) === true;

      sendJson(response, selected ? 200 : 502, selected);
    } catch {
      sendJson(response, 502, false);
    }
  };

  const server = createServer((request, response) => {
    void handleRequest(request, response);
  });
  const cleanup = () => rmSync(folder, { recursive: true, force: true });

  try {
    server.listen(socket);
    await once(server, 'listening');
  } catch (error) {
    cleanup();
    throw error;
  }

  server.unref();
  process.once('exit', cleanup);
  return {
    socket,
    close: async () => {
      const closed = once(server, 'close');

      server.close();
      server.closeAllConnections();
      await closed;
      process.off('exit', cleanup);
      cleanup();
    },
  };
}
