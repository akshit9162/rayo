#!/usr/bin/env node
// Copy the browser modules and the built index into site/, so the site folder is the whole
// published bundle. Run after bin/crawl.mjs or bin/probe.mjs.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
mkdirSync(new URL("site/lib/", root), { recursive: true });
mkdirSync(new URL("site/data/", root), { recursive: true });
// search.mjs runs the page's search; the rest let the page check a publisher's site with the crawl's own code.
const modules = ["search", "check", "visit", "rank", "owner", "parse", "safety", "trust", "history", "permissions", "offers", "webmcp-directory", "mcp-events"];
for (const m of modules) {
  const source = new URL(`src/${m}.mjs`, root);
  // A module missing from the list is a 404 on the live page, and the checker stops loading.
  for (const [, dep] of readFileSync(source, "utf8").matchAll(/\b(?:from|import)\s*\(?\s*["']\.\/([^"']+)\.mjs["']/g)) {
    if (!modules.includes(dep)) throw new Error(`src/${m}.mjs imports ./${dep}.mjs, which is not in the site's module list`);
  }
  copyFileSync(source, new URL(`site/lib/${m}.mjs`, root));
}
copyFileSync(new URL("data/index.json", root), new URL("site/data/index.json", root));
// The census directories come from local runs (bin/webmcp-census.mjs export,
// bin/mcp-events-census.mjs export), not the crawl.
for (const f of ["webmcp-directory.json", "mcp-events-directory.json"]) {
  if (existsSync(new URL(`data/${f}`, root))) copyFileSync(new URL(`data/${f}`, root), new URL(`site/data/${f}`, root));
}
console.error("site/lib/ and site/data/ updated");
