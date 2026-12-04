# shellcheck shell=bash
# shellcheck disable=SC2154 # env.sh sets repo_root before sourcing this.
# Sourced by .mise/demo/env.sh. Starts a tmux session with OpenCode's shell on top. tmux pipes that
# pane's raw output to a log so the monitor pane below can decode the plugin's OSC 9;4 reports.

tty_log="$DEMO_ROOT/tty.log"
: >"$tty_log"
bun_bin="$(cd "$repo_root" && mise which bun)"
monitor="$repo_root/packages/terminal-progress/demo/osc-monitor.ts"

demo_tmux() {
  tmux -L opencode-demo -f "$repo_root/.mise/demo/tmux.conf" "$@"
}

# A failed recording can leave the previous demo server running.
demo_tmux kill-server 2>/dev/null || true
demo_tmux new-session -d -s demo -n opencode "env TERM_PROGRAM=ghostty bash --norc --noprofile"
demo_tmux set -g status off
demo_tmux pipe-pane -O -t demo:1.1 "cat >>'$tty_log'"
demo_tmux select-pane -t demo:1.1 -T 'OpenCode (TERM_PROGRAM=ghostty)'
demo_tmux split-window -v -l 6 -t demo:1 "'$bun_bin' '$monitor' '$tty_log'"
demo_tmux select-pane -t demo:1.2 -T 'Terminal tab progress (decoded OSC 9;4)'
demo_tmux select-pane -t demo:1.1
