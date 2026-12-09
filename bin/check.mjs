#!/usr/bin/env node
// Check one agent site the way Rayo's crawl reads it, and print what to fix.
// Usage: node bin/check.mjs <site url> [--json]
import { createHash } from "node:crypto";
import { checkSite } from "../src/check.mjs";
import { fetchResource } from "../src/fetch.mjs";

const [input] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!input) {
  console.error("usage: node bin/check.mjs <site url> [--json]");
  process.exit(2);
}
const sha256 = async (t) => createHash("sha256").update(t ?? "", "utf8").digest("hex");
const r = await checkSite(input, fetchResource, { sha256 });
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(r, null, 2));
} else {
  console.log(`${r.base}: ${r.found ? `${r.networks.length} network(s) read` : "not readable"}`);
  for (const n of r.networks) for (const c of n.checks) console.log(`  ${c.pass === true ? "pass" : c.pass === false ? "FAIL" : "  - "}  ${n.name} ${c.id}: ${c.detail}`);
  if (r.required.length) console.log(`\nMust fix:\n${r.required.map((f) => `  - ${f}`).join("\n")}`);
  if (r.improve.length) console.log(`\nWould rank higher:\n${r.improve.map((f) => `  - ${f}`).join("\n")}`);
}
process.exitCode = r.required.length ? 1 : 0;
