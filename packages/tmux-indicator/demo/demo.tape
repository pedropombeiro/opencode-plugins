# Run from the repository root: mise run demo tmux-indicator
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
Output packages/tmux-indicator/images/demo.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh tmux-indicator packages/tmux-indicator/demo/setup.sh && exec tmux -L opencode-demo attach -t demo"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 4s

Type "Use the question tool to ask me whether to greet World or Moon, then run ./hello.sh with my answer"
Sleep 500ms
Enter
Sleep 1s

# Switch to the shell window while the agent works; the status line flags the waiting window.
Ctrl+B
Type "1"
Sleep 1s
Type "git log --oneline"
Enter
Wait+Screen@120s /waiting/
Sleep 2s
Type "tmux show-options -w -t :opencode @opencode-waiting"
Enter
Sleep 3s

# Jump to the waiting window and answer the question.
Ctrl+B
Alt+n
Sleep 3s
Down
Sleep 1s
Enter
Wait+Screen@120s /tok\/s/
Sleep 4s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
