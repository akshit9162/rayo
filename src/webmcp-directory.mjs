// A public directory of the WebMCP tools live sites register, built from the census
// (data/webmcp.json), and a search over it. It carries what each site offers and nothing
// the census checked, so it never names a site beside a check it fails.
// Plain ESM with no Node APIs, so the browser imports the same file.

import { tokenize } from "./search.mjs";
import { scanStrings } from "./safety.mjs";

/**
 * A tool's hints, read from both annotation shapes. The spec replaced the booleans
 * readOnlyHint, consequentialHint and untrustedContentHint with effectHint ("none",
 * "modifies", "consequential") and outputTrustHint ("untrusted"); sites use both.
 */
export function readHints(annotations) {
  const a = annotations && typeof annotations === "object" ? annotations : {};
  return {
    readOnly: a.effectHint === "none" || a.readOnlyHint === true,
    consequential: a.effectHint === "consequential" || a.consequentialHint === true,
    untrusted: a.outputTrustHint === "untrusted" || a.untrustedContentHint === true,
  };
}

const MAX_DESCRIPTION = 300;
// One site registers 394 tools; past this many, a site's tools are a catalogue, not a list.
const MAX_TOOLS = 40;
const FIELDS = { name: 2, description: 1 };
// A tool's text is a line or two, so one shared word of a two-word query is not a match:
// "convert currency" must not find an image converter. Networks get by with 0.37 (search.mjs)
// because their text is long. 0.6 was set by reading the results of a handful of queries,
// not on judged ones.
const MIN_COVER = 0.6;
// Tools scoring under half the best match matched a common word in passing ("jobs in flight"
// for "search flights"). Set the same way as MIN_COVER.
const MIN_SHARE = 0.5;

/** The directory for a census: each loaded site's tools, with their text and two hints. */
export function directory(census) {
  const sites = [];
  for (const s of census.sites ?? []) {
    if (!s.ok || !s.tools?.length) continue;
    const seen = new Set();
    const tools = [];
    for (const t of s.tools) {
      // A name comes once per site, even when two frames or a form register it again.
      if (!t.name || seen.has(t.name)) continue;
      seen.add(t.name);
      const description = String(t.description ?? "").replace(/\s+/g, " ").trim();
      // Tool text is written for agents. Text aimed at agents or rankers stays out.
      if (!description || scanStrings([t.name, description]).length) continue;
      tools.push({
        name: t.name,
        description: description.slice(0, MAX_DESCRIPTION),
        readOnly: readHints(t.annotations).readOnly,
        consequential: readHints(t.annotations).consequential,
      });
      if (tools.length === MAX_TOOLS) break;
    }
    if (tools.length) sites.push({ url: s.finalUrl || s.url, tools });
  }
  sites.sort((a, b) => a.url.localeCompare(b.url));
  return { generatedAt: census.at ?? null, sites };
}

/**
 * Find tools for a job, best first, at most perSite from one site. Words are matched as in
 * search.mjs, and a tool must cover most of the query's meaning, its words weighted by rarity.
 */
export function searchTools(dir, query, { limit = 5, perSite = 2 } = {}) {
  const docs = [];
  for (const site of dir.sites) {
    for (const tool of site.tools) {
      const tf = new Map();
      let len = 0;
      for (const [field, text] of [["name", tool.name], ["description", tool.description]]) {
        for (const t of tokenize(text)) {
          tf.set(t, (tf.get(t) ?? 0) + FIELDS[field]);
          len += FIELDS[field];
        }
      }
      docs.push({ site, tool, tf, len });
    }
  }
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
  const idf = (t) => Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
  const terms = [...new Set(tokenize(query))];
  const totalIdf = terms.reduce((s, t) => s + idf(t), 0) || 1;
  const k1 = 1.2, b = 0.75;
  const scored = [];
  for (const d of docs) {
    let score = 0;
    const matched = [];
    for (const t of terms) {
      const f = d.tf.get(t);
      if (!f) continue;
      score += (idf(t) * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avgLen));
      matched.push(t);
    }
    const cover = matched.reduce((s, t) => s + idf(t), 0) / totalIdf;
    if (score > 0 && cover >= MIN_COVER) scored.push({ d, score, matched });
  }
  scored.sort((x, y) => y.score - x.score || x.d.site.url.localeCompare(y.d.site.url));
  const best = scored[0]?.score ?? 0;
  const perSiteCount = new Map();
  const shown = new Set();
  const hits = [];
  for (const { d, score, matched } of scored) {
    const n = perSiteCount.get(d.site.url) ?? 0;
    // Copies of one demo register the same tool with the same text; the first one stands for all.
    const same = `${d.tool.name}\n${d.tool.description}`;
    if (score < best * MIN_SHARE) break;
    if (n === perSite || shown.has(same)) continue;
    shown.add(same);
    perSiteCount.set(d.site.url, n + 1);
    hits.push({ site: d.site.url, ...d.tool, score: Math.round(score * 1000) / 1000, matched });
    if (hits.length === limit) break;
  }
  return hits;
}
