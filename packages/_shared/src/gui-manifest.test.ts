import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

// Release-please bumps package.json together with the gui/plugin.toml
// extra-files entry, and .mise/bundle.ts syncs the manifest on every build.
// This test catches any path that leaves the committed manifest stale, so a
// shipped gui folder never carries an older version than its package.
const repoRoot = path.resolve(import.meta.dirname, '../../..');

describe('GUI plugin manifests', () => {
  test('plugin.toml mirrors the package.json version', async () => {
    const packagesDir = path.join(repoRoot, 'packages');
    const drift: string[] = [];

    for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
      const pluginTomlPath = path.join(packagesDir, entry.name, 'gui', 'plugin.toml');

      if (!(await Bun.file(pluginTomlPath).exists())) continue;

      const packageJson = await Bun.file(path.join(packagesDir, entry.name, 'package.json')).json();
      const manifest = (await Bun.file(pluginTomlPath).text()).match(/^version = "(.*)"$/m);

      if (manifest?.[1] === packageJson.version) continue;

      const found = manifest?.[1] ?? 'missing';

      drift.push(
        `${entry.name}: gui/plugin.toml version "${found}" != package.json "${packageJson.version}"`,
      );
    }

    expect(drift).toEqual([]);
  });
});
