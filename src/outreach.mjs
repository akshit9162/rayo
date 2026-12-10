// One note per owner telling them what Rayo's crawl found on their agent site: what must be fixed for
// Rayo to use it, and what would rank it higher. Built from the daily index, so the note says exactly
// what the public check page says. A note goes to the site's repo as an issue; a site with no known repo
// gets a comment on the agentic-web PR that added it to the list. Each target is written to once
// (data/outreach.json), ever.

import { fixesFor, missFixes } from "./check.mjs";
import { seedsFromList } from "./seeds.mjs";

const PAGE = "https://akshit9162.github.io/rayo/";

/** The repo that holds a site: from the crawl's GitHub source, or a *.github.io address. */
export function repoOf(site, sources = []) {
  for (const s of sources) {
    const m = s.match(/^github:([\w.-]+\/[\w.-]+)$/);
    if (m) return m[1];
  }
  const project = site.match(/^https:\/\/([\w-]+)\.github\.io\/([\w.-]+)\//i);
  if (project) return `${project[1]}/${project[2]}`;
  const cdn = site.match(/^https:\/\/(?:raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/|cdn\.jsdelivr\.net\/gh\/([\w.-]+)\/([\w.-]+?)(?:@|\/))/i);
  if (cdn) return `${cdn[1] ?? cdn[3]}/${cdn[2] ?? cdn[4]}`;
  const user = site.match(/^https:\/\/([\w-]+)\.github\.io\/$/i);
  return user ? `${user[1]}/${user[1]}.github.io` : null;
}

/** [{ text, pr }]: lines of the agentic-web list with the PR that wrote each -> Map(site base -> lowest PR). */
export function addedBy(lines) {
  const out = new Map();
  for (const { text, pr } of lines) {
    if (!pr) continue;
    for (const { base } of seedsFromList(text)) if (!out.has(base) || pr < out.get(base)) out.set(base, pr);
  }
  return out;
}

// Hosts many unrelated people share: two sites under one of these are not the same owner.
const SHARED = /(^|\.)(github\.io|pages\.dev|vercel\.app|netlify\.app|web\.app|firebaseapp\.com|workers\.dev|run\.app|is-a\.dev|onrender\.com)$/i;
const domainOf = (host) => (SHARED.test(host) ? host : host.split(".").slice(-2).join("."));

/** A site found only through links goes to whoever runs the linking site, but only when both sit on
 * one domain the owner controls: a link to another domain is a partner, not the same owner. */
function viaLinks(site, sources, targetOfSite) {
  for (const s of sources) {
    const m = s.match(/^(?:link|peer):(https?:\/\/.+)$/);
    if (!m) continue;
    const url = new URL(m[1]);
    if (domainOf(url.host) !== domainOf(new URL(site).host)) continue;
    for (const [site, to] of targetOfSite) if (to && url.href.startsWith(site)) return to;
  }
  return null;
}

/** index -> [{ site, to, rank?, required, improve }] for every site with something to say.
 * adders: Map(site base -> PR number that added it to the list), from addedBy().
 * unreachable: lower-case repos that cannot take an issue. */
export function findings(index, { adders = new Map(), unreachable = new Set() } = {}) {
  const out = [];
  const all = [...index.networks.map((n) => [n.site, n.sources]), ...index.misses.map((m) => [m.base, m.sources])];
  // Its repo, else the agentic-web PR that added it (from the list's history), else nowhere.
  // unreachable: repos that do not exist or take no issues, so the PR route is tried instead.
  const target = (site, sources) => {
    const repo = repoOf(site, sources);
    if (repo && !unreachable.has(repo.toLowerCase())) return repo;
    return adders.has(site) ? `pr#${adders.get(site)}` : null;
  };
  const direct = new Map(all.map(([site, sources]) => [site, target(site, sources)]));
  const to = (site, sources) => direct.get(site) ?? viaLinks(site, sources, direct);
  const bySite = Map.groupBy(index.networks, (n) => n.site);
  for (const [site, networks] of bySite) {
    const { required, improve } = fixesFor(networks);
    if (!required.length && !improve.length) continue;
    const best = Math.min(...networks.map((n) => index.networks.indexOf(n) + 1));
    out.push({ site, to: to(site, networks.flatMap((n) => n.sources)), rank: best, of: index.networks.length, required, improve });
  }
  // A miss on a host that also serves a working site is a stale link, not the owner's site. A GitHub
  // page (a profile or repo listed beside the site) was never an agent site.
  const live = new Set(index.networks.map((n) => new URL(n.site).host));
  // A dead address seen only in old copies of the list on PR branches was since replaced or removed.
  const notASite = (base) => live.has(new URL(base).host) || new URL(base).host === "github.com";
  const stale = (m) => m.sources.every((s) => s.startsWith("pr:")) && !adders.has(m.base);
  for (const m of index.misses.filter((m) => !notASite(m.base) && !stale(m))) out.push({ site: m.base, to: to(m.base, m.sources), required: missFixes(m.base, m.miss ?? m), improve: [] });
  return out;
}

// A safety finding quotes the injected text; a note names the problem without repeating it.
const unquote = (fix) => fix.replace(/: "[^"]*"/g, "");
const list = (xs) => xs.map((x) => `- ${x}`).join("\n");

/** Findings grouped per target, minus targets already written to -> [{ to, title, body, sites }].
 * to is "owner/repo" (open an issue) or "pr#N" (comment on that agentic-web PR). */
export function notes(found, { contacted = [], date }) {
  const done = new Set(contacted.map((c) => c.to.toLowerCase()));
  const byTarget = Map.groupBy(found.filter((f) => f.to && !done.has(f.to.toLowerCase())), (f) => f.to);
  return [...byTarget].map(([to, sites]) => {
    const onPr = to.startsWith("pr#");
    const broken = sites.some((s) => s.required.length);
    // Sites in one repo usually share their fixes: list them together, with the fixes once.
    const groups = Map.groupBy(sites, (s) => JSON.stringify([s.required, s.improve]));
    const sections = [...groups.values()].map((group) => {
      const where = group.map((s) => `- ${s.site}: ${s.rank ? `ranks ${s.rank} of ${s.of} today` : "Rayo could not read it today, so it is not in the index"}. [Check it now](${PAGE}?check=${encodeURIComponent(s.site)}#check)`);
      const { required, improve } = group[0];
      return [
        where.join("\n"),
        required.length && `**Must fix**\n${list(required.map(unquote))}`,
        improve.length && `**Would rank higher**\n${list(improve.map(unquote))}`,
      ].filter(Boolean).join("\n\n");
    });
    return {
      to,
      sites: sites.map((s) => s.site),
      title: broken ? "Rayo can't use your agent site yet" : "Ways your agent site can rank higher on Rayo",
      body: `Hi, I run [Rayo](${PAGE}), a search engine for the open agentic web. Every day it crawls the sites listed in cognizant-ai-labs/agentic-web, plus the sites they link to, and ranks each agent network by what other agents can do with it. ${onPr ? `This PR added ${sites.length > 1 ? "the sites" : "the site"} below to the agentic web list, so I'm writing here. ` : ""}On ${date} Rayo found:

${sections.join("\n\n---\n\n")}

The fixes come from the checks the crawl runs every day. "Check it now" runs them on your site in your browser. If you'd like a mention when Rayo sees your site change, add \`{ "site": "<your site>", "github": "<your handle>" }\` to [data/watch.json](https://github.com/akshit9162/rayo/blob/main/data/watch.json).

Not useful? ${onPr ? "Ignore this; Rayo will not comment here again." : "Close this issue and Rayo will not open another one here."}`,
    };
  });
}
