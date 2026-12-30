// Read everything one agent site publishes: manifest, network definitions, links and bridge actions.
// Runs in Node (the crawl) and in the browser (the check page), so it imports nothing from Node;
// the caller passes the fetcher and an async sha256.

import { normalizeBase, isCrawlable, parseManifest, parseNetwork, parseLinks, parseBridgeActions, relativeImports, maskSource, frontInstructions, allStrings } from "./parse.mjs";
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
    bridge: { actions: [], publicCallers: false, answers: null },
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
  if (manifest.actions.bridge) {
    const page = get(manifest.actions.bridge);
    const once = (url) => (url === manifest.actions.bridge ? page : get(url));
    const [bridge, answers] = await Promise.all([readBridge(manifest.actions.bridge, once), bridgeAnswers(manifest.actions.bridge, once)]);
    site.bridge = { ...bridge, answers };
  } else if (manifest.actions.agentTools.length) {
    site.bridge.answers = false; // It lists actions but names no bridge to reach them through.
  }
  return { site, edges };
}

/** Read the bridge's shared actions from its module source (never executed). */
export async function readBridge(bridgePageUrl, get) {
  const unknown = { actions: [], publicCallers: false, unread: true };
  const manifestUrl = resolve("agent-manifest.json", bridgePageUrl);
  const bm = manifestUrl && (await get(manifestUrl));
  if (!bm?.ok || !bm.json) return unknown;
  const modRef = bm.json.actions?.module;
  if (!modRef) {
    const page = await get(bridgePageUrl);
    const inline = parseBridgeActions([(page.ok && page.text) || ""]);
    return inline.unread || inline.actions.some((a) => a.effect !== "read") ? unknown : { actions: [], publicCallers: false };
  }
  const modUrl = resolve(modRef, bm.finalUrl);
  const mod = modUrl && (await get(modUrl));
  if (!mod?.ok || !mod.text) return unknown;
  const sources = [mod.text];
  // Re-exports, full URLs, import() and minified imports are not followed.
  const code = maskSource(mod.text);
  // Each imported file, with the names the bridge takes from it (null: the whole file).
  const imports = new Map();
  let unread = /(?<![\w$.#])import\s*\(/.test(code);
  for (const m of code.matchAll(MODULE_REF)) {
    const end = m.index + m[0].length - 1;
    const ref = mod.text.slice(end - m[3].length, end); // The mask hides what a string says.
    if (!/^import\s/.test(m[1]) || !/^\.{1,2}\//.test(ref)) {
      unread = true;
      continue;
    }
    const url = resolve(ref, mod.finalUrl);
    const named = importedNames(m[0]);
    const had = imports.get(url);
    imports.set(url, had === null || named === null ? null : new Set([...(had ?? []), ...named]));
  }
  unread ||= imports.size > 6;
  for (const [imp, named] of [...imports].slice(0, 6)) {
    const r = await get(imp);
    if (r.ok && r.text) sources.push(named ? exportsNamed(r.text, named) : r.text);
    else unread = true;
  }
  return { ...parseBridgeActions(sources), ...(unread && { unread }) };
}

/** The names an import statement binds, such as { a, b as c } gives a and b; null for default, namespace or bare imports. */
function importedNames(statement) {
  const m = /^\s*[;}]?\s*import\s*\{([^}]*)\}\s*from\b/.exec(statement);
  if (!m) return null;
  return m[1].split(",").map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean);
}

/**
 * Only the exported declarations of the given names, so a helper imported from the site's own action file
 * does not bring in the site's private actions. A name with no `export const|let|var|function|class`
 * declaration (export { x } lists, re-exports) falls back to the whole file.
 */
function exportsNamed(text, names) {
  const code = maskSource(text);
  const starts = [...code.matchAll(/(?<![\w$.])export\s{1,300}(?:default\s{1,300})?(?:async\s{1,300})?(?:function\*?|class|const|let|var)\s{1,300}\*?\s{0,300}([A-Za-z_$][\w$]{0,300})/g)]
    .map((m) => ({ name: m[1], at: m.index }));
  const parts = [];
  for (const name of names) {
    const i = starts.findIndex((s) => s.name === name);
    if (i === -1) return text;
    parts.push(text.slice(starts[i].at, starts[i + 1]?.at ?? text.length));
  }
  return parts.join("\n");
}

function resolve(ref, base) {
  try {
    return new URL(ref, base).href;
  } catch {
    return null;
  }
}

// The message name the runtime waits for after it opens a partner's bridge page.
const BRIDGE_PROTOCOL = "nsdeploy-actions-v1";
// An import or export-from statement in masked source; elsewhere the word "from" before a quote is only text.
const MODULE_REF = /(?:^[ \t]*|[;}]\s*)((?:import|export)\b\s?)(?:(?:(?!\b(?:import|export)\b)[^;=()])*?\bfrom)??\s*(["'])([^"']*)\2/gm;
// Module references relativeImports() does not follow: packages, full URLs, re-exports, import().
const UNFOLLOWED = /\b(?:import|from)\s{0,300}(?:\(\s{0,300})?["'`](?!\.{1,2}\/)|\bexport\b(?:(?!\bexport\b)[^;"'`]){0,2000}\bfrom\s{0,300}["'`]|\bimport\s{0,300}\(/;

/**
 * Does the bridge page speak the runtime's protocol? Read from its source, never executed.
 * When it does not, a caller waits 10 seconds and then has to ask its visitor to open a window.
 * True or false when every script could be read, else null.
 */
export async function bridgeAnswers(pageUrl, get) {
  const page = await get(pageUrl);
  if (!page.ok || !page.text) return null;
  if (page.text.includes(BRIDGE_PROTOCOL)) return true;
  const scripts = [...page.text.matchAll(/<script\b(?:(?!<script\b)[^>]){0,2000}\bsrc\s{0,300}=\s{0,300}["']([^"']+)["']/gi)].map((m) => resolve(m[1], page.finalUrl));
  // concat, not push(...): a hostile page can name more scripts than a call takes arguments.
  let next = scripts.filter(Boolean).concat(relativeImports(page.text, page.finalUrl));
  const seen = new Set();
  let unread = scripts.includes(null) || UNFOLLOWED.test(page.text);
  for (let depth = 0; depth < 3 && next.length; depth++) {
    let found = [];
    for (const url of next) {
      if (seen.has(url)) continue;
      if (seen.size >= 12) { unread = true; break; }
      seen.add(url);
      const r = await get(url);
      if (!r.ok || !r.text) { unread = true; continue; }
      if (r.text.includes(BRIDGE_PROTOCOL)) return true;
      unread ||= UNFOLLOWED.test(r.text);
      found = found.concat(relativeImports(r.text, r.finalUrl));
    }
    next = found;
  }
  return unread || next.some((u) => !seen.has(u)) ? null : false;
}

function originOf(url) {
  try {
    return [new URL(url).origin];
  } catch {
    return [];
  }
}
