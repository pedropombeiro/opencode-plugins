# opencode-agent-count

An [OpenCode](https://opencode.ai) server plugin that publishes the number of working (busy) and waiting (needs-input) agents to cache files, for display in the tmux status bar.

Requires OpenCode 2.

## How it works

- Subscribes to the server-wide event stream and tracks every active session with the same state machine as [opencode-tmux-indicator](../tmux-indicator/): a session is **working** while it runs, and **waiting** while it asks for a permission or a form answer.
- On every change, writes two display-ready lines:
  - `$XDG_CACHE_HOME/opencode/agent-count-busy` (default `~/.cache/opencode/agent-count-busy`), for example `🤖 ⚙ 2 `
  - `$XDG_CACHE_HOME/opencode/agent-count-waiting` (default `~/.cache/opencode/agent-count-waiting`), for example `⏸ 1 `
- The 🤖 bot emoji leads the segment; the waiting part carries it when the busy part is empty.
- Each file is empty when its count is zero, so the tmux segment hides per part.
- A server plugin sees sessions that TUI plugins cannot: `opencode run` sessions, automations, and sessions in other windows. The count is server-wide.
- Counts are event-driven. Sessions that were already busy when the server started are not counted until their next event.

## Display in tmux

The tmux status bar reads each file with `#(cat ...)`. Colours live in the static format string, so each theme's palette applies:

```tmux
set -g status-right '#[fg=colour109]#(cat "$HOME/.cache/opencode/agent-count-busy" 2>/dev/null)#[fg=colour214]#(cat "$HOME/.cache/opencode/agent-count-waiting" 2>/dev/null)#[default] ...'
```

tmux interprets `#[...]` attribute sequences inside `#(...)` output, but ANSI escape sequences are not interpreted.

## Installation

```bash
opencode plugin add opencode-agent-count
```

The plugin takes no options.