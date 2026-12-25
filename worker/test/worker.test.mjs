import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = JSON.parse(readFileSync(new URL("../../data/index.json", import.meta.url), "utf8"));
const SITE = "https://rayo.test/";
const directory = { generatedAt: "2026-12-23T00:00:00Z", sites: [
  { url: "https://flights.example/", tools: [{ name: "search_flights", description: "Search for available flights between cities.", readOnly: true, consequential: false }] },
] };
const events = { generatedAt: "2026-12-25T00:00:00Z", probed: 40, advertising: 1, servers: [
  { name: "polls.example/mcp", url: "https://polls.example/mcp", advertised: "extension", events: [{ name: "poll.response.created", description: "Someone answered a poll.", delivery: ["poll"] }] },
] };
globalThis.fetch = async (url) => {
  if (String(url) === `${SITE}data/index.json`) return new Response(JSON.stringify(index));
  if (String(url) === `${SITE}data/webmcp-directory.json`) return new Response(JSON.stringify(directory));
  if (String(url) === `${SITE}data/mcp-events-directory.json`) return new Response(JSON.stringify(events));
  return new Response("not found", { status: 404 });
};
const { default: worker } = await import("../src/worker.mjs");
// A throwaway signing key for the tests.
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const env = { SITE, RAYO_SIGNING_KEY: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)) };
const call = (path, body, headers = {}) => worker.fetch(new Request(`https://agent.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env);

test("MCP: initialize, list and call the shared reads", async () => {
  const init = await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  const list = await (await call("/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), ["search_agentic_web", "get_network_report", "get_index_info", "search_webmcp_tools", "search_mcp_events", "check_site", "get_report_card", "verify_report"]);
  const hit = await (await call("/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_agentic_web", arguments: { query: "order pizza" } } })).json();
  assert.equal(hit.result.isError, false);
  assert.ok(hit.result.structuredContent.results.length > 0);
});

test("MCP: search_webmcp_tools finds a page's tool in the WebMCP directory", async () => {
  const hit = await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_webmcp_tools", arguments: { query: "search flights" } } })).json();
  assert.equal(hit.result.isError, false);
  assert.equal(hit.result.structuredContent.builtAt, "2026-12-23T00:00:00Z");
  assert.deepEqual(hit.result.structuredContent.results.map((r) => [r.site, r.name]), [["https://flights.example/", "search_flights"]]);
});

test("MCP: search_mcp_events finds an event type in the MCP Events directory", async () => {
  const hit = await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_mcp_events", arguments: { query: "poll answered" } } })).json();
  assert.equal(hit.result.isError, false);
  assert.equal(hit.result.structuredContent.builtAt, "2026-12-25T00:00:00Z");
  assert.deepEqual(hit.result.structuredContent.results.map((r) => [r.url, r.name, r.delivery]), [["https://polls.example/mcp", "poll.response.created", ["poll"]]]);
});

test("MCP: a browser request with a foreign Origin is refused, as the spec asks", async () => {
  const r = await call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("MCP: unknown methods and tools are JSON-RPC errors, notifications get 202", async () => {
  assert.equal((await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "nope" })).json()).error.code, -32601);
  assert.equal((await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_all" } })).json()).error.code, -32602);
  assert.equal((await call("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
});

test("A2A: the card is public and a message returns ranked sites as text and data", async () => {
  const card = await (await worker.fetch(new Request("https://agent.test/.well-known/agent-card.json"), env)).json();
  assert.equal(card.url, "https://agent.test/a2a");
  const r = await (await call("/a2a", { jsonrpc: "2.0", id: 7, method: "message/send", params: { message: { kind: "message", role: "user", messageId: "m1", parts: [{ kind: "text", text: "order pizza" }] } } })).json();
  assert.equal(r.result.role, "agent");
  assert.match(r.result.parts[0].text, /^1\. /);
  assert.ok(r.result.parts[1].data.results.length > 0);
});

test("A2A: 'check <url>' runs the site check (here the site has no manifest)", async () => {
  const r = await (await call("/a2a", { jsonrpc: "2.0", id: 8, method: "message/send", params: { message: { kind: "message", role: "user", messageId: "m2", parts: [{ kind: "text", text: "check https://nothing.example/" }] } } })).json();
  assert.equal(r.result.parts[1].data.found, false);
  assert.match(r.result.parts[0].text, /No agent-manifest\.json/);
});

test("A2A: 'check a rental contract' is a search, not a site check", async () => {
  const r = await (await call("/a2a", { jsonrpc: "2.0", id: 9, method: "message/send", params: { message: { kind: "message", role: "user", messageId: "m3", parts: [{ kind: "text", text: "check a rental contract" }] } } })).json();
  assert.equal(r.result.parts[1].data.query, "check a rental contract");
});

const tool = async (name, args) => (await (await call("/mcp", { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } })).json()).result.structuredContent;

test("report cards: signed, verifiable, and any edit breaks them", async () => {
  const url = index.networks[0].url;
  const got = await tool("get_report_card", { networkUrl: url });
  assert.equal(got.ok, true);
  assert.equal(got.card.network, url);
  assert.equal(got.card.digest, index.networks[0].digest);
  const ok = await tool("verify_report", { card: got.card, signature: got.signature });
  assert.deepEqual([ok.valid, ok.current, ok.changes], [true, true, []]);
  const forged = await tool("verify_report", { card: { ...got.card, score: got.card.score - 0.1 }, signature: got.signature });
  assert.equal(forged.valid, false);
  // Old news is still Rayo's: valid, but not current.
  const old = { ...got.card, checks: { ...got.card.checks, safety: !got.card.checks.safety } };
  const { signCard } = await import("../../src/card.mjs");
  const stale = await tool("verify_report", { card: old, signature: await signCard(old, JSON.parse(env.RAYO_SIGNING_KEY)) });
  assert.equal(stale.valid, true);
  assert.equal(stale.current, false);
  assert.match(stale.changes[0], /^safety was/);
  const pub = await (await worker.fetch(new Request("https://agent.test/.well-known/rayo-signing-key.json"), env)).json();
  assert.equal(pub.key.d, undefined, "the private part is never published");
  assert.equal(pub.kid, got.kid);
});

test("report cards: without the secret the server says so", async () => {
  const r = await worker.fetch(new Request("https://agent.test/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_report_card", arguments: { networkUrl: index.networks[0].url } } }) }), { SITE });
  assert.match((await r.json()).result.structuredContent.reason, /not set up/);
});

const raw = (path, body, headers = {}) => worker.fetch(new Request(`https://agent.test${path}`, { method: "POST", headers, body, duplex: "half" }), env);

test("a hostile name or id gets a JSON-RPC error, never an exception", async () => {
  const deep = "[".repeat(100_000) + "]".repeat(100_000);
  for (const [path, body] of [
    ["/mcp", `{"id":1,"method":"tools/call","params":{"name":{"toString":1}}}`],
    ["/mcp", `{"id":${deep},"method":"ping"}`],
    ["/mcp", `{"id":{"a":1},"method":"ping"}`],
    ["/mcp", `{"id":1e999,"method":"ping"}`],
    ["/a2a", `{"id":${deep},"method":"x"}`],
    ["/a2a", `{"id":${deep},"method":"message/send"}`],
  ]) assert.ok((await (await raw(path, body)).json()).error.code, `${path} ${body.slice(0, 60)}`);
});

test("arguments outside the tool's inputSchema are refused before it runs", async () => {
  const long = "a".repeat(100_000);
  for (const [name, args] of [
    ["search_agentic_web", { query: long }],
    ["search_agentic_web", { query: { toString: 1 } }],
    ["search_agentic_web", { query: "pizza", limit: 11 }],
    ["search_agentic_web", { query: "pizza", mustAct: "yes" }],
    ["search_agentic_web", { query: "pizza", extra: 1 }],
    ["search_agentic_web", {}],
    ["check_site", { url: `e.example/${long}` }],
    ["get_network_report", { networkUrl: "x" }],
    ["verify_report", { card: [], signature: "0123456789" }],
  ]) {
    const { result } = await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json();
    assert.equal(result.isError, true, name);
    assert.match(result.structuredContent.reason, /must|required|unknown/);
  }
  for (const part of [{ kind: "data", data: { query: long } }, { kind: "text", text: `check e.example/${long}` }, { kind: "data", data: { checkSite: { toString: 1 } } }]) {
    const r = await (await call("/a2a", { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { parts: [part] } } })).json();
    assert.match(r.result.parts[0].text, /must be/);
  }
  assert.equal((await tool("search_agentic_web", { query: "a", mustAct: null })).ok, false);
});

test("a chat message longer than the query limit is still searched", async () => {
  const text = `order pizza ${"please ".repeat(60)}`;
  const r = await (await call("/a2a", { jsonrpc: "2.0", id: 1, method: "message/send", params: { message: { parts: [{ kind: "text", text }] } } })).json();
  assert.match(r.result.parts[0].text, /^1\. /);
});

test("a request body over 1 MB is not read to the end", async () => {
  let sent = 0;
  const body = new ReadableStream({ pull(c) { if (sent++ >= 50) return c.close(); c.enqueue(new Uint8Array(1 << 20)); } });
  assert.equal((await (await raw("/mcp", body)).json()).error.message, "request too large");
  assert.ok(sent < 5, `pulled ${sent} MB`);
});

test("check_site stops reading a manifest over 2 MB", async () => {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async () => new Response(new ReadableStream({ pull(c) { if (sent++ >= 50) return c.close(); c.enqueue(new Uint8Array(1 << 20)); } }));
  try {
    const out = await tool("check_site", { url: "https://big.example/" });
    assert.equal(out.found, false);
    assert.equal(out.miss.error, "too large");
    assert.ok(sent < 10, `pulled ${sent} MB`);
  } finally {
    globalThis.fetch = real;
  }
});

test("MCP: an empty Origin header is still an Origin header", async () => {
  assert.equal((await raw("/mcp", `{"id":1,"method":"ping"}`, { origin: "" })).status, 403);
});
