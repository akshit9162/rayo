// One note per GitHub repo telling its owner what Rayo's crawl found on their agent site: what must be
// fixed for Rayo to use it, and what would rank it higher. Built from the daily index, so the note says
// exactly what the public check page says. A repo is written to once (data/outreach.json), ever.

import { fixesFor, missFixes } from "./check.mjs";

const PAGE = "https://akshit9162.github.io/rayo/";

/** The repo that holds a site: from the crawl's GitHub source, or a *.github.io address. */
export function repoOf(site, sources = []) {
  for (const s of sources) {
    const m = s.match(/^github:([\w.-]+\/[\w.-]+)$/);
    if (m) return m[1];
  }
  const project = site.match(/^https:\/\/([\w-]+)\.github\.io\/([\w.-]+)\//i);
  if (project) return `${project[1]}/${project[2]}`;
  const user = site.match(/^https:\/\/([\w-]+)\.github\.io\/$/i);
  return user ? `${user[1]}/${user[1]}.github.io` : null;
}

/** index -> [{ site, repo, rank?, required, improve }] for every site with something to say. */
export function findings(index) {
  const out = [];
  const bySite = Map.groupBy(index.networks, (n) => n.site);
  for (const [site, networks] of bySite) {
    const { required, improve } = fixesFor(networks);
    if (!required.length && !improve.length) continue;
    const best = Math.min(...networks.map((n) => index.networks.indexOf(n) + 1));
    out.push({ site, repo: repoOf(site, networks.flatMap((n) => n.sources)), rank: best, of: index.networks.length, required, improve });
  }
  // A miss on a host that also serves a working site is a stale link, not the owner's site.
  const live = new Set(index.networks.map((n) => new URL(n.site).host));
  for (const m of index.misses.filter((m) => !live.has(new URL(m.base).host))) out.push({ site: m.base, repo: repoOf(m.base, m.sources), required: missFixes(m.base, m.miss ?? m), improve: [] });
  return out;
}

// A safety finding quotes the injected text; a note names the problem without repeating it.
const unquote = (fix) => fix.replace(/: "[^"]*"/g, "");
const list = (xs) => xs.map((x) => `- ${x}`).join("\n");

/** Findings grouped per repo, minus repos already written to -> [{ repo, title, body, sites }]. */
export function notes(found, { contacted = [], date }) {
  const done = new Set(contacted.map((c) => c.repo.toLowerCase()));
  const byRepo = Map.groupBy(found.filter((f) => f.repo && !done.has(f.repo.toLowerCase())), (f) => f.repo);
  return [...byRepo].map(([repo, sites]) => {
    const broken = sites.some((s) => s.required.length);
    // Sites in one repo usually share their fixes: list them together, with the fixes once.
    const groups = Map.groupBy(sites, (s) => JSON.stringify([s.required, s.improve]));
    const sections = [...groups.values()].map((group) => {
      const where = group.map((s) => `- ${s.site}: ${s.rank ? `ranks ${s.rank} of ${s.of} today` : "Rayo could not read it today, so it is not in the index"}. [Check it now](${PAGE}?check=${encodeURIComponent(s.site)}#check)`);
      const { required, improve } = group[0];
      return [
        where.join("\n"),
        required.length ? `\n**Must fix**\n${list(required.map(unquote))}` : "",
        improve.length ? `\n**Would rank higher**\n${list(improve.map(unquote))}` : "",
      ].join("\n");
    });
    return {
      repo,
      sites: sites.map((s) => s.site),
      title: broken ? "Rayo can't use your agent site yet" : "Ways your agent site can rank higher on Rayo",
      body: `Hi, I run [Rayo](${PAGE}), a search engine for the open agentic web. It crawls the sites in cognizant-ai-labs/agentic-web and the sites they link to every day, and ranks each agent network on what it can show. On ${date} it found this:

${sections.join("\n\n---\n\n")}

The fixes come from the checks the crawl runs every day. "Check it now" runs them on your site in your browser. If you'd like a mention when Rayo sees your site change, add \`{ "site": "<your site>", "github": "<your handle>" }\` to [data/watch.json](https://github.com/akshit9162/rayo/blob/main/data/watch.json).

Not useful? Close this issue and Rayo will not open another one here.`,
    };
  });
}
