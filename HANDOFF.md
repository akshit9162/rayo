# Handoff for akshit9162 (2026-12-25)

PR #10 hardened the crawl, the Worker, offers and outreach. The site deploys by itself; the Worker does not. Do these in order, delete each item once it is done, and delete this file and its lines in `CLAUDE.md` when the list is empty.

## 1. Deploy the Worker

Needs the Cloudflare account that owns `rayo-agent` (`npx wrangler whoami` shows the login). Another account would create a second Worker and leave the live one unchanged.

```sh
git checkout main && git pull
npm test --prefix worker
cd worker && npx wrangler deploy
```

Test it (Git Bash, macOS or Linux):

```sh
W=https://rayo-agent.boond-shop.workers.dev/mcp
call() { curl -s -X POST "$W" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"search_agentic_web\",\"arguments\":$1}}"; echo; }
call '{"query":"pizza","bogus":1}'        # must say: unknown argument bogus
call '{"query":"pizza","limit":50}'       # must say: limit must be from 1 to 10
call '{"query":"order pizza","limit":1}'  # must return one result
```

If the first call returns results, the old Worker is still live. Also ask for one `get_report_card` and pass it to `verify_report`, to confirm the signing key is still in place.

## 2. Check the first daily crawl with the new limits

The crawl limits have not been through a full live crawl, and the new outreach code has not sent a real note. After the next scheduled run (03:17 UTC):

- `gh run list --workflow crawl.yml --event schedule --limit 1` must show success.
- `data/index.json` must hold about as many networks as before (607 on 2026-12-24). A large drop means a limit is too strict.
- Read the "Write once to owners of new sites" step, and open one or two of the notes it sent.
- `node bin/check.mjs https://akshit9162.github.io/rayo/` must not list `line_up_sites` or `compare_offers` as shared. Rayo's rank drops in this crawl. That is intended: it was credited with two actions it never shared.

## 3. Decide: one outreach note per owner, or per repo?

`AGENTS.md` says each site owner is written to once, ever. In `data/outreach.json`, 10 of 112 owners have notes in two or more repos (counted 2026-12-24). Either change the rule to "once per repo", or make the ledger check compare owners.
