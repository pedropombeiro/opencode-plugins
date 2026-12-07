import { describe, expect, test } from 'bun:test';
import { formatCommentBody, formatIssueBody } from './format.ts';
import { sampleInput, sampleMetadata } from './testing.ts';
describe('formatting', () => {
  test('formats structured issue body and comment body with session metadata', () => {
    const issueBody = formatIssueBody(sampleInput, sampleMetadata);

    expect(issueBody).toContain('## Friction');
    expect(issueBody).toContain('## Context');
    expect(issueBody).toContain('## Evidence / Reproduction');
    expect(issueBody).toContain('## Suggested Improvement');
    expect(issueBody).toContain('<details>');
    expect(issueBody).toContain('- **Branch**: `feature/test`');
    expect(issueBody).toContain('- **Session**: `ses_12345`');
    expect(issueBody).toContain(
      '- **Repository**: `gitlab.com/example/project` (<https://gitlab.com/example/project>)',
    );

    const commentBody = formatCommentBody(sampleInput, sampleMetadata);

    expect(commentBody).toContain('Additional occurrence reported on 2026-11-20.');
    expect(commentBody).toContain('### Context');
  });

  test('omits the forge project URL when the remote has no dot-separated host or path', () => {
    for (const remote of ['local-path', 'noslash', 'not-a-forge/repo']) {
      const body = formatIssueBody(sampleInput, { ...sampleMetadata, remote });

      expect(body).toContain(`- **Repository**: \`${remote}\``);
      expect(body).not.toMatch(/https?:\/\//);
    }
  });

  test('records environmental provenance rows and an unrelated marker in the metadata block', () => {
    const body = formatIssueBody(sampleInput, {
      ...sampleMetadata,
      pluginVersion: 'opencode-vent@0.8.0',
      appVersion: '2.4.2',
      host: 'nas (linux 6.12.1)',
    });

    expect(body).toContain('- **Plugin**: `opencode-vent@0.8.0`');
    expect(body).toContain('- **OpenCode**: `2.4.2`');
    expect(body).toContain('- **Host**: `nas (linux 6.12.1)`');
    expect(body).not.toContain('**Unrelated**');
  });

  test('marks an unrelated filing in place of the omitted checkout rows', () => {
    const body = formatIssueBody(sampleInput, {
      ...sampleMetadata,
      directory: undefined,
      remote: undefined,
      branch: undefined,
      unrelatedReason: 'The friction concerns the NAS shell, not this checkout.',
    });

    expect(body).toContain(
      '- **Unrelated**: The friction concerns the NAS shell, not this checkout.',
    );
    expect(body).not.toContain('**Directory**');
    expect(body).not.toContain('**Repository**');
    expect(body).not.toContain('**Branch**');
    expect(body).toContain('- **Session**: `ses_12345`');
  });

  test('escapes standalone GitLab quick-action lines and closes unclosed fences in user text', () => {
    const body = formatIssueBody(
      {
        title: 'Quick action test',
        friction:
          'quoting a command:\n/close\n/label ~bug\r/reopen\n    ```\n/confidential\n    ```',
        context: 'Checking quick action escaping.',
        evidence: '```text\n    ```\n/reopen\n',
        suggestion: 'Use `/close` inline or escape it.',
      },
      sampleMetadata,
    );

    expect(body).toContain('\\/close');
    expect(body).toContain('\\/label ~bug');
    expect(body).toContain('\\/reopen');
    expect(body).toContain('    ```\n\\/confidential\n    ```');
    expect(body).toContain('```text\n    ```\n/reopen\n```');
  });
});
