# opencode-plugins

A collection of [OpenCode](https://opencode.ai) plugins.

The plugins target OpenCode 2. The last OpenCode 1 versions live on the
[`v1` branch](https://github.com/pedropombeiro/opencode-plugins/tree/v1) and install from the npm
`opencode-v1` dist-tag, for example `npm install opencode-homeassistant@opencode-v1`.

## Plugins

| Plugin                                           | Description                                                                                                                                                                                                                                                      | npm                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [terminal-progress](packages/terminal-progress/) | Reports agent status and tab progress via OSC 7501 and OSC 9;4 (Rex, herdr.dev, Ghostty, iTerm2, kitty, WezTerm, Windows Terminal)                                                                                                                               | [![npm](https://img.shields.io/npm/v/opencode-terminal-progress)](https://www.npmjs.com/package/opencode-terminal-progress) |
| [homeassistant](packages/homeassistant/)         | Sends agent status to Home Assistant via webhooks                                                                                                                                                                                                                | [![npm](https://img.shields.io/npm/v/opencode-homeassistant)](https://www.npmjs.com/package/opencode-homeassistant)         |
| [forgekeeper](packages/forgekeeper/)             | Tracks each session's issues and PRs/MRs: title prefixes, a PR/MR status footer, and review notifications                                                                                                                                                        | [![npm](https://img.shields.io/npm/v/opencode-forgekeeper)](https://www.npmjs.com/package/opencode-forgekeeper)             |
| [atuin-history](packages/atuin-history/)         | Records agent shell commands in Atuin shell history                                                                                                                                                                                                              | [![npm](https://img.shields.io/npm/v/opencode-atuin-history)](https://www.npmjs.com/package/opencode-atuin-history)         |
| [tmux-indicator](packages/tmux-indicator/)       | Sets a tmux window option when the agent is waiting for input                                                                                                                                                                                                    | [![npm](https://img.shields.io/npm/v/opencode-tmux-indicator)](https://www.npmjs.com/package/opencode-tmux-indicator)       |
| [session-finder](packages/session-finder/)       | Searches previous sessions from the desktop and terminal command palettes, or through the agent                                                                                                                                                                  | [![npm](https://img.shields.io/npm/v/opencode-session-finder)](https://www.npmjs.com/package/opencode-session-finder)       |
| [cache-coach](packages/cache-coach/)             | Shows whether the prompt cache is still warm, suggests cheaper habits when a costly pattern shows up, and warns when cache misses persist                                                                                                                        | [![npm](https://img.shields.io/npm/v/opencode-cache-coach)](https://www.npmjs.com/package/opencode-cache-coach)             |
| [vent](packages/vent/)                           | Exposes a `vent` tool and `resolve-vent` skill to record and resolve tooling, documentation, skill, workflow, and instruction frictions across GitLab, GitHub, or Markdown logs with automatic deduplication, optionally landing each fix through a linked PR/MR | [![npm](https://img.shields.io/npm/v/opencode-vent)](https://www.npmjs.com/package/opencode-vent)                           |
| [model-prices](packages/model-prices/)           | Toasts the current model's token pricing or GitLab Duo credit rate whenever you switch models                                                                                                                                                                    | [![npm](https://img.shields.io/npm/v/opencode-model-prices)](https://www.npmjs.com/package/opencode-model-prices)           |
| [agent-count](packages/agent-count/)             | Publishes the number of working and waiting agents to cache files that the tmux status bar displays                                                                                                   | [![npm](https://img.shields.io/npm/v/opencode-agent-count)](https://www.npmjs.com/package/opencode-agent-count)             |

## Development

This repository uses Bun workspaces. Run `mise run setup` before validation in a fresh checkout
or after dependencies change. Use [mise](https://mise.jdx.dev/) for these tasks:

```bash
mise run setup       # install dependencies
mise run build       # build all plugins
mise run lint        # lint with ESLint
mise run typecheck   # type-check all packages
mise run test        # run all tests
mise run format      # format with Prettier
```

## License

[MIT](LICENSE)
