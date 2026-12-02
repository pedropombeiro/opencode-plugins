import { expect, test } from 'bun:test';
import { inspectGitLabPipeline } from './pipeline-investigation';

test('keeps a failed trigger when GitLab denies access to its downstream pipeline', async () => {
  const endpoints: string[] = [];
  const root = 'projects/group%2Fproject/pipelines/1';
  const child = 'projects/other%2Fproject/pipelines/2';
  const inventory = await inspectGitLabPipeline(
    async (_file, args) => {
      const endpoint = args.at(-1)!;
      endpoints.push(endpoint);
      if (endpoint.startsWith(child)) return { code: 1, stderr: '403 Forbidden', stdout: '' };
      if (endpoint.includes('/trigger_jobs'))
        return { code: 1, stderr: '404 Not Found', stdout: '' };
      const jobs = endpoint.includes('/bridges')
        ? [
            {
              id: 3,
              name: 'downstream',
              status: 'failed',
              downstream_pipeline: {
                id: 2,
                web_url: 'https://gitlab.example.com/other/project/pipelines/2',
              },
            },
          ]
        : [];
      return { code: 0, stderr: '', stdout: JSON.stringify(jobs) };
    },
    '/repo',
    'gitlab.example.com',
    { id: '1' },
    'group/project',
  );
  expect(endpoints).toEqual([
    `${root}/jobs?scope=failed`,
    `${root}/trigger_jobs?scope=failed`,
    `${root}/bridges?scope=failed`,
    `${child}/jobs?scope=failed`,
    `${child}/trigger_jobs?scope=failed`,
  ]);
  expect(inventory).toMatchObject({
    pipelines: [
      {
        triggers: [
          { id: 3, name: 'downstream', downstream: { id: '2', project: 'other/project' } },
        ],
      },
      { unavailable: ['Could not list failed builds.', 'Could not list failed trigger jobs.'] },
    ],
  });
});
