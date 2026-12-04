# Run from the repository root: mise run demo session-finder
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# The hidden setup seeds a few earlier sessions with `opencode run`.
Output packages/session-finder/images/demo.gif

Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh session-finder packages/session-finder/demo/setup.sh && clear"
Enter
Wait+Screen@300s /demo \$/
Sleep 1s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 2s

# The agent searches earlier sessions with the search_sessions tool.
Type "Which earlier session mentioned the release script? Use search_sessions."
Sleep 500ms
Enter
Wait+Screen@120s /tok\/s/
Sleep 6s

# Leader (ctrl+x) f opens the session search; Enter opens the selected session.
Ctrl+X
Type "f"
Sleep 1.5s
Type "dry-run"
Sleep 1s
Enter
Sleep 5s
Enter
Sleep 5s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Sleep 1s
