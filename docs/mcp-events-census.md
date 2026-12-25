# MCP Events census

`bin/mcp-events-census.mjs` finds MCP servers that offer the [MCP Events extension](https://github.com/modelcontextprotocol/ext-events) and records the event types they list.

```shell
node bin/mcp-events-census.mjs scan                  # probe every remote in the registry -> data/mcp-events.json
node bin/mcp-events-census.mjs scan --limit 40       # a trial on the first 40
node bin/mcp-events-census.mjs scan --url https://example.com/mcp
node bin/mcp-events-census.mjs export                # -> data/mcp-events-directory.json
```

The scan reads the [official MCP Registry](https://registry.modelcontextprotocol.io) and keeps each remote of the latest active version of each server that is Streamable HTTP over `https`, has no `{template}` in its URL and requires no headers. It probes each URL once, 12 at a time, with a 10-second timeout per request and no redirects:

1. `server/discover` at protocol `2026-07-28`, and if that gets no answer, `initialize` at `2025-11-25`. Both offer the client capability `io.modelcontextprotocol/events`.
2. If the server's capabilities name `io.modelcontextprotocol/events` (the extension) or `events` (the shape in the earlier design sketch), `events/list`, following `nextCursor` for up to 10 pages.

It sends no credentials, subscribes to nothing and calls no tools.

Limits: servers that run locally over stdio are not covered, nor remotes that need headers or a URL template filled in. A server that wants authentication before `initialize` can't be checked, and one that wants it before `events/list` is counted as advertising events but lists none.

The full census stays local and is in `.gitignore`, since it names servers that fail.

## Results, 25 Dec 2026

67,819 endpoints probed.

| Result | Endpoints |
|---|---|
| No answer, or unreachable | 20,318 |
| Wanted authentication before `initialize` | 13,953 |
| Answered, no events capability | 33,459 |
| Advertise events | 89 |

Of the 33,548 that answered, 12,458 answered `server/discover` and 21,090 only `initialize`. Of the 89 that advertise events, 44 use the extension and 45 the sketch shape, and 76 answered `server/discover`. 49 answered `events/list`. The other 40 refused it, every one for authentication (HTTP 401, "connect your account"). SEP-3415 says how a server authorizes a subscription, a delivery and the action an event leads to, but not who may call `events/list`.

The 49 list 151 event types; every type has a description and 125 take arguments. 47 servers list at least one usable type, and those make the directory. Delivery modes offered across the 151 types: webhook 110, poll 81, push 15.

### Refusing a delivery mode

For a server whose `events/list` answered, the scan also asks for push (`events/stream`) on the first type that does not offer it, and records the answer as `pushRefusal`. SEP-3415 asks for `-32026` (Unsupported) here; `-32601` (Method not found) is for a server that does not offer the extension, which this one has just shown it does. Clients that fall back from push to poll read the two differently.

A probe on 26 December of the 46 servers whose `events/list` answered a `2026-07-28` request, before this check was part of the scan: of the 37 that had a type without push and answered, 24 returned `-32601`, 9 returned `-32026`, and 4 returned another error or asked for authentication. Most of the `-32601` replies have the exact wording of an SDK's generic handler for an unregistered method, so these servers seem to have added `events/list` and `events/poll` by hand on top of an SDK.

## The directory

`data/mcp-events-directory.json` is public: each server whose `events/list` answered, and for each event type its name, title, description (cut at 300 characters), delivery modes and argument names. It carries no probe detail. The site publishes it at `data/mcp-events-directory.json`, and the `search_mcp_events` tool on Rayo's MCP endpoint searches it.
