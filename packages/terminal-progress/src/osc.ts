import { closeSync, openSync, writeSync } from 'node:fs';

export interface TtyWriter {
  write(data: string): void;
  close(): void;
}

export interface OscTransport {
  writeOsc94(code: string): void;
  writeOsc7501(pairs: string): void;
  close(): void;
}

export function defaultTtyPath(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? '\\\\.\\CONOUT$' : '/dev/tty';
}

export function openTtyWriter(path = defaultTtyPath()): TtyWriter | undefined {
  let fd: number;

  try {
    fd = openSync(path, 'w');
  } catch {
    return undefined;
  }

  return {
    write(data) {
      try {
        writeSync(fd, data);
      } catch {
        // Ignore TTY write errors if the terminal closed
      }
    },
    close() {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors if the descriptor is already closed
      }
    },
  };
}

export function createOscTransport(writer: TtyWriter, options: { inTmux: boolean }): OscTransport {
  return {
    writeOsc94(code) {
      const payload = `9;4;${code}`;
      const esc = options.inTmux
        ? `\x1bPtmux;\x1b\x1b]${payload}\x07\x1b\\`
        : `\x1b]${payload}\x07`;

      writer.write(esc);
    },
    writeOsc7501(pairs) {
      // tmux's DCS parser ends a passthrough at the first ST inside the payload,
      // so the wrapped inner OSC must use BEL. Direct writes keep ST termination.
      const esc = options.inTmux
        ? `\x1bPtmux;\x1b\x1b]7501;${pairs}\x07\x1b\\`
        : `\x1b]7501;${pairs}\x1b\\`;

      writer.write(esc);
    },
    close() {
      writer.close();
    },
  };
}
