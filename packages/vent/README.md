# opencode-vent

An [OpenCode](https://opencode.ai) plugin that exposes a `vent` tool and a `resolve-vent` skill so
agents can record and resolve tooling, documentation, skill, permission, and workflow frictions
encountered during routine work, including instructions that agents do not reliably follow and that
tooling could enforce.

![Demo: the agent finds no test setup, records the friction with the vent tool, and the entry appears in a local Markdown file.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/vent/images/demo.gif)

Requires OpenCode 2.4 or later.

## How it works

- Registers the `vent` tool (`codemode: false`) and injects concise guidance into sessions when at
  least one destination is configured, so the agent knows when to record actionable friction and
  what to leave out.
- Tells the agent to record a regularly used operation that required finding information which
  belongs in repository documentation, because the search cost recurs until it is documented.
- Tells the agent to record instructions or standards that agents do not reliably follow, such as
  commit message conventions, when a hook, linter, or CI check could enforce them mechanically.
- Registers the `resolve-vent` skill through `ctx.skill.transform`, tailored to your configured
  destinations and resolution labels. If you already define a local `resolve-vent` skill on disk,
  your local definition takes precedence.
- When a GitLab or GitHub destination is configured, registers `close_gitlab_vent` or
  `close_github_vent` (`codemode: false`) so the resolve-vent skill closes approved items with a
  verified resolution label instead of hand-running close commands.
- Optionally requires the `resolve-vent` skill to land each fix through a PR/MR and link it from
  the vent item. See [Change requests](#change-requests).
- Formats each entry with structured Markdown sections (`Friction`, `Context`,
  `Evidence / Reproduction`, `Suggested Improvement`) and a collapsible session metadata block
  (timestamp, category, working directory, repository remote, branch, and session ID).
- Checks existing open items at the target destination before creating a new entry. When an open
  item matches above `similarityThreshold`, `vent` appends a comment or occurrence subsection
  instead of filing a duplicate.
- When no open item matches but a similar closed GitHub or GitLab issue does, `vent` writes
  nothing and returns the closed issue with its labels. The agent asks you first, then calls
  `vent` again with `onClosedMatch`.
- Uses standard OpenCode tool permissions. Keep `vent` on `ask` if you want to review and approve
  the payload before an issue is created or updated.

## Prerequisites

- **GitLab destinations** require [`glab`](https://gitlab.com/gitlab-org/cli) on `$PATH`,
  authenticated with the target GitLab host.
- **GitHub destinations** require [`gh`](https://cli.github.com) on `$PATH`, authenticated with
  the target GitHub host.
- **File destinations** write directly to the local filesystem and need no external CLI.
- **[Change requests](#change-requests)** need `gh` or `glab` authenticated with the forge that
  hosts the repository being fixed, for any destination type, including file destinations.

## Installation

```bash
opencode plugin add opencode-vent
```

Then configure at least one destination in `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-vent",
      "options": {
        "defaultDestination": "local",
        "similarityThreshold": 0.45,
        "destinations": {
          "local": {
            "type": "file",
            "path": "~/.agents/docs/vents.md",
          },
          "gitlab": {
            "type": "gitlab",
            "project": "group/project",
            "epic": "https://gitlab.com/groups/group/-/epics/123",
            "host": "gitlab.com",
            "confidential": true,
            "labels": ["agent-friction"],
            "reopenLabels": ["resolution::cannot-reproduce", "resolution::mitigated"],
            "resolutionLabelPrefix": "resolution::",
            "changeRequest": { "mode": "required", "approval": "ask" },
          },
          "github": {
            "type": "github",
            "repo": "owner/repo",
            "host": "github.com",
            "labels": ["agent-friction"],
            "acceptsUnrelated": true,
          },
        },
        "routes": [
          { "directoryPrefix": "~/work", "destination": "gitlab", "enforced": true },
          { "remoteContains": "github.com/owner/", "destination": "github" },
        ],
      },
    },
  ],
}
```

## Tool parameters

| Parameter         | Required | Description                                                                                                                                                                                                                           |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`           | Yes      | Concise summary of the friction (issue title or Markdown `##` heading).                                                                                                                                                               |
| `friction`        | Yes      | Description of what failed, was slow, was undocumented, contradicted an assumption, or caused wasted effort.                                                                                                                          |
| `context`         | Yes      | Task or investigation underway when the friction occurred.                                                                                                                                                                            |
| `evidence`        | No       | Error messages, commands, file paths, or reproduction details.                                                                                                                                                                        |
| `suggestion`      | No       | Proposed fix or improvement.                                                                                                                                                                                                          |
| `category`        | Yes      | One of `tooling`, `documentation`, `skill`, `permissions`, `environment`, `workflow`, `instruction`, `other`. Applied as a label on GitLab and GitHub issues, scoped with the destination's `labels.category` prefix when configured. |
| `labels`          | No       | Extra labels merged with the destination's configured `labels` and `category` (GitLab and GitHub). A destination with a label scheme rejects labels outside its allowed prefixes.                                                     |
| `destination`     | No       | Named destination key. Enforced routes restrict overrides.                                                                                                                                                                            |
| `unrelatedReason` | No       | Why the friction is unrelated to the current checkout. Requires an explicit `destination` that sets `acceptsUnrelated: true`, and it is required to override an enforced route.                                                       |
| `localReason`     | No       | Deprecated alias for `unrelatedReason`.                                                                                                                                                                                               |
| `onClosedMatch`   | No       | Only after a result reported a similar closed issue, and after asking the user. `reopen` reopens it, removes its resolution labels, and adds this occurrence as a comment. `create` files a new issue that links the closed one.      |
| `closedMatchUrl`  | No       | URL of the closed issue approved by the user when calling `vent` again with `onClosedMatch`.                                                                                                                                          |

## Destination resolution order

1. First matching route with `enforced: true` (must target a configured `gitlab` or `github`
   destination). A different destination is rejected unless it sets
   `acceptsUnrelated: true` and `unrelatedReason` explains why the friction is unrelated to the
   checkout.
2. Explicit `destination` tool argument. With `unrelatedReason`, the destination must set
   `acceptsUnrelated: true`, as with enforced-route overrides.
3. First matching non-enforced route.
4. `defaultDestination`, or the sole destination when only one is configured.

Routes match by `directoryPrefix`, `remoteContains`, or `remoteRepository`. If you specify more
than one condition on a route, all must match. Remote rules check fetch URLs, including remotes
other than `origin`. `remoteRepository` matches a full `host/namespace/project` identity across
HTTPS and SSH URLs. An issue destination failure never falls back to another destination. When a
git lookup fails in the home directory (as in yadm-managed setups, where the repository is a bare
repo elsewhere), the plugin falls back to `yadm remote -v` and `yadm rev-parse` so the recorded
metadata and remote-based routing still work; other non-git directories get no remote.

Any destination can set `acceptsUnrelated: true`. It then accepts unrelated vents named in
`destination` with an `unrelatedReason`. This applies when an enforced route would send them
elsewhere and when the call targets the destination directly. A destination without the flag
rejects `unrelatedReason` with an error that names it. Unrelated overrides omit
checkout-identifying metadata (`Directory`, `Repository`, and `Branch`) but keep the `Session`
row so the original session stays findable; the destination sets
`includeCheckoutMetadataOnUnrelated: true` to restore the checkout rows.

## Destination types

- **`gitlab`**: uses `glab api` to list open issues under `epic` (accepting legacy epic URLs, work
  item epic URLs, or `<group>&<iid>` shorthand) or `project`. Comments on a matching open issue, or
  creates a new issue in `project` linked to `epic` via the `/epic` quick action with a REST link
  fallback. If no open issue matches, compares closed issues in the configured project and epic and
  returns the closest one without writing. See [Closed matches](#closed-matches). `confidential`
  defaults to `true`.
- **`github`**: uses `gh api` to list open issues in `repo` (ignoring pull requests). Comments on a
  matching open issue. If none matches, compares closed issues and returns the closest one without
  writing (see [Closed matches](#closed-matches)), or creates a new issue.
- **`file`**: reads and updates a local Markdown file (supporting leading `~/`). Appends a
  `### Occurrence (YYYY-MM-DD)` subsection to a matching `##` section, or appends a new `##`
  section.

## Label schemes

Destinations that standardize on scoped labels (such as `type::tooling`) can declare their scheme
in the `labels` option:

```jsonc
"github": {
  "type": "github",
  "repo": "owner/repo",
  "labels": {
    "always": ["agent-friction"],             // applied at creation (same as the legacy array form)
    "category": "type::",                      // `category` is prefixed with this at creation
    "allowed": ["type::", "repo::", "area::"], // caller `labels` must start with one of these
    "resolution": "resolution::",              // same as the flat `resolutionLabelPrefix`
    "reopen": ["resolution::cannot-reproduce"] // same as the flat `reopenLabels`
  },
}
```

- `labels` as a plain array keeps the legacy meaning: the always-applied label list. The object
  form splits that list into `always` and adds the scheme keys.
- `allowed` accepts either an array of prefixes (any value allowed under each prefix) or a map of
  known values, such as `{ "repo::": ["nas", "dotfiles"] }`. Internally both normalize to the map
  form. The array form is shorthand for every value being `*`.
- At creation (and for `onClosedMatch: "create"`), the plugin scopes `category` with
  `labels.category` prefix, then validates the scoped category and every caller label. A label
  passes when it exactly equals an `always` label, or when its prefix matches an `allowed` entry
  and the remainder is that entry's known value (or the entry allows any value). Without
  `allowed`, every label passes, as before. Validation runs after the open and closed issue
  lookups, right before the creation request, so a rejected vent creates no issue.
- When the `allowed` scheme lists the `repo::` prefix, creation also derives a `repo::<name>`
  label from the checkout (`<name>` is the repository name, such as `opencode-plugins` or
  `dotfiles`), first from the git remote, then from the main checkout directory name for
  local-only repositories without a remote. The derived label applies when the name is a listed
  allowed value or the entry allows any value. A `repo::` label in the caller's `labels` wins,
  and unrelated overrides get no derived label. When no name is derivable, the created vent
  carries a note that no `repo::` label was derived.
- GitHub creates missing derived `repo::` labels (color `ededed`, the `repo::` standard) before
  applying them, because the issues API rejects labels the repository does not have. Caller
  labels are never auto-created. GitLab destinations do not check or create labels; keep their
  `repo::` labels pre-created.
- A label outside the scheme fails the vent with an error that names the label, the destination,
  and the allowed prefixes. No issue is created. Labels owned by the configuration
  (`always` and `resolution`) are never validated. A bare prefix, such as `type::` with no value,
  is also rejected. When an `allowed` entry for the category prefix enumerates known values, a new
  category such as `instruction` must be added to that list or category-labeled vents fail
  validation.
- The flat `reopenLabels` and `resolutionLabelPrefix` keys keep working. The nested `reopen` and
  `resolution` keys win when both are present.

## Change requests

Set `changeRequest` on a destination to make the `resolve-vent` skill land every fix for its items
through a GitHub pull request or GitLab merge request, so each item links the change that resolved
it. The PR/MR goes to the repository that owns the changed files, which need not be the repository
that holds the vent. With `mode` set to `"required"`, the skill:

- Commits the fix on a branch and opens a PR/MR whose description links the vent item. It avoids
  closing keywords such as `Closes`, so the item still gets a resolution label and closing comment.
- Comments on the vent item with the PR/MR URL as soon as it opens, so the link exists even when
  the forge can't cross-reference the item. For a Markdown file entry, it appends a
  `### Change request` subsection instead.
- Adds the PR/MR to the session targets when `set_session_target` is available, so the session can
  resume when it merges.
- Keeps the item **In review** until the PR/MR merges, then closes it with a comment linking the
  merged PR/MR.
- Skips the PR/MR for resolutions that change no files, such as duplicates or failures that could
  not be reproduced.

```jsonc
"changeRequest": { "mode": "required", "approval": "auto" }
```

| Key        | Values                                       | Description                                                                                      |
| ---------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `mode`     | `"off"` (default when omitted), `"required"` | Whether fixes must land through a PR/MR.                                                         |
| `approval` | `"ask"` (default), `"auto"`                  | Whether the agent asks before pushing the branch, opening the PR/MR, and commenting on the item. |

Merging and other external posts still need approval with either `approval` value.

## Closed matches

`vent` never writes to a closed issue on its own. When a similar closed issue exists, `vent`
returns a message naming the closed issue URL, similarity score, existing labels, and next-step
advice without creating or commenting. The agent then asks you and calls `vent` again with
`onClosedMatch` and `closedMatchUrl`:

- `reopen` sets the approved issue to open, removes labels that start with
  `resolutionLabelPrefix`, and adds the new occurrence as a comment.
- `create` files a new issue that links the approved closed one.

`reopenLabels` lists labels that mark an issue as closed without a confirmed fix, such as
`resolution::cannot-reproduce`. The advice recommends `reopen` for those. For any other closed
issue it recommends `create`, because a recurrence is likely a regression. Without `reopenLabels`,
the advice offers both. The file destination is unaffected.

## License

[MIT](./LICENSE)
