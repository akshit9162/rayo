# WebMCP census

`bin/webmcp-census.mjs` finds live sites that register WebMCP tools and records what they register.

```shell
node bin/webmcp-census.mjs discover --extra urls.txt   # GitHub code search -> data/webmcp-seeds.json
node bin/webmcp-census.mjs scan                        # load each site -> data/webmcp.json
node bin/webmcp-census.mjs scan --url https://example.com/
```

Discovery searches GitHub code for `toolManager.registerTool`, `modelContext.registerTool`, `modelContext.provideContext` and the declarative `toolname` attribute, then keeps each repo's homepage or GitHub Pages URL. `--extra` adds a hand-kept list, such as the sites in webmachinelearning/awesome-webmcp.

The scan opens each URL once in headless Chromium. A script that runs before the page's own code stubs `window.toolManager`, `document.modelContext` and `navigator.modelContext` (or wraps a polyfill's) and records every registration. Forms with a `toolname` attribute are read after load. The checks in `src/webmcp.mjs` name the webmcp issue each one informs.

Limits: one page load per site, so tools registered after a click or on another route are missed. The stub accepts any registration, so the census sees tools that a conforming browser would reject. "Looks consequential" is a name heuristic (`book_`, `delete_`, `checkout`, ...), not a judgement about the tool.

The data files stay local, since they name sites beside the checks they fail.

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

Tool by tool: 2,747 of 2,892 tools use the flat shape rather than `naturalLanguageProperties`; 21 of the 114 that use it have no `outputSchema`, which the IDL marks required. 0 invalid names, 0 empty or whitespace-only descriptions (#372), 0 tools with invisible characters (#360). 680 of 4,279 string parameters set `maxLength` (#359). 17 tools set `destructiveHint: true` without `consequentialHint`.
