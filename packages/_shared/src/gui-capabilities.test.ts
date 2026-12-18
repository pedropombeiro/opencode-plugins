import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../..');

// The Psychoscript host is default-deny: a GUI script that calls a
// privileged service without the matching capability in plugin.toml fails
// at runtime with "does not declare required capability". Map the host
// Capability table (opencode-plugin-spec docs/api.md) to the call shapes
// the GUI scripts use.
const privilegedCalls: { pattern: RegExp; capability: string }[] = [
  { pattern: /\bProcess\s*\./, capability: 'process' },
  { pattern: /\bAskpass\s*\./, capability: 'process' },
  { pattern: /\bHttp\s*\./, capability: 'network' },
  { pattern: /\bWebSocket\s*\./, capability: 'network' },
  {
    pattern:
      /Workspace\.(WriteFileAsync|CreateDirAsync|DeleteFileAsync|RenameFileAsync|SaveDownloadAsync|SaveFileAsAsync|OpenIn)\s*\(/,
    capability: 'workspace-write',
  },
  { pattern: /\bTerminal\s*\./, capability: 'terminal' },
  { pattern: /Server\.PairAsync\s*\(/, capability: 'server-write' },
  { pattern: /Composer\.SendAttachment\s*\(/, capability: 'server-write' },
  { pattern: /\bAddServerSource\s*\(/, capability: 'servers' },
  { pattern: /Servers\.Connect\s*\(/, capability: 'servers' },
  { pattern: /\bSecrets\s*\./, capability: 'secrets' },
  { pattern: /\bEmbeds\s*\./, capability: 'embeds' },
  { pattern: /\bBrowser\s*\./, capability: 'embeds' },
  { pattern: /\bAddWindow\s*\(/, capability: 'windows' },
  { pattern: /\bWindows\s*\./, capability: 'windows' },
  { pattern: /Audio\.StartCaptureAsync\s*\(/, capability: 'microphone' },
  { pattern: /System\.Clipboard(Text|Image)Async\s*\(/, capability: 'clipboard-read' },
  { pattern: /\bPower\s*\./, capability: 'power' },
  { pattern: /\bShaders\s*\./, capability: 'shaders' },
];

// Server.RpcAsync also satisfies "server-rpc", which "server-write" implies.
function undeclaredCapabilities(source: string, declared: Set<string>): string[] {
  const missing: string[] = [];

  if (
    /Server\.RpcAsync\s*\(/.test(source) &&
    !declared.has('server-write') &&
    !declared.has('server-rpc')
  ) {
    missing.push('server-write');
  }

  for (const match of source.matchAll(/Server\.RequestAsync\(\s*['"]([A-Z]+)['"]/g)) {
    const method = match[1];

    if (method !== 'GET' && method !== 'HEAD' && !declared.has('server-write')) {
      missing.push('server-write');
      break;
    }
  }

  for (const { pattern, capability } of privilegedCalls) {
    if (pattern.test(source) && !declared.has(capability)) {
      missing.push(capability);
    }
  }

  return missing;
}

async function guiScriptSources(guiDir: string): Promise<string[]> {
  const scripts: string[] = [];

  for (const file of await readdir(guiDir)) {
    if (!file.endsWith('.js')) continue;

    // .mise/bundle.ts generates pill.js and views.js from the src
    // TypeScript; only the hand-written sources carry host calls.
    let generatedFrom: string | null = null;

    if (file === 'pill.js') {
      generatedFrom = 'gui-pill.ts';
    } else if (file === 'views.js') {
      generatedFrom = 'gui-views.ts';
    }

    if (generatedFrom && (await Bun.file(path.join(guiDir, '../../src', generatedFrom)).exists())) {
      continue;
    }

    scripts.push(file);
  }

  return scripts;
}

describe('GUI plugin manifests', () => {
  test('declare every privileged capability the GUI calls', async () => {
    const packagesDir = path.join(repoRoot, 'packages');
    const violations: string[] = [];

    for (const entry of await readdir(packagesDir, { withFileTypes: true })) {
      const guiDir = path.join(packagesDir, entry.name, 'gui');

      if (!(await Bun.file(path.join(guiDir, 'plugin.toml')).exists())) continue;

      const manifest = await Bun.file(path.join(guiDir, 'plugin.toml')).text();
      const declared = new Set(
        manifest
          .match(/^capabilities = \[(.*)\]$/m)?.[1]
          .match(/"([^"]+)"/g)
          ?.map((name) => name.slice(1, -1)) ?? [],
      );

      for (const script of await guiScriptSources(guiDir)) {
        const missing = undeclaredCapabilities(
          await Bun.file(path.join(guiDir, script)).text(),
          declared,
        );

        if (missing.length > 0) {
          violations.push(
            `${entry.name}/gui/${script}: undeclared capabilities ${missing.join(', ')}`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
