# opencode-tmux-indicator

An [OpenCode](https://opencode.ai) CLI plugin that sets a tmux window option
(`@opencode-waiting`) when the agent is waiting for user input (permission prompt or question),
and clears it when the agent resumes.

![Demo: while the agent waits for an answer, the tmux status line flags its window; Prefix M-n jumps back to it, and answering clears the flag.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/tmux-indicator/images/demo.gif)

Requires OpenCode 2. For OpenCode 1, install the `opencode-v1` dist-tag
(`npm install opencode-tmux-indicator@opencode-v1`).

## How it works

Tracks waiting conversations separately and sets `@opencode-waiting 1` on their tmux window.
The flag stays set until every plugin instance in the window has cleared its waiting sessions.
A 3-second startup grace period delays indicators, preserving requests that remain pending.
On startup and whenever a tab or route opens a new session (or session family), the plugin syncs
existing pending permissions and forms so already-waiting sessions are flagged immediately.

The plugin also writes a BEL character to the pane TTY so tmux sets the
`window_bell_flag` on the window. This lets you jump to the next waiting window
with `Prefix + M-n` (`next-window -a`).

You can use the option in your tmux status line to show a visual indicator, e.g.:

```
set -g status-right "#{?@opencode-waiting, waiting,} #H"
```

The plugin is a no-op when `$TMUX` or `$TMUX_PANE` are not set.

## Navigate to a waiting conversation

Each plugin instance exposes an HTTP Unix socket inside a private temporary directory and
publishes two pane options:

- `@opencode-tui-target-<instance ID>` is set for the lifetime of the TUI instance so navigators
  can discover running TUIs by directory even when nothing is currently waiting.
- `@opencode-waiting-target-<instance ID>` is set while the instance has at least one waiting
  session.

Use `tmux show-options -p -t PANE` to discover the options, then read each value with
`tmux show-option -pqv -t PANE OPTION`.

The socket accepts four requests:

- `GET /waiting` returns a sorted JSON array of currently waiting OpenCode session IDs.
- `GET /info` returns `{ "directory": string | null, "waiting": string[] }` for the TUI instance.
- `POST /select/SESSION_ID` displays a waiting session in the OpenCode terminal interface that
  owns the socket. It returns `true` once the plugin has asked the interface to show the session,
  HTTP 404 if the session is no longer waiting, or HTTP 502 if navigation fails.
- `POST /open/SESSION_ID` opens any same-directory session (even if not currently open in a tab or
  listed in `/waiting`), syncing its metadata first. It returns HTTP 200 (`true`) on success, HTTP
  400 on a malformed ID, HTTP 404 if the session does not exist, HTTP 405 on a non-POST request,
  HTTP 422 if the session belongs to another directory, or HTTP 502 if navigation fails.

The plugin runs inside the terminal interface, so it focuses the session's tab when session tabs
are enabled for root sessions and navigates directly for child sessions or when tabs are disabled.
OpenCode does not need to expose a TCP port.

Navigators should query each socket, cycle through individual sessions, and remove stale pane
options when the owning process has exited.

## Install a local build

Run `mise run install-local tmux-indicator` from the repository root to install a bundled copy
at `~/.config/opencode/plugins/tmux-indicator/tui.js`. Remove the npm plugin entry from your
`cli.json` to avoid loading both copies, then restart OpenCode.

## Recommended tmux settings

The BEL trigger works with tmux's default `monitor-bell on` setting. To prevent
the bell from forwarding to your terminal emulator (which may play a sound or
flash), add these to your `tmux.conf`:

```tmux
set -gw window-status-bell-style default  # prevent the bell style from overriding your custom status format
set -g bell-action none                   # suppress BEL forwarding and messages; window_bell_flag is still set
```

## Prerequisites

[tmux](https://github.com/tmux/tmux) must be running and `$TMUX` / `$TMUX_PANE` set in the
environment where OpenCode is launched.

## Installation

```bash
opencode plugin add opencode-tmux-indicator
```

This adds the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["opencode-tmux-indicator"]
}
```

The plugin runs in the terminal interface, which is where `$TMUX` and `$TMUX_PANE` are set, so it
keeps working when the CLI connects to a remote server.

## License

[MIT](../../LICENSE)
