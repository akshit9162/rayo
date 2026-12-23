import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = JSON.parse(readFileSync(new URL("../../data/index.json", import.meta.url), "utf8"));
const SITE = "https://rayo.test/";
const directory = { generatedAt: "2026-12-23T00:00:00Z", sites: [
  { url: "https://flights.example/", tools: [{ name: "search_flights", description: "Search for available flights between cities.", readOnly: true, consequential: false }] },
] };
globalThis.fetch = async (url) => {
  if (String(url) === `${SITE}data/index.json`) return new Response(JSON.stringify(index));
  if (String(url) === `${SITE}data/webmcp-directory.json`) return new Response(JSON.stringify(directory));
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
  assert.deepEqual(list.result.tools.map((t) => t.name), ["search_agentic_web", "get_network_report", "get_index_info", "search_webmcp_tools", "check_site", "get_report_card", "verify_report"]);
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
