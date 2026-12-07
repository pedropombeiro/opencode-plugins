# Run from the repository root: mise run demo forgekeeper:review
# Records ../images/demo-review.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The bottom pane simulates GitHub for a fictional PR through a fake gh CLI (fake-setup.sh).
Output packages/forgekeeper/images/demo-review.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export DEMO_SERVER_OPTIONS='{"inbox":true,"pollSeconds":3,"delivery":{"reviews":"summary","lifecycle":"inbox"}}'`
Enter
Type "source .mise/demo/env.sh forgekeeper packages/forgekeeper/demo/fake-setup.sh && exec tmux -L opencode-demo attach -t demo"
Enter
Sleep 2s
Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Type "I'm working on #42. Reply with one short sentence about what it changes."
Enter
Wait+Screen@120s /\[○ #17, #42\]/
Wait+Screen@120s /tok\/s\s\s/
# Let Forgekeeper record the PR's current feedback as its baseline.
Sleep 10s
Show
Sleep 2s

# A reviewer comments on the PR in the simulated GitHub pane.
Ctrl+B
Down
Sleep 1s
Type "1"
Sleep 1s
Ctrl+B
Up
# Forgekeeper resumes the session with a summary of the new feedback.
Wait+Screen@60s /New review feedback/
Sleep 3s
Hide
# The idle footer shows the demo checkout and the tracked PR on the same line.
Wait+Screen@120s /~\/demo:17-greet-by-name +#42 · /
Show
Sleep 6s

# The inbox keeps the update; Ctrl+A starts a turn that prepares fixes for it.
Type "/forge-feedback"
Sleep 1s
Enter
Sleep 4s
Ctrl+A
Sleep 1s
Escape
Wait+Screen@60s /Prepare justified fixes/
Sleep 3s
Hide
Wait+Screen@180s /~\/demo:17-greet-by-name +#42 · /
Show
Sleep 6s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
