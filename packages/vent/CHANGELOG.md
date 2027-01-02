# Changelog

## [0.12.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.11.1...opencode-vent-0.12.0) (2027-01-02)


### Features

* **vent:** fall back to the checkout directory for repo:: labels ([#514](https://github.com/pedropombeiro/opencode-plugins/issues/514)) ([7c840da](https://github.com/pedropombeiro/opencode-plugins/commit/7c840da1a271c5cb1e96d07352467aa1fde57d2a))

## [0.11.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.11.0...opencode-vent-0.11.1) (2026-12-22)


### Bug Fixes

* **vent:** fall back to the home directory when the session directory is gone ([#486](https://github.com/pedropombeiro/opencode-plugins/issues/486)) ([eab8d86](https://github.com/pedropombeiro/opencode-plugins/commit/eab8d864024508ce6006a8cd2a4253ab6e440759))

## [0.11.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.6...opencode-vent-0.11.0) (2026-12-13)


### Features

* **vent:** require category and add close_github_vent ([#405](https://github.com/pedropombeiro/opencode-plugins/issues/405)) ([d92f03a](https://github.com/pedropombeiro/opencode-plugins/commit/d92f03ae20f1ad1226d71096bb943592cb68a252))

## [0.10.6](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.5...opencode-vent-0.10.6) (2026-12-11)


### Bug Fixes

* **vent:** require tool ownership evidence before upstream reports ([#385](https://github.com/pedropombeiro/opencode-plugins/issues/385)) ([7f8533f](https://github.com/pedropombeiro/opencode-plugins/commit/7f8533fed0179d5303d933d93aecb58ad6869271))

## [0.10.5](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.4...opencode-vent-0.10.5) (2026-12-10)


### Bug Fixes

* **forgekeeper,vent:** bound dropped-target retries and remove auto-linking ([#370](https://github.com/pedropombeiro/opencode-plugins/issues/370)) ([547dc6e](https://github.com/pedropombeiro/opencode-plugins/commit/547dc6ecbba85b13e442b0d2c673026f1df6e279))

## [0.10.4](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.3...opencode-vent-0.10.4) (2026-12-10)


### Bug Fixes

* **forgekeeper,vent:** link added PRs to session issue and save dropped target fields ([#361](https://github.com/pedropombeiro/opencode-plugins/issues/361)) ([0dc2824](https://github.com/pedropombeiro/opencode-plugins/commit/0dc2824264eb3b3c8daee6160be4d4b91a1a4114))

## [0.10.3](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.2...opencode-vent-0.10.3) (2026-12-10)


### Bug Fixes

* **vent:** read GitHub vent items with gh issue view --json body,comments ([#362](https://github.com/pedropombeiro/opencode-plugins/issues/362)) ([fe51470](https://github.com/pedropombeiro/opencode-plugins/commit/fe514705b8169219a95ddbf0cb347900572d2c9d))

## [0.10.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.1...opencode-vent-0.10.2) (2026-12-09)


### Bug Fixes

* **vent:** verify GitLab issue closure and resolution labels ([#354](https://github.com/pedropombeiro/opencode-plugins/issues/354)) ([9de9bc3](https://github.com/pedropombeiro/opencode-plugins/commit/9de9bc3a7f419a9b175f1c7b976dbb2ba60db662))

## [0.10.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.10.0...opencode-vent-0.10.1) (2026-12-07)


### Bug Fixes

* **vent:** ask before creating a worktree for vent fixes ([b5b368d](https://github.com/pedropombeiro/opencode-plugins/commit/b5b368d34dc83628712bb0a86f2dad8b987c1332))

## [0.10.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.9.0...opencode-vent-0.10.0) (2026-12-07)


### Features

* **vent:** instruct resolve-vent to isolate branch work in a worktree ([#326](https://github.com/pedropombeiro/opencode-plugins/issues/326)) ([1b0305e](https://github.com/pedropombeiro/opencode-plugins/commit/1b0305e6efa505c197eb992c7b4ed2c07002718c))

## [0.9.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.8.0...opencode-vent-0.9.0) (2026-12-06)


### Features

* **vent:** name the session after the friction item in resolve-vent ([9df54e3](https://github.com/pedropombeiro/opencode-plugins/commit/9df54e3ec4215bd5b44be515d128cd11f825590d))
* **vent:** record unenforced instruction friction ([0f89a8f](https://github.com/pedropombeiro/opencode-plugins/commit/0f89a8f4ba12b1586fe4269749873254dbb004ca))

## [0.8.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.7.0...opencode-vent-0.8.0) (2026-12-06)


### Features

* **forgekeeper:** recover from dropped target fields, and add prune ([#308](https://github.com/pedropombeiro/opencode-plugins/issues/308)) ([9861eb7](https://github.com/pedropombeiro/opencode-plugins/commit/9861eb78429b8100574434dd49fccbcdd7955e9f))
* **vent:** record environmental provenance in vent issue metadata ([#311](https://github.com/pedropombeiro/opencode-plugins/issues/311)) ([e2cf97a](https://github.com/pedropombeiro/opencode-plugins/commit/e2cf97af13971c195e66df9cf3370a3f62dba54a))

## [0.7.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.6.0...opencode-vent-0.7.0) (2026-12-05)


### Features

* **vent:** derive a repo scope label from the checkout remote ([ec919da](https://github.com/pedropombeiro/opencode-plugins/commit/ec919da64bd91f74d1f9be175d39b3390ded09e3))

## [0.6.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.5.0...opencode-vent-0.6.0) (2026-12-05)


### Features

* **vent:** record recurring undocumented-data discovery as friction ([4a33466](https://github.com/pedropombeiro/opencode-plugins/commit/4a33466785870faaf5108d3437739f586a076f41))

## [0.5.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.4.2...opencode-vent-0.5.0) (2026-12-05)


### Features

* **vent:** add destination label schemes ([#298](https://github.com/pedropombeiro/opencode-plugins/issues/298)) ([4aedc06](https://github.com/pedropombeiro/opencode-plugins/commit/4aedc06173d195173d0b35a7f08cdb147e844d40))

## [0.4.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.4.1...opencode-vent-0.4.2) (2026-12-04)


### Bug Fixes

* **vent:** widen skill triggers, add post-compaction gate ([a4c225c](https://github.com/pedropombeiro/opencode-plugins/commit/a4c225cc2c3ae736b502d53b5a8c463ad5f76482))

## [0.4.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.4.0...opencode-vent-0.4.1) (2026-12-04)


### Documentation

* **vent:** list change request CLI prerequisites ([869be6c](https://github.com/pedropombeiro/opencode-plugins/commit/869be6ca927d71dbeb9cfe41a2b2e980d306f706))

## [0.4.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.3.0...opencode-vent-0.4.0) (2026-12-04)


### Features

* **vent:** require a PR/MR for vent resolutions ([e10b5c0](https://github.com/pedropombeiro/opencode-plugins/commit/e10b5c060c0ad719ba3e230b1ce7b8422de7ffe8))

## [0.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.2.2...opencode-vent-0.3.0) (2026-12-01)


### Features

* add forge project URL to vent session metadata ([1577866](https://github.com/pedropombeiro/opencode-plugins/commit/157786652e7f6f1b55170d8b67213846c25175be))
* also vent surprising facts that disprove assumptions ([0696e78](https://github.com/pedropombeiro/opencode-plugins/commit/0696e7856d8d52f640e3785304eb78fc70119a21))
* keep the session ID on unrelated vents ([d6170a3](https://github.com/pedropombeiro/opencode-plugins/commit/d6170a371b353cd7f13c89540068026f435e4b32))
* record repository metadata for yadm home-directory sessions ([ae483b1](https://github.com/pedropombeiro/opencode-plugins/commit/ae483b1d614a3e0396b2082a26521828e5969da0))
* require reading issue comments when resolving vents ([d8013f5](https://github.com/pedropombeiro/opencode-plugins/commit/d8013f5194b0cd58baeb6344a4316422caf44085))

## [0.2.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.2.1...opencode-vent-0.2.2) (2026-11-30)


### Bug Fixes

* **vent:** constrain destination input schema to configured keys ([e7df20d](https://github.com/pedropombeiro/opencode-plugins/commit/e7df20d792b5be9f4077e69f221d86dc12d8503c))

## [0.2.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.2.0...opencode-vent-0.2.1) (2026-11-27)


### Bug Fixes

* **vent:** fix GitHub Projects access checks and item-edit command ([119a950](https://github.com/pedropombeiro/opencode-plugins/commit/119a950caefe764ee8e55a00b09e795b6a28a304))

## [0.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.1.1...opencode-vent-0.2.0) (2026-11-27)


### Features

* **vent:** track assignment and status during resolution ([f80ade4](https://github.com/pedropombeiro/opencode-plugins/commit/f80ade47f6f22df2573ea7ede81eb9355b435e70))

## [0.1.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-vent-0.1.0...opencode-vent-0.1.1) (2026-11-27)


### Bug Fixes

* **vent:** harden routing, file locks, and closed-match handling ([4340b48](https://github.com/pedropombeiro/opencode-plugins/commit/4340b4885bf1fd343fd99a54a03e13e26615c78b))

## 0.1.0 (2026-11-26)


### Features

* **terminal-progress:** add Ghostty terminal detection ([4e6c499](https://github.com/pedropombeiro/opencode-plugins/commit/4e6c499b1e8fd9d5ae74096d1564a24c0ee34555))
* **vent:** add opencode-vent plugin ([a20d717](https://github.com/pedropombeiro/opencode-plugins/commit/a20d71707d7b4e824a899fad256fe70402384cd9))


### Bug Fixes

* **forge-session-title:** update repository URL to monorepo ([1d2ef1d](https://github.com/pedropombeiro/opencode-plugins/commit/1d2ef1df11373d14797b6bfa002fbdff48197078))
* **homeassistant:** update repository URL to monorepo ([e0bd582](https://github.com/pedropombeiro/opencode-plugins/commit/e0bd582263126b4211dd17595475d40eaf270f02))
* **terminal-progress:** update repository URL to monorepo ([6d72ed2](https://github.com/pedropombeiro/opencode-plugins/commit/6d72ed2572f051feb3ec6e9c253239f845785635))
