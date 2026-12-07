import { describe, expect, test } from 'bun:test';
import { request } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createNavigation } from './navigation.ts';

function call(socketPath: string, path: string, method = 'GET') {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const req = request({ socketPath, path, method }, (response) => {
      let body = '';

      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(body) }));
    });

    req.on('error', reject);
    req.end();
  });
}

describe('waiting session navigation', () => {
  test('lists live waits and selects only a waiting conversation', async () => {
    const selected: string[] = [];
    const waiting = new Set(['ses_b', 'ses_a']);
    const bridge = await createNavigation((sessionID) => {
      selected.push(sessionID);
      return true;
    }, waiting);

    try {
      expect(statSync(dirname(bridge.socket)).mode & 0o777).toBe(0o700);
      expect(await call(bridge.socket, '/waiting')).toEqual({
        status: 200,
        body: ['ses_a', 'ses_b'],
      });
      expect(await call(bridge.socket, '/select/ses_b', 'POST')).toEqual({
        status: 200,
        body: true,
      });
      expect(selected).toEqual(['ses_b']);
      waiting.delete('ses_b');
      expect(await call(bridge.socket, '/select/ses_b', 'POST')).toEqual({
        status: 404,
        body: false,
      });
      expect(await call(bridge.socket, '/select/ses_a')).toEqual({ status: 404, body: false });
      expect(await call(bridge.socket, '/waiting')).toEqual({ status: 200, body: ['ses_a'] });
      expect(selected).toHaveLength(1);
    } finally {
      await bridge.close();
    }

    expect(existsSync(bridge.socket)).toBe(false);
  });

  test('reports selection failures instead of claiming the session was selected', async () => {
    const bridge = await createNavigation(
      () => {
        throw new Error('OpenCode unavailable');
      },
      new Set(['ses_a']),
    );

    try {
      expect(await call(bridge.socket, '/select/ses_a', 'POST')).toEqual({
        status: 502,
        body: false,
      });
    } finally {
      await bridge.close();
    }
  });

  test('exposes directory info and opens non-waiting sessions with 4xx/5xx status codes', async () => {
    const opened: string[] = [];
    const waiting = new Set(['ses_waiting']);
    const bridge = await createNavigation(() => true, waiting, {
      directory: () => '/Users/example/project',
      open: (sessionID) => {
        if (sessionID === 'ses_missing') return 'not-found';
        if (sessionID === 'ses_other_dir') return 'wrong-directory';

        if (sessionID === 'ses_boom') throw new Error('TUI unavailable');
        opened.push(sessionID);
        return 'ok';
      },
    });

    try {
      expect(await call(bridge.socket, '/info')).toEqual({
        status: 200,
        body: { directory: '/Users/example/project', waiting: ['ses_waiting'] },
      });
      expect(await call(bridge.socket, '/open/ses_orphaned', 'POST')).toEqual({
        status: 200,
        body: true,
      });
      expect(opened).toEqual(['ses_orphaned']);
      expect(await call(bridge.socket, '/select/ses_orphaned', 'POST')).toEqual({
        status: 404,
        body: false,
      });
      expect(await call(bridge.socket, '/open/ses_missing', 'POST')).toEqual({
        status: 404,
        body: false,
      });
      expect(await call(bridge.socket, '/open/ses_other_dir', 'POST')).toEqual({
        status: 422,
        body: false,
      });
      expect(await call(bridge.socket, '/open/ses_boom', 'POST')).toEqual({
        status: 502,
        body: false,
      });
      expect(await call(bridge.socket, '/open/not-a-session', 'POST')).toEqual({
        status: 400,
        body: false,
      });
      expect(await call(bridge.socket, '/open/ses_orphaned', 'GET')).toEqual({
        status: 405,
        body: false,
      });
    } finally {
      await bridge.close();
    }
  });
});
