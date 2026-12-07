import { errorMessage } from '../../_shared/src/index.ts';
import type { Attempt, Result, Session } from './db.ts';

export type Option = { title: string; value: string; description: string; category: string };

export type Route = { type: string; sessionID?: string };

export type Toast = {
  title?: string;
  message: string;
  variant: 'info' | 'success' | 'warning' | 'error';
};

export type Alert = {
  title: string;
  message: string;
};

export interface ProjectInfo {
  readonly name?: string;
  readonly canonical?: string;
}

export const LIMIT = 30;
const EXCERPT_LENGTH = 120;

export function clip(text: string, length = EXCERPT_LENGTH) {
  const line = text.replace(/\s+/g, ' ').trim();

  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

export function describeSearch(search: Pick<Attempt, 'mode' | 'include'>) {
  const parts = [search.mode === 'words' ? 'all words' : 'exact phrase'];

  if (search.include.includes('tools')) parts.push('tool output');
  return parts.join(', ');
}

export function noMatches(result: Result) {
  const searches = result.searches.map(describeSearch).join('; ');

  return `No sessions matched "${clip(result.query, 40)}". Searched: ${searches}.`;
}

export function dialogTitle(result: Result, searching = false) {
  const count =
    result.total_sessions > result.sessions.length
      ? `${result.sessions.length} of ${result.total_sessions}`
      : String(result.sessions.length);
  const fallback =
    result.mode === 'words' || result.include.includes('tools')
      ? `, ${describeSearch(result)}`
      : '';
  const status = searching ? ', searching messages…' : '';

  return `Sessions matching "${clip(result.query, 40)}" (${count}${fallback}${status})`;
}

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const SPINNER_INTERVAL_MS = 80;

export interface SearchState {
  query: string;
  result?: Result;
  searching: boolean;
  failed: boolean;
  frame?: number;
}

export function stateTitle(state: SearchState) {
  const title = searchTitle(state);

  if (!state.searching) return title;

  const spinner =
    state.frame === undefined ? '⋯' : SPINNER_FRAMES[state.frame % SPINNER_FRAMES.length];

  return `${spinner} ${title}`;
}

function searchTitle(state: SearchState) {
  const query = clip(state.query, 40);
  const { result } = state;

  if (result?.sessions.length) return dialogTitle(result, state.searching);
  if (state.searching) return `Searching sessions for "${query}"…`;
  if (state.failed) return `Session search failed for "${query}"`;

  return result ? noMatches(result) : `No sessions matched "${query}".`;
}

export function withTitleMatches(full: Result, titles: Result, limit = LIMIT): Result {
  const updated = new Map(full.sessions.map((session) => [session.id, session]));
  const kept = titles.sessions.map((session) => updated.get(session.id) ?? session);
  const shown = new Set(titles.sessions.map((session) => session.id));
  const added = full.sessions.filter((session) => !shown.has(session.id));
  const sessions = [...kept, ...added].slice(0, limit);

  return {
    ...full,
    total_sessions: Math.max(full.total_sessions, sessions.length),
    sessions,
  };
}

function formatDirectory(raw: string, formatPath: (value: string) => string): string {
  const formatted = formatPath(raw);

  return formatted === '~' && raw !== '~' ? `~ (${raw})` : formatted;
}

export function describeProject(
  session: Pick<Session, 'directory' | 'project_id'>,
  project?: ProjectInfo,
  formatPath: (value: string) => string = (value) => value,
): string | undefined {
  const dir = session.directory ? formatDirectory(session.directory, formatPath) : undefined;
  const name = project?.name?.trim() || undefined;
  const rawCanonical =
    project?.canonical && project.canonical !== '/' && session.project_id !== 'global'
      ? project.canonical.replace(/\/+$/, '')
      : undefined;
  const canonical = rawCanonical ? formatDirectory(rawCanonical, formatPath) : undefined;

  const lines: string[] = [];

  if (name) {
    const projectLabel = canonical ? `${name} (${canonical})` : name;

    lines.push(`Project: ${projectLabel}`);
  } else if (canonical) {
    lines.push(`Project: ${canonical}`);
  }

  if (dir) {
    if (!rawCanonical) {
      lines.push(`Directory: ${dir}`);
    } else {
      const rawDir = session.directory.replace(/\/+$/, '') || '/';

      if (rawDir !== rawCanonical) {
        const label = rawDir.startsWith(`${rawCanonical}/`) ? 'Directory' : 'Worktree';

        lines.push(`${label}: ${dir}`);
      }
    }
  }

  return lines.length ? lines.join('\n') : undefined;
}

export function toOptions(
  sessions: Session[],
  kept = 0,
  formatPath: (value: string) => string = (value) => value,
): Option[] {
  if (kept > 0) {
    return [
      ...toOptions(sessions.slice(0, kept), 0, formatPath),
      ...toOptions(sessions.slice(kept), 0, formatPath),
    ];
  }

  const current = sessions.filter((session) => session.same_project === true);
  const other = sessions.filter((session) => session.same_project !== true);

  return [...current, ...other].map((session) => {
    const details = [session.last_match.slice(0, 10)];

    if (session.same_project !== true && session.directory) {
      details.push(formatDirectory(session.directory, formatPath));
    }

    if (session.archived) details.push('archived');
    const excerpt = session.matches[0]?.excerpt;

    if (excerpt) details.push(clip(excerpt));
    return {
      title: session.title || session.id,
      value: session.id,
      description: details.join(' · '),
      category: session.same_project === true ? 'Current project' : 'Other projects',
    };
  });
}

type Searchable = { title: string; category?: string };

export function filterOptions<T extends Searchable>(query: string, options: readonly T[]): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

  if (!terms.length) return [...options];

  return options.filter((option) => {
    const text = `${option.title} ${option.category ?? ''}`.toLowerCase();

    return terms.every((term) => text.includes(term));
  });
}

export interface SessionUI {
  router: { navigate(route: { type: 'session'; sessionID: string }): void };
  tabs: { enabled(): boolean; focus(sessionID: string): unknown };
  format?: { path(value: string): string };
}

export function openSession(
  ui: SessionUI,
  session: Session,
  project?: ProjectInfo,
): Alert | undefined {
  if (session.same_project !== true) {
    const formatPath = ui.format ? (value: string) => ui.format!.path(value) : undefined;
    const location = describeProject(session, project, formatPath);
    const reopen = `Reopen it via the opencode://session/${session.id} deep link, or:\nopencode --session ${session.id}`;

    return {
      title: 'Session belongs to another project',
      message: location ? `${location}\n\n${reopen}` : reopen,
    };
  }

  if (ui.tabs.enabled() && !session.parent_id) ui.tabs.focus(session.id);
  else ui.router.navigate({ type: 'session', sessionID: session.id });
}

export type PromptRequest = {
  sessionID: string;
  text: string;
  delivery: 'queue';
  resume: true;
};

export function summaryPrompt(query: string, session: Session) {
  return [
    `Summarize what the previous session "${session.title}" (${session.id}) discussed about "${query}".`,
    'Read its matches with the `search_sessions` tool:',
    `\`{"query": ${JSON.stringify(query)}, "session_id": "${session.id}", "excerpts": 10, "context": 400}\`.`,
  ].join(' ');
}

export async function summarize(
  query: string,
  session: Session,
  route: Route,
  prompt: (request: PromptRequest) => Promise<unknown>,
): Promise<Toast> {
  if (route.type !== 'session' || !route.sessionID) {
    return { message: 'Open a session to summarize a search result in it', variant: 'warning' };
  }

  try {
    await prompt({
      sessionID: route.sessionID,
      text: summaryPrompt(query, session),
      delivery: 'queue',
      resume: true,
    });
    return { title: 'Summary requested', message: clip(session.title, 60), variant: 'success' };
  } catch (error) {
    const reason = errorMessage(error);

    return { message: `Could not request the summary: ${reason}`, variant: 'error' };
  }
}
