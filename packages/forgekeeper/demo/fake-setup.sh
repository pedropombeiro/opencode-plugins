# shellcheck shell=bash
# Sourced by .mise/demo/env.sh in ~/demo for the review, CI, and merge demos. Checks out the branch
# of a fictional pull request (demo/fake-forge.ts), puts a fake gh first on PATH, and starts tmux
# with OpenCode's shell on top and a simulated GitHub below. Nothing reaches GitHub.
#
# shellcheck disable=SC2154 # env.sh sets repo_root, DEMO_ROOT, and demo_bin before sourcing this.
# shellcheck disable=SC2016 # hello.sh's $1 is literal.
#
# FAKE_GH_CI sets the initial CI state: running, success (default), or failure.

demo_dir="$repo_root/packages/forgekeeper/demo"
bun_bin="$(cd "$repo_root" && mise which bun)"
branch='17-greet-by-name'

printf '#!/usr/bin/env bash\necho "Hello, World!"\n' >hello.sh
git commit -q -am 'Say hello'
git remote add origin https://github.com/demo-org/greeter.git
git update-ref refs/remotes/origin/main HEAD
git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

git checkout -q -b "$branch"
printf '#!/usr/bin/env bash\necho "Hello, $1!"\n' >hello.sh
cat >test.sh <<'EOF'
#!/usr/bin/env bash
[ "$(./hello.sh Ada)" = "Hello, Ada!" ] || { echo 'FAIL: expected "Hello, Ada!"'; exit 1; }
[ "$(./hello.sh)" = "Hello, World!" ] || { echo 'FAIL: expected "Hello, World!" when no name is given'; exit 1; }
EOF
chmod +x test.sh
git add test.sh
git commit -q -am 'Greet people by name'
git update-ref "refs/remotes/origin/$branch" HEAD
git config "branch.$branch.remote" origin
git config "branch.$branch.merge" "refs/heads/$branch"

export FAKE_GH_STATE="$DEMO_ROOT/fake-gh-state.json"
export FAKE_GH_LOG="$DEMO_ROOT/fake-gh.log"
jq -n --arg head "$(git rev-parse HEAD)" --arg ci "${FAKE_GH_CI:-success}" \
  '{head: $head, ci: $ci, merged: false}' >"$FAKE_GH_STATE"
: >"$FAKE_GH_LOG"
printf '#!/usr/bin/env bash\nexec %q %q "$@"\n' "$bun_bin" "$demo_dir/fake-gh.ts" >"$demo_bin/gh"
chmod +x "$demo_bin/gh"
unset GH_TOKEN

# Hide the sidebar so the recording has room for the transcript and full footer.
cli_config="$XDG_CONFIG_HOME/opencode/cli.json"
jq '.session.sidebar = "hide"' "$cli_config" >"$cli_config.tmp" && mv "$cli_config.tmp" "$cli_config"

demo_tmux() {
  tmux -L opencode-demo -f "$repo_root/.mise/demo/tmux.conf" "$@"
}

# A failed recording can leave the previous demo server running.
demo_tmux kill-server 2>/dev/null || true
demo_tmux new-session -d -s demo -n opencode "bash --norc --noprofile"
demo_tmux set -g status off
demo_tmux select-pane -t demo:1.1 -T 'OpenCode'
demo_tmux split-window -v -l 9 -t demo:1 "'$bun_bin' '$demo_dir/mock-github.ts'"
demo_tmux select-pane -t demo:1.2 -T 'GitHub (simulated)'
demo_tmux select-pane -t demo:1.1
