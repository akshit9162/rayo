# AGENTS.md

## Commands

```sh
npm ci
npm test                                     # node tests, no network or model calls
node bin/eval.mjs                            # ranking on 39 hand-judged queries
node bin/search.mjs "explain a bank letter"  # try the ranking
node bin/check.mjs https://site.example/     # what the crawl sees on one site
```

## Rules

- A ranking change ships only if `node bin/eval.mjs` goes up. Put the before and after line in the PR.
- Bridge code is read as text, never run.
- Words like "best" or "world-class" never count as a match, on either side.
- The MCP endpoint refuses requests that carry an `Origin` header; browsers use the bridge.
- Each site owner is written to once, ever: `data/outreach.json` is append-only.
- Change mentions go only to people listed in `data/watch.json`.
- `site/runtime/` is an unchanged copy of the agentify runtime. Don't edit it.
- Tests make no network or model calls.
