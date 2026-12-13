# opencode-cache-coach

An [OpenCode](https://opencode.ai) plugin that coaches you on making better use of your tokens.
It connects token usage and estimated costs to practical choices: when to compact, which model to
compact on, and how to avoid carrying oversized tool results through the rest of a session.

Your conversation and tool results become input to later requests. Prompt caching makes reusing
that context cheaper, but switching models, letting the cache expire, or crossing a higher-price
context threshold can make the next request more expensive. Cache Coach explains these trade-offs
as you work, with cost comparisons and suggestions based on your session and model prices.

The cache indicator and `/cache` details show where you stand. Tips and expiry messages help you
decide what to do next, such as compacting while the cache is warm or using a cheaper model when
the context must be written again. Cache health tracking shows when requests stop reading the context
from the cache, and warns when that persists.

![Cache Coach expiry notice estimating the cost of rewriting a large context and suggesting cheaper compaction.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/cache-coach/images/cache-expiry-notice.png)

![Demo: the footer counts down the prompt cache, /cache shows the cache details, and switching models on a warm cache shows a cost tip.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/cache-coach/images/demo.gif)

Requires OpenCode 2.2 or later. See the [source repository](https://github.com/pedropombeiro/opencode-plugins/tree/main/packages/cache-coach)
for local builds and the [MIT license](https://github.com/pedropombeiro/opencode-plugins/blob/main/LICENSE).

## Installation

```bash
opencode plugin add opencode-cache-coach
```

This adds the plugin to your `opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-cache-coach"]
}
```

The CLI part shows the indicator, tips, and expiry banners. The Desktop part shows the same
indicator, details, and tips in OpenCode Desktop; see [OpenCode Desktop](#opencode-desktop). The
server part keeps legacy expiry notices from older sessions out of model requests, and finds what
changed in a request after an [unexpected miss](#unexpected-misses).

## Cache indicator

### GitLab Duo Agentic Chat

The CLI footer and Desktop indicator show estimated credits since your last message, for example
`~1.06 cr` on Opus 5.5, when the model's rate is known. Several tool executions in one model
response count as one call. When the agent requests more tools after eight or more observed Duo
calls, Cache Coach suggests narrowing the task or batching independent checks. The tip appears at
most once per turn. Set `tips` to `false` to keep only the meter.

For `gitlab/duo-chat-*` models, run `/cache` to see the turn call count
(`Duo this turn: 8 calls · ~1.06 cr`) and observed calls by model. One message can require several
calls. Cache Coach counts completed assistant steps in the session history, even when they report
no cache tokens. It skips failed steps and can't see idle keep-alives. For unknown rates, `/cache`
shows only the call count. For billed usage, check the
[GitLab Credits dashboard](https://docs.gitlab.com/subscriptions/gitlab_credits_dashboard/).

By default (`duoPricing: "banded"`), Cache Coach uses GitLab's graduated token bands for
GitLab-managed models, where cache reads are netted out and new input, cache writes, and output
tokens determine the band. Letting a large cache expire rewrites the context at a much higher band,
so Cache Coach shows cold-rewrite estimates, expiry notices, model-switch tips, context-ceiling
compaction advice, and `compactionModel` suggestions (using other `gitlab/duo-chat-*` models) in
credits. Steps without reported token counts fall back to the model's flat full-request rate.

If your subscription opted out of request efficiencies and uses flat per-call billing, set
`duoPricing` to `"flat"`. In flat mode, cache misses don't change the credit rate, prompts over
272,000 tokens use the long-context rate for tiered models, and Cache Coach skips expiry notices
and model-switch tips for Duo models. The bundled rates and bands come from the
[GitLab rate card](https://docs.gitlab.com/subscriptions/gitlab_credits/#credit-multipliers) and
[`pricing_multipliers.yml`](https://gitlab.com/gitlab-org/customers-gitlab-com/-/blob/main/config/billing/pricing_multipliers.yml).

### Read the indicator

The prompt footer shows the cache state of the session on screen:

![Animated Cache Coach footer showing the cache countdown and state indicators.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/cache-coach/images/cache-countdown.gif)

| Footer                                 | Meaning                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| `● cache 3:42`                         | Likely warm. Estimated time left for cache reuse.                                  |
| `◐ cache 0:45`                         | Likely warm, with less than a minute left in the estimate.                         |
| `● cache`                              | A request is running. Cache reuse is not yet confirmed.                            |
| `○ cache cold · rewrite ~180K ($0.90)` | Estimated lifetime elapsed, or another model is selected. A rewrite may be needed. |
| `○ cache cold · … · GPT-6.1 Sol $0.45` | As above, and compacting on your `compactionModel` costs less.                     |
| `● cache 3:42 · warming?`              | Likely warm, in a session that OpenCode warms. See [Warming](#warming).            |

The cache countdown stays hidden until the session has a request whose provider reports cache tokens. Click
the indicator, or run `/cache`, to see the last request's cache hit rate, what the next message
costs, and the session's cost so far.

The countdown starts when the last request started, and uses the cache lifetime from the plugin's
[`ttl`](#options) option, the model's or provider's `cache.ttl` setting, or 5 minutes. Providers can
evict a cache earlier or retain it longer, so both the warm and cold states are estimates.
OpenCode doesn't expose the actual cache expiry to the plugin. A configured lifetime can also be
ignored by a provider or proxy. Run `/cache` to see the assumed lifetime and its limitations.

OpenCode also sends the model's `cache.ttl` to the provider. To change only the countdown, set the
plugin's `ttl` option. A string such as `"1h"` applies to every model. To set the lifetime for some
models, map `providerID/modelID` patterns to lifetimes:

```jsonc
{
  "package": "opencode-cache-coach",
  "options": {
    "ttl": {
      "gitlab/*-sol": "30m",
      "gitlab/*-astra": "30m",
      "anthropic/*": "1h",
    },
  },
}
```

- `*` matches any run of characters, including `/`. Matching is case-sensitive.
- A key without `*` that equals the model wins. Otherwise, the matching pattern with the most
  characters other than `*` wins, and ties go to the key listed first.
- Models that no key matches use the model's or provider's `cache.ttl`, or 5 minutes. A `"*"` key
  sets a default for the plugin only.
- The plugin ignores keys whose lifetime it can't read.

The lifetime also applies to expiry notices, the model-switch tip, and [cache health](#cache-health).

### Warming

When OpenCode's [`warming`](https://opencode.ai/docs/warming/) option covers a session, OpenCode
sends keep-alive requests while you're idle. Those requests add no messages, and the plugin can't
see whether they renew the cache. With GitLab Duo models, requests after a keep-alive request still
missed the cache in testing. So the countdown doesn't count on warming, and ends in `· warming?` to
show that the cache might last longer.

The plugin reads the `warming` setting from the top level of your configuration and from the
model's or provider's `settings.cache.warming`, once per directory. Restart OpenCode after you
change `warming`.

## Expiry messages

Shortly before the cache of a large context expires, the plugin shows a banner above the composer
and a toast, so the warning is still waiting for you when you come back:

```text
◈ Estimated prompt cache expiry: 14:32. If the cache expires, the next message writes ~225K tokens to the cache
  again (~$1.13 on Claude Opus 5.5). To compact, switch to GPT-6.1 Sol first (~$0.56), run
  /compact, then switch back.
```

A compaction after the cache expires writes the whole context again, so compacting on a cheaper
model saves most of that cost. Set `compactionModel` to name the model. Without it, the message
only says that a cheaper model costs less.

This recording shows the expiry advice and footer as the user switches to GPT-6.1 Sol and
starts compaction. The plugin suggests the change; it doesn't switch models or compact automatically.

![Animated expiry notice and footer during a user-initiated model switch and compaction.](https://raw.githubusercontent.com/pedropombeiro/opencode-plugins/main/packages/cache-coach/images/compaction.gif)

The banner appears once each time the session goes idle, in top-level sessions whose last request
the TUI saw finish, and only when the next message writes at least `minTokens` and costs at least
`minCost`. It stays in the TUI without entering the session history, so it never reaches the model
or changes the prompt cache. Click it to open `/cache`, click `×` to dismiss it, or send your next
message or run `/compact` to clear it automatically.

## Tips

The plugin shows a toast when it spots one of these patterns. Each tip appears at most once per
session, except the ceiling and compaction tips, which reset after compaction, and the model-switch
tips, which appear for every switch away from a new request:

- **Model switch on a warm cache.** Selecting another model for a large context means the next
  message writes it to a new cache. The tip compares that with staying on the current model and
  suggests compacting first.
- **Model switch after the cache expired.** The next message writes the context again on any model,
  so the tip says when the new model, or your `compactionModel`, can compact it for less.
- **Approaching automatic compaction.** When automatic compaction is enabled, the tip estimates
  how many tokens remain before OpenCode summarizes older messages, so you can save exact details.
  By default, it appears after a step reaches 80% of the compaction threshold. OpenCode sets
  that threshold by subtracting `compaction.buffer` from the model's input window. A large step can cross the threshold
  before the tip appears.
  Starting in OpenCode 2.3.1, automatic compaction can [prepare a summary in the background](https://opencode.ai/docs/compaction#background-compaction)
  before you see the tip. That summary costs tokens even if OpenCode never uses it.
- **Close to a higher price or a custom ceiling.** The tip compares warm and cold compaction costs
  when you approach a pricing tier or your `contextCeiling`. If both tips apply to the same step,
  the automatic compaction warning takes priority.
- **Large tool output.** A tool result stays in every later request in the session. The tip
  suggests asking for a narrower result next time.
- **Warming didn't keep the cache.** When warming is on and a request within the warming window
  still writes the context again, the tip says what that cost, and suggests turning warming off for
  the model, because its keep-alive requests cost money too. A provider can also drop a cache early,
  so one miss isn't proof that warming never works.
- **Unexpected cache miss.** A request wrote its context to the cache again, although the cache
  should still be warm. See [Unexpected misses](#unexpected-misses).

Tips stay in the TUI and never enter the conversation, so they don't add tokens or change the
cache. Subagent sessions don't get tips.

## Unexpected misses

The server part records a fingerprint of each normal request in a session: the model, a hash of
each system part and of each instruction source in it, the tool names with a hash of each tool's
definition, and a hash of each message. It keeps only hashes and tool names, in memory. Then it
compares each request with the previous one, and finds the first place where the previous
request stops being a prefix of the new one.

A miss is unexpected when all of these are true:

- The request uses the same model as the previous request.
- It started within the cache lifetime of the previous request.
- It wrote at least half of its prompt to the cache, and read less than half of what the previous
  request read from or wrote to the cache. A request that reads the whole cached prefix and writes
  new tool output, or input that the previous request didn't cache, is a cache hit.
- The context has at least `minTokens` tokens, and the rewrite costs at least `minCost`. The
  rewrite counts only the previously cached tokens that the request wrote again, at the price
  tier of the prompt.

The lifetime check uses the server's timestamps for both requests, so a client clock that differs
from the server's doesn't change the result.

Then a tip tells you what changed, once for each cause in a session:

```text
This request wrote ~120K tokens (~$0.60) to the cache again 2 minutes after the last one. The
tools changed: added `gitlab_create_note`.
```

The tip can name added, removed, or changed tools, a changed system part and its instruction
sources (such as `core/date`), an earlier message that changed, or a model change. When the prefix
is the same, the tip says so: then the provider dropped the cache, or something changed the request
after OpenCode's hooks. `/cache` shows the last unexpected miss and its cause.

Some changes stay out of view:

- Hooks of plugins that run after Cache Coach can still change the request.
- The hooks don't show changes that the provider integration makes later, such as where it puts
  cache markers.
- Compaction and `generate` requests have their own prefixes, so the plugin doesn't compare them.

## Cache health

The plugin tracks when a session stops reading its context from the cache. It measures the share
of input tokens that came from the cache, counting uncached input, cache reads, and cache writes,
and leaving out output and reasoning tokens. It opens an incident in two cases:

- **Sustained misses.** Over 4 requests in a row on the same model, with at least 100K input tokens
  in total, less than 5% came from the cache.
- **Regression.** After a healthy stretch of at least 5 earlier requests in the session with 50% or
  more read from the cache, the last 4 requests drop by at least 40 percentage points, to under 30%.

Many incidents end on their own before you could act on them, so the plugin doesn't interrupt you
when one opens. `/cache` lists the incidents of the session, an estimate of the tokens that weren't
read from the cache, and their extra cost. It also says whether the misses read little or nothing
from the cache or only the start of each prompt, which helps in a report to the provider:

```text
Cache misses this session: 2 incidents. In total, an estimated ~1.2M tokens from earlier prompts
weren't read from the cache (~$7.10 extra).
Last incident on anthropic/claude-opus-5@build: 7 requests, ended. In most of the missed requests,
little or nothing was read from the cache.
```

The plugin warns only when an incident persists, after 3 more requests that read less than 30% from
the cache:

```text
Cache reuse is still low for Opus 5: under 1% of 404K input tokens came from the cache across the
last 4 requests. In most of the missed requests, little or nothing was read from the cache. Over 7
requests, an estimated ~690K tokens from earlier prompts weren't read from the cache (~$3.97
extra). Each missed request processes the context again, so compacting makes misses cheaper.
Possible causes include prompt-prefix changes, cache configuration, or provider-side misses. Run
/cache for details to include in a report.
```

The incident ends when the last 3 requests together read at least 50% from the cache, or the
earlier share minus 20 percentage points when that's higher. After a warning, the plugin says once
that the cache recovered. The earlier share stays fixed while an incident is open, so a long
failure doesn't become the new normal.

The cache counters can't tell why reuse dropped, so the warning lists likely causes and doesn't
blame the model. The plugin only counts requests that could have read the cache:

- The first request on a model, variant, or agent, the first after compaction, and the first after
  a gap longer than the cache lifetime only start the cache, so they don't count. Each agent has its
  own system prompt and tools, so the plugin tracks each agent separately. Warming doesn't extend
  the gap, because the plugin can't see whether it works.
- Requests with fewer than 8K input tokens, failed requests, and requests without usage don't count.
- OpenCode reports missing cache counts as 0. So requests without cache reads or writes only count
  as misses after the provider reported cache use for that model in the session, or when the model
  has cache prices. Some providers don't report cache use at all, so incidents from the second case
  appear in `/cache` marked as assumed, stay out of its totals, and never show a warning. When the
  provider later reports cache use, the assumed incident ends, and detection starts again from
  that request.
- Each session has its own history, so requests in other sessions or subagents don't affect it.
  Subagent sessions get no warnings.
- A single missed request doesn't open an incident, so `/cache` doesn't count isolated misses.

The estimated tokens not read from the cache are the previous request's prompt minus what the
request read from the cache. The extra cost compares what they cost with the cache-read price.
Detection doesn't depend on prices, so it works for models without prices, and then `/cache` shows
only token counts. In OpenCode Desktop, a warning or recovery also sends a system notification. The
plugin keeps this history in memory, so it starts over when OpenCode restarts.

## OpenCode Desktop

In OpenCode Desktop, a pill above the composer shows the cache state, such as `cache 3:42` or
`cache cold · rewrite ~180K ($0.90)`. Click it, or run `/cache`, to open the **Prompt cache** side
panel. The panel shows the same details as the CLI, a cheaper compaction model when one applies,
and the pending expiry advice.

Tips appear as toasts. Shortly before the cache of a large context expires, a toast and a system
notification show the expiry advice, instead of a banner above the composer. Desktop sends
notifications only when they're turned on in **Settings > Notifications**.

Desktop coaches sessions open in its tabs, on every server it connects to. The plugin never
switches models, compacts, or calls a model on its own.

The OpenCode web app doesn't load Desktop parts, so it shows no cache indicator.

## Options

The CLI part reads its options from `cli.json`. OpenCode Desktop reads them from the plugin entry
in your global `opencode.json`, so set them in both files to use them in both apps. Use the object
form of the package entry. OpenCode still loads the plugin once:

```json
{
  "plugins": [
    {
      "package": "opencode-cache-coach",
      "options": { "compactionModel": "anthropic/claude-haiku-5-5", "contextCeiling": 180000 }
    }
  ]
}
```

| Option            | Default                             | Description                                                                                                                                                                                          |
| ----------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tips`            | `true`                              | Set to `false` to turn off tips.                                                                                                                                                                     |
| `notices`         | `true`                              | Set to `false` to turn off the expiry messages and Desktop expiry notifications.                                                                                                                     |
| `health`          | `true`                              | Set to `false` to turn off [cache health](#cache-health) tracking and warnings. They don't depend on `tips`.                                                                                         |
| `compactionModel` |                                     | Model to suggest for compacting after the cache expires, or a list in order of preference (token-priced models for token-priced sessions, or `gitlab/duo-chat-*` models for banded Duo sessions). The plugin suggests the first one that fits the context and saves at least `minCost`. |
| `ttl`             |                                     | Cache lifetime, such as `"1h"`, or an object that maps model patterns to lifetimes. Overrides the model and provider `cache.ttl` without changing requests. See [Cache indicator](#cache-indicator). |
| `contextCeiling`  | Where a higher price starts, if any | Context size for the cost tip. Setting it overrides the pricing tier but does not change OpenCode's compaction threshold.                                                                            |
| `contextRatio`    | `0.8`                               | Share of the relevant threshold at which the compaction or cost tip appears.                                                                                                                         |
| `minTokens`       | `50000`                             | Smallest context that a model-switch tip or an expiry message covers.                                                                                                                                |
| `minCost`         | `0.1`                               | Smallest cost or cost difference (in USD, or in GitLab Credits for banded Duo sessions) that a model-switch tip or an expiry message covers.                                                         |
| `largeOutput`     | `20000`                             | Estimated tokens in a tool result at which the large-output tip appears.                                                                                                                             |
| `duoPricing`      | `"banded"`                          | GitLab Duo pricing model: `"banded"` for graduated token bands (cache reads netted out) or `"flat"` for legacy per-call rates.                                                                       |

Costs come from the model prices OpenCode knows, including cache and long-context prices. Without
them, the indicator and tips leave the amounts out.

## Install a local build

Run `mise run build cache-coach` from the repository root, then point the plugin entries in your
`opencode.json` and `cli.json` at the package directory, such as
`"package": "/path/to/opencode-plugins/packages/cache-coach"`, and restart OpenCode.
