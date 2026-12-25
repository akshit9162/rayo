#!/usr/bin/env node
// Refresh data/runtime-fixes.json from an up-to-date agentic-web checkout:
//   node bin/runtime-fixes.mjs ../agentic-web [ref]
// To add a check, add the fix's commit, file and problem to the list, then run this.
// It refuses to save a check that is wrong about any past version of the file.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { hasFix, signature } from "../src/runtime.mjs";

const [repo, ref = "origin/main"] = process.argv.slice(2);
if (!repo) throw new Error("usage: runtime-fixes.mjs <agentic-web checkout> [ref]");
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
const contains = (commit, at) => { try { git("merge-base", "--is-ancestor", commit, at); return true; } catch { return false; } };

const path = new URL("../data/runtime-fixes.json", import.meta.url);
const table = JSON.parse(readFileSync(path, "utf8"));
const at = (commit, file) => git("show", `${commit}:${table.folder}/${file}`);
const history = {};
table.baseline = {};
for (const file of new Set(table.fixes.map((f) => f.file))) {
  history[file] = git("log", "--format=%H", ref, "--", `${table.folder}/${file}`).trim().split("\n").map((c) => [c, at(c, file)]);
  // Lines that every past version shares, so an old copy still counts as this file.
  const all = history[file].map(([, t]) => new Set(t.split("\n").map((l) => l.trim())));
  table.baseline[file] = [...all[0]].filter((l) => l.length >= 18 && all.every((s) => s.has(l))).slice(0, 40);
}
const wrong = [];
for (const fix of table.fixes) {
  const added = git("show", "--format=", fix.commit, "--", `${table.folder}/${fix.file}`).split("\n").filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1));
  fix.date = git("log", "-1", "--format=%cs", fix.commit).trim();
  fix.lines = signature({ added, before: at(`${fix.commit}^`, fix.file), head: at(ref, fix.file) });
  if (!fix.lines.length) { wrong.push(`${fix.commit}: later commits rewrote it, so nothing is left to look for`); continue; }
  for (const [commit, text] of history[fix.file]) if (hasFix(fix, text) !== contains(fix.commit, commit)) wrong.push(`${fix.commit}: wrong about ${commit.slice(0, 7)}`);
}
if (wrong.length) { console.error(wrong.join("\n")); process.exit(1); }
table.checkedAt = git("rev-parse", "--short", ref).trim();
writeFileSync(path, JSON.stringify(table, null, 2) + "\n");
console.log(`${table.fixes.length} fixes checked against every past version, at ${table.checkedAt}`);
