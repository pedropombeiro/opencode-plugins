import { readFileSync } from 'node:fs';

const FALLBACK_VERSION = 'unknown';

/**
 * Resolves the plugin's own package version for the Session metadata block,
 * so a reader can tell which opencode-vent release produced each vent. The
 * dist bundle sits next to package.json in the installed npm layout, and the
 * same relative URL resolves from src/ in the repository.
 */
export function resolvePluginVersion(packageUrl: URL): string {
  try {
    const parsed = JSON.parse(readFileSync(packageUrl, 'utf8')) as {
      name?: unknown;
      version?: unknown;
    };
    const name = typeof parsed.name === 'string' ? parsed.name : 'opencode-vent';
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';

    return version ? `${name}@${version}` : `${name}@${FALLBACK_VERSION}`;
  } catch {
    return `opencode-vent@${FALLBACK_VERSION}`;
  }
}
