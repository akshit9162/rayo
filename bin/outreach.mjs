#!/usr/bin/env node
// Tell site owners what Rayo found: node bin/outreach.mjs [--send N] [--out dir]
// Without --send it writes every note to --out (default: outreach-preview/) and sends nothing.
// With --send N it opens at most N GitHub issues, one per repo, and records each in data/outreach.json,
// so no repo is ever written to twice, even after its owner closes the issue.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { findings, notes } from "../src/outreach.mjs";

const arg = (k, d) => { const i = process.argv.indexOf(k); return i < 0 ? d : process.argv[i + 1]; };
const send = Number(arg("--send", 0));
const out = arg("--out", "outreach-preview");
const LEDGER = "data/outreach.json";
const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")) : { about: "Repos Rayo has written to, once each. Never written to again.", contacted: [] };
const index = JSON.parse(readFileSync("data/index.json", "utf8"));
const date = index.generatedAt.slice(0, 10);
const plan = notes(findings(index), { contacted: ledger.contacted, date });
const gh = (...a) => execFileSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

if (!send) {
  mkdirSync(out, { recursive: true });
  for (const n of plan) writeFileSync(`${out}/${n.repo.replace("/", "__")}.md`, `# ${n.title}\n\n${n.body}\n`);
  const broken = plan.filter((n) => n.title.includes("can't")).length;
  console.log(`${plan.length} repos to write to (${broken} must fix, ${plan.length - broken} rank tips only); previews in ${out}/`);
  process.exit(0);
}

let sent = 0;
for (const n of plan) {
  if (sent >= send) break;
  let reason = null;
  try {
    const r = JSON.parse(gh("api", `repos/${n.repo}`, "--jq", "{has_issues, archived, full_name}"));
    if (r.archived) reason = "archived";
    else if (!r.has_issues) reason = "issues off";
    else n.repo = r.full_name;
  } catch { reason = "no such repo"; }
  const entry = { repo: n.repo, date, sites: n.sites };
  if (reason) entry.skipped = reason;
  else {
    entry.issue = gh("issue", "create", "-R", n.repo, "--title", n.title, "--body", n.body);
    sent++;
    console.log(entry.issue);
  }
  ledger.contacted.push(entry);
  writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 1)}\n`);
  if (!reason) execFileSync("sleep", ["20"]);
}
console.log(`sent ${sent}; ${plan.length - ledger.contacted.filter((c) => c.date === date).length} repos still to write to`);
