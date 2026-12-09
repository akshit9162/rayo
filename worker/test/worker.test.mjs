import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const index = JSON.parse(readFileSync(new URL("../../data/index.json", import.meta.url), "utf8"));
const SITE = "https://rayo.test/";
globalThis.fetch = async (url) => {
  if (String(url) === `${SITE}data/index.json`) return new Response(JSON.stringify(index));
  return new Response("not found", { status: 404 });
};
const { default: worker } = await import("../src/worker.mjs");
const env = { SITE };
const call = (path, body, headers = {}) => worker.fetch(new Request(`https://agent.test${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env);

test("MCP: initialize, list and call the shared reads", async () => {
  const init = await (await call("/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  const list = await (await call("/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), ["search_agentic_web", "get_network_report", "get_index_info", "check_site"]);
  const hit = await (await call("/mcp", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_agentic_web", arguments: { query: "order pizza" } } })).json();
  assert.equal(hit.result.isError, false);
  assert.ok(hit.result.structuredContent.results.length > 0);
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
