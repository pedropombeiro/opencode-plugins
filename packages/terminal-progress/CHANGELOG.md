# Changelog

## [1.4.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.4.0...opencode-terminal-progress-1.4.1) (2026-12-16)


### Bug Fixes

* **terminal-progress:** open the Windows console device ([#430](https://github.com/pedropombeiro/opencode-plugins/issues/430)) ([ddf9ded](https://github.com/pedropombeiro/opencode-plugins/commit/ddf9dedbf04bbf7904cf23d5e328e8a6fab9863f))

## [1.4.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.3.0...opencode-terminal-progress-1.4.0) (2026-12-15)


### Features

* **terminal-progress:** keep working while a background shell runs ([#421](https://github.com/pedropombeiro/opencode-plugins/issues/421)) ([1a1301e](https://github.com/pedropombeiro/opencode-plugins/commit/1a1301e771aacfc24a20316e0e355ae52ccb83fb))

## [1.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.2.1...opencode-terminal-progress-1.3.0) (2026-12-14)


### Features

* **terminal-progress:** emit OSC 7501 through tmux passthrough ([#414](https://github.com/pedropombeiro/opencode-plugins/issues/414)) ([d3c4fc4](https://github.com/pedropombeiro/opencode-plugins/commit/d3c4fc41a4f0bc54b7ca2cd37cb505b307b82160))

## [1.2.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.2.0...opencode-terminal-progress-1.2.1) (2026-12-08)


### Bug Fixes

* **terminal-progress:** fix pane state lifecycle, wait tracking, and sync race ([69d8ec4](https://github.com/pedropombeiro/opencode-plugins/commit/69d8ec4ff5a26f67c1b0bf84a09012541b5dacf6))

## [1.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.1.0...opencode-terminal-progress-1.2.0) (2026-12-08)


### Features

* **terminal-progress:** add OSC 7501 program status reporting ([dfaeec4](https://github.com/pedropombeiro/opencode-plugins/commit/dfaeec47bf6ac0caf8dcb54c37e97134c965d06a))

## [1.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.0.2...opencode-terminal-progress-1.1.0) (2026-10-10)


### Features

* **terminal-progress:** add kitty support (0.47+) ([3a410b8](https://github.com/pedropombeiro/opencode-plugins/commit/3a410b86f31e2407e2b6cca7a2aacbc7df262a4e))

## [1.0.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.0.1...opencode-terminal-progress-1.0.2) (2026-09-24)


### Bug Fixes

* **terminal-progress:** only report sessions shown in this terminal ([76b6e38](https://github.com/pedropombeiro/opencode-plugins/commit/76b6e3847b59035524e730518686185eddbd29a3))

## [1.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-1.0.0...opencode-terminal-progress-1.0.1) (2026-09-24)


### Bug Fixes

* **docs:** point OpenCode 1 users to the opencode-v1 dist-tag ([dcaacb7](https://github.com/pedropombeiro/opencode-plugins/commit/dcaacb780dc151fbbfaaf3452a680afe956d58f1))

## [1.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-0.5.1...opencode-terminal-progress-1.0.0) (2026-09-24)


### ⚠ BREAKING CHANGES

* **terminal-progress:** Requires OpenCode 2 and loads through `cli.json`. OpenCode 1 users should install the `v1` dist-tag.

### Features

* **terminal-progress:** port to the OpenCode 2 CLI plugin API ([ddd6de1](https://github.com/pedropombeiro/opencode-plugins/commit/ddd6de190793d437abbc45708a7483974ce1de61))

## [0.5.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-0.5.0...opencode-terminal-progress-0.5.1) (2026-08-07)

### Bug Fixes

- clear stale waiting state in terminal plugins ([#44](https://github.com/pedropombeiro/opencode-plugins/issues/44)) ([8b968db](https://github.com/pedropombeiro/opencode-plugins/commit/8b968db066f6d3e99891ee60dca5bf62c05adde2))

## [0.5.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-0.4.3...opencode-terminal-progress-0.5.0) (2026-03-18)

### Features

- **terminal-progress:** add Ghostty terminal detection ([4e6c499](https://github.com/pedropombeiro/opencode-plugins/commit/4e6c499b1e8fd9d5ae74096d1564a24c0ee34555))

## [0.4.3](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-terminal-progress-0.4.2...opencode-terminal-progress-0.4.3) (2026-03-12)

### Bug Fixes

- **forge-session-title:** update repository URL to monorepo ([1d2ef1d](https://github.com/pedropombeiro/opencode-plugins/commit/1d2ef1df11373d14797b6bfa002fbdff48197078))
- **homeassistant:** update repository URL to monorepo ([e0bd582](https://github.com/pedropombeiro/opencode-plugins/commit/e0bd582263126b4211dd17595475d40eaf270f02))
- **terminal-progress:** update repository URL to monorepo ([6d72ed2](https://github.com/pedropombeiro/opencode-plugins/commit/6d72ed2572f051feb3ec6e9c253239f845785635))

## [0.4.2](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.4.1...opencode-terminal-progress-v0.4.2) (2026-03-08)

### Reverts

- replace determinate progress with indeterminate spinner ([81bfd89](https://github.com/pedropombeiro/opencode-terminal-progress/commit/81bfd899fad64e6c54d9bb8f92647a27e1f4cf43))

## [0.4.1](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.4.0...opencode-terminal-progress-v0.4.1) (2026-03-08)

### Bug Fixes

- write OSC sequences to /dev/tty instead of stderr ([#9](https://github.com/pedropombeiro/opencode-terminal-progress/issues/9)) ([e29b640](https://github.com/pedropombeiro/opencode-terminal-progress/commit/e29b640a98670db000b3968aaa86b01ee44465d1))

## [0.4.0](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.3.1...opencode-terminal-progress-v0.4.0) (2026-03-08)

### Features

- add OPENCODE_TERMINAL_PROGRESS env var to disable progress bar ([#7](https://github.com/pedropombeiro/opencode-terminal-progress/issues/7)) ([95e8a76](https://github.com/pedropombeiro/opencode-terminal-progress/commit/95e8a767b974e863a8f6ac7f439ac6ae7b978fb2))

## [0.3.1](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.3.0...opencode-terminal-progress-v0.3.1) (2026-03-07)

### Bug Fixes

- deduplicate tool events to prevent progress bar bouncing ([2fd71be](https://github.com/pedropombeiro/opencode-terminal-progress/commit/2fd71be70a14de12e7ea2512629511507a8fbd9a))

## [0.3.0](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.2.2...opencode-terminal-progress-v0.3.0) (2026-03-07)

### Features

- show determinate progress based on tool completion tracking ([77f9167](https://github.com/pedropombeiro/opencode-terminal-progress/commit/77f9167da34b053ed6028c0a61b71853f6a05707))

## [0.2.2](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.2.1...opencode-terminal-progress-v0.2.2) (2026-03-07)

### Bug Fixes

- write OSC sequences to stderr to avoid polluting captured stdout ([#3](https://github.com/pedropombeiro/opencode-terminal-progress/issues/3)) ([343fed9](https://github.com/pedropombeiro/opencode-terminal-progress/commit/343fed9fd5844f29027662d96a9d3e6cfcb4b5dc))

## [0.2.1](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.2.0...opencode-terminal-progress-v0.2.1) (2026-03-07)

### Bug Fixes

- show paused progress indicator during permission prompts and questions ([9be7550](https://github.com/pedropombeiro/opencode-terminal-progress/commit/9be75503dc34ea65da0a66fe06629911074a0f14))

## [0.2.0](https://github.com/pedropombeiro/opencode-terminal-progress/compare/opencode-terminal-progress-v0.1.0...opencode-terminal-progress-v0.2.0) (2026-03-06)

### Features

- initial plugin with iTerm2, WezTerm, and Windows Terminal support ([fa0a033](https://github.com/pedropombeiro/opencode-terminal-progress/commit/fa0a033e8a63936d670d0d07dbdc712f0be1f4dc))
