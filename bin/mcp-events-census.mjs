#!/usr/bin/env node
// MCP Events census: which remote MCP servers in the official registry offer the Events
// extension (io.modelcontextprotocol/events), and which event types they list.
//   node bin/mcp-events-census.mjs scan [--limit N] [--url U]   probe -> data/mcp-events.json
//   node bin/mcp-events-census.mjs export   data/mcp-events.json -> data/mcp-events-directory.json
// Each server gets server/discover (revision 2026-07-28) and, when that fails, initialize
// (2025-11-25); a server that advertises Events then gets events/list. Read-only calls, no
// subscriptions. Servers whose registry entry requires a header (an API key) are skipped.

import { readJson, writeJson } from "../src/store.mjs";
import { advertised, eventType, eventsDirectory, pushProbeTarget, rpcReply, unsupportedAnswer, EVENTS_EXTENSION } from "../src/mcp-events.mjs";

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const log = (m) => process.stderr.write(`${m}\n`);
const REGISTRY = "https://registry.modelcontextprotocol.io/v0/servers";
const CLIENT = { name: "rayo-census", version: "1" };
const TIMEOUT = 10_000;

/** One registry page, tried three times: a long crawl should not die on one dropped request. */
async function registryPage(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`registry HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 5_000 * attempt));
    }
  }
}

/** Remote streamable-http servers from the registry, latest versions, no required headers. */
async function registryServers(max = Infinity) {
  const out = new Map();
  let cursor = null;
  do {
    const url = `${REGISTRY}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = await registryPage(url);
    for (const { server, _meta } of page.servers ?? []) {
      const meta = _meta?.["io.modelcontextprotocol.registry/official"];
      if (meta && (meta.isLatest === false || meta.status !== "active")) continue;
      for (const r of server.remotes ?? []) {
        if (r.type !== "streamable-http" || !/^https:\/\//.test(r.url ?? "") || /\{/.test(r.url)) continue;
        if ((r.headers ?? []).some((h) => h.isRequired)) continue;
        if (!out.has(r.url)) out.set(r.url, { name: server.name, url: r.url });
      }
    }
    cursor = page.metadata?.nextCursor ?? null;
  } while (cursor && out.size < max);
  return [...out.values()].slice(0, max);
}

let nextId = 1;
async function call(url, method, params, { version, session } = {}) {
  const id = nextId++;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": method,
      ...(typeof params?.name === "string" && { "mcp-name": params.name }),
      ...(session && { "mcp-session-id": session }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const body = (await res.text()).slice(0, 2_000_000);
  const msg = rpcReply(body, res.headers.get("content-type"), id);
  return { status: res.status, msg, session: res.headers.get("mcp-session-id") ?? session };
}

async function probe({ name, url }) {
  const rec = { name, url, checkedAt: new Date().toISOString() };
  const meta = (v) => ({ "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientInfo": CLIENT, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS_EXTENSION]: {} } } });
  try {
    let version = "2026-07-28";
    let session;
    let r = await call(url, "server/discover", { _meta: meta(version) }, { version });
    let caps = r.msg?.result?.capabilities;
    if (!caps) {
      version = "2025-11-25";
      r = await call(url, "initialize", { protocolVersion: version, capabilities: { extensions: { [EVENTS_EXTENSION]: {} } }, clientInfo: CLIENT }, { version });
      caps = r.msg?.result?.capabilities;
      session = r.session;
      if (!caps) return { ...rec, status: r.status === 401 || r.status === 403 ? "needs-auth" : "no-answer", http: r.status };
      await call(url, "notifications/initialized", {}, { version, session }).catch(() => {});
    }
    rec.protocol = version;
    rec.advertised = advertised(caps);
    if (!rec.advertised) return { ...rec, status: "no-events" };
    const events = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const l = await call(url, "events/list", { ...(cursor && { cursor }), ...(version === "2026-07-28" && { _meta: meta(version) }) }, { version, session });
      if (!l.msg?.result) return { ...rec, status: "list-failed", error: l.msg?.error?.message?.slice(0, 200) ?? `HTTP ${l.status}` };
      events.push(...(l.msg.result.events ?? []).map(eventType).filter(Boolean));
      cursor = l.msg.result.nextCursor;
      if (!cursor) break;
    }
    // How the server refuses a delivery mode a type does not offer (SEP-3415: -32026).
    const target = pushProbeTarget(events);
    if (target) {
      try {
        const s = await call(url, "events/stream", { name: target, arguments: {}, ...(version === "2026-07-28" && { _meta: meta(version) }) }, { version, session });
        rec.pushRefusal = unsupportedAnswer(s.msg);
      } catch {
        rec.pushRefusal = "no-answer";
      }
    }
    return { ...rec, status: "ok", events };
  } catch (e) {
    return { ...rec, status: "unreachable", error: String(e.cause?.code ?? e.name ?? e.message).slice(0, 80) };
  }
}

async function scan() {
  const only = opt("--url");
  const limit = Number(opt("--limit", 0)) || Infinity;
  const servers = only ? [{ name: only, url: only }] : await registryServers(limit);
  log(`probing ${servers.length} servers`);
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (i < servers.length) {
      const s = servers[i++];
      results.push(await probe(s));
      if (results.length % 50 === 0) log(`${results.length}/${servers.length}`);
    }
  }));
  results.sort((a, b) => a.url.localeCompare(b.url));
  const counts = results.reduce((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
  const pushRefusals = results.reduce((m, r) => (r.pushRefusal ? { ...m, [r.pushRefusal]: (m[r.pushRefusal] ?? 0) + 1 } : m), {});
  writeJson("mcp-events.json", { at: new Date().toISOString(), counts, pushRefusals, servers: results });
  log(JSON.stringify({ ...counts, pushRefusals }));
}

function exportDirectory() {
  const census = readJson("mcp-events.json");
  if (!census?.servers?.length) { log("data/mcp-events.json is missing or empty: run scan first"); process.exit(1); }
  const dir = eventsDirectory(census);
  writeJson("mcp-events-directory.json", dir);
  log(`${dir.servers.length} servers with event types, of ${dir.probed} probed`);
}

const cmd = args[0];
if (cmd === "scan") await scan();
else if (cmd === "export") exportDirectory();
else log("usage: node bin/mcp-events-census.mjs scan [--limit N] [--url U] | export");
