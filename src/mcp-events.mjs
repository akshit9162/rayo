// MCP Events census: which MCP servers offer the Events extension, and what event types they
// list. Pure functions; bin/mcp-events-census.mjs does the network part.
//
// A server advertises Events as `capabilities.extensions["io.modelcontextprotocol/events"]`
// (revision 2026-07-28, from server/discover, or from initialize on a server that added it
// early). Servers built on the design sketch that preceded SEP-3415 advertise a top-level
// `capabilities.events` instead; the SEP notes at least one deployed client reads it.

import { searchTools } from "./webmcp-directory.mjs";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const MODES = ["poll", "push", "webhook"];

/** How a capabilities object advertises Events: "extension", "sketch" or null. */
export function advertised(capabilities) {
  if (capabilities?.extensions?.[EVENTS_EXTENSION] && typeof capabilities.extensions[EVENTS_EXTENSION] === "object") return "extension";
  if (capabilities?.events && typeof capabilities.events === "object") return "sketch";
  return null;
}

/** One event type from events/list, trimmed to what the directory shows; null when unusable. */
export function eventType(e) {
  if (!e || typeof e.name !== "string" || !e.name.trim()) return null;
  const delivery = Array.isArray(e.delivery) ? MODES.filter((m) => e.delivery.includes(m)) : [];
  return {
    name: e.name.slice(0, 120),
    ...(typeof e.title === "string" && e.title.trim() && { title: e.title.slice(0, 120) }),
    description: typeof e.description === "string" ? e.description.replace(/\s+/g, " ").trim().slice(0, 300) : "",
    delivery,
    arguments: Object.keys(e.inputSchema?.properties ?? {}).slice(0, 20),
  };
}

/** The first event type that does not offer push: asking for push on it shows how the server refuses a mode. */
export function pushProbeTarget(events) {
  return (events ?? []).find((e) => Array.isArray(e.delivery) && !e.delivery.includes("push"))?.name ?? null;
}

/**
 * How a server answered events/stream for a type that does not offer push. SEP-3415 asks for -32026
 * (Unsupported); -32601 (Method not found) is for a server without the extension, which this one
 * just showed it has by answering events/list.
 */
export function unsupportedAnswer(msg) {
  if (!msg) return "no-answer";
  if (msg.result) return "accepted";
  if (msg.error?.code === -32026) return "unsupported";
  if (msg.error?.code === -32601) return "method-not-found";
  return "other-error";
}

/** The public directory: servers whose events/list answered, sorted, with no probe detail. */
export function eventsDirectory(census) {
  const servers = (census.servers ?? [])
    .filter((s) => s.events?.length)
    .map((s) => ({ name: s.name, url: s.url, advertised: s.advertised, events: s.events }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url));
  return { generatedAt: census.at ?? null, probed: census.servers?.length ?? 0, advertising: (census.servers ?? []).filter((s) => s.advertised).length, servers };
}

/** Search event types by what they report, with the WebMCP directory's ranking. */
export function searchEvents(dir, query, { limit = 5 } = {}) {
  const asTools = { sites: dir.servers.map((s) => ({ url: s.url, tools: s.events.map((e) => ({ name: e.name, description: [e.title, e.description].filter(Boolean).join(". ") })) })) };
  const byKey = new Map(dir.servers.flatMap((s) => s.events.map((e) => [`${s.url}\n${e.name}`, { server: s, event: e }])));
  return searchTools(asTools, query, { limit }).map((h) => {
    const { server, event } = byKey.get(`${h.site}\n${h.name}`);
    return { server: server.name, url: server.url, ...event, score: h.score, matched: h.matched };
  });
}

/** The JSON-RPC message answering `id` in a response body: plain JSON or an SSE stream. */
export function rpcReply(body, contentType, id) {
  if (!String(contentType).includes("text/event-stream")) {
    try { return JSON.parse(body); } catch { return null; }
  }
  for (const block of String(body).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data);
      if (msg.id === id) return msg;
    } catch {}
  }
  return null;
}
