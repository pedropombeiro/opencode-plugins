# shellcheck shell=bash
# shellcheck disable=SC2154 # env.sh sets repo_root before sourcing this.
# Sourced by .mise/demo/env.sh. Starts a tmux session with OpenCode's shell on top and a mock
# Home Assistant below, which logs webhooks and answers questions through the polled entity.

bun_bin="$(cd "$repo_root" && mise which bun)"
mock="$repo_root/packages/homeassistant/demo/mock-ha.ts"

demo_tmux() {
  tmux -L opencode-demo -f "$repo_root/.mise/demo/tmux.conf" "$@"
}

# A failed recording can leave the previous demo server running.
demo_tmux kill-server 2>/dev/null || true
demo_tmux new-session -d -s demo -n opencode "bash --norc --noprofile"
demo_tmux set -g status off
demo_tmux select-pane -t demo:1.1 -T 'OpenCode'
demo_tmux split-window -v -l 11 -t demo:1 "'$bun_bin' '$mock' 18123"
demo_tmux select-pane -t demo:1.2 -T 'Home Assistant'
demo_tmux select-pane -t demo:1.1
