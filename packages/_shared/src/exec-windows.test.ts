import { describe, expect, mock, test } from 'bun:test';
import type { ExecFileOptions } from 'node:child_process';

// CI runs on macOS, where windowsHide does nothing, so the mock records the
// options exec passes to execFile and the test asserts the Windows-only
// option directly. Capture the original execFile first: mock.module patches
// the module in place, so a late property read would recurse into the mock.
const real = await import('node:child_process');
const realExecFile = real.execFile;
const recordedCalls: unknown[][] = [];

await mock.module('node:child_process', () => ({
  ...real,
  execFile: (...call: Parameters<typeof realExecFile>) => {
    recordedCalls.push(call);

    return realExecFile(...call);
  },
}));

const { exec } = await import('./exec.ts');

describe('exec windowsHide', () => {
  test('passes windowsHide to execFile so Windows does not show a console window', async () => {
    const result = await exec('sh', ['-c', 'true']);

    expect(result.code).toBe(0);
    expect((recordedCalls.at(-1)?.[2] as ExecFileOptions | undefined)?.windowsHide).toBe(true);
  });
});
