# shellcheck shell=bash
# shellcheck disable=SC2154 # env.sh sets repo_root before sourcing this.
# Sourced by .mise/demo/env.sh. Starts a tmux session whose status line shows the plugin's
# @opencode-waiting window option, with a shell window and an OpenCode window.

demo_tmux() {
  tmux -L opencode-demo -f "$repo_root/.mise/demo/tmux.conf" "$@"
}

# A failed recording can leave the previous demo server running.
demo_tmux kill-server 2>/dev/null || true
demo_tmux new-session -d -s demo -n shell "bash --norc --noprofile"
demo_tmux new-window -t demo:2 -n opencode "bash --norc --noprofile"
demo_tmux set -g pane-border-status off
demo_tmux set -g status-position bottom
demo_tmux set -gw window-status-bell-style default
demo_tmux set -g bell-action none
demo_tmux set -g window-status-format \
  ' #I:#W #{?@opencode-waiting,#[fg=#282828#,bg=#fabd2f#,bold] ● waiting #[default] ,}'
demo_tmux set -g window-status-current-format \
  '#[bg=#d79921,fg=#282828,bold] #I:#W #{?@opencode-waiting,● waiting ,}'
demo_tmux set -g status-right \
  '#[fg=#a89984]Prefix M-n jumps to the flagged window '
demo_tmux set -g status-right-length 40
demo_tmux select-window -t demo:2
