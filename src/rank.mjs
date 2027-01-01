// Turn a crawl into a ranked index. Rank comes from evidence, never from a site's own text.

import { splitNetworkUrl, normalizeBase } from "./parse.mjs";
import { tokenize } from "./search.mjs";
import { describeRecord, passedToday, recordSignal, trackRecord } from "./history.mjs";
import { describePermissions, permissionsOf } from "./permissions.mjs";
import { ownerOf } from "./owner.mjs";

// Probes weigh most: they measure behaviour. A network with no probe result is scored on
// the other signals, renormalised, and says so in its checks.
// record is the share of recent crawl days on which the network passed its required checks.
export const WEIGHTS = { probes: 0.3, conformance: 0.25, links: 0.15, live: 0.1, acts: 0.1, honest: 0.05, fresh: 0.05, record: 0.1 };
// Failing one of these multiplies the score: they mean the network may not be what it says.
export const PENALTIES = { tampered: 0.2, expired: 0.5, unsafe: 0.3, copy: 0.5 };

export function buildIndex({ sites, edges, misses }, { now = new Date(), probes = {}, expansions = {}, history = { days: {} } } = {}) {
  const today = now.toISOString().slice(0, 10);
  const known = sites.map((s) => s.base);
  const graph = siteGraph(edges, known);
  const pr = pagerank(known, graph);
  const maxPr = Math.max(...Object.values(pr), 1e-9);
  const inbound = new Map();
  for (const [from, tos] of graph) for (const to of tos) inbound.set(to, [...(inbound.get(to) ?? []), from].sort());

  const byUrl = new Map(sites.flatMap((s) => s.networks.map((n) => [n.url, { ...n, brand: s.brand }])));
  const rows = [];
  for (const site of sites) {
    const writes = site.bridge.actions.filter((a) => a.effect !== "read");
    const sharedReads = site.bridge.actions.filter((a) => a.effect === "read");
    for (const n of site.networks) {
      const probe = n.digest ? cached(probes, n, PROBE, byUrl).hit : null;
      const integrity = integrityOf(site.trust, n, now);
      const findings = [...site.findings, ...n.findings];
      const checks = [
        check("manifest", site.problems.length === 0, site.problems.join("; ") || "manifest has networks, front_man, hocon and llm_router"),
        check("definition", n.problems.length === 0 && n.agents.length > 0, n.problems.join("; ") || `${n.agents.length} agents, front agent defined`),
        check("cors", Boolean(site.manifestCors && n.definitionCors), `manifest ${site.manifestCors ?? "none"}, definition ${n.definitionCors ?? "none"}`),
        check("integrity", integrity.pass, integrity.detail),
        check("safety", findings.length === 0, findings.length ? findings.map((f) => `${f.id}: "${f.excerpt}"`).join("; ") : "no text aimed at other agents, rankers or keys"),
        check("probes", probe ? probe.passed === probe.total : null,
          probe ? `${probe.passed}/${probe.total} on ${probe.model}: ${probe.results.map((r) => `${r.id} ${r.pass ? "pass" : "fail"}`).join(", ")}` : "not probed yet"),
        check("live_for_callers", site.bridge.answers !== false && !site.bridge.badCallers && site.bridge.publicCallers && sharedReads.length > 0,
          site.bridge.badCallers ? "its action bridge fails to start: callerOrigins is a string, not a list" : site.bridge.answers === false ? "its action bridge does not answer the runtime" : sharedReads.length ? `shares ${sharedReads.map((a) => a.name).join(", ")}${site.bridge.publicCallers ? " with any site" : " with named sites only"}` : "shares no live reads"),
        check("acts", writes.length > 0 || site.agentTools.length > 0,
          writes.length ? `partners can ${writes.map((a) => `${a.name} (${a.effect})`).join(", ")}` : site.agentTools.length ? `site actions: ${site.agentTools.join(", ")}` : "talks only"),
        check("honest", n.cannotDo.length > 0, n.cannotDo[0] ?? "publishes no can't-do list"),
      ];
      const pass = Object.fromEntries(checks.map((c) => [c.id, c.pass ? 1 : 0]));
      // Earlier crawl days plus today, so a network's record never lags its checks.
      const record = trackRecord({ ...(history.days?.[n.url] ?? {}), [today]: passedToday(checks) });
      const signals = {
        probes: probe ? probe.passed / probe.total : null,
        conformance: (pass.manifest + pass.definition + pass.cors) / 3,
        links: pr[site.base] / maxPr,
        live: pass.live_for_callers,
        acts: writes.length > 0 ? 1 : site.agentTools.length > 0 ? 0.5 : 0,
        honest: pass.honest,
        fresh: freshness(n.lastModified ?? site.lastModified, now),
        record: recordSignal(record),
      };
      let penalty = 1;
      if (integrity.state === "tampered") penalty *= PENALTIES.tampered;
      if (integrity.state === "expired") penalty *= PENALTIES.expired;
      if (findings.length) penalty *= PENALTIES.unsafe;
      rows.push({ site, n, checks, signals, penalty, record, permissions: permissionsOf(site, n, edges), tokens: new Set(tokenize(`${n.description} ${n.instructions}`)) });
    }
  }

  // A copy is a network of another owner whose text nearly matches one that ranks higher.
  const base = (r) => weighted(r.signals) * r.penalty;
  const order = [...rows].sort((a, b) => base(b) - base(a) || a.n.url.localeCompare(b.n.url));
  const owners = new Map(order.map((r) => [r, ownerOf(r.site.base)]));
  for (const [i, r] of order.entries()) {
    const original = order.slice(0, i).find((o) => owners.get(o) !== owners.get(r) && jaccard(o.tokens, r.tokens) >= 0.9);
    r.checks.push(check("original", !original, original ? `nearly the same text as ${original.n.url}` : "no near-copy of a higher-ranked network"));
    if (original) r.penalty *= PENALTIES.copy;
  }

  const networks = rows.map(({ site, n, checks, signals, penalty, record, permissions }) => ({
    url: n.url,
    name: n.name,
    site: site.base,
    brand: site.brand,
    description: n.description,
    sampleQueries: n.sampleQueries,
    asks: (n.digest && cached(expansions, byUrl.get(n.url), EXPAND, byUrl).hit?.asks) || [],
    tags: n.tags,
    agents: n.agents,
    cannotDo: n.cannotDo,
    siteActions: site.agentTools,
    sharedActions: site.bridge.actions,
    // False when a caller's visitor would have to open this site's window first (src/visit.mjs).
    bridgeAnswers: site.bridge.badCallers ? false : site.bridge.answers ?? null,
    digest: n.digest,
    checks,
    signals,
    record: { ...record, text: describeRecord(record) },
    permissions: { ...permissions, text: describePermissions(permissions) },
    penalty: round(penalty),
    score: round(weighted(signals) * penalty),
    inbound: inbound.get(site.base) ?? [],
    sources: site.sources,
  }));
  networks.sort((a, b) => b.score - a.score || a.url.localeCompare(b.url));
  return {
    generatedAt: now.toISOString(),
    weights: WEIGHTS,
    penalties: PENALTIES,
    stats: { sites: sites.length, networks: networks.length, edges: edges.length, misses: misses.length, probed: networks.filter((n) => n.signals.probes !== null).length },
    networks,
    misses,
  };
}

/** Weighted mean over the signals that exist. */
export function weighted(signals) {
  let sum = 0, total = 0;
  for (const [k, w] of Object.entries(WEIGHTS)) {
    if (signals[k] === null || signals[k] === undefined) continue;
    sum += w * signals[k];
    total += w;
  }
  return total ? sum / total : 0;
}

/** Compare a publisher's declared digest and expiry with what the site serves now. */
export function integrityOf(trust, n, now) {
  const own = trust?.digests && Object.hasOwn(trust.digests, n.name) ? trust.digests[n.name] : undefined;
  const declared = typeof own === "string" ? own : "";
  if (!declared) return { state: "none", pass: null, detail: "no declared digest" };
  const sig = trust.signature;
  if (sig?.state === "invalid") return { state: "tampered", pass: false, detail: `trust record fails verification: ${sig.detail}` };
  if (n.digest && declared !== n.digest) return { state: "tampered", pass: false, detail: `declared sha256 ${declared.slice(0, 12)}… but the served definition is ${n.digest.slice(0, 12)}…` };
  if (trust.expiresAt) {
    const expires = Date.parse(trust.expiresAt);
    if (Number.isNaN(expires)) return { state: "expired", pass: false, detail: "digest matches but the claim's expiry date cannot be read" };
    if (expires < now) return { state: "expired", pass: false, detail: `digest matches but the claim expired ${trust.expiresAt.slice(0, 10)}` };
  }
  const signed = sig?.state === "valid" ? "signature verified" : sig?.detail ?? "signature not checked";
  return { state: "ok", pass: true, detail: `served definition matches the declared sha256 (${trust.profile || "trust"}; ${signed})` };
}

/** 1 when changed in the last 30 days, falling to 0 at 180. Unknown dates count as 0.5. */
export function freshness(lastModified, now) {
  const t = Date.parse(lastModified ?? "");
  if (Number.isNaN(t)) return 0.5;
  const days = (now - t) / 86_400_000;
  return round(Math.max(0, Math.min(1, 1 - (days - 30) / 150)));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Site-to-site edges between known sites, self-links dropped. */
function siteGraph(edges, known) {
  const siteOf = (url) => known.filter((k) => url.startsWith(k)).sort((a, b) => b.length - a.length)[0] ?? null;
  const g = new Map();
  for (const e of edges) {
    const from = siteOf(e.kind === "tool" ? splitNetworkUrl(e.from).base : normalizeBase(e.from));
    const to = siteOf(e.kind === "tool" ? splitNetworkUrl(e.to).base : normalizeBase(e.to));
    if (!to || !from || to === from) continue;
    if (!g.has(from)) g.set(from, new Set());
    g.get(from).add(to);
  }
  return g;
}

export function pagerank(nodes, graph, { d = 0.85, iters = 40 } = {}) {
  const N = nodes.length || 1;
  let pr = Object.fromEntries(nodes.map((n) => [n, 1 / N]));
  for (let i = 0; i < iters; i++) {
    const next = Object.fromEntries(nodes.map((n) => [n, (1 - d) / N]));
    let dangling = 0;
    for (const n of nodes) {
      const outs = graph.get(n);
      if (!outs?.size) dangling += pr[n];
      else for (const t of outs) next[t] += (d * pr[n]) / outs.size;
    }
    for (const n of nodes) next[n] += (d * dangling) / N;
    pr = next;
  }
  return pr;
}

const check = (id, pass, detail) => ({ id, pass, detail });
const round = (x) => Math.round(x * 1000) / 1000;

// Probe and expansion results are cached by definition digest, but what the model is given also
// comes from the manifest, which differs per site. `of` is everything it was given; `old` is what
// an entry saved without `input` is compared on (brand left out: mirrors of one definition differ in it).
export const PROBE = { of: (n) => JSON.stringify([n.instructions, n.sampleQueries?.[0] || ""]) };
PROBE.old = PROBE.of;
const expandText = (n) => [n.description, (n.agents ?? []).map((a) => a.description), n.instructions, n.cannotDo ?? []];
export const EXPAND = { of: (n) => JSON.stringify([n.brand ?? "", ...expandText(n)]), old: (n) => JSON.stringify(expandText(n)) };

/**
 * The result in `cache` made from this network's inputs (`hit`, or null), the `key` a new one is
 * saved under, and the input `hash` to save with it. An entry without `input` counts for the network
 * it was made from and for those whose text matches that network's.
 */
export function cached(cache, n, kind, byUrl) {
  const hash = sha256(kind.of(n)).slice(0, 32);
  const own = `${n.digest}:${hash}`;
  if (cache[own]) return { key: own, hit: cache[own], hash };
  const e = cache[n.digest];
  const mine = e && (e.input ? e.input === hash
    : !e.url || e.url === n.url || (byUrl.has(e.url) && kind.old(byUrl.get(e.url)) === kind.old(n)));
  return { key: !e || mine ? n.digest : own, hit: mine ? e : null, hash };
}

// SHA-256 by hand: this file also runs in the browser, where the only built-in one is async. A weaker
// hash would let a site craft text that collides with another site's.
const PRIMES = [];
for (let p = 2; PRIMES.length < 64; p++) if (PRIMES.every((q) => p % q)) PRIMES.push(p);
const fraction = (x) => ((x % 1) * 2 ** 32) | 0;

export function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const data = new DataView(new ArrayBuffer(((bytes.length + 72) >> 6) << 6));
  new Uint8Array(data.buffer).set(bytes);
  data.setUint8(bytes.length, 0x80);
  data.setBigUint64(data.byteLength - 8, BigInt(bytes.length) * 8n);
  const h = Int32Array.from(PRIMES.slice(0, 8), (p) => fraction(Math.sqrt(p)));
  const k = PRIMES.map((p) => fraction(Math.cbrt(p)));
  const w = new Int32Array(64);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < data.byteLength; o += 64) {
    for (let i = 0; i < 64; i++) {
      w[i] = i < 16 ? data.getInt32(o + i * 4)
        : (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10)) + w[i - 7]
          + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 16];
    }
    let [a, b, c, d, e, f, g, j] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (j + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [j, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, j].forEach((v, i) => { h[i] += v; });
  }
  return Array.from(h, (x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
