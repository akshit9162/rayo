#!/usr/bin/env node
// Build data/history.json from the indexes committed in git, one per crawl day (the last of each day).
// Usage: node bin/history.mjs --backfill   Run once; the daily crawl adds each new day after that.
import { execFileSync } from "node:child_process";
import { recordDay } from "../src/history.mjs";
import { readJson, writeJson } from "../src/store.mjs";

if (!process.argv.includes("--backfill")) {
  console.error("Usage: node bin/history.mjs --backfill");
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 1 << 28 });
const lastPerDay = new Map();
for (const line of git("log", "--reverse", "--format=%H %cs", "--", "data/index.json").trim().split("\n")) {
  const [sha, day] = line.split(" ");
  lastPerDay.set(day, sha);
}
let history = readJson("history.json", { days: {} });
for (const [day, sha] of lastPerDay) {
  let index;
  try {
    index = JSON.parse(git("show", `${sha}:data/index.json`));
  } catch {
    continue;
  }
  // Older indexes may lack a generatedAt; the commit day stands in.
  history = recordDay(history, { ...index, generatedAt: index.generatedAt ?? `${day}T00:00:00Z` });
}
writeJson("history.json", history);
console.error(`history: ${lastPerDay.size} crawl days, ${Object.keys(history.days).length} networks`);
