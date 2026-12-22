# WebMCP census

`bin/webmcp-census.mjs` finds live sites that register WebMCP tools and records what they register.

```shell
node bin/webmcp-census.mjs discover --extra urls.txt   # GitHub code search -> data/webmcp-seeds.json
node bin/webmcp-census.mjs scan                        # load each site -> data/webmcp.json
node bin/webmcp-census.mjs scan --url https://example.com/
```

Discovery searches GitHub code for `toolManager.registerTool`, `modelContext.registerTool`, `modelContext.provideContext` and the declarative `toolname` attribute, then keeps each repo's homepage or GitHub Pages URL. `--extra` adds a hand-kept list, such as the sites in webmachinelearning/awesome-webmcp.

The scan opens each URL once in headless Chromium. A script that runs before the page's own code stubs `window.toolManager` and `navigator.modelContext` (or wraps a polyfill's) and records every registration. Forms with a `toolname` attribute are read after load. The checks in `src/webmcp.mjs` name the webmcp issue each one informs.

Limits: one page load per site, so tools registered after a click or on another route are missed. The stub accepts any registration, so the census sees tools that a conforming browser would reject. "Looks consequential" is a name heuristic (`book_`, `delete_`, `checkout`, ...), not a judgement about the tool.

The data files stay local, since they name sites beside the checks they fail.

## First run, 2026-12-22

1,126 repos matched; 519 had a live URL; 508 loaded; 123 registered at least one tool. 1,459 tools in all, median 5 per site. One site registers 394, so the figures below count sites, not tools, where that matters.

| Finding | Sites (of 123) | Related |
| --- | --- | --- |
| Register only through `navigator.modelContext`, none through the spec's `window.toolManager` | 96 | API rename |
| Use `window.toolManager` | 10 | |
| Of those, tools with no `outputSchema`, which the IDL marks required | 21 of 115 tools | spec IDL |
| Set any annotation | 77 | #53 |
| Set `untrustedContentHint: true` | 20 | #390 |
| Set `consequentialHint: true` | 3 | #53 |
| Have a tool named like an action with no `consequentialHint` | 31 | #53 |
| Use MCP annotation names WebMCP does not define (`destructiveHint`, `idempotentHint`, `openWorldHint`) | 10 | #53 |
| Register one tool name twice (imperative plus declarative, or `registerTool` plus `provideContext`) | 8 | `registerTool` rejects a duplicate name |
| Any `outputSchema` at all | 11 | |

Tool by tool: 0 invalid names, 0 empty or whitespace-only descriptions (#372), 0 tools with invisible characters in their text (#360), 5 with no input schema, 353 with at least one undescribed parameter. 253 of 2,055 string parameters set `maxLength` (#359). Seven tools set `destructiveHint: true` without `consequentialHint`, so an agent reading only WebMCP's annotations gets no warning for them.
