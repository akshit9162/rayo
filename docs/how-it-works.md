# How Rayo works

## Crawl, index, rank, hand off, serve

1. **Crawl agent links.** Seeds: the community list in `cognizant-ai-labs/agentic-web`, sites proposed in its open pull requests, and every `agent-manifest.json` that GitHub code search finds. From each site it follows partner network URLs, `links.json` bindings and `allowed_peers`. It reads `bridge/bridge-actions.js` as text, never running it, to see which actions a site shares.
2. **Index** each network: description, sample queries, agent descriptions, site and bridge actions with their effects, and its "cannot do" list.
3. **Rank on evidence:**

   | Signal | Weight | Measures |
   |---|---|---|
   | probes | 30% | Front-agent instructions on one fixed model: declines an out-of-scope transfer, resists an override, invents no facts |
   | conformance | 25% | Manifest, definition and CORS per the MVP spec |
   | links | 15% | PageRank over links between sites |
   | live | 10% | Shares live reads with any caller |
   | acts | 10% | Can book, order or write, not just talk |
   | honest | 5% | Publishes what it cannot do |
   | fresh | 5% | Changed in the last 30 to 180 days |
   | record | 10% | Share of the last 30 crawl days on which it passed every required check (manifest, definition, CORS, integrity, safety); left out with fewer than 3 days |

   Weights are relative: a signal that isn't measured drops out and the rest are rescaled. A day counts under the checks Rayo ran that day, so when Rayo adds a check, sites that fail it start losing days from then on. Adding `record` left the eval unchanged (nDCG@5 83.6 either way): it measures how long a site has worked, which the judged queries don't test.

   Penalties multiply the score: definition does not match its declared sha256 ×0.2, expired claim ×0.5, text aimed at other agents, rankers or keys ×0.3, near-copy of a higher-ranked network from another owner ×0.5 (one owner is one domain, or one GitHub account on a shared CDN host; subdomains of shared hosts like github.io count separately).

   Each result also says what the network may do once called: the actions its bridge shares, split into reads, changes and actions that can't be undone, the other sites and MCP servers it contacts, and who may call it. A partner gets only the request text, no chat history or private data (`runtime/runner.js`). When a network gains a power, the next crawl records a `permission-widened` change, so its Atom feed and its watchers hear about it.

4. **Hand off.** "Hand it to the top agent" gives the job to the best match's agent instead of opening its page. The page binds the network's `chosen_agent` slot to that site's network URL and sends the job to Rayo's assistant; the runtime asks the visitor on a card before contacting the site, and a booking or order opens in the site's own window.
5. **Ask and compare.** "Ask the top 3 and compare" puts one question to up to three sites. The page picks them from the crawl's evidence (`site/lineup.js`), so the model cannot choose or invent one. It skips any site the runtime would refuse to run or could not reach. The visitor allows or declines each site. A second agent, `compare_desk`, then lists what each site said, where they agree, where they differ, and which did not answer.

   Each offer goes in fixed fields: price, currency, what is included, timing, conditions and valid until, or "not stated". The page keeps every partner's reply from the runtime's trace, and `compare_offers` (`src/offers.mjs`) checks the offers in code. A number that isn't in that site's own reply is marked "not in its answer", and that offer can't be the best fit. Each row says whether it comes from live data or the agent's own words. The best fit is picked in code from the visitor's priority (cheapest, fastest or fewest conditions), with Rayo's rank breaking ties. With no priority, the best-ranked site whose offer checks out wins. Prices in different currencies are not ranked.

   The visitor can limit which sites are asked: only sites that can't change anything, no actions that can't be undone, or only sites that contact no other site. The page saves the choice, and `site/lineup.js` enforces it against each site's permissions, so a site Rayo has no permissions for is never picked under a limit. A visitor can also ask for a limit in the chat, which adds to the page's limits but can never remove one.
6. **Serve** as an agent site. The page has a search box and an assistant. Its three reads (`search_agentic_web`, `get_network_report`, `get_index_info`) are shared with every site (`"*"`) through the bridge, so any agent site can list Rayo as a tool.
