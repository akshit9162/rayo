// Read everything one agent site publishes: manifest, network definitions, links and bridge actions.
// Runs in Node (the crawl) and in the browser (the check page), so it imports nothing from Node;
// the caller passes the fetcher and an async sha256.

import { normalizeBase, isCrawlable, parseManifest, parseNetwork, parseLinks, parseBridgeActions, relativeImports, frontInstructions, allStrings } from "./parse.mjs";
import { scanStrings } from "./safety.mjs";
import { verifyTrustRecord } from "./trust.mjs";

/** Fetch everything one site publishes. Pure with respect to crawl state. */
export async function visit(base, get, { sha256 }) {
  const res = await get(new URL("agent-manifest.json", base).href);
  if (!res.ok || !res.json) return { miss: { status: res.status, error: res.error ?? (res.ok ? "not JSON" : `HTTP ${res.status}`) } };
  const realBase = normalizeBase(new URL(".", res.finalUrl).href);
  const manifest = parseManifest(res.json, realBase);
  const site = {
    base: realBase,
    origin: new URL(realBase).origin,
    manifestDigest: await sha256(res.text),
    brand: manifest.brand,
    manifestCors: res.cors ?? null,
    lastModified: res.lastModified ?? null,
    peerMode: manifest.peerMode,
    allowedPeers: manifest.allowedPeers,
    agentTools: manifest.actions.agentTools,
    trust: manifest.trust && { ...manifest.trust, signature: await verifyTrustRecord(res.json.trust, realBase) },
    problems: [...manifest.problems],
    findings: scanStrings(allStrings(res.json)),
    networks: [],
    bridge: { actions: [], publicCallers: false },
  };
  const edges = [];
  const linksRes = await get(new URL("links.json", realBase).href);
  const links = linksRes.ok && linksRes.json ? linksRes.json : null;

  for (const n of manifest.networks) {
    const rec = { ...n, agents: [], cannotDo: [], mcp: [], definitionCors: null, digest: null, instructions: "", findings: [], problems: [] };
    if (n.hoconUrl) {
      const def = await get(n.hoconUrl);
      if (def.ok && def.json) {
        const parsed = parseNetwork(def.json, n.frontMan);
        Object.assign(rec, {
          agents: parsed.agents,
          cannotDo: parsed.cannotDo,
          mcp: parsed.mcp,
          description: rec.description || parsed.description,
          sampleQueries: rec.sampleQueries.length ? rec.sampleQueries : parsed.sampleQueries,
          definitionCors: def.cors ?? null,
          lastModified: def.lastModified ?? null,
          fetchedAt: new Date().toISOString().slice(0, 10),
          digest: await sha256(def.text),
          instructions: frontInstructions(def.json, n.frontMan).slice(0, 24_000),
          findings: scanStrings(allStrings(def.json)),
        });
        rec.problems.push(...parsed.problems);
        const refs = [...new Set([...parsed.externalRefs, ...(links ? parseLinks(links, n.name) : [])])].sort();
        for (const ref of refs) if (isCrawlable(ref)) edges.push({ from: rec.url, to: ref, kind: "tool" });
      } else {
        rec.problems.push(`network definition unavailable (${def.error ?? `HTTP ${def.status}`})`);
      }
    }
    site.networks.push(rec);
  }
  // A peer origin that only hosts an MCP endpoint the site calls is not an agent site.
  const mcpOrigins = new Set([res.json.agent_mcp?.url, ...site.networks.flatMap((n) => n.mcp ?? [])].flatMap(originOf));
  for (const origin of manifest.allowedPeers) {
    if (isCrawlable(origin) && !mcpOrigins.has(originOf(origin)[0])) edges.push({ from: realBase, to: normalizeBase(origin), kind: "peer" });
  }
  if (manifest.actions.bridge) site.bridge = await readBridge(manifest.actions.bridge, get);
  return { site, edges };
}

/** Read the bridge's shared actions from its module source (never executed). */
export async function readBridge(bridgePageUrl, get) {
  const bm = await get(new URL("agent-manifest.json", bridgePageUrl).href);
  const modRef = bm.ok && bm.json?.actions?.module;
  if (!modRef) return { actions: [], publicCallers: false };
  const mod = await get(new URL(modRef, bm.finalUrl).href);
  if (!mod.ok || !mod.text) return { actions: [], publicCallers: false };
  const sources = [mod.text];
  for (const imp of relativeImports(mod.text, mod.finalUrl).slice(0, 6)) {
    const r = await get(imp);
    if (r.ok && r.text) sources.push(r.text);
  }
  return parseBridgeActions(sources);
}

function originOf(url) {
  try {
    return [new URL(url).origin];
  } catch {
    return [];
  }
}
