// What changed for each site between two daily indexes: networks that appeared, moved or dropped
// out, and required checks that started failing or were fixed. Publishers follow these as Atom feeds,
// and those who opt in (data/watch.json) are mentioned on a GitHub issue.

import { widened } from "./permissions.mjs";

const REQUIRED = ["manifest", "definition", "cors", "integrity", "safety"];
const originOf = (url) => new URL(url).origin;

/** prev, next: built indexes -> [{ date, origin, kind, network, detail }] */
export function diffIndex(prev, next, date = next.generatedAt.slice(0, 10)) {
  const before = new Map(prev.networks.map((n) => [n.url, n]));
  const after = new Map(next.networks.map((n) => [n.url, n]));
  const missed = new Map(next.misses.map((m) => [m.base, m]));
  const events = [];
  const add = (n, kind, detail) => events.push({ date, origin: originOf(n.url), kind, network: n.url, detail });

  const gone = [...before.values()].filter((n) => !after.has(n.url));
  const fresh = [...after.values()].filter((n) => !before.has(n.url));
  for (const n of gone) {
    // Same origin and network name at a new address: the site moved its manifest, it did not leave.
    const moved = fresh.find((f) => originOf(f.url) === originOf(n.url) && f.name === n.name);
    if (moved) {
      add(moved, "moved", `now at ${moved.url} (was ${n.url})`);
      fresh.splice(fresh.indexOf(moved), 1);
      continue;
    }
    const miss = missed.get(n.site);
    add(n, "dropped", miss ? `the crawl could not read ${n.site}agent-manifest.json: ${miss.error ?? `HTTP ${miss.status}`}` : "no longer linked from any crawled site or seed");
  }
  for (const n of fresh) add(n, "added", `${n.name}, ranked ${next.networks.indexOf(n) + 1} of ${next.networks.length}`);

  for (const [url, n] of after) {
    const old = before.get(url);
    if (!old) continue;
    for (const id of REQUIRED) {
      const was = old.checks.find((c) => c.id === id)?.pass;
      const now = n.checks.find((c) => c.id === id);
      if (was === true && now?.pass === false) add(n, "check-failed", `${id}: ${now.detail}`);
      if (was === false && now?.pass === true) add(n, "check-fixed", `${id} passes again`);
    }
    // A site a visitor allowed last week may do more today; say what it gained.
    const gained = widened(old.permissions, n.permissions);
    if (gained.length) add(n, "permission-widened", gained.join("; "));
  }
  return events.sort((a, b) => a.origin.localeCompare(b.origin) || a.kind.localeCompare(b.kind) || a.network.localeCompare(b.network));
}

/** Keep the last `days` of events, newest first, without repeating a day already recorded. */
export function mergeChanges(history, events, { days = 90, today = events[0]?.date } = {}) {
  const key = (e) => `${e.date} ${e.kind} ${e.network}`;
  const seen = new Set(history.map(key));
  const cutoff = today ? new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10) : "";
  return [...events.filter((e) => !seen.has(key(e))), ...history]
    .filter((e) => e.date >= cutoff)
    .sort((a, b) => b.date.localeCompare(a.date) || a.origin.localeCompare(b.origin));
}

// XML 1.0 cannot carry most control characters or lone surrogates, even escaped.
const xml = (s) => String(s).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TITLES = { added: "Added to Rayo", moved: "Manifest moved", dropped: "Dropped from Rayo", "check-failed": "Check failing", "check-fixed": "Check fixed", "permission-widened": "Can do more" };

/** Atom feed for one origin's events (or all of them). `updated` is the newest event, so a quiet site's feed never changes. */
export function atomFeed(events, { title, selfUrl, siteUrl }) {
  const updated = `${events[0]?.date ?? "2026-01-01"}T00:00:00Z`;
  const entries = events.map((e) => `  <entry>
    <id>${xml(`${selfUrl}#${e.date}-${e.kind}-${e.network}`)}</id>
    <title>${xml(`${TITLES[e.kind] ?? e.kind}: ${e.origin}`)}</title>
    <updated>${e.date}T00:00:00Z</updated>
${/^https?:\/\//i.test(e.network) ? `    <link href="${xml(e.network)}"/>\n` : ""}    <summary>${xml(e.detail)}</summary>
  </entry>`);
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${xml(selfUrl)}</id>
  <title>${xml(title)}</title>
  <updated>${updated}</updated>
  <link rel="self" href="${xml(selfUrl)}"/>
  <link href="${xml(siteUrl)}"/>
${entries.join("\n")}
</feed>
`;
}

/** Feed file name for an origin: https://a.example:8443 -> a.example-8443.xml */
export const feedName = (origin) => `${new URL(origin).host.replace(/[^a-z0-9.-]/gi, "-")}.xml`;
