// Crawl the agentic web by following agent links between site manifests.
//
// The crawl runs in breadth-first levels. Each level's sites are fetched in parallel, then
// merged in sorted order, so the same web gives the same index whatever order fetches end in.

import { createHash } from "node:crypto";
import { splitNetworkUrl, normalizeBase, isCrawlable } from "./parse.mjs";
import { visit } from "./visit.mjs";

// Unrelated owners share these hosts by path, so one origin there does not mean one publisher.
const SHARED_HOSTS = new Set(["cdn.jsdelivr.net", "unpkg.com", "raw.githubusercontent.com", "raw.githack.com", "rawcdn.githack.com", "cdn.statically.io", "storage.googleapis.com", "s3.amazonaws.com"]);

// Far above any real site (the largest record is 16 KB, the most links 22), so no one site can fill the index file or the crawl.
const MAX_SITE_READ = 20_000_000;
const MAX_RECORD = 200_000;
const MAX_NEW_BASES = 100;

/** Characters one site adds to crawl.json. Edges are summed first: each repeats its network's URL. */
function recordSize({ site, edges }) {
  const links = edges.reduce((n, e) => n + e.from.length + e.to.length, 0);
  return links > MAX_RECORD ? links : links + JSON.stringify(site).length;
}

const sha256 = (text) => createHash("sha256").update(text ?? "", "utf8").digest("hex");

/** Retry when the host did not answer or failed on its side: up to `attempts` tries with backoff. */
export function withRetry(fetcher, { attempts = 3, backoffMs = 1000 } = {}) {
  return async (url) => {
    let r;
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise((res) => setTimeout(res, backoffMs * i));
      r = await fetcher(url);
      if (!(r.status === 0 || r.status >= 500)) return r;
    }
    return r;
  };
}

/**
 * A network whose definition could not be fetched this time keeps its last good record,
 * marked stale, so one slow host does not drop it or the sites it links to.
 */
function carryOver(site, previous) {
  for (const [i, n] of site.networks.entries()) {
    if (n.digest) continue;
    const old = previous.get(n.url);
    if (!old?.digest) continue;
    site.networks[i] = { ...old, stale: true, problems: [...n.problems.map((p) => `${p}; using the record from ${old.fetchedAt ?? "the last crawl"}`)] };
  }
}

/**
 * seeds: [{ base, source }]. fetcher(url) -> { ok, status, finalUrl, cors, json, text, error }.
 * Returns { sites, edges, misses }. A site is counted only when its manifest parses.
 */
export async function crawl({ seeds, fetcher, previous = null, maxSites = 2000, concurrency = 6, maxLevels = 6, retry = {}, siteBudgetMs = 5 * 60_000, log = () => {} }) {
  const get = withRetry(fetcher, retry);
  // Without a budget, 100 definitions that time out hold one worker for over an hour.
  const budgeted = () => {
    const end = Date.now() + siteBudgetMs;
    let read = 0;
    return async (url) => {
      const error = Date.now() >= end ? "the site took too long" : read > MAX_SITE_READ ? "the site is too large" : null;
      if (error) return { ok: false, status: 0, finalUrl: url, error };
      const r = await get(url);
      read += r.text?.length ?? 0;
      return r;
    };
  };
  const prevNetworks = new Map((previous?.sites ?? []).flatMap((s) => s.networks.map((n) => [n.url, n])));
  const prevEdges = previous?.edges ?? [];
  const prevSites = new Map((previous?.sites ?? []).map((s) => [normalizeBase(s.base), s]));
  const seen = new Map(); // base -> sources
  const sites = [];
  const misses = [];
  const edges = [];

  const add = (next, base, source) => {
    if (!isCrawlable(base)) return;
    const key = normalizeBase(base);
    if (seen.has(key)) return seen.get(key).add(source);
    if (!next.has(key)) next.set(key, new Set());
    next.get(key).add(source);
  };

  let level = new Map();
  seeds.forEach((s) => add(level, s.base, s.source));

  for (let depth = 0; depth < maxLevels && level.size && sites.length < maxSites; depth++) {
    const bases = [...level.keys()].sort();
    for (const b of bases) seen.set(b, level.get(b));
    // Status 200: whatever a site published broke the read, so it is not transient and nothing is carried over.
    const results = await mapLimit(bases, concurrency, (b) => visit(b, budgeted(), { sha256: async (t) => sha256(t) })
      .then((r) => (r.site && recordSize(r) > MAX_RECORD ? { miss: { status: 200, error: "the site publishes too much to index" } } : r))
      .catch((e) => ({ miss: { status: 200, error: `unreadable: ${String(e?.message).slice(0, 120)}` } })));
    const next = new Map();
    for (const [i, base] of bases.entries()) {
      const sources = [...seen.get(base)].sort();
      const r = results[i];
      if (r.miss) {
        // A host that is down for a moment (no answer, or a 5xx) keeps its last crawl, marked stale;
        // a 404 or a broken manifest is a real change and drops the site.
        const old = prevSites.get(base);
        const transient = !r.miss.status || r.miss.status >= 500;
        if (!transient || !old || sites.length >= maxSites) {
          misses.push({ base, sources, ...r.miss });
          continue;
        }
        const note = `${r.miss.error}; using the record from ${old.fetchedAt ?? "the last crawl"}`;
        const networks = old.networks.map((n) => ({ ...n, stale: true, problems: [...(n.problems ?? []), note] }));
        sites.push({ ...old, networks, stale: true, sources: [...new Set([...old.sources, ...sources])].sort() });
        log(`site ${base} unreachable, kept from the last crawl`);
        for (const e of prevEdges.filter((e) => e.from.startsWith(base))) {
          edges.push(e);
          add(next, e.kind === "tool" ? splitNetworkUrl(e.to).base : e.to, `${e.kind === "tool" ? "link" : "peer"}:${e.from}`);
        }
        continue;
      }
      // Hosts with rewrites serve one manifest under several paths; the first base in sorted order wins.
      const digests = (s) => s.networks.map((n) => `${n.name}:${n.digest}`).sort().join(",");
      const twin = sites.find((s) => s.base === r.site.base || (s.origin === r.site.origin && !SHARED_HOSTS.has(new URL(s.origin).hostname)
        && (s.manifestDigest === r.site.manifestDigest || (r.site.networks.length && digests(s) === digests(r.site)))));
      if (twin) {
        twin.sources = [...new Set([...twin.sources, ...sources])].sort();
        continue;
      }
      if (sites.length >= maxSites) break;
      carryOver(r.site, prevNetworks);
      for (const n of r.site.networks.filter((x) => x.stale)) {
        r.edges = r.edges.concat(prevEdges.filter((e) => e.kind === "tool" && e.from === n.url));
      }
      sites.push({ ...r.site, sources });
      log(`site ${r.site.base} (${sources[0]})`);
      const before = next.size;
      for (const e of r.edges) {
        edges.push(e);
        if (next.size - before < MAX_NEW_BASES) add(next, e.kind === "tool" ? splitNetworkUrl(e.to).base : e.to, `${e.kind === "tool" ? "link" : "peer"}:${e.from}`);
      }
    }
    level = next;
  }

  edges.sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to));
  return {
    sites: sites.map(({ origin, manifestDigest, ...s }) => s),
    edges,
    misses,
  };
}


async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}
