# shellcheck shell=bash
# Sourced by .mise/demo/env.sh. Seeds the isolated database with a few earlier sessions to search.

opencode run 'Explain in two sentences what hello.sh does.' >/dev/null 2>&1
opencode run 'Note for later: the release script must always run with --dry-run before publishing. Reply with one short sentence acknowledging it.' >/dev/null 2>&1
opencode run 'Suggest a one-line improvement to README.md. Do not edit any files.' >/dev/null 2>&1
