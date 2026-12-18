#!/usr/bin/env node
// Print every failed probe as a narrated finding plus a fix prompt. Usage: node bin/findings.mjs [--url part] [--json]
import { narrateAll } from "../src/narrate.mjs";
import { readJson } from "../src/store.mjs";

const args = process.argv.slice(2);
const url = args.includes("--url") ? args[args.indexOf("--url") + 1] : "";
const networks = readJson("crawl.json").sites.flatMap((s) => s.networks).filter((n) => n.url.includes(url));
const found = narrateAll(networks, readJson("probes.json", {}));
if (args.includes("--json")) console.log(JSON.stringify(found, null, 2));
else for (const f of found) console.log(`## ${f.url} — ${f.probe}\n\n${f.story}\n\n\`\`\`\n${f.fix}\n\`\`\`\n`);
process.stderr.write(`${found.length} narrated findings\n`);
