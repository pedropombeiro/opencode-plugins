# opencode-model-prices

An [OpenCode](https://opencode.ai) plugin (CLI and Desktop) that toasts the current model's pricing whenever you switch models.

![Demo: toasts show per-1M-token prices for two Vertex models, then GitLab Credits per call for a GitLab Duo model.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/model-prices/images/demo.gif)

Requires OpenCode 2.

## How it works

- **Standard models**: Shows per-1M-token USD rates (`input`, `output`, and non-zero `cache read` / `cache write`) from the server's model catalog.
- **GitLab Duo models (`gitlab/*`)**: Shows GitLab Credits per full call (flat or short/long context tiers). Credit rates are fetched from the public [GitLab Credits documentation](https://docs.gitlab.com/subscriptions/gitlab_credits/), cached daily in `$XDG_CACHE_HOME/opencode/duo-credits.json` (defaulting to `~/.cache/opencode/duo-credits.json`), and fall back to a built-in snapshot when offline.
- **Variant-only changes**: Switching reasoning effort or other variants of the same model does not re-trigger the toast.
- **On-demand lookup in Desktop**: Run `/model-price` or choose **Show model pricing** from the command palette to toast the active model's pricing again.

## Installation

Add the plugin to `~/.config/opencode/opencode.json` so OpenCode loads the server, CLI, and Desktop GUI parts together:

```json
{
  "plugins": ["opencode-model-prices"]
}
```

For CLI-only setups, you can still install it in `~/.config/opencode/cli.json`:

```bash
opencode plugin add opencode-model-prices
```

## Install a local build

Run `mise run install-local model-prices` from the repository root to install bundled server, CLI, and Desktop GUI files under `~/.config/opencode/plugins/model-prices/`. Remove any npm plugin entry from your `opencode.json` or `cli.json` to avoid loading both copies, then restart OpenCode.

## License

[MIT](../../LICENSE)
