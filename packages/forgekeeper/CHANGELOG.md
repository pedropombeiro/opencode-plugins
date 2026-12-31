# Changelog

## [7.0.5](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-7.0.4...opencode-forgekeeper-7.0.5) (2026-12-31)


### Bug Fixes

* **forgekeeper:** subscribe GUI events without a cross-server wildcard ([#505](https://github.com/pedropombeiro/opencode-plugins/issues/505)) ([201f03e](https://github.com/pedropombeiro/opencode-plugins/commit/201f03e84e7eb92fcc538e9c395ac552ec6f1be6))

## [7.0.4](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-7.0.3...opencode-forgekeeper-7.0.4) (2026-12-21)


### Bug Fixes

* **forgekeeper:** name unset {env:} placeholders in empty model entries ([#478](https://github.com/pedropombeiro/opencode-plugins/issues/478)) ([a3a3956](https://github.com/pedropombeiro/opencode-plugins/commit/a3a39562188565e2c1d005e4f25ba41be2249f52))

## [7.0.3](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-7.0.2...opencode-forgekeeper-7.0.3) (2026-12-18)


### Bug Fixes

* **forgekeeper:** resolve matching local checkout for cross-repo reviews ([#461](https://github.com/pedropombeiro/opencode-plugins/issues/461)) ([cef3ab1](https://github.com/pedropombeiro/opencode-plugins/commit/cef3ab1be214137718fc3755f66bdae66739b1ed))
* **forgekeeper:** use native composer pill rows menu ([#463](https://github.com/pedropombeiro/opencode-plugins/issues/463)) ([aabd86f](https://github.com/pedropombeiro/opencode-plugins/commit/aabd86f077b7169c438df70f5135de138c0af223))

## [7.0.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-7.0.1...opencode-forgekeeper-7.0.2) (2026-12-18)


### Bug Fixes

* **forgekeeper:** list merged PRs in the cleanup-ready pill menu ([#459](https://github.com/pedropombeiro/opencode-plugins/issues/459)) ([2f01f82](https://github.com/pedropombeiro/opencode-plugins/commit/2f01f82e52f50f74f1b28e1f1382b857042ed6b9))
* **main:** keep gui/plugin.toml versions in sync with package.json ([#452](https://github.com/pedropombeiro/opencode-plugins/issues/452)) ([cb07589](https://github.com/pedropombeiro/opencode-plugins/commit/cb0758944c00b9b927f4ff0ee2c57fdd051303be))

## [7.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-7.0.0...opencode-forgekeeper-7.0.1) (2026-12-18)


### Bug Fixes

* **forgekeeper:** name the pill menu request row with its title ([#447](https://github.com/pedropombeiro/opencode-plugins/issues/447)) ([7ce08ff](https://github.com/pedropombeiro/opencode-plugins/commit/7ce08ff31937f7a4de4bfdb5be5175f9d51c70c5))
* **forgekeeper:** open the status panel from menu rows without an action ([#444](https://github.com/pedropombeiro/opencode-plugins/issues/444)) ([9166fd5](https://github.com/pedropombeiro/opencode-plugins/commit/9166fd592c945e36aea82744a2637eb11bd0a84e))
* **forgekeeper:** recognize the OpenCode 2.6 session-not-found error tag ([#446](https://github.com/pedropombeiro/opencode-plugins/issues/446)) ([79d509b](https://github.com/pedropombeiro/opencode-plugins/commit/79d509b7636112a84f0e2baeec53c06ff758129b))

## [7.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.16.0...opencode-forgekeeper-7.0.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **forgekeeper:** /forge-prune is now /forge-retire

### Features

* **forgekeeper:** port the desktop GUI to panels, commands, and dialogs ([#438](https://github.com/pedropombeiro/opencode-plugins/issues/438)) ([f1c41b3](https://github.com/pedropombeiro/opencode-plugins/commit/f1c41b3e5ba60f59152794aaa7a1a27d8c557a15))


### Bug Fixes

* **forgekeeper:** render the composer pill menu on native Desktop ([#443](https://github.com/pedropombeiro/opencode-plugins/issues/443)) ([8a1a866](https://github.com/pedropombeiro/opencode-plugins/commit/8a1a866e9a9b138e493430a3afb1543a249cd64f))

## [6.16.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.15.0...opencode-forgekeeper-6.16.0) (2026-12-17)


### Features

* **forgekeeper:** end failed-job investigations with question tool ([#429](https://github.com/pedropombeiro/opencode-plugins/issues/429)) ([93331dc](https://github.com/pedropombeiro/opencode-plugins/commit/93331dcf9fffc5f8256b0902c0a1b7f485012b11))
* **forgekeeper:** show the composer pill in OpenCode Desktop (Rune) ([#435](https://github.com/pedropombeiro/opencode-plugins/issues/435)) ([dd6540d](https://github.com/pedropombeiro/opencode-plugins/commit/dd6540d3ff19db6cf76750bd3b8bec9718c16a69))


### Bug Fixes

* **forgekeeper:** classify GitLab service account approvals as automated ([#422](https://github.com/pedropombeiro/opencode-plugins/issues/422)) ([7ff1e20](https://github.com/pedropombeiro/opencode-plugins/commit/7ff1e209bbae193b8c81a76d04586d51f6d0fd8d))
* **forgekeeper:** describe failures that carry no message in the notice ([#433](https://github.com/pedropombeiro/opencode-plugins/issues/433)) ([f9a85cd](https://github.com/pedropombeiro/opencode-plugins/commit/f9a85cd1cc454d3ea3ed1d3e6591298963d5781e))

## [6.15.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.14.0...opencode-forgekeeper-6.15.0) (2026-12-12)


### Features

* **forgekeeper:** add server-side /forge-prune command ([#399](https://github.com/pedropombeiro/opencode-plugins/issues/399)) ([685c2bb](https://github.com/pedropombeiro/opencode-plugins/commit/685c2bb756db746ff3a3aebf82cd1a3639c27e05))
* **forgekeeper:** show status pill and footer for issue-only sessions ([#389](https://github.com/pedropombeiro/opencode-plugins/issues/389)) ([01d23ec](https://github.com/pedropombeiro/opencode-plugins/commit/01d23ec9bab376e16e319691b485f63d48762aae))


### Bug Fixes

* **forgekeeper:** preserve issue status on transient lookup errors ([#400](https://github.com/pedropombeiro/opencode-plugins/issues/400)) ([ac87690](https://github.com/pedropombeiro/opencode-plugins/commit/ac8769095525867780623de7693bdb7313513a14))
* **forgekeeper:** refresh and retire closed issues in mixed and idle sessions ([#398](https://github.com/pedropombeiro/opencode-plugins/issues/398)) ([3516642](https://github.com/pedropombeiro/opencode-plugins/commit/35166428a40c6c8c0db2d385596fd862770ddb8b))
* **forgekeeper:** retry cold remote locations after desktop probe succeeds ([#380](https://github.com/pedropombeiro/opencode-plugins/issues/380)) ([923ad1e](https://github.com/pedropombeiro/opencode-plugins/commit/923ad1e3664781ba30ea79ce52fc58a1cbe9eab0))

## [6.14.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.13.1...opencode-forgekeeper-6.14.0) (2026-12-11)


### Features

* **forgekeeper:** probe and gate remote servers in OpenCode Desktop ([#378](https://github.com/pedropombeiro/opencode-plugins/issues/378)) ([3c56195](https://github.com/pedropombeiro/opencode-plugins/commit/3c561955ab6d1290cc5cba0a00ef3ed59eaa03e0))

## [6.13.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.13.0...opencode-forgekeeper-6.13.1) (2026-12-10)


### Bug Fixes

* **forgekeeper,vent:** bound dropped-target retries and remove auto-linking ([#370](https://github.com/pedropombeiro/opencode-plugins/issues/370)) ([547dc6e](https://github.com/pedropombeiro/opencode-plugins/commit/547dc6ecbba85b13e442b0d2c673026f1df6e279))

## [6.13.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.12.0...opencode-forgekeeper-6.13.0) (2026-12-10)


### Features

* **forgekeeper,session-finder:** support remote servers in desktop GUIs ([#367](https://github.com/pedropombeiro/opencode-plugins/issues/367)) ([7f9799a](https://github.com/pedropombeiro/opencode-plugins/commit/7f9799a7f36606c7b367a7ae386241320dadfccc))


### Bug Fixes

* **forgekeeper,vent:** link added PRs to session issue and save dropped target fields ([#361](https://github.com/pedropombeiro/opencode-plugins/issues/361)) ([0dc2824](https://github.com/pedropombeiro/opencode-plugins/commit/0dc2824264eb3b3c8daee6160be4d4b91a1a4114))

## [6.12.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.11.2...opencode-forgekeeper-6.12.0) (2026-12-09)


### Features

* **forgekeeper:** allow related issues from another forge ([#358](https://github.com/pedropombeiro/opencode-plugins/issues/358)) ([e7c198a](https://github.com/pedropombeiro/opencode-plugins/commit/e7c198ace0b982143ecda917552f5d64742a1f6c))


### Bug Fixes

* **forgekeeper:** clarify GitLab merge readiness scope ([#357](https://github.com/pedropombeiro/opencode-plugins/issues/357)) ([6c54071](https://github.com/pedropombeiro/opencode-plugins/commit/6c54071e48f3652fd4bd90d07e40c14f03295c81))

## [6.11.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.11.1...opencode-forgekeeper-6.11.2) (2026-12-09)


### Bug Fixes

* **forgekeeper:** keep fixture commits unsigned ([#352](https://github.com/pedropombeiro/opencode-plugins/issues/352)) ([5e49aeb](https://github.com/pedropombeiro/opencode-plugins/commit/5e49aebc9a9db47ed7a98b7a8bf76f3d985602ce))

## [6.11.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.11.0...opencode-forgekeeper-6.11.1) (2026-12-09)


### Bug Fixes

* **forgekeeper:** keep watching sessions after they move to a worktree ([#349](https://github.com/pedropombeiro/opencode-plugins/issues/349)) ([b9e3abc](https://github.com/pedropombeiro/opencode-plugins/commit/b9e3abc5ec303c3c79dde1d50cbb8c525d9ded69))

## [6.11.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.10.1...opencode-forgekeeper-6.11.0) (2026-12-08)


### Features

* **forgekeeper:** share observed target state across sessions ([#338](https://github.com/pedropombeiro/opencode-plugins/issues/338)) ([f32a5b9](https://github.com/pedropombeiro/opencode-plugins/commit/f32a5b9e228477cb5a326fd7c76801b25c637221))


### Bug Fixes

* **forgekeeper:** refresh issue targets in forge status ([#337](https://github.com/pedropombeiro/opencode-plugins/issues/337)) ([2e29350](https://github.com/pedropombeiro/opencode-plugins/commit/2e29350ab28a126e280b194ad964a6fd84c99bc8))

## [6.10.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.10.0...opencode-forgekeeper-6.10.1) (2026-12-07)


### Bug Fixes

* **forgekeeper:** retry transport failures while loading review feedback ([89852e2](https://github.com/pedropombeiro/opencode-plugins/commit/89852e2e264ae6b9c285ddbbc9bac118dc174b0b))

## [6.10.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.9.1...opencode-forgekeeper-6.10.0) (2026-12-07)


### Features

* **forgekeeper:** use single-width default title marks ([cd67053](https://github.com/pedropombeiro/opencode-plugins/commit/cd670536df30837d11a3e8228860958daf6a5104))

## [6.9.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.9.0...opencode-forgekeeper-6.9.1) (2026-12-07)


### Bug Fixes

* **forgekeeper:** retire targets after delivery and live state changes ([#321](https://github.com/pedropombeiro/opencode-plugins/issues/321)) ([2e5e27d](https://github.com/pedropombeiro/opencode-plugins/commit/2e5e27d75a82dc5a46d04201590734a5ffed5f4d))

## [6.9.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.8.0...opencode-forgekeeper-6.9.0) (2026-12-07)


### Features

* **forgekeeper:** keep pruned target references in the session title ([#317](https://github.com/pedropombeiro/opencode-plugins/issues/317)) ([1cb468e](https://github.com/pedropombeiro/opencode-plugins/commit/1cb468e365d9fc97c3622a0ecdbc16a37154f633))


### Bug Fixes

* **forgekeeper:** break the single-file test import cycle ([#318](https://github.com/pedropombeiro/opencode-plugins/issues/318)) ([495bd90](https://github.com/pedropombeiro/opencode-plugins/commit/495bd90cc599571884aee743f67ccebc6feffa67))

## [6.8.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.7.1...opencode-forgekeeper-6.8.0) (2026-12-06)


### Features

* **forgekeeper:** recover from dropped target fields, and add prune ([#308](https://github.com/pedropombeiro/opencode-plugins/issues/308)) ([9861eb7](https://github.com/pedropombeiro/opencode-plugins/commit/9861eb78429b8100574434dd49fccbcdd7955e9f))

## [6.7.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.7.0...opencode-forgekeeper-6.7.1) (2026-12-05)


### Bug Fixes

* **forgekeeper:** ignore branch issue numbers matching the GitHub PR ([64814e7](https://github.com/pedropombeiro/opencode-plugins/commit/64814e7cf582e0348e754fac4049166bb18803d2))
* **forgekeeper:** retry review feedback while the server RPC starts ([e7fdcfb](https://github.com/pedropombeiro/opencode-plugins/commit/e7fdcfbb073fb6b75182fbf4414f9c088212ad79))

## [6.7.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.7.0...opencode-forgekeeper-6.7.1) (2026-12-05)


### Bug Fixes

* **forgekeeper:** ignore branch issue numbers matching the GitHub PR ([64814e7](https://github.com/pedropombeiro/opencode-plugins/commit/64814e7cf582e0348e754fac4049166bb18803d2))
* **forgekeeper:** retry review feedback while the server RPC starts ([e7fdcfb](https://github.com/pedropombeiro/opencode-plugins/commit/e7fdcfbb073fb6b75182fbf4414f9c088212ad79))

## [6.7.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.6.0...opencode-forgekeeper-6.7.0) (2026-12-04)


### Features

* **forgekeeper:** improve worktree reuse, auto-sweep, and cleanup UI ([15b13c8](https://github.com/pedropombeiro/opencode-plugins/commit/15b13c8697151942709e6acab395344c75ddbe60))


### Bug Fixes

* **forgekeeper:** release claims when archived sessions refuse prompts ([6479316](https://github.com/pedropombeiro/opencode-plugins/commit/64793165e997fa323498775164fa6e0e9d882e88))

## [6.6.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.5.0...opencode-forgekeeper-6.6.0) (2026-12-03)


### Features

* **forgekeeper:** lead resume notices with the PR/MR reference ([#281](https://github.com/pedropombeiro/opencode-plugins/issues/281)) ([c15b6eb](https://github.com/pedropombeiro/opencode-plugins/commit/c15b6eb2b79553924a8b4a645a2ba10e0eb79db9))


### Bug Fixes

* **forgekeeper:** refuse delivering to archived sessions ([#277](https://github.com/pedropombeiro/opencode-plugins/issues/277)) ([17b5af1](https://github.com/pedropombeiro/opencode-plugins/commit/17b5af1b0ab298142dc8c9e48ae9f953367cdb18))

## [6.5.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.4.1...opencode-forgekeeper-6.5.0) (2026-12-03)


### Features

* **forgekeeper:** add a resume delivery mode that starts an ordinary turn ([#275](https://github.com/pedropombeiro/opencode-plugins/issues/275)) ([7e8e1a2](https://github.com/pedropombeiro/opencode-plugins/commit/7e8e1a2717e6af1ae11525bef23d27a79255ea24))

## [6.4.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.4.0...opencode-forgekeeper-6.4.1) (2026-12-02)


### Bug Fixes

* **forgekeeper:** keep ordinary turns ordinary after a compaction ([#271](https://github.com/pedropombeiro/opencode-plugins/issues/271)) ([f435280](https://github.com/pedropombeiro/opencode-plugins/commit/f435280da5b9e3bd6927e26882b512625d999182))

## [6.4.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.3.1...opencode-forgekeeper-6.4.0) (2026-12-02)


### Features

* **forgekeeper:** add inbox thread progress, reviewer handoff, and auto-cleanup ([#261](https://github.com/pedropombeiro/opencode-plugins/issues/261)) ([0b30f82](https://github.com/pedropombeiro/opencode-plugins/commit/0b30f82cb40b7dbc47c2129a9e617be01cfb4516))


### Bug Fixes

* **forgekeeper,session-finder:** format RPC failure messages and surface TUI feedback errors ([383570e](https://github.com/pedropombeiro/opencode-plugins/commit/383570e7a4cf2ab12be35260825dd04a4138700c))
* **forgekeeper:** hide untrusted JSON payloads from visible automation prompts ([#269](https://github.com/pedropombeiro/opencode-plugins/issues/269)) ([5639146](https://github.com/pedropombeiro/opencode-plugins/commit/563914655126d03093701aa5235d6dd03f9f4256))
* **forgekeeper:** include GitLab trigger jobs in pipeline triage ([#265](https://github.com/pedropombeiro/opencode-plugins/issues/265)) ([e7a1910](https://github.com/pedropombeiro/opencode-plugins/commit/e7a1910b921aba879d4c90317a9225bcf9d716fa))
* **forgekeeper:** preserve feedback dialog selection after acknowledging ([3876336](https://github.com/pedropombeiro/opencode-plugins/commit/3876336e306a4d48e18f27f43a2f9871aa0e0ab9))
* **forgekeeper:** raise summary token budget and preserve output-limit continuations ([#268](https://github.com/pedropombeiro/opencode-plugins/issues/268)) ([a5d2739](https://github.com/pedropombeiro/opencode-plugins/commit/a5d273943d9e99480f10dbe94ef5c488f36f19a0))
* **forgekeeper:** show checked shell commands on linked denial ([#262](https://github.com/pedropombeiro/opencode-plugins/issues/262)) ([e44c603](https://github.com/pedropombeiro/opencode-plugins/commit/e44c603019f3a168a134bb7938aad343b1b03917))

## [6.3.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.3.0...opencode-forgekeeper-6.3.1) (2026-12-01)


### Bug Fixes

* **forgekeeper:** ignore self-requested changes and track requesters per reviewer ([#258](https://github.com/pedropombeiro/opencode-plugins/issues/258)) ([5715059](https://github.com/pedropombeiro/opencode-plugins/commit/5715059d1e23ac281aa35659ebc9c1b22d2073e4))
* **forgekeeper:** keep passive feedback from starting a model step ([#254](https://github.com/pedropombeiro/opencode-plugins/issues/254)) ([8fc0fb2](https://github.com/pedropombeiro/opencode-plugins/commit/8fc0fb25fbc7e561afa873153095114ad42dfbe4))
* **forgekeeper:** notify when GitLab MR becomes mergeable without auto-merge strategies ([#257](https://github.com/pedropombeiro/opencode-plugins/issues/257)) ([24564a7](https://github.com/pedropombeiro/opencode-plugins/commit/24564a726ad8636eb5362af20f651110099eeaca))

## [6.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.2.1...opencode-forgekeeper-6.3.0) (2026-12-01)


### Features

* **forgekeeper:** allow wildcard projects and excludeProjects in automation rules ([#251](https://github.com/pedropombeiro/opencode-plugins/issues/251)) ([a602acb](https://github.com/pedropombeiro/opencode-plugins/commit/a602acb204dfcbf3e11afd063372e17041de02b6))


### Bug Fixes

* **merge-readiness,forgekeeper:** harden sources, evaluator, transport, CLI, and traits ([#248](https://github.com/pedropombeiro/opencode-plugins/issues/248)) ([c67af00](https://github.com/pedropombeiro/opencode-plugins/commit/c67af00f0d955f75a7d6a67910e6195e5507b511))

## [6.2.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.2.0...opencode-forgekeeper-6.2.1) (2026-11-30)


### Bug Fixes

* **forgekeeper:** batch GitLab note details within GraphQL complexity limit ([4f58527](https://github.com/pedropombeiro/opencode-plugins/commit/4f58527e7606bd45e15c353525e4f6c5f58e75d1))
* **forgekeeper:** make merge-blocker follow-up visible ([15962ce](https://github.com/pedropombeiro/opencode-plugins/commit/15962ce4b479a1ccc0e22cf7febf3eb8b1d069e0))
* **forgekeeper:** offer thread-review shortcut only when inbox item exists ([e5264ea](https://github.com/pedropombeiro/opencode-plugins/commit/e5264ea7fa1ff7f726cb64743fcfa7326bf4f4c9))
* **forgekeeper:** surface thread resolution in blocker summaries ([cbeeb54](https://github.com/pedropombeiro/opencode-plugins/commit/cbeeb54ab774c9c5a544c33d78f4fe267729d534))

## [6.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.1.1...opencode-forgekeeper-6.2.0) (2026-11-30)


### Features

* **forgekeeper:** support MRs and PRs blocked from merging after approval ([#241](https://github.com/pedropombeiro/opencode-plugins/issues/241)) ([295406b](https://github.com/pedropombeiro/opencode-plugins/commit/295406ba1bf0bcec02425616872c71759142d50b))


### Bug Fixes

* **forgekeeper:** stop listing a reviewer who requested changes as awaited ([#239](https://github.com/pedropombeiro/opencode-plugins/issues/239)) ([610c94b](https://github.com/pedropombeiro/opencode-plugins/commit/610c94b74f4a633dbea9164a2c4b7af0f568a67a))

## [6.1.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.1.0...opencode-forgekeeper-6.1.1) (2026-11-27)


### Bug Fixes

* **forgekeeper:** check linked issue project capabilities ([eecc770](https://github.com/pedropombeiro/opencode-plugins/commit/eecc770f4104dfb381741e3483eec656d5b9e041))

## [6.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.0.1...opencode-forgekeeper-6.1.0) (2026-11-27)


### Features

* **forgekeeper:** adapt UI terminology to GitHub (PR) vs GitLab (MR) ([#226](https://github.com/pedropombeiro/opencode-plugins/issues/226)) ([1019082](https://github.com/pedropombeiro/opencode-plugins/commit/10190823eef81cb68c5fc2ea95f04834e31a534f))
* **forgekeeper:** add session cleanup for merged PRs/MRs and closed issues ([#219](https://github.com/pedropombeiro/opencode-plugins/issues/219)) ([81de6ec](https://github.com/pedropombeiro/opencode-plugins/commit/81de6ecda9520faa01a60e43af7c4589b3c37ffb))
* **forgekeeper:** show compact inbox emoji badge in status bar ([#220](https://github.com/pedropombeiro/opencode-plugins/issues/220)) ([640b84b](https://github.com/pedropombeiro/opencode-plugins/commit/640b84b773e56ce03a6ffaadb0f3fcc2e7afb644))

## [6.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-6.0.0...opencode-forgekeeper-6.0.1) (2026-11-27)


### Bug Fixes

* **forgekeeper:** report invalid entries in model group and allowedModels errors ([f5e96d8](https://github.com/pedropombeiro/opencode-plugins/commit/f5e96d89db6f6f69f1765f87818fa4eadb8a6574))

## [6.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-5.2.0...opencode-forgekeeper-6.0.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* **forgekeeper:** Use target: "none" to clear session targets. Forgekeeper no longer derives session titles or PR/MR status from the checkout or title references.

### Features

* **forgekeeper:** announce when a reviewer requests changes ([#206](https://github.com/pedropombeiro/opencode-plugins/issues/206)) ([8b5d54a](https://github.com/pedropombeiro/opencode-plugins/commit/8b5d54ab5f3cf5c281e0c8a546e1bf4671fff752))
* **forgekeeper:** flag outdated GitLab MR issues ([#207](https://github.com/pedropombeiro/opencode-plugins/issues/207)) ([a4a845e](https://github.com/pedropombeiro/opencode-plugins/commit/a4a845ed3009dc42d30985e281359879ddae0bc1))
* **forgekeeper:** show GitLab approval progress and what an MR waits on ([#205](https://github.com/pedropombeiro/opencode-plugins/issues/205)) ([511438c](https://github.com/pedropombeiro/opencode-plugins/commit/511438c54e5c6dc3b9f137767b4e65a6a406dd3d))
* **forgekeeper:** warn when a tracked GitHub issue stays open after merge ([5a1a468](https://github.com/pedropombeiro/opencode-plugins/commit/5a1a4685ff94b32ac4be2fbdefc80a3fda9b8002))


### Bug Fixes

* **forgekeeper:** keep single-line uncommitted changes inline ([ea6b68f](https://github.com/pedropombeiro/opencode-plugins/commit/ea6b68ff9d7f76815ff3e160d2cbdde5103a216c))
* **forgekeeper:** require explicit session targets ([#209](https://github.com/pedropombeiro/opencode-plugins/issues/209)) ([e702397](https://github.com/pedropombeiro/opencode-plugins/commit/e702397a3821503058accc5d303b40e25cec49a5))

## [5.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-5.1.1...opencode-forgekeeper-5.2.0) (2026-11-25)


### Features

* **forgekeeper:** notify on reviewer approvals and support restricted follow-ups ([3b439e6](https://github.com/pedropombeiro/opencode-plugins/commit/3b439e6373df47ed42f08fbcc9f0ff4b5bd9a2b0))


### Bug Fixes

* **forgekeeper:** deliver linked-session notices immediately after pre-flight ([6ff9a46](https://github.com/pedropombeiro/opencode-plugins/commit/6ff9a46fd3d28cfaedf90c11efa0dc13a878bd2d))

## [5.1.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-5.1.0...opencode-forgekeeper-5.1.1) (2026-11-23)


### Bug Fixes

* **forgekeeper:** scope feedback inbox to active session ([5b57bd4](https://github.com/pedropombeiro/opencode-plugins/commit/5b57bd4a79c0003389a181659452e08ca1f79347))

## [5.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-5.0.1...opencode-forgekeeper-5.1.0) (2026-11-23)


### Features

* **forgekeeper:** detach session targets without a model call ([6332aba](https://github.com/pedropombeiro/opencode-plugins/commit/6332aba716bdc3a08efd718e40ec17bbd91277ce))


### Bug Fixes

* **forgekeeper:** return linked session reports to their owner ([ca5a6ec](https://github.com/pedropombeiro/opencode-plugins/commit/ca5a6ecfd6dc44a51c67a56dbdf96db0f0f60ad4))

## [5.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-5.0.0...opencode-forgekeeper-5.0.1) (2026-11-18)


### Performance Improvements

* **forgekeeper:** index recent session activity for feedback discovery ([568a8d1](https://github.com/pedropombeiro/opencode-plugins/commit/568a8d1e41aa640422cd6de1d0aa5fc17daa9a68))

## [5.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-4.1.0...opencode-forgekeeper-5.0.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **forgekeeper:** Inbox commands now take update IDs instead of list positions. New checkouts start with monitoring off unless enabled or configured for automation. Set delivery.reviews to summary to retain automatic review summaries.

### Features

* **forgekeeper:** make feedback monitoring opt-in and track unread updates ([b48ce9d](https://github.com/pedropombeiro/opencode-plugins/commit/b48ce9d58a233cbc2e5e993595f8ecefc4d16555))

## [4.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-4.0.1...opencode-forgekeeper-4.1.0) (2026-11-18)


### Features

* **forgekeeper:** notify review sessions about review and re-review requests ([#131](https://github.com/pedropombeiro/opencode-plugins/issues/131)) ([6dbd154](https://github.com/pedropombeiro/opencode-plugins/commit/6dbd15412568c76a64e87388640599ebd6afa35a))
* **forgekeeper:** run automation on PRs/MRs from selected authors ([#156](https://github.com/pedropombeiro/opencode-plugins/issues/156)) ([0797f37](https://github.com/pedropombeiro/opencode-plugins/commit/0797f370a2d02a5cb2c5f18378da7d07cfb4e949))
* **forgekeeper:** run review automation in a worktree when the checkout is elsewhere ([#158](https://github.com/pedropombeiro/opencode-plugins/issues/158)) ([3e195d5](https://github.com/pedropombeiro/opencode-plugins/commit/3e195d55e99c26616511a728d0c40e8ed884d0cb))

## [4.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-4.0.0...opencode-forgekeeper-4.0.1) (2026-11-17)


### Bug Fixes

* **forgekeeper:** inherit session targets in forked sessions ([#153](https://github.com/pedropombeiro/opencode-plugins/issues/153)) ([b97be12](https://github.com/pedropombeiro/opencode-plugins/commit/b97be1263f642c71942243ea767038b334206e6e))
* **forgekeeper:** target existing work the agent reviews or triages ([44d8885](https://github.com/pedropombeiro/opencode-plugins/commit/44d88858891909b01f9fbbd8ffbd5e5cc4847e08))

## [4.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.3.2...opencode-forgekeeper-4.0.0) (2026-11-15)


### ⚠ BREAKING CHANGES

* **forgekeeper:** Forgekeeper requires @opencode/plugin 2.3.0 or later.

### Bug Fixes

* **forgekeeper:** build isolated summary requests on OpenCode 2.3 ([91fbc3a](https://github.com/pedropombeiro/opencode-plugins/commit/91fbc3a3a8c9fcf6417c59539a7368eff061d030))
* **forgekeeper:** exclude cancelled and superseded check failures ([2d93e0a](https://github.com/pedropombeiro/opencode-plugins/commit/2d93e0ae2baa62b8cea19088f85ad80b337f2a5d))

## [3.3.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.3.1...opencode-forgekeeper-3.3.2) (2026-11-13)


### Bug Fixes

* **forgekeeper:** compact Desktop status and show pending reviewers ([bb5fc5e](https://github.com/pedropombeiro/opencode-plugins/commit/bb5fc5ee43294a12f97fb80e3165a9ba69335b80))

## [3.3.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.3.0...opencode-forgekeeper-3.3.1) (2026-11-13)


### Documentation

* **forgekeeper:** showcase Desktop status and conflict panels ([05fd752](https://github.com/pedropombeiro/opencode-plugins/commit/05fd7529f43f20dffff92325c14eec73bd6bffbd))

## [3.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.2.0...opencode-forgekeeper-3.3.0) (2026-11-13)


### Features

* **forgekeeper:** support OpenCode Desktop and web clients ([40e97ef](https://github.com/pedropombeiro/opencode-plugins/commit/40e97ef2569ab6a87efa38b5e6a6c1ebb4da807d))

## [3.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.1.0...opencode-forgekeeper-3.2.0) (2026-11-10)


### Features

* **forgekeeper:** investigate failed jobs in the owning session ([#141](https://github.com/pedropombeiro/opencode-plugins/issues/141)) ([909daf1](https://github.com/pedropombeiro/opencode-plugins/commit/909daf122c00f0adc719f71ecfaa45ac2551395e))

## [3.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.0.2...opencode-forgekeeper-3.1.0) (2026-11-10)


### Features

* **forgekeeper:** prepare fixes for feedback from authorized reviewers ([#127](https://github.com/pedropombeiro/opencode-plugins/issues/127)) ([27843ff](https://github.com/pedropombeiro/opencode-plugins/commit/27843ff8df568535231c56b6d3d2fe591f286b6f))


### Bug Fixes

* **forgekeeper:** rebuild summary steps after a linked-note call ([#140](https://github.com/pedropombeiro/opencode-plugins/issues/140)) ([de0db62](https://github.com/pedropombeiro/opencode-plugins/commit/de0db62f8233d08ee6c95de56befb1b3be60aa9a))
* **forgekeeper:** use the upstream branch when no push branch resolves ([#138](https://github.com/pedropombeiro/opencode-plugins/issues/138)) ([bfe0845](https://github.com/pedropombeiro/opencode-plugins/commit/bfe0845c62ebd3ffebacfa09fa1851d1a6f5d68e))

## [3.0.2](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.0.1...opencode-forgekeeper-3.0.2) (2026-11-09)


### Bug Fixes

* **plugins:** make published documentation links accessible on npm ([2a8f2c2](https://github.com/pedropombeiro/opencode-plugins/commit/2a8f2c24cd15f4d849ef96e473cce87a2f57d19d))

## [3.0.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-3.0.0...opencode-forgekeeper-3.0.1) (2026-11-09)


### Bug Fixes

* **forgekeeper:** avoid an extra first request and cache miss in new sessions ([#132](https://github.com/pedropombeiro/opencode-plugins/issues/132)) ([997aaba](https://github.com/pedropombeiro/opencode-plugins/commit/997aabada7faa26a1db8f6e50a2d204a244b801a))
* **forgekeeper:** count only a session's own updates in its footer ([#129](https://github.com/pedropombeiro/opencode-plugins/issues/129)) ([61f27e7](https://github.com/pedropombeiro/opencode-plugins/commit/61f27e7dda7077d8f26178e8cc581844b29065fd))

## [3.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.4.1...opencode-forgekeeper-3.0.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **forgekeeper:** Review notifications now go to the inbox by default. `resumeSession` and the former option names are removed. Configure `delivery.reviews` and `delivery.lifecycle` as `"passive"` or `"summary"` to post updates to sessions. See the [README's upgrade guide](README.md#upgrade-from-forgekeeper-2x) for the option mapping.

### Features

* **forgekeeper:** monitor reviews and MR changes in a feedback inbox ([#123](https://github.com/pedropombeiro/opencode-plugins/issues/123)) ([a3adebb](https://github.com/pedropombeiro/opencode-plugins/commit/a3adebbd42396cab15f89bfaf31691467a0ed19f))

## [2.4.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.4.0...opencode-forgekeeper-2.4.1) (2026-11-05)


### Bug Fixes

* **forgekeeper:** show a failed review feedback send only for its session ([#120](https://github.com/pedropombeiro/opencode-plugins/issues/120)) ([c934da5](https://github.com/pedropombeiro/opencode-plugins/commit/c934da54c5927ce7c72c7f955fb062abfe5e88ff))

## [2.4.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.3.0...opencode-forgekeeper-2.4.0) (2026-11-05)


### Features

* **forgekeeper:** reopen a session's tab when it gets a review notification ([#112](https://github.com/pedropombeiro/opencode-plugins/issues/112)) ([3ef8a4b](https://github.com/pedropombeiro/opencode-plugins/commit/3ef8a4bcc901cc51359803c8325765249c87c4fb))

## [2.3.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.2.1...opencode-forgekeeper-2.3.0) (2026-10-27)


### Features

* **forgekeeper:** use OpenCode 2.2 session target instructions ([#105](https://github.com/pedropombeiro/opencode-plugins/issues/105)) ([a4e3e82](https://github.com/pedropombeiro/opencode-plugins/commit/a4e3e822ffbfb2853fc2353149ca8b8252700f57))

## [2.2.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.2.0...opencode-forgekeeper-2.2.1) (2026-10-26)


### Bug Fixes

* **forgekeeper:** open links once and clarify CI check counts ([#100](https://github.com/pedropombeiro/opencode-plugins/issues/100)) ([3524e3d](https://github.com/pedropombeiro/opencode-plugins/commit/3524e3d07367bb1dfaca431087106aa98eff04d6))

## [2.2.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.1.1...opencode-forgekeeper-2.2.0) (2026-10-26)


### Features

* **forgekeeper:** monitor GitHub PR feedback and Copilot reviews ([c556f6a](https://github.com/pedropombeiro/opencode-plugins/commit/c556f6a1166d2724b01b9879da3bd7ad852ab742))

## [2.1.1](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.1.0...opencode-forgekeeper-2.1.1) (2026-10-10)


### Bug Fixes

* **forgekeeper:** show unavailable status only for established targets ([54ecb9b](https://github.com/pedropombeiro/opencode-plugins/commit/54ecb9b4c919837c26572ecdfc50a09d091b25fd))

## [2.1.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-2.0.0...opencode-forgekeeper-2.1.0) (2026-10-10)


### Features

* **forgekeeper:** style the review status dialog ([3b49cb2](https://github.com/pedropombeiro/opencode-plugins/commit/3b49cb2f985ad74fa7153bb865425fb266a3637e))

## [2.0.0](https://github.com/pedropombeiro/opencode-plugins/compare/opencode-forgekeeper-1.0.0...opencode-forgekeeper-2.0.0) (2026-10-10)


### ⚠ BREAKING CHANGES

* **forgekeeper:** Nothing stored under opencode-forge-session-title carries over. Sessions return to branch-based naming until their targets are set again, each PR/MR records a new review baseline, and RPC callers need the opencode-forgekeeper ID.

### Features

* **forgekeeper:** use opencode-forgekeeper as the server and RPC ID ([#90](https://github.com/pedropombeiro/opencode-plugins/issues/90)) ([5bd183c](https://github.com/pedropombeiro/opencode-plugins/commit/5bd183c0d29a877481e6c7ab1bc00c96e235fa38))

## 1.0.0 (2026-10-10)


### Features

* **forgekeeper:** rename opencode-forge-session to opencode-forgekeeper ([#88](https://github.com/pedropombeiro/opencode-plugins/issues/88)) ([d81f678](https://github.com/pedropombeiro/opencode-plugins/commit/d81f6781caf9eaebdf08fa6bf49a9df9528688fa))
* **terminal-progress:** add Ghostty terminal detection ([4e6c499](https://github.com/pedropombeiro/opencode-plugins/commit/4e6c499b1e8fd9d5ae74096d1564a24c0ee34555))


### Bug Fixes

* **forge-session-title:** update repository URL to monorepo ([1d2ef1d](https://github.com/pedropombeiro/opencode-plugins/commit/1d2ef1df11373d14797b6bfa002fbdff48197078))
* **homeassistant:** update repository URL to monorepo ([e0bd582](https://github.com/pedropombeiro/opencode-plugins/commit/e0bd582263126b4211dd17595475d40eaf270f02))
* **terminal-progress:** update repository URL to monorepo ([6d72ed2](https://github.com/pedropombeiro/opencode-plugins/commit/6d72ed2572f051feb3ec6e9c253239f845785635))
