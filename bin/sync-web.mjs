#!/usr/bin/env node
// Copy the agent bundle in site/ into web/public/, so the Next.js export serves every
// agent file unchanged beside its own page. site/ stays the source: its tests and the
// network check read it. The page itself (index.html, styles.css) comes from web/app.
import { cpSync, rmSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const SKIP = new Set(["index.html", "styles.css", "tests"]);
const site = fileURLToPath(new URL("site/", root));
const dest = fileURLToPath(new URL("web/public/", root));
rmSync(dest, { recursive: true, force: true });
cpSync(site, dest, {
  recursive: true,
  filter: (src) => !SKIP.has(relative(site, src).split(sep)[0]),
});
console.error("web/public/ now mirrors site/ without its page");
