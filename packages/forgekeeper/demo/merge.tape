# Run from the repository root: mise run demo forgekeeper:merge
# Records ../images/demo-merge.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The bottom pane simulates GitHub for a fictional PR through a fake gh CLI (fake-setup.sh).
Output packages/forgekeeper/images/demo-merge.gif

Require tmux
Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export DEMO_SERVER_OPTIONS='{"inbox":true,"pollSeconds":3,"delivery":{"reviews":"inbox","lifecycle":"summary"}}'`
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
Sleep 10s
Show
Sleep 2s

# The PR merges in the simulated GitHub pane.
Ctrl+B
Down
Sleep 1s
Type "3"
Sleep 1s
Ctrl+B
Up
# Forgekeeper resumes the session with a summary of the merge.
Wait+Screen@60s /merged into main/
Sleep 3s
Hide
# The merged PR retires to ✔️ in the title and leaves the footer; wait until the turn finishes.
Wait+Screen@120s /\[✔️ #42\]/
Wait+Screen@120s /~\/demo:17-greet-by-name/
Show
Sleep 6s

# /forge-cleanup archives sessions whose PRs have all merged.
Type "/forge-cleanup"
Sleep 1s
Enter
Sleep 4s
Enter
Sleep 6s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 2s
Type "tmux -L opencode-demo kill-server"
Enter
