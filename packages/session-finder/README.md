# opencode-session-finder

An [OpenCode](https://opencode.ai) plugin that searches the text of previous sessions. It adds
a **Search session messages** command to OpenCode Desktop and the terminal interface. The agent can
also search with `search_sessions` and switch terminal sessions with `open_session`.

The OpenCode session list matches titles only. This plugin reads the messages of every session
in the local database.

![Demo: the agent finds an earlier session with search_sessions, then the Search session messages dialog finds the same session and opens it.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/session-finder/images/demo.gif)

Requires OpenCode 2.3 or later.

## Search from OpenCode Desktop

1. Press **Cmd+Option+F** (**Ctrl+Alt+F** on Linux and Windows), choose **Search session messages**
   from the command palette, or enter `/search-session` in the composer.
2. Enter a keyword or sentence and select **Search**. To search immediately, enter
   `/search-session <keyword or sentence>`.
3. Select a result's title to open the session in a tab.

Title matches appear first, followed by message matches. Results show the last match date and an
excerpt. The search excludes the active session and shows up to 30 sessions. In a remote session,
the command searches that session's server and shows an error if that server does not have
`opencode-session-finder`. From Home, it searches the desktop app's own server.

OpenCode Desktop's built-in **Search sessions** (`Cmd+Shift+F`) filters the session list. This
plugin's **Search session messages** command searches message text and tool output.

OpenCode Web doesn't load third-party GUI plugins. To search from Web, ask the agent to use
`search_sessions` on a server where the plugin is installed.

## Search from the terminal

Open the search with **`<leader>f`** (**Ctrl+X**, then **F**), from the command palette
(**Ctrl+P**) as **Search session messages**, or with `/search-session <keyword or sentence>`.

- Without arguments, the command asks for a keyword or sentence. A search takes several
  seconds on a large database, longer when it falls back to tool output.
- The results list opens right away and fills in as the search runs. Sessions whose titles
  match, such as an MR ID in the title, appear first, within a fraction of a second. The other
  matches appear below them when the message search finishes, without moving the selection.
  The list title shows the search's progress, and closing the list cancels the search.
- Within the title matches and within the other matches, sessions of the current project come
  first. Each entry shows its project, the date of its last match and an excerpt, plus the
  directory for sessions of other projects. The title notes when the results come from a
  fallback search.
- The list's filter keeps sessions whose title or project contains each typed word, in their
  existing order.
- **Enter** focuses the session's tab, or switches to it for child sessions or when tabs are
  off. Sessions of other projects stay closed, and an alert dialog shows the session's project and
  directory along with the `opencode://session/<id>` deep link and `opencode --session <id>`
  command to reopen it.
- **Ctrl+S** (**Summarize here**) queues a prompt in the current session that asks the agent to
  read the session's matches with `search_sessions` and summarize them.
- When nothing matches, the list title lists the searches that ran.

The search excludes the session on screen and shows at most 30 sessions.

## Search with the agent

Ask the agent which earlier session discussed something. It calls `search_sessions`, presents
the matches, and offers to open one, summarize it, or show more matches.

`search_sessions` accepts these options besides `query`:

| Option                         | Effect                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| `words`                        | Matches sessions that contain every word, in any message.                                         |
| `include`                      | Also searches `tools` (commands, file reads, and tool output), `reasoning`, or `system` messages. |
| `fallback`                     | Set to `false` to run only the requested search.                                                  |
| `session_id`                   | Searches one session, for example to read more of its matches.                                    |
| `directory`                    | Searches sessions in a directory and its subdirectories.                                          |
| `current_project`              | Searches sessions of the current project, including its other worktrees.                          |
| `since`, `until`               | Limits matches to a date range (`YYYY-MM-DD`). `until` excludes that day.                         |
| `limit`, `excerpts`, `context` | Sets the number of sessions (10), excerpts per session (3), and characters around a match (100).  |
| `include_current`              | Also searches the calling session.                                                                |

User messages, assistant replies, compaction summaries, and titles are always searched.
Matching is literal and case-insensitive. When a search finds nothing, it's retried with
`words` for a multi-word query, then with tool output included.

In Code Mode, `tools.search_sessions` returns the parsed result object as the tool output
value, so read `result.sessions` directly. The content string carries the same result as
JSON.

Only text stored in the session database is searched. OpenCode moves large tool outputs to
files on disk and keeps a truncated preview in the database, so matches that lived only in
those outputs cannot be found later.

`open_session` focuses another session of the current project in the terminal that shows the
calling session. Pass `close_source: true` to close the calling session's tab afterward. Closing
a tab keeps the conversation in history. The tool fails for sessions of other projects, and
after 3 seconds when no terminal shows the calling session.

## How it works

The server plugin reads the OpenCode database read-only with `bun:sqlite`, in a worker thread
so a long search doesn't block other sessions. The terminal interface asks the server to run
its searches, so a terminal attached to a remote server searches that server's sessions.

The server can't drive the terminal, so `open_session` sends an event that the terminal
interface handles. Only the terminal that shows the calling session, or one of its ancestors,
acts on it.

A session is part of the current project when it has the same project ID. Directories outside a
repository share the `global` project, so those sessions must also share a directory. Without a
current session, such as on the home screen, the project comes from the directory.

The search depends on OpenCode's internal database schema: `session_message`, `session_part`
when present, and `session_v2` (or `session` on older versions). ASCII letters match in any case;
other letters must match the case of the query.

## Installation

```bash
opencode plugin add opencode-session-finder
```

This adds the plugin to `~/.config/opencode/opencode.json`. OpenCode loads the Desktop and
terminal interfaces from the same package:

```json
{
  "plugins": ["opencode-session-finder"]
}
```

## Options

| Option     | Default                                                 | Description                              |
| ---------- | ------------------------------------------------------- | ---------------------------------------- |
| `database` | `${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db` | Path of the OpenCode database to search. |

```json
{
  "plugins": [
    { "package": "opencode-session-finder", "options": { "database": "/path/to/opencode.db" } }
  ]
}
```

The terminal interface takes its options from `cli.json`. Add the plugin there with the same
package name or path as in `opencode.json`:

| Option       | Default | Description                                                                 |
| ------------ | ------- | --------------------------------------------------------------------------- |
| `animations` | `true`  | Animates the results list title while searching. `false` shows `⋯` instead. |

```json
{
  "plugins": [{ "package": "opencode-session-finder", "options": { "animations": false } }]
}
```

## License

[MIT](../../LICENSE)
