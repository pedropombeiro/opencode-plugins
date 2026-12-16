# opencode-terminal-progress

An [OpenCode](https://opencode.ai) CLI plugin that reports agent status and tab progress using
[OSC 7501 (Program Status Protocol)](https://www.superlogical.com/rex/docs/build/program-status) and
[OSC 9;4](https://iterm2.com/documentation-escape-codes.html).

The recording terminal can't draw OSC 9;4 progress. The bottom pane decodes the plugin reports and
draws them as a tab progress bar.

![Demo: the decoded progress state moves from busy to waiting while the agent asks a question, back to busy, and clears when the agent finishes.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/terminal-progress/images/demo.gif)

Requires OpenCode 2. For OpenCode 1, install the `opencode-v1` dist-tag
(`npm install opencode-terminal-progress@opencode-v1`).

## Protocols and supported terminals

### OSC 7501 (Program Status)

Outside tmux (when `TMUX` is unset), the plugin always writes OSC 7501 reports directly to the
terminal device: `/dev/tty` on Unix-like systems and `\\.\CONOUT$` on Windows. Terminals without
OSC 7501 support ignore unknown OSC sequences. Status reporting works automatically in
[Rex](https://www.superlogical.com/rex/), [herdr.dev](https://herdr.dev) (`herdr-core`), and
future implementing terminals without an allowlist.

Inside tmux (when `TMUX` is set), the plugin wraps OSC 7501 reports in DCS passthrough, the same
way it wraps OSC 9;4. tmux drops the wrapped reports when `allow-passthrough` is off. With
`allow-passthrough all`, tmux forwards them to every client of the session. One agent then
updates every tab, and the last report wins. With `allow-passthrough on`, only clients that view
the pane's window receive them.

Check the path between tmux and the terminal. A single tmux layer in a local terminal or direct
SSH session can deliver OSC 7501. In the tested mosh session, the report did not reach the
terminal even with passthrough enabled. Use `opencode-tmux-indicator` in the tmux status bar
over mosh. In nested tmux, the inner server sends a raw report to the outer pane. An outer
tmux 3.8a drops that report. To isolate passthrough problems, test with a direct connection
and one tmux layer first.

Reports carry no `id`, so multiple OpenCode instances in one tmux session overwrite each other's
root record. tmux 3.9 forwards the active pane's status natively and removes the stale status on
window switches. Use `opencode-tmux-indicator` for tmux window state.

### OSC 9;4 (Tab Progress)

The plugin writes OSC 9;4 progress reports on detected supporting hosts:

| Terminal                                                  | Detection                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| [Ghostty](https://ghostty.org)                            | `TERM_PROGRAM=ghostty`                                      |
| [iTerm2](https://iterm2.com)                              | `TERM_PROGRAM=iTerm.app`, `LC_TERMINAL`, `ITERM_SESSION_ID` |
| [kitty](https://sw.kovidgoyal.net/kitty/)                 | `KITTY_WINDOW_ID`, `TERM_PROGRAM=kitty`                     |
| [WezTerm](https://wezfurlong.org/wezterm/)                | `TERM_PROGRAM=WezTerm`, `WEZTERM_EXECUTABLE`                |
| [Windows Terminal](https://github.com/microsoft/terminal) | `WT_SESSION`                                                |

The plugin skips OSC 9;4 when `HC_TERMINAL_ID` is set (`herdr-core` sets `TERM_PROGRAM=ghostty` and
uses OSC 7501 for status). Inside tmux, OSC 9;4 uses DCS passthrough when the outer terminal is one
of the hosts above, and becomes a no-op otherwise.

kitty is supported on **0.47+**. Version 0.47 and newer draw an in-window progress bar (see
`progress_bar` in `kitty.conf`). Versions 0.39-0.46 only showed a percentage in the tab title, and
earlier versions treated OSC 9;4 as notifications. The kitty terminal does not set `TERM_PROGRAM`,
so the plugin detects it via `KITTY_WINDOW_ID` (also inside tmux), unless a nested terminal sets
`TERM_PROGRAM`. The plugin stays inactive for OSC 9;4 unless it confirms version 0.47 or newer. It
checks the version by running `kitty --version` on `/proc/<KITTY_PID>/exe` (Linux) or on the binary
in `KITTY_INSTALLATION_DIR` (Linux and macOS).

Set `OPENCODE_TERMINAL_PROGRESS=0` (or `false`/`no`) to disable all reporting.

### Delivery limits: nested tmux and mosh

Passthrough delivery needs a direct terminal connection. A direct local tmux or an
ssh-attached tmux delivers the reports. Two cases drop them:

- **Nested tmux.** An inner tmux forwards the unwrapped OSC payload to the outer tmux pane.
  tmux 3.8a drops the raw OSC 7501 from pane output because it has no OSC 7501 tracking.
  tmux 3.9 adds the tracking and fixes the nested case. On tmux 3.8a or older, the status
  never reaches the terminal, regardless of the ssh or mosh transport. Use a direct
  (non-nested) connection until then.
- **mosh.** mosh relays a screen-state model, not a raw byte stream, and drops the
  passthrough payload that tmux forwards (verified 2026-12-14). Tab status cannot cross
  mosh. Over mosh, the `opencode-tmux-indicator` status bar text is the working agent
  signal because it is screen content.

## State mapping

When multiple visible sessions exist in one OpenCode TUI, the plugin aggregates their states by
priority: `blocked` > `working` > `error` > `done` > `idle`. Attaching to or switching to a session
that already has a pending permission or form reports `blocked` immediately. A running background
shell owned by a visible session keeps the state at `working` instead of `done` or `idle`.

| Agent state        | OSC 7501 report                                             | OSC 9;4 indicator |
| ------------------ | ----------------------------------------------------------- | ----------------- |
| Working            | `state=working:app=opencode`                                | Indeterminate     |
| Waiting permission | `state=blocked:kind=permission:app=opencode[:msg=<base64>]` | Paused at 50%     |
| Waiting question   | `state=blocked:kind=question:app=opencode[:msg=<base64>]`   | Paused at 50%     |
| Finished turn      | `state=done:app=opencode`                                   | Cleared           |
| Error              | `state=error:app=opencode`                                  | Error (red)       |
| Interrupted / idle | `state=idle:app=opencode`                                   | Cleared           |
| Exit / disposal    | `state=clear`                                               | Cleared           |

## Installation

```bash
opencode plugin add opencode-terminal-progress
```

This adds the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["opencode-terminal-progress"]
}
```

The plugin runs in the terminal interface, so it keeps working when the CLI connects to a remote
server.

## License

[MIT](../../LICENSE)
