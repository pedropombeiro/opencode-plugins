import type { Exec } from '../../exec';

interface PipelineRef {
  project: string;
  id: string;
}

interface Job {
  id: number;
  name: string;
  stage?: string;
  status: string;
  web_url?: string;
  failure_reason?: string;
  downstream_pipeline?: { id?: number; project_id?: number; web_url?: string } | null;
}

const numericID = (id: unknown) =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? String(id) : undefined;

function pipelineProject(host: string, id: string, url?: string) {
  if (typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.host !== host) return undefined;
    const match = /^(\/.+?)(?:\/-)?\/pipelines\/([1-9]\d*)\/?$/.exec(parsed.pathname);
    if (match?.[2] === id) return decodeURIComponent(match[1]!.slice(1));
  } catch {
    // An unusable URL cannot establish the project that owns the pipeline.
  }
}

function jobData(job: Job) {
  const { id, name, stage, web_url: url, failure_reason: reason } = job;
  return { id, name, stage, url, reason };
}

interface PipelineInspection {
  pipeline: PipelineRef;
  builds: ReturnType<typeof jobData>[];
  triggers: (ReturnType<typeof jobData> & { downstream?: PipelineRef; unavailable?: string })[];
  unavailable: string[];
}

export type GitLabFailureInventory = { pipelines: PipelineInspection[] } | { unavailable: string };

const MAX_PIPELINES = 12;
const pipelineKey = ({ project, id }: PipelineRef) => `${project}:${id}`;

// Read inventory only. The investigating session reads build traces with its own tools.
export async function inspectGitLabPipeline(
  run: Exec,
  directory: string,
  host: string,
  root: { id: string; url?: string },
  project: string,
): Promise<GitLabFailureInventory> {
  const id = /^(?:gid:\/\/gitlab\/Ci::Pipeline\/)?([1-9]\d*)$/.exec(root.id)?.[1];
  if (!id) return { unavailable: 'GitLab did not provide a usable REST pipeline ID.' };

  async function readJobs(pipeline: PipelineRef, kind: 'jobs' | 'trigger_jobs'): Promise<Job[]> {
    const base = `projects/${encodeURIComponent(pipeline.project)}/pipelines/${pipeline.id}`;
    const list = (endpoint: string) =>
      run(
        'glab',
        ['api', '--hostname', host, '--paginate', `${base}/${endpoint}?scope=failed`],
        directory,
      );
    let result = await list(kind);
    // Older GitLab versions expose the same trigger list as /bridges.
    if (kind === 'trigger_jobs' && result.code !== 0 && /\b404\b/.test(result.stderr))
      result = await list('bridges');
    if (result.code !== 0) throw new Error('Could not list jobs');
    const jobs: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(jobs)) throw new Error('Expected a job list');
    return jobs.filter(
      (job): job is Job =>
        job?.status === 'failed' && numericID(job.id) !== undefined && typeof job.name === 'string',
    );
  }

  const first = { id, project: pipelineProject(host, id, root.url) ?? project };
  const pending = [first];
  const scheduled = new Set([pipelineKey(first)]);
  const pipelines: PipelineInspection[] = [];
  for (const pipeline of pending) {
    const [builds, triggers] = await Promise.allSettled([
      readJobs(pipeline, 'jobs'),
      readJobs(pipeline, 'trigger_jobs'),
    ]);
    const inspection: PipelineInspection = { pipeline, builds: [], triggers: [], unavailable: [] };
    if (builds.status === 'fulfilled') inspection.builds = builds.value.map(jobData);
    else inspection.unavailable.push('Could not list failed builds.');
    if (triggers.status === 'fulfilled') {
      inspection.triggers = triggers.value.map((job) => {
        const child = job.downstream_pipeline;
        const childID = numericID(child?.id);
        const childProject =
          childID &&
          (numericID(child?.project_id) ?? pipelineProject(host, childID, child?.web_url));
        const data = jobData(job);
        if (!childID || !childProject)
          return {
            ...data,
            unavailable: 'GitLab did not provide the downstream project and pipeline IDs.',
          };
        const downstream = { project: childProject, id: childID };
        const key = pipelineKey(downstream);
        if (!scheduled.has(key)) {
          if (scheduled.size >= MAX_PIPELINES)
            return {
              ...data,
              downstream,
              unavailable: 'The downstream inspection limit was reached.',
            };
          scheduled.add(key);
          pending.push(downstream);
        }
        return { ...data, downstream };
      });
    } else inspection.unavailable.push('Could not list failed trigger jobs.');
    pipelines.push(inspection);
  }
  return { pipelines };
}
