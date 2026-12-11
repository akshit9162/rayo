#!/usr/bin/env node
// Write visitor-style requests for networks whose definitions changed, then rebuild data/index.json.
// Runs through `claude -p` on your Claude Code login. Usage: node bin/expand.mjs [--limit N]

import { expandAll } from "../src/expand.mjs";
import { claudeCliClient } from "../src/claude-cli.mjs";
import { readJson, writeJson, writeIndex } from "../src/store.mjs";

const args = process.argv.slice(2);
const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : Infinity;
const log = (m) => process.stderr.write(`${m}\n`);
const crawl = readJson("crawl.json");
const networks = crawl.sites.flatMap((s) => s.networks.map((n) => ({ ...n, brand: s.brand })));
await expandAll(networks, readJson("expansions.json", {}), { client: claudeCliClient(), limit, log, save: (c) => writeJson("expansions.json", c) });
log(`index: ${JSON.stringify(writeIndex().stats)}`);
