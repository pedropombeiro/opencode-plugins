var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true
    });
};

// packages/session-finder/src/gui-views.ts
var exports_gui_views = {};
__export(exports_gui_views, {
  LIMIT: () => LIMIT,
  createDesktopSearch: () => createDesktopSearch,
  stateTitle: () => stateTitle,
  toOptions: () => toOptions,
  withTitleMatches: () => withTitleMatches
});
module.exports = __toCommonJS(exports_gui_views);

// packages/_shared/src/error.ts
function errorMessage(error) {
  if (error instanceof Error)
    return error.message;
  if (error && typeof error === "object") {
    if ("message" in error && typeof error.message === "string")
      return error.message;
    try {
      const text = String(error);
      if (text !== "[object Object]")
        return text;
    } catch {}
    try {
      const json = JSON.stringify(error);
      if (typeof json === "string")
        return json;
    } catch {}
    return "Unknown error";
  }
  try {
    return String(error);
  } catch {
    return "Unknown error";
  }
}

// packages/session-finder/src/present.ts
var LIMIT = 30;
var EXCERPT_LENGTH = 120;
function clip(text, length = EXCERPT_LENGTH) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}
function describeSearch(search) {
  const parts = [search.mode === "words" ? "all words" : "exact phrase"];
  if (search.include.includes("tools"))
    parts.push("tool output");
  return parts.join(", ");
}
function noMatches(result) {
  const searches = result.searches.map(describeSearch).join("; ");
  return `No sessions matched "${clip(result.query, 40)}". Searched: ${searches}.`;
}
function dialogTitle(result, searching = false) {
  const count = result.total_sessions > result.sessions.length ? `${result.sessions.length} of ${result.total_sessions}` : String(result.sessions.length);
  const fallback = result.mode === "words" || result.include.includes("tools") ? `, ${describeSearch(result)}` : "";
  const status = searching ? ", searching messages…" : "";
  return `Sessions matching "${clip(result.query, 40)}" (${count}${fallback}${status})`;
}
var SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
function stateTitle(state) {
  const title = searchTitle(state);
  if (!state.searching)
    return title;
  const spinner = state.frame === undefined ? "⋯" : SPINNER_FRAMES[state.frame % SPINNER_FRAMES.length];
  return `${spinner} ${title}`;
}
function searchTitle(state) {
  const query = clip(state.query, 40);
  const { result } = state;
  if (result?.sessions.length)
    return dialogTitle(result, state.searching);
  if (state.searching)
    return `Searching sessions for "${query}"…`;
  if (state.failed)
    return `Session search failed for "${query}"`;
  return result ? noMatches(result) : `No sessions matched "${query}".`;
}
function withTitleMatches(full, titles, limit = LIMIT) {
  const updated = new Map(full.sessions.map((session) => [session.id, session]));
  const kept = titles.sessions.map((session) => updated.get(session.id) ?? session);
  const shown = new Set(titles.sessions.map((session) => session.id));
  const added = full.sessions.filter((session) => !shown.has(session.id));
  const sessions = [...kept, ...added].slice(0, limit);
  return {
    ...full,
    total_sessions: Math.max(full.total_sessions, sessions.length),
    sessions
  };
}
function formatDirectory(raw, formatPath) {
  const formatted = formatPath(raw);
  return formatted === "~" && raw !== "~" ? `~ (${raw})` : formatted;
}
function toOptions(sessions, kept = 0, formatPath = (value) => value) {
  if (kept > 0) {
    return [
      ...toOptions(sessions.slice(0, kept), 0, formatPath),
      ...toOptions(sessions.slice(kept), 0, formatPath)
    ];
  }
  const current = sessions.filter((session) => session.same_project === true);
  const other = sessions.filter((session) => session.same_project !== true);
  return [...current, ...other].map((session) => {
    const details = [session.last_match.slice(0, 10)];
    if (session.same_project !== true && session.directory) {
      details.push(formatDirectory(session.directory, formatPath));
    }
    if (session.archived)
      details.push("archived");
    const excerpt = session.matches[0]?.excerpt;
    if (excerpt)
      details.push(clip(excerpt));
    return {
      title: session.title || session.id,
      value: session.id,
      description: details.join(" · "),
      category: session.same_project === true ? "Current project" : "Other projects"
    };
  });
}

// packages/session-finder/src/gui-views.ts
function createDesktopSearch(search, update, formatError = errorMessage) {
  let generation = 0;
  function cancel() {
    generation += 1;
  }
  async function run(input) {
    cancel();
    const current = generation;
    const query = input.trim();
    update({ query, titleCount: 0, searching: !!query });
    if (!query)
      return;
    let preview;
    const titles = search({ query, limit: LIMIT, titles: true }).then((result) => {
      if (current !== generation || !result?.sessions.length)
        return;
      preview = result;
      update({ query, result, titleCount: result.sessions.length, searching: true });
    }, () => {});
    try {
      const full = await search({ query, limit: LIMIT });
      if (current !== generation)
        return;
      await titles;
      if (current !== generation)
        return;
      const result = preview ? withTitleMatches(full, preview) : full;
      update({ query, result, titleCount: preview?.sessions.length ?? 0, searching: false });
    } catch (error) {
      if (current !== generation)
        return;
      update({
        query,
        result: preview,
        titleCount: preview?.sessions.length ?? 0,
        searching: false,
        error: formatError(error)
      });
    }
  }
  return { cancel, run };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = { LIMIT: null, createDesktopSearch: null, stateTitle: null, toOptions: null, withTitleMatches: null });
