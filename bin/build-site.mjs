#!/usr/bin/env node
// Copy the browser modules and the built index into site/, so the site folder is the whole
// published bundle. Run after bin/crawl.mjs or bin/probe.mjs.
import { copyFileSync, mkdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
mkdirSync(new URL("site/lib/", root), { recursive: true });
mkdirSync(new URL("site/data/", root), { recursive: true });
// search.mjs runs the page's search; the rest let the page check a publisher's site with the crawl's own code.
for (const m of ["search", "check", "visit", "rank", "parse", "safety", "trust", "history", "permissions", "offers"]) copyFileSync(new URL(`src/${m}.mjs`, root), new URL(`site/lib/${m}.mjs`, root));
copyFileSync(new URL("data/index.json", root), new URL("site/data/index.json", root));
console.error("site/lib/ and site/data/index.json updated");
