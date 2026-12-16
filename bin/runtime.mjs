#!/usr/bin/env node
// Which upstream runtime fixes are missing from live sites?
//   node bin/runtime.mjs https://your-site.example/   one site, with what each fix is for
//   node bin/runtime.mjs                              every indexed site, as totals
import { readFileSync } from "node:fs";
import { fetchResource } from "../src/fetch.mjs";
import { compareRuntime, readRuntime } from "../src/runtime.mjs";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
const table = load("../data/runtime-fixes.json");
const one = process.argv[2];

if (one) {
  const files = await readRuntime(one.endsWith("/") ? one : `${one}/`, table, fetchResource);
  if (!files) { console.log("No runtime at runtime/ on this site, so there is nothing to compare."); process.exit(0); }
  const { missing, unknown } = compareRuntime(table, files);
  for (const fix of table.fixes.filter((f) => missing.includes(f.commit))) console.log(`missing  ${fix.date}  ${fix.problem} (${fix.file}, ${fix.commit})`);
  if (unknown.length) console.log(`can't tell for ${unknown.join(", ")}: the file is absent or heavily edited`);
  console.log(missing.length ? `\nCopy ${table.folder} from ${table.upstream} again to get these.` : "Nothing missing.");
} else {
  const bases = load("../data/crawl.json").sites.map((s) => s.base);
  const count = Object.fromEntries(table.fixes.map((f) => [f.commit, { missing: 0, present: 0, unknown: 0 }]));
  let next = 0, read = 0, current = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < bases.length) {
      const files = await readRuntime(bases[next++], table, fetchResource);
      if (!files) continue;
      read++;
      const result = compareRuntime(table, files);
      if (!result.missing.length && !result.unknown.length) current++;
      for (const [state, commits] of Object.entries(result)) for (const c of commits) count[c][state]++;
    }
  }));
  console.log(`${bases.length} sites, ${read} with a runtime at runtime/, ${current} with every fix\n`);
  for (const fix of [...table.fixes].sort((a, b) => count[b.commit].missing - count[a.commit].missing)) {
    const c = count[fix.commit];
    console.log(`${String(c.missing).padStart(4)} of ${c.missing + c.present} missing  ${fix.date}  ${fix.problem}`);
  }
}
