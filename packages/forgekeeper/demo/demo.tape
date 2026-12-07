# Run from the repository root: mise run demo forgekeeper
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The hidden setup points origin at this repository, so the agent resolves #263 and #284 through
# the authenticated gh CLI (read-only).
Output packages/forgekeeper/images/demo.gif

Require gh
Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh forgekeeper packages/forgekeeper/demo/setup.sh && clear"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 2s

# Starting work on an issue makes it the session target, without naming the tool.
Type "Implement #263"
Sleep 500ms
Enter
Sleep 2s
# Skip the model's work to keep the GIF short.
Hide
Wait+Screen@180s /\[🟡 #263/
Show
Sleep 3s
# Stop before the agent edits the demo repository.
Escape
Sleep 300ms
Escape
Sleep 1.5s

# Reviewing a pull request switches the session target to it.
Type "Review #284 in one sentence. Don't change any files."
Sleep 500ms
Enter
Sleep 2s
Hide
# The prompt also contains #284, so wait for the footer status instead.
Wait+Screen@180s /#284 · merged/
# The interrupted #263 turn shows "tok/s · interrupted", so wait for a tok/s that ends its line.
Wait+Screen@180s /tok\/s\s\s/
Show
Sleep 5s

# /forge-status shows CI, threads, conflicts, and approvals for the session's targets.
Type "/forge-status"
Sleep 1s
Enter
Sleep 6s
Escape
Sleep 1.5s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 1s
