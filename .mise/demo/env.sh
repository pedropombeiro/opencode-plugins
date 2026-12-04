# shellcheck shell=bash
# Sourced by the VHS tapes in packages/*/demo.tape. Sets up an isolated OpenCode environment that
# loads only the plugin under demo, from its local dist/ build, with a cheap real model.
#
# Usage: source .mise/demo/env.sh <package> [extra-setup-script]

demo_package="$1"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
package_dir="$repo_root/packages/$demo_package"

DEMO_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/opencode-demo.XXXXXX")"
DEMO_ROOT="$(cd "$DEMO_ROOT" && pwd -P)"
export DEMO_ROOT
mkdir -p "$DEMO_ROOT"/{config/opencode,data/opencode,state,cache,home/demo}

# Reuse the real credentials without copying them.
ln -s "$HOME/.local/share/opencode/auth.json" "$DEMO_ROOT/data/opencode/auth.json"

opencode_bin="$(mise which opencode)"
DEMO_MODEL="${DEMO_MODEL:-google-vertex/gemini-4-hydrogen}"
export DEMO_MODEL

server_plugins='[]'
tui_plugins='[]'
if [ -f "$package_dir/src/index.ts" ]; then
  server_plugins="$(jq -cn --arg p "$package_dir" --argjson o "${DEMO_SERVER_OPTIONS:-null}" \
    'if $o == null then [$p] else [{package: $p, options: $o}] end')"
fi
if [ -f "$package_dir/src/tui.ts" ] || [ -f "$package_dir/src/tui.tsx" ]; then
  tui_plugins="$(jq -cn --arg p "$package_dir" --argjson o "${DEMO_TUI_OPTIONS:-null}" \
    'if $o == null then [$p] else [{package: $p, options: $o}] end')"
fi

jq -n --arg model "$DEMO_MODEL" --argjson plugins "$server_plugins" \
  '{"$schema": "https://opencode.ai/config.json", model: $model, plugins: $plugins,
    permissions: [{action: "*", resource: "*", effect: "allow"}],
    providers: {"google-vertex": {models: {"gemini-4-hydrogen": {settings: {location: "eu"}}}}},
    share: "disabled", update: "disable", snapshots: false}' >"$DEMO_ROOT/config/opencode/opencode.json"
jq -n --argjson plugins "$tui_plugins" \
  '{theme: {name: "gruvbox", mode: "dark"}, plugins: $plugins}' >"$DEMO_ROOT/config/opencode/cli.json"

# mise shims resolve tools through the XDG directories, so pin them before overriding XDG.
export MISE_CONFIG_DIR="${MISE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/mise}"
export MISE_DATA_DIR="${MISE_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/mise}"
export MISE_STATE_DIR="${MISE_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/mise}"
export MISE_CACHE_DIR="${MISE_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/Library/Caches}/mise}"

# A throwaway HOME keeps recorded paths short (~/demo). Keep Google ADC and the forge CLIs on their
# real credentials, and give git a neutral identity.
real_home="$HOME"
export CLOUDSDK_CONFIG="${CLOUDSDK_CONFIG:-$real_home/.config/gcloud}"
# gh keeps its token in the login keychain, which macOS finds through HOME, so read it first.
if [ -z "${GH_TOKEN:-}" ] && command -v gh >/dev/null && gh_token="$(gh auth token 2>/dev/null)"; then
  export GH_TOKEN="$gh_token"
fi
unset gh_token
export GH_CONFIG_DIR="${GH_CONFIG_DIR:-${XDG_CONFIG_HOME:-$real_home/.config}/gh}"
if [ -d "${XDG_CONFIG_HOME:-$real_home/.config}/glab-cli" ]; then
  export GLAB_CONFIG_DIR="${GLAB_CONFIG_DIR:-${XDG_CONFIG_HOME:-$real_home/.config}/glab-cli}"
fi
export GIT_CONFIG_GLOBAL="$DEMO_ROOT/gitconfig"
git config --file "$GIT_CONFIG_GLOBAL" user.name 'Demo User'
git config --file "$GIT_CONFIG_GLOBAL" user.email 'demo@example.com'
git config --file "$GIT_CONFIG_GLOBAL" init.defaultBranch main
export HOME="$DEMO_ROOT/home"

export XDG_CONFIG_HOME="$DEMO_ROOT/config"
export XDG_DATA_HOME="$DEMO_ROOT/data"
export XDG_STATE_HOME="$DEMO_ROOT/state"
export XDG_CACHE_HOME="$DEMO_ROOT/cache"

# Keep the recorded paths and prompt short and free of personal details.
demo_bin="$DEMO_ROOT/bin"
mkdir -p "$demo_bin"
printf '#!/usr/bin/env bash\nexec %q --standalone "$@"\n' "$opencode_bin" >"$demo_bin/opencode"
chmod +x "$demo_bin/opencode"
export PATH="$demo_bin:$PATH"

cd "$HOME/demo" || return 1
git init -q .
printf '# Demo\n\nA tiny project for plugin demos.\n' >README.md
# shellcheck disable=SC2016 # Expand $1 when hello.sh runs, not when writing it.
printf '#!/usr/bin/env bash\necho "Hello, $1!"\n' >hello.sh
chmod +x hello.sh
git add . && git commit -q -m 'Initial commit'

export PS1='\[\e[1;36m\]demo\[\e[0m\] \[\e[1;35m\]$\[\e[0m\] '

if [ -n "${2:-}" ]; then
  # shellcheck disable=SC1090 # The setup script path is relative to the repository root.
  source "$repo_root/$2"
fi
