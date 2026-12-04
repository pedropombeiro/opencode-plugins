# Run from the repository root: mise run demo vent
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh) and a real model.
# Vents go to a local Markdown file destination, so nothing is posted to a forge.
Output packages/vent/images/demo.gif

Require jq

Source ".mise/demo/readme.tape"

Hide
Type `export DEMO_SERVER_OPTIONS='{"destinations":{"local":{"type":"file","path":"~/vents.md"}}}'`
Enter
Type "source .mise/demo/env.sh vent && clear"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 2s

Type "Run the tests with npm test. If the project has no test setup, record that friction with the vent tool."
Sleep 500ms
Enter
Wait+Screen@180s /tok\/s/
Sleep 6s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
Wait+Screen@20s /demo \$/
Type "clear"
Enter
Show

Type "cat ~/vents.md"
Enter
Sleep 8s
