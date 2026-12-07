import { describe, expect, test } from 'bun:test';
import { resolvePluginVersion } from './version.ts';

describe('resolvePluginVersion', () => {
  test('reads the package name and version from the real package.json', () => {
    const resolved = resolvePluginVersion(new URL('../package.json', import.meta.url));

    expect(resolved).toMatch(/^opencode-vent@\d+\.\d+\.\d+/);
  });

  test('falls back to unknown when the package manifest is missing', () => {
    const resolved = resolvePluginVersion(
      new URL('../package.json.does-not-exist', import.meta.url),
    );

    expect(resolved).toBe('opencode-vent@unknown');
  });
});
