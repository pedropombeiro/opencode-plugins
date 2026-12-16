import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOscTransport, defaultTtyPath, openTtyWriter, type TtyWriter } from './osc.ts';

function memoryWriter() {
  const writes: string[] = [];
  let closed = false;
  const writer: TtyWriter = {
    write(data) {
      writes.push(data);
    },
    close() {
      closed = true;
    },
  };

  return { writer, writes, isClosed: () => closed };
}

describe('createOscTransport', () => {
  test('writes BEL-terminated OSC 9;4 and ST-terminated OSC 7501 outside tmux', () => {
    const mock = memoryWriter();
    const osc = createOscTransport(mock.writer, { inTmux: false });

    osc.writeOsc94('3');
    osc.writeOsc7501('state=working:app=opencode');
    osc.close();

    expect(mock.writes).toEqual(['\x1b]9;4;3\x07', '\x1b]7501;state=working:app=opencode\x1b\\']);
    expect(mock.isClosed()).toBe(true);
  });

  test('wraps OSC 9;4 and OSC 7501 in tmux DCS passthrough', () => {
    const mock = memoryWriter();
    const osc = createOscTransport(mock.writer, { inTmux: true });

    osc.writeOsc94('4;50');
    osc.writeOsc7501('state=clear');

    expect(mock.writes).toEqual([
      '\x1bPtmux;\x1b\x1b]9;4;4;50\x07\x1b\\',
      '\x1bPtmux;\x1b\x1b]7501;state=clear\x07\x1b\\',
    ]);
  });
});

describe('defaultTtyPath', () => {
  test('returns the Windows console device on win32', () => {
    expect(defaultTtyPath('win32')).toBe('\\\\.\\CONOUT$');
  });

  test('returns /dev/tty on other platforms', () => {
    expect(defaultTtyPath('linux')).toBe('/dev/tty');
    expect(defaultTtyPath('darwin')).toBe('/dev/tty');
  });
});

describe('openTtyWriter', () => {
  test('writes to a file path and ignores writes/closes after closing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'osc-tty-'));
    const file = join(dir, 'tty');

    try {
      const writer = openTtyWriter(file);

      expect(writer).toBeDefined();
      writer!.write('hello');
      writer!.close();
      writer!.write('ignored');
      writer!.close();

      expect(readFileSync(file, 'utf8')).toBe('hello');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns undefined when the path cannot be opened', () => {
    expect(openTtyWriter('/nonexistent-dir-osc-test/tty')).toBeUndefined();
  });
});
