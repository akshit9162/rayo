// "Check my site": read one agent site the way the crawl does, score it with the crawl's own checks,
// and turn every failing check into a fix. Plain ESM with no Node APIs: the check page runs it in the
// browser and bin/check.mjs runs it in Node.

import { visit } from "./visit.mjs";
import { buildIndex } from "./rank.mjs";
import { normalizeBase } from "./parse.mjs";

// Checks a site must pass to be indexed and found, then checks that only raise its rank.
const REQUIRED = new Set(["manifest", "definition", "cors", "integrity", "safety"]);
const ADVICE = {
  manifest: (d) => `Fix agent-manifest.json: ${d}.`,
  definition: (d) => `Fix the network definition: ${d}.${/refuses to run/.test(d) ? " Run build_network.mjs again: it adds an entry for each website_* action an agent lists. Name a partner by its full URL, or declare it in link_slots." : ""}`,
  cors: (d) => `Serve agent-manifest.json and every network definition with "Access-Control-Allow-Origin: *" so agents on other sites can read them (now: ${d}).`,
  integrity: (d) => `The declared digest or claim does not hold: ${d}. Publish a fresh digest after each change.`,
  safety: (d) => `Remove text aimed at other agents, rankers or keys: ${d}. It cuts the rank to a third.`,
  live_for_callers: (d) => {
    if (/fails to start/.test(d)) return `No agent site can reach your actions: a shared action sets callerOrigins to a string, so the runtime throws and your bridge never starts. Write a list, such as callerOrigins: ["*"] for a read of what your public page already shows.`;
    if (/does not answer/.test(d)) return `Other agent sites cannot reach your actions: your manifest names no actions.bridge, or that page never sends the "ready" message the runtime waits for, so each caller waits 10 seconds and then asks its visitor to open a window. Use the standard bridge/action-bridge.html, which loads runtime/action-bridge.js; build_network.mjs copies it.`;
    const pub = `If a read returns only what your public page already shows, such as hours, prices or a menu, its callerOrigins can be "*" so any agent site can call it. Keep exact origins for every other read and for all writes.`;
    return /named sites only/.test(d)
      ? `Only sites you name can call your agent live (${d.replace(/^shares /, "it shares ")}). ${pub}`
      : `Other agent sites cannot call your agent live: it shares no reads. Add one in bridge/bridge-actions.js (template in the agentify-website skill). ${pub}`;
  },
  acts: () => `Your agent can only talk. If visitors come to your site to book, order or sign up, add a site action for it, so an agent can finish the job instead of sending them to a form.`,
  honest: () => `List what your agent cannot do in its grounding rules; honest limits rank higher.`,
  original: (d) => `This network has ${d}. Describe what is different about yours.`,
};

/** A pasted URL (site, page or manifest) -> the site base the crawl would read. */
export function siteBase(input) {
  let url = String(input ?? "").trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  if (/\/agent-manifest\.json$/i.test(u.pathname)) u.pathname = u.pathname.replace(/agent-manifest\.json$/i, "");
  else if (!u.pathname.endsWith("/")) u.pathname = u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1);
  return normalizeBase(u.href);
}

/** A site the crawl could not read -> what to change. */
export function missFixes(base, miss) {
  const manifest = new URL("agent-manifest.json", base).href;
  if (miss.status === 404) return [`No agent-manifest.json at ${manifest}. If a plugin or widget update moved it, publish it again at that path.`];
  if (!miss.status) return [`${manifest} could not be read (${miss.error ?? "no answer"}). The site may be down, or it does not send "Access-Control-Allow-Origin: *", which agents on other sites need.`];
  if (miss.status >= 500) return [`${manifest} answered HTTP ${miss.status}. The crawl keeps the last good record for a while, then drops the site.`];
  return [`${manifest} must be JSON served with HTTP 200 (got ${miss.error ?? `HTTP ${miss.status}`}).`];
}

/**
 * -> { base, found, miss?, networks: [{ url, name, checks }], required: [fix], improve: [fix] }
 * get(url) -> { ok, status, finalUrl, cors, json, text, error }; sha256(text) -> Promise<hex>.
 */
export async function checkSite(input, get, { sha256, now = new Date() }) {
  const base = siteBase(input);
  const r = await visit(base, get, { sha256 });
  if (r.miss) return { base, found: false, miss: r.miss, networks: [], required: missFixes(base, r.miss), improve: [] };

  const index = buildIndex({ sites: [r.site], edges: r.edges, misses: [] }, { now });
  const { required, improve } = fixesFor(index.networks);
  return {
    base: r.site.base,
    found: true,
    networks: index.networks.map((n) => ({ url: n.url, name: n.name, checks: n.checks.filter((c) => c.id !== "links") })),
    required,
    improve,
  };
}

/** Indexed networks of one site -> { required, improve }: one fix per failing check. */
export function fixesFor(networks) {
  const required = [];
  const improve = [];
  if (!networks.length) required.push("The manifest lists no networks. Add at least one network with a front_man and its definition URL.");
  for (const n of networks) {
    for (const c of n.checks) {
      if (c.pass !== false || !ADVICE[c.id]) continue;
      const fix = `${networks.length > 1 ? `${n.name}: ` : ""}${ADVICE[c.id](c.detail)}`;
      (REQUIRED.has(c.id) ? required : improve).push(fix);
    }
  }
  return { required: [...new Set(required)], improve: [...new Set(improve)] };
}
