import { execFile } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeout?: number;
  stdin?: string;
  signal?: AbortSignal;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
}

function mergeEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env };

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }

  return merged;
}

export function exec(file: string, args: string[], options: ExecOptions = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env ? mergeEnv(options.env) : process.env,
        timeout: options.timeout,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'utf8',
        signal: options.signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr, code: 0 });
          return;
        }

        const code = typeof error.code === 'number' ? error.code : -1;
        const stderrMessage =
          error.killed || typeof error.code !== 'number'
            ? [stderr.trim(), error.message].filter(Boolean).join('\n')
            : stderr || error.message;

        resolve({ stdout, stderr: stderrMessage, code });
      },
    );

    if (child.stdin) {
      child.stdin.on('error', () => {});
      if (options.stdin !== undefined) {
        child.stdin.end(options.stdin);
      } else {
        child.stdin.end();
      }
    }
  });
}
