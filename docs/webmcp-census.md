# WebMCP census

`bin/webmcp-census.mjs` finds live sites that register WebMCP tools and records what they register.

```shell
node bin/webmcp-census.mjs discover --extra urls.txt   # GitHub code search -> data/webmcp-seeds.json
node bin/webmcp-census.mjs scan                        # load each site -> data/webmcp.json
node bin/webmcp-census.mjs scan --url https://example.com/
node bin/webmcp-census.mjs scan --retry-errors         # rescan only the sites that failed last time
```

Discovery searches GitHub code for `toolManager.registerTool`, `modelContext.registerTool`, `modelContext.provideContext` and the declarative `toolname` attribute, then keeps each repo's homepage or GitHub Pages URL. `--extra` adds a hand-kept list, such as the sites in webmachinelearning/awesome-webmcp.

The scan opens each URL once in headless Chromium. A script that runs before the page's own code stubs `window.toolManager`, `document.modelContext` and `navigator.modelContext` (or wraps a polyfill's) and records every registration, in every frame of the page. Forms with a `toolname` attribute are read after load, also in every frame. Each tool is marked as registered by the top page, a same-origin frame or a cross-origin frame. The checks in `src/webmcp.mjs` name the webmcp issue each one informs.

Limits: one page load per site, so tools registered after a click or on another route are missed. The stub accepts any registration, so the census sees tools that a conforming browser would reject. "Looks consequential" is a name heuristic (`book_`, `delete_`, `checkout`, ...), not a judgement about the tool.

The data files stay local, since they name sites beside the checks they fail.

## The directory

`node bin/webmcp-census.mjs export` turns the census into `data/webmcp-directory.json`, which is public: each site that registered tools, and for each tool its name, description (cut at 300 characters) and whether it says it only reads or has real effects. Both annotation shapes count: the current `effectHint` (`"none"`, `"consequential"`) and the older `readOnlyHint` and `consequentialHint` booleans that many sites still send. It carries none of the census checks. A name comes once per site, at most 40 tools per site, and a tool whose text the safety scan flags as aimed at agents or rankers is left out.

```shell
node bin/search.mjs --webmcp "search flights"
```

Search matches words as the network search does, but a tool's text is a line or two, so a tool must cover 60% of the query's meaning (its words weighted by rarity, against 37% for networks) and score at least half the best match. Copies of one demo come up once. Both cutoffs were set by reading the results of a dozen queries, not on judged ones.

## First run, 2026-12-22

More than 1,100 repos matched; with the awesome-webmcp sites, 728 URLs were live; 717 loaded; 303 registered at least one tool. 2,892 tools in all, median 5 per site. One site registers 394, so the figures count sites unless they say tools.

| Finding | Sites (of 303) | Related |
| --- | --- | --- |
| Call `document.modelContext` | 254 | #416 moved `registerTool` to `window.toolManager` |
| Call `navigator.modelContext` | 46 | |
| Call `window.toolManager` | 8 | |
| Call only `document.modelContext` or `navigator.modelContext` | 273 | |
| Expose one name through both `registerTool` and a `toolname` form | 4 | `registerTool` rejects a duplicate name |
| Set any annotation | 238 | #53 |
| Use the `untrustedContentHint` key | 123 | #390 |
| Set `consequentialHint: true` | 13 | #53 |
| Use MCP's `destructiveHint`, `idempotentHint` or `openWorldHint` | 22 | #53 |
| Have a tool named like an action with no `consequentialHint: true` | 93 | #53 |
| Declare an `outputSchema` on any tool | 17 | |

Shipping Chrome (157 and 158) reads `document.modelContext.registerTool()` and `toolname` forms, and `navigator.modelContext` is undefined there (webmcp#415). In the 23 December crawl, 34 of the 302 sites with tools registered every tool through `navigator.modelContext` or the removed `provideContext()`, so Chrome's own agent sees none of them. The summary reports this as `sitesOnlyOnOldApis`.

Tool by tool: 2,747 of 2,892 tools use the flat shape rather than `naturalLanguageProperties`; 21 of the 114 that use it have no `outputSchema`, which the IDL marks required. 0 invalid names, 0 empty or whitespace-only descriptions (#372), 0 tools with invisible characters (#360). 680 of 4,279 string parameters set `maxLength` (#359). 17 tools set `destructiveHint: true` without `consequentialHint`.

## Tools inside frames, 2026-12-23

The first run read only the top page. The second reads every frame. 720 of the 728 URLs loaded, 302 registered a tool, 2,958 tools in all.

| Finding | Count |
| --- | --- |
| Tools registered inside a frame | 67, on 2 sites |
| Tools registered inside a cross-origin frame | 0 |
| Sites that register one name in two frames | 1 |

Both sites use same-origin frames. On one, the page embeds a preview of itself, and the frame registers the same 14 tools again under the same names (webmcp#391, webmcp-tools#732). The other is a gallery whose demos each run in their own frame, with no tools on the top page. No site in the census would lose a tool if cross-origin frames had to opt in to exposure (webmcp#389).

## Demos and sites in use, 2026-12-23

The 302 URLs are 276 distinct hosts. Split by where they are hosted, and whether the registrable domain is in the [Tranco](https://tranco-list.eu/) top 1M (list WNLP9):

| Hosts | Count | `document.modelContext` | `navigator.modelContext` | `window.toolManager` |
| --- | ---: | ---: | ---: | ---: |
| On a shared host (`github.io`, `vercel.app`, `netlify.app`, `pages.dev`, user subdomains such as `*.chatgpt.site`) | 130 | 116 | 15 | 1 |
| On their own domain | 146 | 119 | 25 | 6 |
| Own domain, in the Tranco top 1M | 17 | 12 | 5 | 0 |

Hosting is a weak signal: 31 of the 146 own-domain hosts have "demo", "example", "playground" or similar in the URL or repo name. Tranco ranks the registrable domain, not the host, and 8 of the 17 register their tools on a subdomain such as `docs.`. `window.toolManager` (webmcp#416) had been in the spec for 9 days.

## Field lengths, 2026-12-23

2,706 distinct tools on the 276 hosts, in code points, against the limits proposed in webmcp#359:

| Field | Limit | p50 | p90 | p95 | p99 | Max | Pass rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Tool name | 128 | 17 | 32 | 37 | 43 | 50 | 100% |
| Parameter name | 128 | 6 | 12 | 15 | 20 | 32 | 100% |
| Tool description | 750 | 140 | 385 | 505 | 956 | 2,767 | 98.0% |
| Parameter description | 500 | 45 | 120 | 175 | 345 | 1,740 | 99.8% |
| Enum values, combined per field | 1,000 | 20 | 62 | 94 | 516 | 1,464 | 99.5% |

The 54 tool descriptions over 750 come from 6 hosts. The median page registers 5 tools, whose descriptions and input schemas come to 2,120 code points; p90 is 17 tools and 9,974, p99 53 tools and 40,284.

## Can people reach what the tools do?

The TAG's review of WebMCP (w3ctag/design-reviews#1238) worries that tools describe functions "unreachable by human users or screen readers". `node bin/webmcp-census.mjs a11y` reloads each site that registered tools, reads Chromium's accessibility tree, and records every `form[toolname]` with its visibility and the labels a person gets for its fields. It ran on 2026-12-22 and reached 294 of the 303 sites.

| Finding | Count |
| --- | --- |
| Sites that have declarative (`form[toolname]`) tools | 22 |
| Declarative tool forms | 31 |
| Forms hidden from people (`display: none`, `hidden`, `aria-hidden`) | 10, on 4 sites |
| Form fields with a `toolparamdescription` but no label a person can see | 1 of 69 |
| Pages whose `lang` names one script while the tool text is in another | 10 |
| Pages with no `lang` at all | 1 |

I checked each of the 10 hidden forms by hand. All are hidden on purpose, inside a container that is never shown (one is a `div` with the id `webmcp-declarative-tools`), not in a menu or dialog that opens. So on 4 of 22 sites the declarative API is used to give agents forms that people can't use.

Nine of the 10 script mismatches are pages in Japanese, Korean, Chinese or Greek whose tool text is in Latin script. Imperative tools carry only the page's language and direction, so an agent there is told the text is in a language it isn't.

Imperative tools are harder to pair with a control. The pass counts a tool as matched when a word of its name or title appears in the accessible name of a button, link, field or other control on the page, ignoring words most of a site's tool names share. That matched 1,079 of 2,627 tools. On 40 tools picked at random, my own labels agreed with the matcher on 33. Of the 15 it matched, only 9 had a control that does the same thing; the rest shared a word with something unrelated, such as a "Create first resume" button for `open_resume`. Treat the tool-level number as an upper bound, not a measurement. Many unmatched tools are reads of page state (`get_board_state`, `list_subtitles`) that a person sees on the page without a control.

Limits: one load per site, no clicks, and only the first page. The per-site data stays out of git with the rest of the census.
