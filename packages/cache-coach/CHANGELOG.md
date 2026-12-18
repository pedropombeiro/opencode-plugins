# Changelog

## [0.11.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.11.0...opencode-cache-coach-0.11.1) (2026-12-18)


### Bug Fixes

* **main:** keep gui/plugin.toml versions in sync with package.json ([#452](https://github.com/pedropombeiro/opencode-plugins/issues/452)) ([cb07589](https://github.com/pedropombeiro/opencode-plugins/commit/cb0758944c00b9b927f4ff0ee2c57fdd051303be))

## [0.11.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.10.1...opencode-cache-coach-0.11.0) (2026-12-18)


### Features

* **plugins:** migrate desktop GUIs to Psychoscript ([#439](https://github.com/pedropombeiro/opencode-plugins/issues/439)) ([57bbab8](https://github.com/pedropombeiro/opencode-plugins/commit/57bbab8cb3c310edfd5342314307cbffd49c0466))

## [0.10.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.10.0...opencode-cache-coach-0.10.1) (2026-12-16)


### Bug Fixes

* **cache-coach:** leave cache state unknown for zero-cost models ([0facc3c](https://github.com/pedropombeiro/opencode-plugins/commit/0facc3c19e8c1efa44000c78242ba671152753ac))

## [0.10.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.9.0...opencode-cache-coach-0.10.0) (2026-12-13)


### Features

* **cache-coach:** skip cost coaching for zero-cost models ([654d840](https://github.com/pedropombeiro/opencode-plugins/commit/654d8400a6f2dc5be7abf9d01c61d6683b87fe44))

## [0.9.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.8.2...opencode-cache-coach-0.9.0) (2026-12-07)


### Features

* **cache-coach:** explain unexpected cache misses ([8b73f91](https://github.com/pedropombeiro/opencode-plugins/commit/8b73f9104fb1d718eab3f22c160cb593a9921262))


### Bug Fixes

* **cache-coach:** tighten unexpected cache miss detection ([4f58670](https://github.com/pedropombeiro/opencode-plugins/commit/4f586702ff9bcdc2930d635b8b612f37524f1084))

## [0.8.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.8.1...opencode-cache-coach-0.8.2) (2026-12-01)


### Bug Fixes

* **cache-coach:** render expiry notices in composer banner instead of synthetic messages ([c8e97fe](https://github.com/pedropombeiro/opencode-plugins/commit/c8e97fe480f559749d72a4c66c45976088826d20))

## [0.8.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.8.0...opencode-cache-coach-0.8.1) (2026-12-01)


### Bug Fixes

* **cache-coach:** show only Duo credits in the status line ([5a7a93e](https://github.com/pedropombeiro/opencode-plugins/commit/5a7a93e3a8ea1ee6b27cad5a552171b639dfdde8))

## [0.8.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.7.0...opencode-cache-coach-0.8.0) (2026-11-27)


### Features

* **cache-coach:** render cache details in custom scrollable dialog ([14c73a4](https://github.com/pedropombeiro/opencode-plugins/commit/14c73a436a00e049ea3489dbbb997af21d48ab16))


### Bug Fixes

* **cache-coach:** guard TUI expiry notices by visibility and step model ([d8a95c2](https://github.com/pedropombeiro/opencode-plugins/commit/d8a95c28651467549667632050632e7b3ff6010c))
* **cache-coach:** reword the Duo tool-call loop tip ([674aacf](https://github.com/pedropombeiro/opencode-plugins/commit/674aacf1d0938a1f2483b48b2257b8c3d640fc22))

## [0.7.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.6.0...opencode-cache-coach-0.7.0) (2026-11-19)


### Features

* **cache-coach:** estimate GitLab Duo credits per model call ([51c0302](https://github.com/pedropombeiro/opencode-plugins/commit/51c030281f567e661edcb3b33b93e6ffbd66f5be))
* **cache-coach:** show Duo credits per turn and flag long tool loops ([e72746b](https://github.com/pedropombeiro/opencode-plugins/commit/e72746bccd7806da69927f34802217d75228b6d4))

## [0.6.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.5.1...opencode-cache-coach-0.6.0) (2026-11-18)


### Features

* **cache-coach:** warn before automatic compaction ([ede6b3f](https://github.com/pedropombeiro/opencode-plugins/commit/ede6b3f4555408fad8744eefeddb2def777cead6))

## [0.5.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.5.0...opencode-cache-coach-0.5.1) (2026-11-18)


### Bug Fixes

* **cache-coach:** describe cache retention and expiry as estimates ([#165](https://github.com/pedropombeiro/opencode-plugins/issues/165)) ([13fc764](https://github.com/pedropombeiro/opencode-plugins/commit/13fc764a1ab8eab29a87876c7633faef6a2365d1))

## [0.5.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.4.0...opencode-cache-coach-0.5.0) (2026-11-18)


### Features

* **cache-coach:** set the cache lifetime per model in the ttl option ([#163](https://github.com/pedropombeiro/opencode-plugins/issues/163)) ([70f36fc](https://github.com/pedropombeiro/opencode-plugins/commit/70f36fcd4ea3d2172d853ba48fa485d2a1fd80c6))

## [0.4.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.3.0...opencode-cache-coach-0.4.0) (2026-11-18)


### Features

* **cache-coach:** track cache reuse and warn when misses persist ([#160](https://github.com/pedropombeiro/opencode-plugins/issues/160)) ([35eadf9](https://github.com/pedropombeiro/opencode-plugins/commit/35eadf93729381df3df6f041f92dc74086badef9))

## [0.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.2.1...opencode-cache-coach-0.3.0) (2026-11-13)


### Features

* **cache-coach:** support OpenCode Desktop ([#147](https://github.com/pedropombeiro/opencode-plugins/issues/147)) ([a3a0577](https://github.com/pedropombeiro/opencode-plugins/commit/a3a057793b45c05f0e49ce152c92a70152330468))

## [0.2.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.2.0...opencode-cache-coach-0.2.1) (2026-11-09)


### Bug Fixes

* **plugins:** make published documentation links accessible on npm ([2a8f2c2](https://github.com/pedropombeiro/opencode-plugins/commit/2a8f2c24cd15f4d849ef96e473cce87a2f57d19d))

## [0.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-cache-coach-0.1.0...opencode-cache-coach-0.2.0) (2026-11-09)


### Features

* **cache-coach:** add a plugin that coaches prompt cache costs ([#133](https://github.com/pedropombeiro/opencode-plugins/issues/133)) ([3214f9f](https://github.com/pedropombeiro/opencode-plugins/commit/3214f9fae51c502cca43cafe29bf3853a8d94788))
* **terminal-progress:** add Ghostty terminal detection ([4e6c499](https://github.com/pedropombeiro/opencode-plugins/commit/4e6c499b1e8fd9d5ae74096d1564a24c0ee34555))


### Bug Fixes

* **forge-session-title:** update repository URL to monorepo ([1d2ef1d](https://github.com/pedropombeiro/opencode-plugins/commit/1d2ef1df11373d14797b6bfa002fbdff48197078))
* **homeassistant:** update repository URL to monorepo ([e0bd582](https://github.com/pedropombeiro/opencode-plugins/commit/e0bd582263126b4211dd17595475d40eaf270f02))
* **terminal-progress:** update repository URL to monorepo ([6d72ed2](https://github.com/pedropombeiro/opencode-plugins/commit/6d72ed2572f051feb3ec6e9c253239f845785635))
