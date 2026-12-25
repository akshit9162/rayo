// Rayo as an MCP server (POST /mcp) and an A2A agent (card at /.well-known/agent-card.json, JSON-RPC at
// POST /a2a). The reads are the site's own SearchPage over the published index, so every caller (the
// page, the bridge, MCP and A2A) gets the same answers. check_site runs the crawl's checks on one site.
import { SearchPage, statsNote } from "../../site/script.js";
import { checkSite } from "../../src/check.mjs";
import { searchTools } from "../../src/webmcp-directory.mjs";
import { searchEvents } from "../../src/mcp-events.mjs";
import { ALG, cardFor, keyId, publicJwk, signCard, sinceCard, verifyCard } from "../../src/card.mjs";
import { readCapped } from "../../src/fetch.mjs";

const MCP_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 1_000_000;
const INDEX_TTL_MS = 10 * 60_000;

const TOOLS = [
  {
    name: "search_agentic_web",
    description: "Search Rayo's crawled index of open agentic websites for a job, such as \"order pizza\" or \"check a contract\". Returns up to 10 networks, best first, with the networkUrl another agent site calls, the score, whether it can act or only talk, failed checks and probe results.",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 200, description: "The job in a few plain words." },
      limit: { type: "integer", minimum: 1, maximum: 10 },
      mustAct: { type: "boolean", description: "Only sites that can book, order or write." },
      callableOnly: { type: "boolean", description: "Only networks another site can load (CORS open)." },
    } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_network_report",
    description: "Every check and signal for one network from a search result: conformance, integrity, safety, probes, links from other sites, shared actions and what it cannot do.",
    inputSchema: { type: "object", additionalProperties: false, required: ["networkUrl"], properties: { networkUrl: { type: "string", minLength: 8, maxLength: 400 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_index_info",
    description: "When the index was built, how many sites, networks and links it holds, and the ranking weights and penalties.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "search_webmcp_tools",
    description: "Search the WebMCP tools that live web pages register for in-browser agents, such as \"search flights\". Returns up to 10 tools, best first, each with the page that registers it, its description, and whether it says it only reads or has real effects. From Rayo's WebMCP census: one page load per site, so tools that appear only after a click are missing.",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 200, description: "The job in a few plain words." },
      limit: { type: "integer", minimum: 1, maximum: 10 },
    } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "search_mcp_events",
    description: "Search the event types that public MCP servers offer through the MCP Events extension, such as \"new order\" or \"build failed\". Returns up to 10 event types, best first, each with its server, description and delivery modes (poll, push, webhook). From Rayo's census of the MCP Registry: servers that need a key or an account are not probed.",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 200, description: "What should happen, in a few plain words." },
      limit: { type: "integer", minimum: 1, maximum: 10 },
    } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "check_site",
    description: "Read one agent site the way Rayo's daily crawl does and list what must be fixed for it to be indexed and what would rank it higher. Reads the site's public files only.",
    inputSchema: { type: "object", additionalProperties: false, required: ["url"], properties: { url: { type: "string", minLength: 4, maxLength: 400, description: "The site, a page on it, or its agent-manifest.json." } } },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_report_card",
    description: "A report card for one network, signed by Rayo with Ed25519: its definition digest, every check, its track record and score, and the dates. Hand it to another agent, which can check it with verify_report or with the public key at /.well-known/rayo-signing-key.json.",
    inputSchema: { type: "object", additionalProperties: false, required: ["networkUrl"], properties: { networkUrl: { type: "string", minLength: 8, maxLength: 400 } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "verify_report",
    description: "Check a report card from get_report_card: whether Rayo signed exactly this card, and what has changed for the network since it was issued.",
    inputSchema: { type: "object", additionalProperties: false, required: ["card", "signature"], properties: {
      card: { type: "object", description: "The card, exactly as get_report_card returned it." },
      signature: { type: "string", minLength: 10, maxLength: 200 },
    } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const TYPES = { object: isObject, string: (v) => typeof v === "string", integer: Number.isInteger, boolean: (v) => typeof v === "boolean" };

// Why args do not fit the tool's inputSchema, or null. A null optional argument counts as left out.
function invalid(name, args) {
  const { properties, required = [] } = TOOLS.find((t) => t.name === name).inputSchema;
  if (!isObject(args)) return "arguments must be an object";
  const missing = required.find((key) => args[key] == null);
  if (missing) return `${missing} is required`;
  for (const [key, v] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) return `unknown argument ${key.slice(0, 60)}`;
    if (v == null) continue;
    const { type, minLength, maxLength, minimum, maximum } = properties[key];
    if (!TYPES[type](v)) return `${key} must be of type ${type}`;
    if (type === "string" && v.length > maxLength) return `${key} must be at most ${maxLength} characters`;
    // A too-short query is left to search, which answers with its own reason.
    if (type === "string" && key !== "query" && v.length < minLength) return `${key} must be at least ${minLength} characters`;
    if (type === "integer" && (v < minimum || v > maximum)) return `${key} must be from ${minimum} to ${maximum}`;
  }
  return null;
}

// The signing key is a Worker secret holding a private Ed25519 JWK. Without it, cards are not issued.
function signingKey(env) {
  try {
    return env.RAYO_SIGNING_KEY ? JSON.parse(env.RAYO_SIGNING_KEY) : null;
  } catch {
    return null;
  }
}
const NO_KEY = { ok: false, reason: "Report card signing is not set up on this server." };

async function reportCard(env, p, { networkUrl }) {
  const key = signingKey(env);
  if (!key) return NO_KEY;
  const n = p.network(String(networkUrl));
  if (!n) return { ok: false, reason: "That networkUrl is not in Rayo's index. Use one from search_agentic_web." };
  const card = cardFor(n, p.index.generatedAt, new Date().toISOString());
  return { ok: true, card, signature: await signCard(card, key), alg: ALG, kid: await keyId(key), publicKey: "/.well-known/rayo-signing-key.json" };
}

async function verifyReport(env, p, { card, signature }) {
  const key = signingKey(env);
  if (!key) return NO_KEY;
  if (!card || typeof card !== "object") return { ok: false, reason: "Pass the card object as get_report_card returned it." };
  const valid = await verifyCard(card, signature, key);
  if (!valid) return { ok: true, valid: false, reason: "The signature does not match this card: Rayo did not issue it, or it was changed." };
  const changes = sinceCard(card, p.network(String(card.network)));
  return { ok: true, valid: true, issuedAt: card.issuedAt, current: changes.length === 0, changes };
}

let cached = null;
async function page(env) {
  if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.page;
  const r = await fetch(new URL("data/index.json", env.SITE), { cf: { cacheTtl: 600 } });
  if (!r.ok) throw new Error(`the index answered HTTP ${r.status}`);
  const p = new SearchPage().useIndex(await r.json());
  p.info = async () => ({ builtAt: p.index.generatedAt, ...p.index.stats, weights: p.index.weights, penalties: p.index.penalties, note: statsNote(p.index.stats), page: env.SITE });
  cached = { at: Date.now(), page: p };
  return p;
}

// The census directories the site publishes, by file name.
const directoryCache = new Map();
async function directory(env, file) {
  const hit = directoryCache.get(file);
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.dir;
  const r = await fetch(new URL(`data/${file}`, env.SITE), { cf: { cacheTtl: 600 } });
  if (!r.ok) throw new Error(`data/${file} answered HTTP ${r.status}`);
  const dir = await r.json();
  directoryCache.set(file, { at: Date.now(), dir });
  return dir;
}

// Public HTTPS GETs only, size-capped; a site's files are parsed, never echoed back.
async function siteGet(url) {
  try {
    if (!url.startsWith("https://")) return { ok: false, status: 0, finalUrl: url, error: "only https URLs are read" };
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "RayoCheck/1 (+https://akshit9162.github.io/rayo/)" } });
    const text = await readCapped(r, 2_000_000);
    if (text === null) return { ok: false, status: r.status, finalUrl: r.url, error: "too large" };
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: r.ok, status: r.status, finalUrl: r.url, cors: r.headers.get("access-control-allow-origin"), json, text, lastModified: r.headers.get("last-modified") };
  } catch (e) {
    return { ok: false, status: 0, finalUrl: url, error: e?.name === "TimeoutError" ? "timeout" : "no answer" };
  }
}

// A Worker has 128 MB, and one small manifest can name 100 definitions of 2 MB each.
function siteReader(max = 10_000_000) {
  let read = 0;
  return async (url) => {
    if (read > max) return { ok: false, status: 0, finalUrl: url, error: "the site is too large" };
    const r = await siteGet(url);
    read += r.text?.length ?? 0;
    return r;
  };
}

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text ?? ""));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function callTool(env, name, args = {}) {
  if (name === "check_site") return checkSite(String(args.url ?? ""), siteReader(), { sha256 });
  const limit = Math.min(10, Math.max(1, Number(args.limit) || 5));
  if (name === "search_webmcp_tools") {
    const dir = await directory(env, "webmcp-directory.json");
    return { builtAt: dir.generatedAt, results: searchTools(dir, String(args.query ?? ""), { limit }) };
  }
  if (name === "search_mcp_events") {
    const dir = await directory(env, "mcp-events-directory.json");
    return { builtAt: dir.generatedAt, results: searchEvents(dir, String(args.query ?? ""), { limit }) };
  }
  const p = await page(env);
  if (name === "search_agentic_web") return p.search(args);
  if (name === "get_network_report") return p.report(args);
  if (name === "get_index_info") return p.info();
  if (name === "get_report_card") return reportCard(env, p, args);
  if (name === "verify_report") return verifyReport(env, p, args);
  return null;
}

const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const json = (body, status = 200, headers = {}) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// An id of any other type is never echoed: a deeply nested one overflows JSON.stringify.
const badId = (id) => id !== undefined && id !== null && typeof id !== "string" && !Number.isFinite(id);

async function readJson(request) {
  try {
    const text = await readCapped(request, MAX_BODY);
    if (text === null) return { error: rpcError(null, -32600, "request too large") };
    const body = JSON.parse(text);
    if (badId(body?.id)) return { error: rpcError(null, -32600, "id must be a string or a number") };
    return { body };
  } catch {
    return { error: rpcError(null, -32700, "parse error") };
  }
}

async function mcp(request, env) {
  // MCP over HTTP must refuse foreign Origins (DNS rebinding); MCP clients send none.
  if (request.headers.has("origin")) return json(rpcError(null, -32600, "browser requests are not accepted; use the agent site's bridge"), 403);
  if (request.method !== "POST") return json(rpcError(null, -32600, "POST JSON-RPC to this URL"), 405, { allow: "POST" });
  const { body, error } = await readJson(request);
  if (error) return json(error, 400);
  if (Array.isArray(body)) return json(rpcError(null, -32600, "batches are not supported"), 400);
  const { id, method, params } = body ?? {};
  if (id === undefined || id === null) return new Response(null, { status: 202 }); // notification
  if (method === "initialize") {
    const asked = params?.protocolVersion;
    return json(rpc(id, {
      protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "rayo", title: "Rayo: search the open agentic web", version: "1.0.0" },
      instructions: "Find open agentic websites for a job with search_agentic_web, explain a result with get_network_report, and check a publisher's own site with check_site. search_webmcp_tools finds tools that web pages register for in-browser agents, and search_mcp_events finds event types MCP servers offer. get_report_card gives a signed card for one network that verify_report can check later. Everything here only reads.",
    }));
  }
  if (method === "ping") return json(rpc(id, {}));
  if (method === "tools/list") return json(rpc(id, { tools: TOOLS }));
  if (method === "tools/call") {
    const name = params?.name;
    if (typeof name !== "string") return json(rpcError(id, -32602, "params.name must be a string"));
    if (!TOOLS.some((t) => t.name === name)) return json(rpcError(id, -32602, `unknown tool ${name.slice(0, 60)}`));
    try {
      const args = params.arguments ?? {};
      const reason = invalid(name, args);
      const out = reason ? { ok: false, reason } : await callTool(env, name, args);
      const failed = out && out.ok === false;
      return json(rpc(id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: failed }));
    } catch (e) {
      return json(rpc(id, { content: [{ type: "text", text: `failed: ${e.message}` }], isError: true }));
    }
  }
  return json(rpcError(id, -32601, "method not found"));
}

function agentCard(env, base) {
  return {
    protocolVersion: "0.3.0",
    name: "Rayo",
    description: "Search engine for the open agentic web: finds agent sites for a job, ranked on evidence, explains a ranking, and checks a publisher's own site.",
    url: new URL("/a2a", base).href,
    preferredTransport: "JSONRPC",
    version: "1.0.0",
    provider: { organization: "Rayo", url: env.SITE },
    documentationUrl: env.SITE,
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      { id: "search", name: "Search the agentic web", description: "Say a job in a few words; get ranked agent sites with their evidence.", tags: ["search"], examples: ["order pizza", "check a rental contract"] },
      { id: "check", name: "Check an agent site", description: "Say 'check <site url>'; get what to fix for Rayo to index and rank it.", tags: ["conformance"], examples: ["check https://example.com/"] },
    ],
  };
}

// One turn: "check <url>" runs check_site, anything else searches. The reply carries a short text and the full data.
async function a2aReply(env, message) {
  const parts = message?.parts ?? [];
  const text = parts.filter((p) => p.kind === "text").map((p) => p.text).join(" ").trim();
  const data = parts.find((p) => p.kind === "data")?.data;
  // "check example.com" checks a site; "check a rental contract" is a search, so the word after "check" must look like a domain.
  const checkUrl = data?.checkSite ?? text.match(/^check\s+((?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\S*)/i)?.[1];
  const [name, args] = checkUrl
    ? ["check_site", { url: checkUrl }]
    // A chat message may be longer than the tool's query limit; its start is searched.
    : ["search_agentic_web", { query: data?.query ?? text.slice(0, 200), limit: data?.limit ?? 5 }];
  const reason = invalid(name, args);
  const out = reason ? { ok: false, reason } : await callTool(env, name, args);
  let summary;
  if (reason) {
    summary = reason;
  } else if (checkUrl) {
    summary = out.found
      ? `${out.base}: ${out.required.length ? `must fix ${out.required.length}: ${out.required.join(" ")}` : "every required check passes."}${out.improve.length ? ` Would rank higher: ${out.improve.join(" ")}` : ""}`
      : `${out.base}: ${out.required.join(" ")}`;
  } else {
    summary = !out.ok ? out.reason
      : out.results.length ? out.results.map((r, i) => `${i + 1}. ${r.name} (${r.score}): ${r.networkUrl}`).join("\n")
        : "No agent site in the index matches that job.";
  }
  return {
    kind: "message",
    role: "agent",
    messageId: crypto.randomUUID(),
    ...(typeof message?.contextId === "string" && { contextId: message.contextId }),
    parts: [{ kind: "text", text: summary }, { kind: "data", data: out }],
  };
}

async function a2a(request, env) {
  if (request.method !== "POST") return json(rpcError(null, -32600, "POST JSON-RPC to this URL"), 405, { allow: "POST" });
  const { body, error } = await readJson(request);
  if (error) return json(error, 400);
  const { id, method, params } = body ?? {};
  if (method === "message/send" || method === "SendMessage") {
    try {
      return json(rpc(id ?? null, await a2aReply(env, params?.message)));
    } catch (e) {
      return json(rpcError(id, -32603, `failed: ${e.message}`));
    }
  }
  if (method === "tasks/get" || method === "tasks/cancel") return json(rpcError(id, -32001, "Rayo answers in one message and keeps no tasks"));
  return json(rpcError(id, -32601, "method not found"));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") return mcp(request, env);
    if (url.pathname === "/a2a") return a2a(request, env);
    if (url.pathname === "/.well-known/agent-card.json" || url.pathname === "/.well-known/agent.json")
      return json(agentCard(env, url.origin), 200, { "access-control-allow-origin": "*" });
    if (url.pathname === "/.well-known/rayo-signing-key.json") {
      const key = signingKey(env);
      if (!key) return json({ error: "signing is not set up" }, 404);
      const pub = publicJwk(key);
      return json({ alg: ALG, kid: await keyId(pub), key: pub, signs: "canonical JSON of the card: object keys sorted, no spaces" }, 200, { "access-control-allow-origin": "*" });
    }
    if (url.pathname === "/") return json({ name: "Rayo agent", mcp: new URL("/mcp", url.origin).href, a2a: new URL("/.well-known/agent-card.json", url.origin).href, site: env.SITE });
    return json({ error: "not found" }, 404);
  },
};
