import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { atomFeed, diffIndex, feedName, mergeChanges } from "../src/changes.mjs";

const pass = (ids, fail = []) => ["manifest", "definition", "cors", "integrity", "safety"].map((id) => ({ id, pass: !fail.includes(id), detail: fail.includes(id) ? `${id} broke` : "ok" })).filter((c) => ids || c);
const net = (url, name, fail = []) => ({ url, name, site: url.replace(/[^/]*$/, ""), checks: pass(true, fail) });
const idx = (date, networks, misses = []) => ({ generatedAt: `${date}T03:00:00Z`, networks, misses });

test("a manifest that moves on the same origin is a move, not a drop and an add", () => {
  const prev = idx("2026-12-01", [net("https://w.example/plugin/v1/widget", "widget")]);
  const next = idx("2026-12-02", [net("https://w.example/widget", "widget")]);
  const ev = diffIndex(prev, next);
  assert.deepEqual(ev.map((e) => e.kind), ["moved"]);
  assert.match(ev[0].detail, /now at https:\/\/w\.example\/widget/);
});

test("drops say why, new networks are added, and required checks report breaking and fixing", () => {
  const prev = idx("2026-12-01", [net("https://a.example/x", "x"), net("https://b.example/y", "y"), net("https://c.example/z", "z", ["cors"])]);
  const next = idx("2026-12-02", [net("https://b.example/y", "y", ["safety"]), net("https://c.example/z", "z"), net("https://d.example/n", "n")],
    [{ base: "https://a.example/", status: 404, error: "HTTP 404" }]);
  const ev = diffIndex(prev, next);
  assert.deepEqual(ev.map((e) => `${e.origin} ${e.kind}`), ["https://a.example dropped", "https://b.example check-failed", "https://c.example check-fixed", "https://d.example added"]);
  assert.match(ev[0].detail, /HTTP 404/);
});

test("history keeps 90 days, newest first, and a rerun of the same day adds nothing", () => {
  const old = { date: "2026-08-01", origin: "https://a.example", kind: "added", network: "https://a.example/x", detail: "" };
  const today = { date: "2026-12-02", origin: "https://b.example", kind: "added", network: "https://b.example/y", detail: "" };
  const once = mergeChanges([old], [today]);
  assert.deepEqual(once, [today]);
  assert.deepEqual(mergeChanges(once, [today]), once);
});

test("feeds escape text and do not change while a site is quiet", () => {
  const e = { date: "2026-12-02", origin: "https://a.example", kind: "check-failed", network: "https://a.example/x", detail: "cors: <none> & more" };
  const f = atomFeed([e], { title: "t", selfUrl: "https://r.example/feeds/a.example.xml", siteUrl: "https://a.example" });
  assert.match(f, /cors: &lt;none&gt; &amp; more/);
  assert.match(f, /<updated>2026-12-02T00:00:00Z<\/updated>/);
  assert.equal(feedName("https://a.example:8443"), "a.example-8443.xml");
});

test("a feed drops characters XML cannot hold and links only to http(s)", () => {
  const e = { date: "2026-12-02", origin: "https://a.example", kind: "added", network: "javascript:alert(1)", detail: "a\u0001\u000b\ud800b\tc \u{1f355}" };
  const feed = atomFeed([e], { title: "t", selfUrl: "https://r.example/a.xml", siteUrl: e.origin });
  assert.match(feed, /<summary>ab\tc \u{1f355}<\/summary>/u);
  assert.doesNotMatch(feed, /href="javascript:/);
});

test("a host too long for a feed file name gets no feed of its own, and the others are still written", () => {
  const dir = mkdtempSync(join(tmpdir(), "rayo-changes-"));
  try {
    for (const d of ["bin/changes.mjs", "src"]) cpSync(fileURLToPath(new URL(`../${d}`, import.meta.url)), join(dir, d), { recursive: true });
    mkdirSync(join(dir, "data"));
    const long = `https://${["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(57), "com"].join(".")}`;
    writeFileSync(join(dir, "previous.json"), JSON.stringify(idx("2026-12-01", [])));
    writeFileSync(join(dir, "data/index.json"), JSON.stringify(idx("2026-12-02", [net(`${long}/x`, "x"), net("https://z.example/y", "y")])));
    execFileSync(process.execPath, [join(dir, "bin/changes.mjs"), "--previous", join(dir, "previous.json")], { stdio: "pipe" });
    assert.deepEqual(readdirSync(join(dir, "site/feeds")).sort(), ["all.xml", "z.example.xml"]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
