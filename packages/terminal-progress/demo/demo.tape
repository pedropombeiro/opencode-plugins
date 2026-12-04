# Run from the repository root: mise run demo terminal-progress
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# VHS can't draw OSC 9;4 progress, so the bottom pane decodes what the plugin writes to the TTY.
Output packages/terminal-progress/images/demo.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh terminal-progress packages/terminal-progress/demo/setup.sh && exec tmux -L opencode-demo attach -t demo"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 2s

Type "Use the question tool to ask me whether to greet World or Moon, then run ./hello.sh with my answer"
Sleep 500ms
Enter
Wait+Screen@120s /Moon/
Sleep 5s
Enter
Wait+Screen@120s /tok\/s/
Sleep 5s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
