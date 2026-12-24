#!/usr/bin/env node
// WebMCP census. Two steps, both run locally (needs `gh` and a Playwright Chromium):
//   node bin/webmcp-census.mjs discover [--max N] [--merge] [--query Q]   GitHub code search -> data/webmcp-seeds.json
//   node bin/webmcp-census.mjs scan [--limit N] [--url U]   load each seed, record its tools -> data/webmcp.json
//   node bin/webmcp-census.mjs a11y [--limit N] [--url U]   reload sites with tools, record their accessibility
//     tree, lang and declarative-form labels -> data/webmcp-a11y.json (see src/webmcp-a11y.mjs)
//   node bin/webmcp-census.mjs export   data/webmcp.json -> data/webmcp-directory.json, the public list of
//     each site's tools, with none of the census checks (see src/webmcp-directory.mjs)
// One page load per site, with a 25 s budget. Tools registered only after a click or on another
// route are not seen; the report says so.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { RECORDER, DECLARATIVE, normalize, summarize, frameKind } from "../src/webmcp.mjs";
import { readJson, writeJson } from "../src/store.mjs";
import { DECLARATIVE_A11Y, measure, summarizeA11y } from "../src/webmcp-a11y.mjs";
import { directory } from "../src/webmcp-directory.mjs";

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const log = (m) => process.stderr.write(`${m}\n`);

// Code that registers tools, in each API shape, and the declarative attribute.
const QUERIES = [
  '"toolManager.registerTool"',
  '"modelContext.registerTool"',
  '"document.modelContext.registerTool"',
  '"modelContext.provideContext"',
  '"tooldescription=" toolname',
];

const gh = (path) => JSON.parse(execFileSync("gh", ["api", "-X", "GET", ...path], { encoding: "utf8", maxBuffer: 64 << 20 }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function discover() {
  const max = Number(opt("--max", 1000));
  // --merge: keep data/webmcp-seeds.json and look up only repos it doesn't have yet.
  const merge = args.includes("--merge");
  const old = merge ? readJson("webmcp-seeds.json", { seeds: [], repoList: [] }) : { seeds: [], repoList: [] };
  const known = new Set(old.repoList ?? old.seeds.map((s) => s.repo));
  const only = opt("--query");
  const repos = new Map();
  for (const q of only ? [only] : QUERIES) {
    for (let page = 1; page <= 10; page++) {
      let res;
      try { res = gh(["search/code", "-f", `q=${q}`, "-f", "per_page=100", "-f", `page=${page}`]); }
      catch (e) { log(`search "${q}" page ${page}: ${String(e.message).split("\n")[0]}`); await sleep(65_000); continue; }
      for (const it of res.items ?? []) {
        const r = repos.get(it.repository.full_name) ?? { repo: it.repository.full_name, queries: [] };
        if (!r.queries.includes(q)) r.queries.push(q);
        repos.set(r.repo, r);
      }
      log(`"${q}" page ${page}: ${res.items?.length ?? 0} files, ${repos.size} repos`);
      if ((res.items?.length ?? 0) < 100 || repos.size >= max) break;
      await sleep(7_000); // code search allows 10 requests a minute
    }
  }
  const seeds = [...old.seeds];
  for (const r of repos.values()) {
    if (known.has(r.repo)) continue;
    let meta;
    try { meta = gh([`repos/${r.repo}`]); } catch { continue; }
    if (meta.fork || meta.archived) continue;
    const urls = new Set();
    if (/^https?:\/\//.test(meta.homepage ?? "")) urls.add(meta.homepage.trim());
    if (meta.has_pages) {
      const [owner, name] = r.repo.split("/");
      urls.add(name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? `https://${name.toLowerCase()}/` : `https://${owner.toLowerCase()}.github.io/${name}/`);
    }
    for (const url of urls) seeds.push({ url, repo: r.repo, stars: meta.stargazers_count, queries: r.queries });
  }
  // --extra FILE: one URL per line from a hand-kept list (such as webmachinelearning/awesome-webmcp).
  const extra = opt("--extra");
  if (extra) for (const url of readFileSync(extra, "utf8").split("\n").map((l) => l.trim()).filter((l) => /^https?:\/\//.test(l))) seeds.push({ url, repo: null, stars: null, queries: ["list"] });
  const unique = [...new Map(seeds.map((s) => [s.url.replace(/\/+$/, ""), s])).values()];
  const repoList = [...new Set([...known, ...repos.keys()])];
  writeJson("webmcp-seeds.json", { at: new Date().toISOString(), queries: QUERIES, repos: repoList.length, repoList, seeds: unique });
  log(`${repoList.length} repos, ${unique.length} live URLs -> data/webmcp-seeds.json`);
}

function chromium() {
  const env = process.env.RAYO_CHROMIUM;
  if (env) return env;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(cache)) return undefined;
  const builds = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const b of builds) {
    const p = join(cache, b, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (existsSync(p)) return p;
  }
  return undefined;
}

// A frame that never gets a script context makes frame.evaluate wait forever.
const within = (promise, ms, fallback) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(fallback), ms).unref())]);

async function scanOne(browser, url) {
  const ctx = await browser.newContext({ userAgent: "Rayo WebMCP census (+https://akshit9162.github.io/rayo/)" });
  await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  const site = { url, ok: false, finalUrl: null, status: null, error: null, tools: [], calls: 0 };
  try {
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    site.status = res?.status() ?? null;
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(1_500);
    site.finalUrl = page.url();
    // The recorder runs in every frame, so iframes' tools are read too and tagged with
    // where they came from. A frame that detaches or never loads is skipped.
    const frames = page.frames();
    for (const [frameId, frame] of frames.entries()) {
      const isTop = frame === page.mainFrame();
      const calls = await within(frame.evaluate(() => window.__webmcpCensus?.calls ?? []), 5_000, null).catch(() => null) ?? (isTop ? null : []);
      if (calls === null) throw new Error("top frame unreadable");
      const forms = (await within(frame.evaluate(DECLARATIVE), 5_000, []).catch(() => [])) ?? [];
      site.calls += calls.length;
      const kind = frameKind(frame.url(), site.finalUrl, isTop);
      for (const t of normalize(calls, forms)) site.tools.push({ ...t, frameId, frame: kind });
    }
    site.frames = frames.length;
    site.ok = true;
  } catch (e) {
    site.error = String(e.message).split("\n")[0].slice(0, 200);
  } finally {
    await ctx.close().catch(() => {});
  }
  return site;
}

async function scan() {
  const { chromium: pw } = await import("playwright-core");
  const one = opt("--url");
  // --retry-errors rescans only the sites that failed last time (a dropped network, say)
  // and keeps every other result as it was.
  const retry = process.argv.includes("--retry-errors");
  const previous = retry ? readJson("webmcp.json", { sites: [] }).sites : [];
  const seeds = one ? [{ url: one }] : retry ? previous.filter((s) => !s.ok).map((s) => ({ url: s.url, repo: s.repo })) : (readJson("webmcp-seeds.json", { seeds: [] }).seeds ?? []);
  const limit = Number(opt("--limit", Infinity));
  const todo = seeds.slice(0, limit);
  const browser = await pw.launch({ executablePath: chromium(), headless: true });
  const sites = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) {
      const s = todo[i++];
      const r = { ...(await scanOne(browser, s.url)), repo: s.repo ?? null };
      sites.push(r);
      log(`${sites.length}/${todo.length} ${r.ok ? `${r.tools.length} tools` : `error ${r.error}`}  ${s.url}`);
    }
  }));
  await browser.close();
  if (retry) sites.push(...previous.filter((p) => !sites.some((s) => s.url === p.url)));
  sites.sort((a, b) => a.url.localeCompare(b.url));
  const summary = summarize(sites);
  if (!one) writeJson("webmcp.json", { at: new Date().toISOString(), summary, sites });
  console.log(JSON.stringify(one ? sites[0] : summary, null, 2));
}

async function a11yOne(browser, url) {
  const ctx = await browser.newContext({ userAgent: "Rayo WebMCP census (+https://akshit9162.github.io/rayo/)" });
  await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  const site = { url, ok: false, error: null, tools: [], forms: [], lang: null, ax: [] };
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(1_500);
    const calls = await page.evaluate(() => window.__webmcpCensus?.calls ?? []);
    const forms = await page.evaluate(DECLARATIVE).catch(() => []);
    site.tools = normalize(calls, forms).map(({ api, name, title, description }) => ({ api, name, title, description }));
    site.forms = await page.evaluate(DECLARATIVE_A11Y).catch(() => []);
    site.lang = await page.evaluate(() => document.documentElement.getAttribute("lang"));
    const cdp = await ctx.newCDPSession(page);
    const { nodes } = await cdp.send("Accessibility.getFullAXTree");
    site.ax = nodes.map((n) => ({ ignored: !!n.ignored, role: { value: n.role?.value }, name: { value: n.name?.value ?? "" } }))
      .filter((n) => !n.ignored && n.role.value && n.role.value !== "none" && n.role.value !== "generic" && n.role.value !== "StaticText" && n.role.value !== "InlineTextBox");
    site.ok = true;
  } catch (e) {
    site.error = String(e.message).split("\n")[0].slice(0, 200);
  } finally {
    await ctx.close().catch(() => {});
  }
  return site;
}

async function a11y() {
  const { chromium: pw } = await import("playwright-core");
  const one = opt("--url");
  const census = readJson("webmcp.json", { sites: [] });
  const urls = one ? [one] : census.sites.filter((s) => s.ok && s.tools.length).map((s) => s.finalUrl || s.url);
  const todo = urls.slice(0, Number(opt("--limit", Infinity)));
  const browser = await pw.launch({ executablePath: chromium(), headless: true });
  const sites = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) {
      const url = todo[i++];
      const r = await a11yOne(browser, url);
      sites.push(r);
      log(`${sites.length}/${todo.length} ${r.ok ? `${r.tools.length} tools, ${r.ax.length} ax nodes` : `error ${r.error}`}  ${url}`);
    }
  }));
  await browser.close();
  sites.sort((a, b) => a.url.localeCompare(b.url));
  // Sites whose tools did not register this time are left out of the measures.
  const rows = sites.filter((s) => s.ok && s.tools.length).map(measure);
  const summary = summarizeA11y(rows);
  if (!one) writeJson("webmcp-a11y.json", { at: new Date().toISOString(), summary, rows, sites });
  console.log(JSON.stringify(one ? { row: rows[0], site: sites[0] } : summary, null, 2));
}

const cmd = args[0];
if (cmd === "discover") await discover();
else if (cmd === "scan") await scan();
else if (cmd === "a11y") await a11y();
else if (cmd === "export") {
  const census = readJson("webmcp.json");
  // The census stays local; without it an export would replace the public list with an empty one.
  if (!census?.sites?.length) { log("data/webmcp.json is missing or empty: run scan first"); process.exit(1); }
  const dir = directory(census);
  writeJson("webmcp-directory.json", dir);
  log(`${dir.sites.length} sites, ${dir.sites.reduce((n, s) => n + s.tools.length, 0)} tools -> data/webmcp-directory.json`);
} else { log("usage: node bin/webmcp-census.mjs discover|scan|a11y|export [--max N] [--limit N] [--url U]"); process.exit(2); }
