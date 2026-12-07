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
    async () => true,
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

test('does not inspect numeric downstream projects whose canonical paths cannot be verified', async () => {
  const requests: string[] = [];
  const inventory = await inspectGitLabPipeline(
    async (_file, args) => {
      const endpoint = args.at(-1)!;

      requests.push(endpoint);
      if (endpoint === 'projects/3') return { code: 1, stderr: '403 Forbidden', stdout: '' };
      if (endpoint === 'projects/4') return { code: 0, stderr: '', stdout: 'not json' };
      if (endpoint === 'projects/5') return { code: 0, stderr: '', stdout: '{}' };

      const jobs = endpoint.includes('/trigger_jobs')
        ? [3, 4, 5].map((id) => ({
            id,
            name: `trigger-${id}`,
            status: 'failed',
            downstream_pipeline: {
              id,
              project_id: id,
              web_url: `https://gitlab.example.com/public/project/-/pipelines/${id}`,
            },
          }))
        : [];

      return { code: 0, stderr: '', stdout: JSON.stringify(jobs) };
    },
    '/repo',
    'gitlab.example.com',
    { id: '1' },
    'group/project',
    async () => {
      throw new Error('Unverified project reached policy check');
    },
  );

  expect(requests).toEqual([
    'projects/group%2Fproject/pipelines/1/jobs?scope=failed',
    'projects/group%2Fproject/pipelines/1/trigger_jobs?scope=failed',
    'projects/3',
    'projects/4',
    'projects/5',
  ]);
  expect(inventory).toMatchObject({
    pipelines: [
      {
        triggers: [3, 4, 5].map((id) => ({
          id,
          unavailable: expect.stringContaining('check its model policy'),
        })),
      },
    ],
  });
});

test('deduplicates child pipelines and reports when it reaches the inspection limit', async () => {
  const requests: string[] = [];
  const inventory = await inspectGitLabPipeline(
    async (_file, args) => {
      const endpoint = args.at(-1)!;

      requests.push(endpoint);
      const ids = [1, 2, 2, ...Array.from({ length: 12 }, (_, index) => index + 3)];
      const jobs = endpoint.endsWith('/1/trigger_jobs?scope=failed')
        ? ids.map((id, index) => ({
            id: index + 1,
            name: `trigger-${index}`,
            status: 'failed',
            downstream_pipeline: {
              id,
              web_url: `https://gitlab.example.com/group/project/-/pipelines/${id}`,
            },
          }))
        : [];

      return { code: 0, stderr: '', stdout: JSON.stringify(jobs) };
    },
    '/repo',
    'gitlab.example.com',
    { id: '1' },
    'group/project',
    async () => true,
  );

  expect(requests).toHaveLength(24);
  expect(new Set(requests).size).toBe(24);
  expect(JSON.stringify(inventory)).toContain('downstream inspection limit was reached');
});
