# opencode-agent-count

An [OpenCode](https://opencode.ai) server plugin that publishes the number of working (busy) and waiting (needs-input) agents to cache files, for display in the tmux status bar.

Requires OpenCode 2.

## How it works

- Subscribes to the server-wide event stream and tracks every active session with the same state machine as [opencode-tmux-indicator](../tmux-indicator/): a session is **working** while it runs, and **waiting** while it asks for a permission or a form answer.
- On every change, writes two bare counts:
  - `$XDG_CACHE_HOME/opencode/agent-count-busy` (default `~/.cache/opencode/agent-count-busy`)
  - `$XDG_CACHE_HOME/opencode/agent-count-waiting` (default `~/.cache/opencode/agent-count-waiting`)
- Each file is empty when its count is zero. The plugin publishes data only: icons, spacing, and colours belong to the tmux config, which knows the terminal font and theme.
- A server plugin sees sessions that TUI plugins cannot: `opencode run` sessions, automations, and sessions in other windows. The count is server-wide.
- Counts are event-driven. A server restart or plugin reload clears the count, and sessions that were already busy then rejoin it through their next `session.step.started` event, which fires every model step while an agent works. A session whose whole turn falls inside the gap stays uncounted, because the plugin receives no events from it.

## Display in tmux

The tmux status bar reads each file with `#(cat ...)`. A `#{?#{!=:...}}` test hides a part while its file is empty, so icons, spacing, colours, and zero-hiding all live in the tmux config:

```tmux
set -g status-right '#{?#{!=:#(cat "$HOME/.cache/opencode/agent-count-busy" 2>/dev/null),},#[fg=colour109]⚙ #(cat "$HOME/.cache/opencode/agent-count-busy") ,}#{?#{!=:#(cat "$HOME/.cache/opencode/agent-count-waiting" 2>/dev/null),},#[fg=colour214]⏸ #(cat "$HOME/.cache/opencode/agent-count-waiting") ,}#{...}'
```

Nerd Font glyphs render single-width and take the segment colour, which usually looks cleaner in a status bar than double-width colour emoji.

## Installation

```bash
opencode plugin add opencode-agent-count
```

A local build can use auto-discovery instead:

```bash
mise run install-local agent-count
```

The plugin takes no options.