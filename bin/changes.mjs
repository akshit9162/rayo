#!/usr/bin/env node
// After a crawl: record what changed per site since the committed index, write the Atom feeds, and
// list the changes for publishers who opted in through data/watch.json.
// Usage: node bin/changes.mjs [--previous <index.json>] [--alerts <out.json>]
//   --previous defaults to the index in the last commit (git show HEAD:data/index.json).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { atomFeed, diffIndex, feedName, mergeChanges } from "../src/changes.mjs";

const root = new URL("../", import.meta.url);
const argv = process.argv.slice(2);
const opt = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const read = (u) => JSON.parse(readFileSync(u, "utf8"));
const SITE = "https://akshit9162.github.io/rayo/";

const next = read(new URL("data/index.json", root));
const prevText = opt("--previous") ? readFileSync(opt("--previous"), "utf8") : execFileSync("git", ["show", "HEAD:data/index.json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
const events = diffIndex(JSON.parse(prevText), next);
const historyUrl = new URL("data/changes.json", root);
// An event whose origin is not a URL (older history can hold one) has no feed to go in.
const history = mergeChanges(existsSync(historyUrl) ? read(historyUrl).events : [], events).filter((e) => URL.canParse(e.origin));
writeFileSync(historyUrl, JSON.stringify({ updated: next.generatedAt, events: history }, null, 1) + "\n");

// One feed per origin that has had a change in the window, plus one for everything.
const feeds = new URL("site/feeds/", root);
rmSync(feeds, { recursive: true, force: true });
mkdirSync(feeds, { recursive: true });
// A longer file name cannot be written on common file systems; those events are still in all.xml.
const byOrigin = Map.groupBy(history.filter((e) => feedName(e.origin).length <= 255), (e) => e.origin);
for (const [origin, evs] of byOrigin) {
  const name = feedName(origin);
  writeFileSync(new URL(name, feeds), atomFeed(evs, { title: `Rayo: changes for ${origin}`, selfUrl: `${SITE}feeds/${name}`, siteUrl: origin }));
}
writeFileSync(new URL("all.xml", feeds), atomFeed(history.slice(0, 200), { title: "Rayo: changes on the open agentic web", selfUrl: `${SITE}feeds/all.xml`, siteUrl: SITE }));

// Watchers asked to be mentioned; nobody else is contacted.
if (opt("--alerts")) {
  const watch = existsSync(new URL("data/watch.json", root)) ? read(new URL("data/watch.json", root)).watch : [];
  const alerts = [];
  for (const [origin, evs] of Map.groupBy(events, (e) => e.origin)) {
    const handles = [...new Set(watch.filter((w) => new URL(w.site).origin === origin).map((w) => w.github))].sort();
    if (handles.length) alerts.push({ origin, handles, events: evs });
  }
  writeFileSync(opt("--alerts"), JSON.stringify(alerts, null, 1));
}
console.error(`${events.length} change(s) today, ${history.length} in the last 90 days, ${byOrigin.size} feed(s)`);
