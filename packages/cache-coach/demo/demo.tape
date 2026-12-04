# Run from the repository root: mise run demo cache-coach
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# Low thresholds and a short cache lifetime let the small demo context trigger the coaching.
Output packages/cache-coach/images/demo.gif

Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export DEMO_TUI_OPTIONS='{"ttl":"3m","minTokens":5000,"minCost":0.01,"compactionModel":"google-vertex/gemini-4-hydrogen"}'`
Enter
Type "source .mise/demo/env.sh cache-coach && clear"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 2s

Type "Read README.md and hello.sh, then summarize the project in one sentence."
Sleep 500ms
Enter
Wait+Screen@120s /tok\/s/
Sleep 2s

Type "Suggest a clearer name for hello.sh in one sentence."
Sleep 500ms
Enter
Wait+Screen@120s /cache \d+:\d\d/
Sleep 4s

# /cache shows the last request's cache hit rate and what the next message costs.
Type "/cache"
Sleep 1s
Enter
Sleep 6s
Escape
Sleep 1s

# Switching models on a warm cache shows a tip with the cost of writing the context again.
Ctrl+X
Type "m"
Sleep 1.5s
# From the current Gemini 4 Hydrogen, two rows down is Claude Fable 5.2 on Vertex.
Down
Sleep 700ms
Down
Sleep 1.5s
Enter
# Accept the default variant.
Sleep 1.5s
Enter
Sleep 7s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 1s
