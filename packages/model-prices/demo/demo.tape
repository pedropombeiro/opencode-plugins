# Run from the repository root: mise run demo model-prices
# Records ../images/demo.gif with an isolated OpenCode (.mise/demo/env.sh). No prompt is sent.
Output packages/model-prices/images/demo.gif

Require jq

Source ".mise/demo/readme.tape"

Hide
Type "source .mise/demo/env.sh model-prices && clear"
Enter
Sleep 2s
Show

Type "opencode"
Enter
Wait+Screen@60s /Ask anything/
Sleep 4s

# Leader (ctrl+x) m opens the model list.
Ctrl+X
Type "m"
Sleep 1.5s
Down
Sleep 700ms
Down
Sleep 1.5s
Enter
# Accept the default variant.
Sleep 1.5s
Enter
Sleep 5s

Ctrl+X
Type "m"
Sleep 1.5s
Type "Sonnet 5)"
Sleep 2s
Enter
# Accept the default variant.
Sleep 1.5s
Enter
Sleep 5s

Hide
Ctrl+C
Sleep 1s
Ctrl+C
