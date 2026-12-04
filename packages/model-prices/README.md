# opencode-model-prices

An [OpenCode](https://opencode.ai) CLI plugin that toasts the current model's pricing whenever you switch models.

Requires OpenCode 2.

## How it works

- **Standard models**: Shows per-1M-token USD rates (`input`, `output`, and non-zero `cache read` / `cache write`) from the server's model catalog.
- **GitLab Duo models (`gitlab/*`)**: Shows GitLab Credits per full call (flat or short/long context tiers). Credit rates are fetched from the public [GitLab Credits documentation](https://docs.gitlab.com/subscriptions/gitlab_credits/), cached daily in `$XDG_CACHE_HOME/opencode/duo-credits.json` (defaulting to `~/.cache/opencode/duo-credits.json`), and fall back to a built-in snapshot when offline.
- **Variant-only changes**: Switching reasoning effort or other variants of the same model does not re-trigger the toast.

## Installation

```bash
opencode plugin add opencode-model-prices
```

This adds the plugin to `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["opencode-model-prices"]
}
```

## Install a local build

Run `mise run install-local model-prices` from the repository root to install a bundled copy at `~/.config/opencode/plugins/model-prices/tui.js`. Remove any npm plugin entry from your `cli.json` to avoid loading both copies, then restart OpenCode.

## License

[MIT](../../LICENSE)
