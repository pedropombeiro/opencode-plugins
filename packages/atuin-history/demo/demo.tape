# Run from the repository root: mise run demo atuin-history
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
Output packages/atuin-history/images/demo.gif

Require atuin
Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh atuin-history && clear"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything|build/
Sleep 2s

Type "Run ./hello.sh World, then git log --oneline, then cat missing.txt, one command at a time"
Sleep 500ms
Enter
Wait+Screen@120s /tok\/s/
Sleep 6s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Wait+Screen@20s /demo \$/
Type "clear"
Enter
Show

Type "atuin search --author '$all-agent' --format '{time}  {author}  exit={exit}  {duration}  {command}'"
Enter
Sleep 6s
