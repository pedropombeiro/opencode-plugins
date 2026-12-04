# Run from the repository root: mise run demo homeassistant
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The bottom pane is a mock Home Assistant that logs webhooks and serves the polled entity.
Output packages/homeassistant/images/demo.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export DEMO_SERVER_OPTIONS='{"webhookUrl":"http://127.0.0.1:18123/api/webhook/opencode","haApiUrl":"http://127.0.0.1:18123/api","haToken":"demo"}'`
Enter
Type "source .mise/demo/env.sh homeassistant packages/homeassistant/demo/setup.sh && exec tmux -L opencode-demo attach -t demo"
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
Wait+Screen@120s /press a number/
Sleep 3s

# Answer from the "phone": tap the second notification action in the Home Assistant pane.
Ctrl+B
Down
Sleep 1s
Type "2"
Sleep 1s
Ctrl+B
Up
Wait+Screen@120s /tok\/s/
Sleep 5s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
