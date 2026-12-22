# Agent Instructions

## Build & development commands

All tasks are run via mise:

- `mise run setup` — install dependencies
- `mise run build [package...]` — build all plugins (or only the named ones) into `packages/*/dist/`
- `mise run dev <package>` — build a single package with inline sourcemaps
- `mise run typecheck` — type-check all packages
- `mise run test` — run all tests
- `mise run lint` — lint with ESLint
- `mise run lint:fix` — lint and auto-fix
- `mise run format` — format with Prettier
- `mise run install-local [--local-plugins] <package>` — build a plugin into
  `~/.config/opencode/plugins/<package>/`, or into `~/.config/opencode/local-plugins/<package>/`
  when `opencode.json(c)` configures it with `options` (or `--local-plugins` is passed) so
  auto-discovery doesn't shadow its options

There are no npm scripts. Do not add a `"scripts"` key to any `package.json`.

## Mise task metadata

When creating or updating a mise task, maintain its argument and completion metadata
alongside its implementation. Use `#USAGE` directives for file tasks or `usage` for
TOML tasks, with help text, repeatability, fixed `choices`, and dynamic `complete`
rules where applicable. Derive completions from authoritative local metadata.
Completion must not read credentials, change state, or contact live services.

For wrappers whose CLI parses forwarded arguments, set `raw_args = true` (or
`#MISE raw_args=true`) and keep forwarding intact. `raw` controls terminal access,
not argument parsing. Tasks without arguments need only task-name completion.

Validate flags with `mise __complete_word__ --shell zsh --line 'mise run TASK --'`
and test representative value prefixes. Test forwarding with harmless fixtures,
not operational tasks. Complete immediately after `--` or a value prefix; a
standalone `--` followed by a space disables task-aware completion.

## Code style

- TypeScript strict mode, ESNext target
- Single quotes, semicolons, 100-char line width, 2-space indent, trailing commas
- No `console.log` — ESLint enforces `no-console: error`
- Avoid redundant comments, but keep brief comments that explain non-obvious context (such as why a
  `catch` block ignores an error)
- Imports: use `import type` for type-only imports

## Code rules

- Avoid negated ternary conditions (`!cond ? a : b` or `x !== y ? a : b`); flip the condition and
  swap the branches instead
- Avoid nested ternary operators; extract a helper function or use `if`/`return` statements instead
- Prefer `switch` statements over multiple `if`/`else if` branches when dispatching on a value or
  discriminant
- Leave a blank line after multi-line block statements (`if`, `for`, `while`, `switch`, `try`)
- Leave a blank line after variable declaration blocks (`const`, `let`, `var`) before other
  statements
- Leave a blank line after a single-line `if (...) return;` statement before the next non-guard
  statement (consecutive single-line `if (...) return;` guards stay grouped)

## Plugin API

Plugins target the OpenCode 2 plugin API (`@opencode/plugin`). See
<https://opencode.ai/v2/docs/build/plugins>.

- Server plugins live in `src/index.ts`; CLI (TUI) plugins live in `src/tui.ts`, or `src/tui.tsx`
  when they render JSX. `.mise/bundle.ts` compiles whichever exist, and packages export them as `.`
  and `./tui`.
- Desktop (GUI) parts are Psychoscript plugins for OpenCode Desktop (Rune): a folder with
  `plugin.toml` plus CommonJS sources (`init.js`, `setup.js`) that the app loads directly,
  with nothing to compile. The `./gui-experimental` export must resolve to the folder's
  `plugin.toml`, and `files` ships the folder. TypeScript a GUI part shares with the package
  lives under `src/`, and `.mise/bundle.ts` bundles it into the folder as CommonJS
  (`gui-pill.ts` → `gui/pill.js`, `gui-views.ts` → `gui/views.js`), syncing the `plugin.toml`
  version. Only OpenCode Desktop loads GUI parts; the web UI runs only built-in ones. The
  legacy SolidJS GUI bundle is gone: OpenCode 2.6+ ignores it, and the Vite build path was
  removed. Server plugin hot-reload does not refresh GUI parts: the Desktop app holds them
  in memory, so restart OpenCode Desktop (or reload its window) to load changed GUI code;
  `mise run install-local` prints the reminder.
- The Psychoscript host is default-deny: `gui/plugin.toml` must declare every privileged
  capability the GUI calls, following the host Capability table
  (<https://github.com/anomalyco/opencode/blob/main/packages/desktop/crates/opencode-plugin-spec/docs/api.md#capability>).
  `Server.RpcAsync` and non-GET `Server.RequestAsync` need `capabilities = ["server-write"]`;
  a call without its declared capability fails at runtime. A test checks the manifests
  against the GUI sources.
- `.mise/bundle.ts` also compiles `src/worker.ts` into `dist/worker.js`, next to `dist/index.js`, for
  work that must not block the server. Resolve it from `import.meta.url`; see
  `packages/session-finder/src/run.ts`.
- JSX goes through OpenTUI's Solid transform. The bundle keeps `solid-js` and `@opentui/*` external,
  because OpenCode provides them at runtime. A package that renders JSX lists `@opentui/core`,
  `@opentui/solid`, and `solid-js` as peer dependencies, and sets `"jsx": "preserve"` and
  `"jsxImportSource": "@opentui/solid"` in its `tsconfig.json`.
- Import `@opencode/plugin` and `@opencode/plugin/tui` with `import type` only, and default-export
  `{ id, setup } satisfies Plugin.Plugin` (or `Plugin.Definition` for TUI). `Plugin.define` is an
  identity function, so no runtime dependency is needed. The build marks the package as external as
  a safety net.
- Use `exec` from `packages/_shared/` to run subprocesses. Do not rely on Bun's `$`.
- Code that talks to the user's terminal (TTY escape codes, tmux) belongs in a CLI plugin, because
  the server can run in a separate process or on a remote host.
- tmux interprets `#[...]` attribute sequences inside `#(...)` output, but ANSI escape sequences
  are not interpreted. Keep theme colors in theme sources by default. A command can embed colors
  when a plugin needs dynamic colors. `packages/agent-count/` shows the pattern.

## Monorepo structure

- Root `package.json` is private with `"workspaces": ["packages/*"]`
- All devDependencies live at the root
- Each package has its own `package.json` with name, version, description, and a peerDependency on
  `@opencode/plugin`
- Each package extends `../../tsconfig.base.json` via its own `tsconfig.json`
- Internal shared code lives in `packages/_shared/` without a `package.json`; it is bundled into
  each plugin

## Adding a new plugin

1. Copy `packages/_template/` to `packages/<name>/` and replace all `PLUGIN-NAME` placeholders
2. Add the package to `release-please-config.json` and `.release-please-manifest.json` (`"0.0.0"`)
3. Add the package to `.github/workflows/release.yml` (`workflow_dispatch` options, `release-please`
   outputs, and `publish` matrix)
4. On the first release, npm Trusted Publishing (OIDC) cannot authenticate until the package exists
   on npmjs.com. Stage the initial version locally (`npm stage publish --access public --tag latest`),
   approve it with `npm stage approve <stage-id>`, and configure `pedropombeiro/opencode-plugins`
   (`release.yml`) as a Trusted Publisher on `https://www.npmjs.com/package/<package-name>/access`.

## Testing

Run `mise run setup` before validation in a fresh checkout or after dependencies change.
Verify by running `mise run lint`, `mise run typecheck`, `mise run build`, and `mise run test`
successfully.

### Verifying Desktop GUI parts

Agent sessions cannot operate the native OpenCode Desktop app, so GUI-part
verification is manual and each hypothesis costs a user round-trip. Known limits
(the 2026-12-21 focus-bug isolation spent six round-trips on one bug):

- `tools.rune.*` fails with "This session isn't open in OpenCode (Rune)" for
  agent sessions, and the app writes no GUI-side plugin errors to
  `~/.local/share/opencode/log/opencode.log`: only server-role plugin loads
  appear there.
- There is no headless harness for GUI dialogs (upstream gap:
  anomalyco/opencode#74815).
- The Desktop app loads GUI parts from the npm cache under
  `~/.cache/opencode/npm/...`, not from the checkout: to test a changed GUI
  part, patch the cached copy.
- GUI parts do not hot-reload: the user must fully restart the Desktop app
  (or reload its window) between attempts.

Plan the isolation before spending round-trips: design one experiment per
round-trip and prefer evidence the user can collect in a single pass (for
example console output they can copy back) over iterative patch-and-retest.

### Coverage gate

Pull request CI runs `bun .mise/coverage.ts` (`packages/_shared/src/coverage.ts`) against head and
base `lcov.info` files. The gate compares percentages rounded to two decimal places and fails on
any drop in aggregate line or function coverage, with no tolerance.

When `Check test coverage` fails:

1. Read the `Regressing files` table in the `Check test coverage` log or job summary. It lists each
   file whose coverage dropped (or each new file below the base percentage) with exact `hit/found`
   deltas and uncovered line ranges from `DA` records.
2. For full per-file tables, compare the `Test` step (head) and `Collect base branch coverage` step
   (base) in the same job log. On failure, CI also uploads `head-lcov.info` and `base-lcov.info` in
   the `coverage-lcov` artifact.
3. Bun's lcov reporter writes `FNF`/`FNH` and `DA` records without `FN`/`FNDA` function names, so
   map uncovered line ranges in the regressing file to the functions that own those lines.
4. Reproduce locally with `mise run test --coverage`, or target one package or file with
   `bun test <path> --coverage`.

## Merge a GitHub PR when ready

Use this procedure only when the user authorizes the merge. This repository has native auto-merge
disabled. If `gh pr merge --auto` returns `enablePullRequestAutoMerge`, use this
procedure. Do not change repository settings or bypass checks with `--admin`.

1. Set `pr_url` to the full PR URL. Record the authorized head SHA in `head_sha` before waiting.
   If the user gave a SHA, make sure it matches `headRefOid` before you continue.

   ```sh
   gh pr view "$pr_url" --json headRefOid,state,isDraft,reviewDecision,mergeStateStatus
   ```

   Continue only if `state` is `OPEN` and `isDraft` is `false`.

2. Wait for the required checks with a time limit. For example, use `timeout` to stop after 10 minutes.

   ```sh
   timeout 10m gh pr checks "$pr_url" --required --watch --fail-fast
   ```

   If `timeout` is unavailable, use a tool deadline that stops the watch. Stop if checks fail,
   the command errors, or the deadline expires. Report the blocker to the user.

3. Run `gh pr view` again. Stop if the head SHA changed. Ask the user to authorize the new SHA.
   Make sure the PR is open, is not a draft, and has no remaining merge blockers. Use
   `gh pr checks "$pr_url" --required` to check that the required checks still pass.

4. Squash merge with the original authorized SHA. GitHub rejects the merge if the head changes
   before it processes the request.

   ```sh
   gh pr merge "$pr_url" --squash --match-head-commit "$head_sha"
   ```

5. Check `gh pr view "$pr_url" --json state,mergedAt` before you report that the PR merged.

## Releasing

Releases are fully automated via [release-please](https://github.com/googleapis/release-please)
and GitHub Actions. **Do NOT manually bump versions, and do NOT merge release-please PRs unless the
user explicitly asks to cut a release.**

1. Push commits to `main` using [Conventional Commits](https://www.conventionalcommits.org/)
   (e.g. `fix:`, `feat:`, `chore:`).
2. Release-please creates and updates separate release PRs per package as changes land on `main`.
3. Only when the user explicitly asks to release, merge the release PR with
   `gh pr merge --squash <number>`. Release-please opens it with `GITHUB_TOKEN`, so the
   `pull_request` runs it creates (CI, PR Title) are born in an approval-required state:
   GitHub holds them with zero jobs until a write-access user approves them. The Release
   workflow approves them automatically on the next push to `main`
   (`approve-release-pr-runs` job), so the required checks run for real and the merge needs
   no bypass. If the checks are still held (for example the approve job failed), approve
   them with `gh api -X POST repos/pedropombeiro/opencode-plugins/actions/runs/<run-id>/approve`
   or merge with `gh pr merge --admin --squash <number>`. Held runs that were never
   approved show as `failure` with no jobs and no logs; that is the hold, not a real CI
   failure. The merge creates a GitHub Release and stages the version on npm with
   `npm stage publish`.
4. Approve the staged version with two-factor authentication, on the **Staged Packages** tab on
   npmjs.com or with `npm stage list` and `npm stage approve <stage-id>`. Until then, the version
   isn't installable.

If release-please creates no release PR and you cut one by hand, cover every step release-please
normally does:

1. Bump the version in `package.json` and `.release-please-manifest.json`, run
   `bun install --lockfile-only --ignore-scripts`, and commit `bun.lock` before pushing. The
   workspace version in `bun.lock` tracks the package version, and the CI step "Check that setup
   leaves bun.lock unchanged" fails when the bump leaves the lockfile stale. The Release
   workflow's "Refresh Bun lockfile on each release PR" step only covers release-please PRs.
2. Merge the release PR, then create the git tag `<component>-<version>` (for example
   `opencode-atuin-history-1.1.1`) at the merge commit on `main`, and create the GitHub Release
   named `<component>: v<version>`. The Release workflow's `workflow_dispatch` only stages npm;
   it creates no tag and no release.
3. Stage npm with a `workflow_dispatch` run (the `package` input), and approve the staged
   version with two-factor authentication.

A manual release that skips step 2 leaves npm ahead of the repository. Later release-please runs
then collide with `already_exists` tag errors, or downgrade the manifest to a stale version.

release-please attributes commits to packages by directory. A commit that touches only
`packages/_shared/` matches no package and creates no release PR. When a `_shared`-only fix
must ship, cut a manual release for each package that bundles the changed code.

### OpenCode 1 maintenance

The `v1` branch holds the last OpenCode 1 versions (0.x) of every plugin. Releases from `v1` publish
under the npm dist-tag `opencode-v1`; releases from `main` publish under `latest`. npm rejects
dist-tags that are valid semver ranges, such as `v1`.

To ship an OpenCode 1 hotfix, open a PR against `v1` with a `fix:` commit, then merge the
release-please PR that targets `v1`. Do not merge V2 code into `v1`.
