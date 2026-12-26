#!/usr/bin/env node
// Tell site owners what Rayo found: node bin/outreach.mjs [--send N] [--out dir] [--upstream checkout]
// --upstream is a clone of cognizant-ai-labs/agentic-web (default ./upstream), used to find who added each site.
// Without --send it writes every note to --out (default: outreach-preview/) and sends nothing.
// With --send N it sends at most N notes: an issue on the site's repo, or a comment on the agentic-web PR
// that listed it. Each is recorded in data/outreach.json, so no target is written to twice.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { addedBy, findings, notes } from "../src/outreach.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const send = Number(arg("--send", 0));
// While data/outreach-paused exists nothing is sent, so a person can stop the daily notes without
// touching the workflow. Previews (no --send) still work. Delete the file to send again.
if (send && existsSync("data/outreach-paused")) {
  console.log("::notice::Outreach is paused (data/outreach-paused); no notes sent.");
  process.exit(0);
}
const out = arg("--out", "outreach-preview");
const LEDGER = "data/outreach.json";
const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : { about: "Repos Rayo has written to, once each. Never written to again.", contacted: [] };
const index = JSON.parse(readFileSync("data/index.json", "utf8"));
const date = index.generatedAt.slice(0, 10);
const gh = (...a) => execFileSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 50_000_000 }).trim();
const UPSTREAM = "cognizant-ai-labs/agentic-web";
const LIST = "docs/agentic_websites.md";

// Who added each site: for each URL on main, the commit that first wrote it (blame would name whoever
// last reformatted the line) and that commit's merged PR; plus the lines each open PR adds.
function listLines(checkout) {
  const lines = [];
  const git = (...a) => execFileSync("git", ["-C", checkout, ...a], { encoding: "utf8", maxBuffer: 50_000_000 }).trim();
  const urls = new Set(git("show", `origin/main:${LIST}`).match(/https:\/\/[^\s|)\]]+/g));
  const prOfSha = new Map();
  for (const url of urls) {
    const sha = git("log", "--reverse", "--format=%H", "-S", url, "origin/main", "--", LIST).split("\n")[0];
    if (!sha) continue;
    if (!prOfSha.has(sha)) prOfSha.set(sha, Number(gh("api", `repos/${UPSTREAM}/commits/${sha}/pulls`, "--jq", ".[0].number // 0")) || null);
    lines.push({ text: `| | ${url} |`, pr: prOfSha.get(sha) });
  }
  for (const { number } of JSON.parse(gh("pr", "list", "-R", UPSTREAM, "--state", "open", "--limit", "100", "--json", "number"))) {
    let file = false;
    // GitHub refuses diffs over 20,000 lines. Such a PR changes the runtime, not just the list, so skip it.
    let diff;
    try {
      diff = gh("pr", "diff", String(number), "-R", UPSTREAM);
    } catch (error) {
      if (!/HTTP 406/.test(String(error.stderr))) throw error;
      console.warn(`::warning::PR #${number}'s diff is too large to read; its list entries are skipped`);
      continue;
    }
    for (const l of diff.split("\n")) {
      if (l.startsWith("diff --git")) file = l.endsWith(`b/${LIST}`);
      else if (file && l.startsWith("+|")) lines.push({ text: l.slice(1), pr: number });
    }
  }
  return lines;
}
const adders = addedBy(listLines(arg("--upstream", "upstream")));
// One comment per person: move each author's sites to their earliest PR.
const authorOf = new Map([...new Set(adders.values())].map((pr) => [pr, gh("pr", "view", String(pr), "-R", UPSTREAM, "--json", "author", "--jq", ".author.login")]));
const firstPr = new Map();
for (const [pr, who] of [...authorOf].sort((a, b) => a[0] - b[0])) if (!firstPr.has(who)) firstPr.set(who, pr);
for (const [site, pr] of adders) adders.set(site, firstPr.get(authorOf.get(pr)));
// Repos that cannot take an issue (gone, archived, issues off): their sites go to the PR route instead.
const unreachable = new Set();
for (const to of new Set(findings(index, { adders }).map((f) => f.to).filter((t) => t && !t.startsWith("pr#")))) {
  try {
    const r = JSON.parse(gh("api", `repos/${to}`, "--jq", "{has_issues, archived}"));
    if (r.archived || !r.has_issues) unreachable.add(to.toLowerCase());
  } catch { unreachable.add(to.toLowerCase()); }
}
const plan = notes(findings(index, { adders, unreachable }), { contacted: ledger.contacted, date });

if (!send) {
  mkdirSync(out, { recursive: true });
  for (const n of plan) writeFileSync(`${out}/${n.to.replace(/[/#]/, "__")}.md`, `# ${n.title}\n\n${n.body}\n`);
  const prs = plan.filter((n) => n.to.startsWith("pr#"));
  const fix = (ns) => ns.filter((n) => n.title.includes("can't")).length;
  console.log(`${plan.length - prs.length} repo issues (${fix(plan) - fix(prs)} must fix) and ${prs.length} PR comments (${fix(prs)} must fix); previews in ${out}/`);
  process.exit(0);
}

let sent = 0;
let failed = 0;
for (const n of plan) {
  if (sent + failed >= send) break;
  const entry = { to: n.to, date, sites: n.sites };
  let refused = false;
  try {
    if (n.to.startsWith("pr#")) {
      entry.comment = gh("pr", "comment", n.to.slice(3), "-R", UPSTREAM, "--body", n.body);
    } else {
      entry.issue = gh("issue", "create", "-R", n.to, "--title", n.title, "--body", n.body);
    }
    sent++;
    console.log(entry.issue ?? entry.comment);
  } catch (error) {
    failed++;
    process.exitCode = 1;
    const why = String(error.stderr || error.message).trim();
    console.warn(`::warning::could not write to ${n.to}: ${why.split("\n")[0]}`);
    // Without a clear refusal the note may have been posted, so the target counts as written to.
    refused = /HTTP 4\d\d/.test(why);
    entry.failed = true;
  }
  if (!refused) {
    ledger.contacted.push(entry);
    writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 1)}\n`);
  }
  execFileSync("sleep", ["20"]);
}
console.log(`sent ${sent}, failed ${failed}; ${plan.length - ledger.contacted.filter((c) => c.date === date).length} still to write to`);
