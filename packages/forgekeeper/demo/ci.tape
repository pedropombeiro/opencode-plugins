# Run from the repository root: mise run demo forgekeeper:ci
# Records ../images/demo-ci.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The bottom pane simulates GitHub for a fictional PR through a fake gh CLI (fake-setup.sh).
Output packages/forgekeeper/images/demo-ci.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export FAKE_GH_CI=running DEMO_SERVER_OPTIONS='{"pollSeconds":3,"automation":{"rules":[{"on":"job-failed","host":"github.com","projects":["demo-org/greeter"],"action":"investigate"}]}}'`
Enter
Type "source .mise/demo/env.sh forgekeeper packages/forgekeeper/demo/fake-setup.sh && exec tmux -L opencode-demo attach -t demo"
Enter
Sleep 2s
Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Type "I'm working on #42. Reply with one short sentence about what it changes."
Enter
Wait+Screen@120s /\[🟡 #17, #42\]/
Wait+Screen@120s /tok\/s\s\s/
# Let Forgekeeper record the running pipeline as its baseline.
Sleep 10s
Show
Sleep 2s

# A job fails in the simulated GitHub pane.
Ctrl+B
Down
Sleep 1s
Type "2"
Sleep 1s
Ctrl+B
Up
# An automation rule starts an investigation of the failed job, without changing anything.
Wait+Screen@60s /Investigate the failed jobs/
Sleep 3s
Hide
# The idle footer shows the demo checkout and the tracked PR on the same line.
Wait+Screen@180s /~\/demo:17-greet-by-name +#42 · /
Show
Sleep 8s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
