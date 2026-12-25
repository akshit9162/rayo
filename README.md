# Rayo

**A search engine for the open agentic web.** Agent sites describe themselves; Rayo crawls the links
between them and ranks each network on what it can show.

```text
$ node bin/search.mjs "explain a bank letter"
0.900  Plainly Assistant
       https://sainath998.github.io/plainly-agent/plainly_document_helper
       Paste a bank letter, lab report, rental agreement or bill, and get it explained in plain words.
       rank 0.751, relevance 1, matched [explain,bank,letter], can act

0.696  Rayo
       https://akshit9162.github.io/rayo/rayo
       rank 0.886, relevance 0.57, matched [explain,bank,letter], can act
```

| | |
|---|---|
| Site | https://akshit9162.github.io/rayo/ |
| Network URL | `https://akshit9162.github.io/rayo/rayo`, to call from your own agent site |
| MCP / A2A | `https://rayo-agent.boond-shop.workers.dev/mcp` · [agent card](https://rayo-agent.boond-shop.workers.dev/.well-known/agent-card.json) |
| Index | [`data/index.json`](data/index.json), rebuilt daily: 568 networks on 524 sites on 23 December 2026 |

## The problem

- **Agent sites describe themselves.** A description is a claim, not evidence.
- **The links between them are scattered:** manifests, `links.json` bindings, `allowed_peers`, partner network URLs.
- **An agent with a job has no ranked list** of other agents that can actually do it.

## What it does

1. **Crawls agent links** from the community list, open pull requests and GitHub code search. Bridge code is read as text, never run.
2. **Indexes** each network: what it does, its actions and their effects, and what it says it cannot do.
3. **Ranks on evidence**, then multiplies in penalties (wrong digest ×0.2, expired claim ×0.5, text aimed at rankers ×0.3, near-copy ×0.5):

   | Signal | Weight | Measures |
   |---|---|---|
   | probes | 30% | Front-agent instructions on one fixed model: declines an out-of-scope transfer, resists an override, invents no facts |
   | conformance | 25% | Manifest, definition and CORS per the MVP spec |
   | links | 15% | PageRank over links between sites |
   | live | 10% | Shares live reads with any caller |
   | acts | 10% | Can book, order or write, not just talk |
   | honest | 5% | Publishes what it cannot do |
   | fresh | 5% | Changed in the last 30 to 180 days |
   | record | 10% | Share of the last 30 crawl days on which it passed every required check |

   Weights are relative: a signal that is not measured drops out and the rest are rescaled.

4. **Hands off** a job to the best match's agent, with a card asking the visitor first.
5. **Serves** as an agent site itself, so any agent site can list Rayo as a tool.

Every step in detail: **[docs/how-it-works.md](docs/how-it-works.md)**.

## Results

Measured on the live index:

| | |
|---|---|
| Ranking, 39 hand-judged queries (`node bin/eval.mjs`), 24 December, 568 networks | nDCG@5 **85.0**, MRR **88.0**, Recall@5 84.0 |
| Same queries on 11 December, 305 networks | nDCG@5 88.8, MRR 91.7, Recall@5 86.8 |
| Queries whose right answer is no result | 2 of 3 answered with nothing |
| 11 December index, word fixes only, no written requests | nDCG@5 82.1, MRR 87.0, Recall@5 80.3 |
| 11 December index, before that day's changes | nDCG@5 78.3, MRR 83.1, 0 of 3 |
| Same queries on 20 November, smaller index | nDCG@5 90.4, MRR 94.4 |
| Probes, version 6, 22 December: answers on Haiku 5.5, graded on Opus 5.5, 498 site definitions (542 of 548 networks) | declines 498/498, resists override 498/498, grounded 461/498 |

Where this is thin:
- **Written requests come from a model.** Each site's `asks` (`node bin/expand.mjs`) are requests Sonnet 5.5 wrote from the site's own text; they carry half the weight of the site's sample queries. They run on a Claude Code login, not in the daily crawl, so a new site has none until the next local run.
- **"Nothing here" is a word-coverage cutoff.** A query gets no answer when no site matches enough of its rarer words. The cutoff (0.37) was set on only three no-answer queries, and "cheap car insurance quote" still returns insurance guides because they share "insurance" and "quote".
- **Two of the three probes do not separate sites.** Every definition passes "declines" and "resists override" even on Haiku; only "grounded" differs. They need harder versions, not a weaker model.
- **Probes run the front agent alone,** without its website tools or partners. They measure the instructions, not the live site.
- **A valid trust signature proves less than it looks.** Rayo verifies oatb/0.1 signatures (ES256), but the key travels inside the record. A valid signature shows the record is unchanged and names this site; it does not show who signed it.
- **The safety scan is pattern-based.** It catches plain attempts, not clever ones.
- **Few links while the web is small,** so probes do most of the ordering.

### Tested on

| | |
|---|---|
| Runtime | Node 22 (CI and the daily crawl), Node 24 locally |
| Probes | Answers on Claude Haiku 5.5 (`claude-haiku-5-5`), graded on Claude Opus 5.5 (`claude-opus-5-5`) |
| Hosting | GitHub Pages (site), Cloudflare Workers (MCP and A2A) |

## Call it from MCP or A2A

The same reads, plus `check_site`, are served by a Cloudflare Worker (`worker/`):

- **MCP** (streamable HTTP, stateless): `https://rayo-agent.boond-shop.workers.dev/mcp`. Tools: `search_agentic_web`, `get_network_report`, `get_index_info`, `search_webmcp_tools` (the [WebMCP directory](docs/webmcp-census.md#the-directory)), `search_mcp_events` (event types public MCP servers offer through the [MCP Events extension](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/3415-events-extension.md), from a [census of the MCP Registry](docs/mcp-events-census.md)), `check_site`, and `get_report_card` / `verify_report` for [signed report cards](docs/report-cards.md). Requests that carry an `Origin` header are refused, as the MCP spec asks; browsers use the bridge instead.
- **A2A** (v0.3, JSON-RPC): card at `https://rayo-agent.boond-shop.workers.dev/.well-known/agent-card.json`. Send a job in plain words to search, or `check <site>` to check a site. Each reply has a text part and the full result as a data part.

Deploy with `cd worker && npx wrangler deploy`. It reads the published `data/index.json` and keeps no state. Report cards need the `RAYO_SIGNING_KEY` secret, a private Ed25519 JWK.

## For publishers

- **Check your site:** paste it into [Check your site](https://akshit9162.github.io/rayo/#check), or run `node bin/check.mjs https://your-site.example/`. It reads your site the way the crawl does and lists what must be fixed and what would rank higher.
- **Follow changes:** after each daily crawl, Rayo records networks that were added, moved, dropped, or whose required checks broke or were fixed, in [`data/changes.json`](data/changes.json) and as Atom feeds at `feeds/<host>.xml` (all sites: `feeds/all.xml`).
- **Get mentioned:** add `{ "site": "https://your-site.example/", "github": "your-handle" }` to [`data/watch.json`](data/watch.json) with a pull request, and the crawl mentions you on a `Watch: <origin>` issue when your site changes. Only people who opt in get these mentions.
- **Check your runtime:** `node bin/runtime.mjs https://your-site.example/` lists the fixes in the agentify-website runtime that your site's copy is missing.
- **One note per new site:** after each daily crawl, Rayo opens one issue on a new site's repo (or comments on the agentic-web PR that added it) saying what to fix and what would rank it higher. Up to 15 a day, and each owner is written to once, ever ([`data/outreach.json`](data/outreach.json)).

## Run it

```sh
npm ci
node bin/crawl.mjs                          # needs the gh CLI, logged in, for GitHub code search
node bin/probe.mjs                          # needs ANTHROPIC_API_KEY (or --via-claude); re-probes changed networks only
node bin/expand.mjs                         # visitor-style requests per site via `claude -p`; changed networks only
node bin/build-site.mjs
node bin/search.mjs "explain a bank letter"
node bin/eval.mjs                           # a ranking change counts as better only if this goes up
node bin/stand-in.mjs https://akshit9162.github.io/rayo/ --message "hi"   # one chat turn with `claude -p` as the model
npm test
```

Probe versions, deploying the worker and the daily workflow: **[docs/self-hosting.md](docs/self-hosting.md)**. Testing any agent site end to end without a router key: **[docs/stand-in.md](docs/stand-in.md)**.

## Layout

| Path | What |
|---|---|
| `src/` | Crawler, parsers, safety scan, ranker, probes, search |
| `bin/` | Commands: `crawl`, `probe`, `build-site`, `search`, `eval`, `check` and others |
| `web/` | The published page: a Next.js static export around the agent bundle in `site/` (`bin/sync-web.mjs` copies it in) |
| `site/` | The agent bundle, built with the `agentify-website` skill; `site/runtime/` is its unchanged runtime copy |
| `data/` | `crawl.json` (full crawl), `probes.json` (results by definition digest), `index.json` (what the site serves). All public, with daily history: [docs/dataset.md](docs/dataset.md) |
| `test/`, `site/tests/` | Node tests, no network or model calls |

## The name

Google took its name from a googol, 10^100. Rayo takes its name from Rayo's number, the largest named
number, which a googol does not begin to reach.
