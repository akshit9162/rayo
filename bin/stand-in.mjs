#!/usr/bin/env node
// Run one chat turn on an agent site's page with `claude -p` standing in for the model.
// Every chat-completions request the page makes is answered by Claude Code, on your
// Claude subscription, so an end-to-end test needs no router key and spends nothing.
//
//   node bin/stand-in.mjs <site URL or built folder> --message "what can you do?"
//
// Options:
//   --message <text>      type this into the chat and send it
//   --fill <sel>=<value>  fill a field first (repeatable), e.g. --fill "#job=refund rules"
//   --click <sel>         click an element first (repeatable); with no --message this starts the turn
//   --model <id>          the stand-in model (default claude-haiku-5-5)
//   --decline <text>      decline consent cards that contain this text; others are allowed
//   --consent decline     decline every consent card, for runs nobody is watching (an event woke them)
//   --origin <https URL>  origin to serve a local folder at (default https://stand-in.example)
//   --chrome <path>       a Chrome binary (default: $CHROME_PATH, then Playwright's own Chromium)
//   --playwright <dir>    a folder whose node_modules has playwright (default: this repo, then $PLAYWRIGHT_DIR)
//   --shot <file.png>     save a screenshot of the page at the end
//   --out <file.json>     save the run: model calls, consent cards, final chat text, page errors
//   --timeout <seconds>   give up after this long (default 400)
//
// Needs `claude` on PATH, signed in. The page is driven in a real browser, so whatever it
// does with the reply (tool calls, consent cards, partner calls) really runs.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { STAND_IN_SYSTEM, parseStandIn, standInMessage, standInPrompt, standInResponse } from "../src/standin.mjs";

const args = process.argv.slice(2);
const opts = { fill: [], click: [] };
const positional = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (!a.startsWith("--")) { positional.push(a); continue; }
  const key = a.slice(2);
  const value = args[++i];
  if (value === undefined) { console.error(`${a} needs a value`); process.exit(2); }
  if (key === "fill" || key === "click") opts[key].push(value);
  else opts[key] = value;
}
const target = positional[0];
if (opts.consent && opts.consent !== "decline" && opts.consent !== "allow") { console.error("--consent is allow or decline"); process.exit(2); }
if (!target || (!opts.message && !opts.click.length)) {
  console.error('Usage: node bin/stand-in.mjs <site URL or folder> --message "..." [--fill sel=value] [--click sel] [--model id] [--decline text] [--shot file.png] [--out file.json]');
  process.exit(2);
}
const model = opts.model || "claude-haiku-5-5";
const timeoutMs = Number(opts.timeout || 400) * 1000;
const folder = /^https?:\/\//.test(target) ? null : resolve(target);
const origin = (opts.origin || "https://stand-in.example").replace(/\/$/, "");
const startUrl = folder ? `${origin}/` : target;

function loadPlaywright() {
  const bases = [opts.playwright, fileURLToPath(new URL("..", import.meta.url)), process.env.PLAYWRIGHT_DIR].filter(Boolean);
  for (const base of bases) {
    try { return createRequire(join(resolve(base), "noop.js"))("playwright"); } catch { /* try the next */ }
  }
  console.error("Playwright not found. Run `npm i --no-save playwright` here, or pass --playwright <dir with it installed>.");
  process.exit(2);
}

const workdir = mkdtempSync(join(tmpdir(), "stand-in-"));
function askOnce(prompt) {
  const argv = ["-p", "--model", model, "--system-prompt", STAND_IN_SYSTEM, "--tools", "",
    "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--output-format", "json"];
  return new Promise((ok, no) => {
    const child = execFile("claude", argv, { cwd: workdir, timeout: 170_000, maxBuffer: 1 << 24 }, (error, out) => {
      try {
        const result = JSON.parse(out);
        if (result.is_error) throw new Error(String(result.result).slice(0, 300));
        ok({ reply: parseStandIn(result.result), turns: result.num_turns });
      } catch (e) { no(error || e); }
    });
    // If claude exits before reading it all, the callback above has the real error.
    child.stdin.on("error", () => {});
    // On stdin, not in argv: Windows caps a command line at 32k characters.
    child.stdin.end(prompt);
  });
}
// With no tools, a second turn means the stand-in tried to call a function itself.
async function ask(prompt) {
  for (let tries = 1; ; tries++) {
    const answer = await askOnce(prompt);
    if (answer.turns < 2 || tries >= 3) return answer.reply;
  }
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain" };
function serveFile(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  let file = join(folder, decoded);
  // The separator matters: "/site-secret" starts with "/site" too.
  if (file !== folder && !file.startsWith(folder + sep)) return null;
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!existsSync(file)) return null;
  return { body: readFileSync(file), contentType: TYPES[extname(file)] || "application/octet-stream" };
}

const { chromium } = loadPlaywright();
const chrome = opts.chrome ?? process.env.CHROME_PATH;
const browser = await chromium.launch(chrome ? { executablePath: chrome } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 300)); });

const calls = [];
let asked = 0;
let pending = 0;
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
await page.route("**/chat/completions", async (route) => {
  if (route.request().method() !== "POST") return route.fulfill({ status: 204, headers: cors });
  pending++;
  const id = ++asked;
  const started = Date.now();
  const body = route.request().postDataJSON();
  const { system, prompt, tools } = standInPrompt(body);
  const lastTurn = body.messages.findLastIndex((m) => m.role === "assistant");
  const results = body.messages.slice(lastTurn + 1).filter((m) => m.role === "tool").map((m) => m.content);
  try {
    const reply = await ask(prompt);
    const { message, finish, dropped } = standInMessage(reply, tools, `call${id}`);
    calls.push({ id, ms: Date.now() - started, agent: system.slice(0, 80), offered: tools.map((t) => t.name), results, calls: (message.tool_calls || []).map((c) => `${c.function.name} ${c.function.arguments.slice(0, 200)}`), dropped, text: message.content ?? "" });
    console.error(`model call ${id}: ${message.tool_calls ? message.tool_calls.map((c) => c.function.name).join(", ") : "text"} (${Math.round((Date.now() - started) / 1000)} s)`);
    const response = standInResponse(message, finish, Boolean(body.stream));
    await route.fulfill({ status: 200, contentType: response.contentType, headers: cors, body: response.body });
  } catch (e) {
    calls.push({ id, error: String(e).slice(0, 300) });
    await route.fulfill({ status: 500, headers: cors, body: "stand-in failed" });
  } finally { pending--; }
});
if (folder) {
  await page.route(`${origin}/**`, async (route) => {
    const found = serveFile(new URL(route.request().url()).pathname);
    if (!found) return route.fulfill({ status: 404, body: "" });
    await route.fulfill({ status: 200, contentType: found.contentType, headers: { "access-control-allow-origin": "*" }, body: found.body });
  });
}

await page.goto(startUrl, { waitUntil: "load" });
await page.waitForSelector("#ns-input", { timeout: 30_000 });
// The widget reloads the page when a key is applied. Any key will do: the stand-in answers.
if (await page.locator("#ns-key").count()) {
  await page.evaluate(() => { const d = document.querySelector("details.ns-settings"); if (d) d.open = true; });
  await page.fill("#ns-key", "sk-stand-in");
  await Promise.all([page.waitForEvent("load", { timeout: 10_000 }).catch(() => {}), page.click("#ns-apply")]);
  await page.waitForSelector("#ns-input", { timeout: 30_000 });
}

for (const pair of opts.fill) {
  const at = pair.indexOf("=");
  await page.fill(pair.slice(0, at), pair.slice(at + 1));
}
for (const selector of opts.click) await page.click(selector);
if (opts.message) {
  await page.fill("#ns-input", opts.message);
  await page.click("#ns-send");
}

const cards = [];
const started = Date.now();
let quiet = 0;
let outcome = "timeout";
while (Date.now() - started < timeoutMs) {
  await page.waitForTimeout(1000);
  const allow = page.locator("#ns-msgs .ns-consent button[data-d=allow]").first();
  if (await allow.count() && await allow.isVisible()) {
    const card = allow.locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' ns-consent ')][1]");
    const text = (await card.innerText()).replace(/\s+/g, " ").trim();
    const decline = opts.consent === "decline" || (opts.decline && text.includes(opts.decline));
    cards.push({ text: text.slice(0, 300), decision: decline ? "decline" : "allow" });
    await card.locator(`button[data-d=${decline ? "decline" : "allow"}]`).click();
    quiet = 0;
    continue;
  }
  // An irreversible action on the site itself asks in a modal dialog: the runtime's
  // "Review actions" or the site's own ("Book this stay?"). Escape cancels any modal dialog,
  // so a decline needs no button names; an allow clicks the dialog's first button.
  const dialog = page.locator("dialog[open]").first();
  if (await dialog.count()) {
    const text = (await dialog.innerText()).replace(/\s+/g, " ").trim();
    const decline = opts.consent === "decline" || (opts.decline && text.includes(opts.decline));
    cards.push({ text: text.slice(0, 300), decision: decline ? "decline" : "allow" });
    if (decline) await page.keyboard.press("Escape");
    else await dialog.getByRole("button").first().click();
    quiet = 0;
    continue;
  }
  const active = await page.evaluate(() => document.querySelector(".ns-inputbar")?.dataset.turnActive === "true");
  if (!calls.length && Date.now() - started > 60_000) { outcome = "no model call"; break; }
  if (calls.length && !pending && !active) { if (++quiet >= 4) { outcome = "done"; break; } } else quiet = 0;
}

const chat = (await page.locator("#ns-msgs").innerText()).trim();
if (opts.shot) await page.screenshot({ path: opts.shot, fullPage: true });
const run = { target, model, outcome, seconds: Math.round((Date.now() - started) / 1000), cards, calls, chat, errors: errors.slice(0, 20) };
if (opts.out) writeFileSync(opts.out, JSON.stringify(run, null, 2) + "\n");
console.log(`${outcome} in ${run.seconds} s: ${calls.length} model calls, ${cards.length} consent cards`);
for (const c of cards) console.log(`card (${c.decision}): ${c.text}`);
console.log(`\n${chat.slice(-3000)}`);
if (errors.length) console.log(`\npage errors:\n${errors.slice(0, 5).join("\n")}`);
await browser.close();
process.exit(outcome === "done" ? 0 : 1);
