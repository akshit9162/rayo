import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareRuntime, readRuntime, signature } from "../src/runtime.mjs";

const table = JSON.parse(readFileSync(new URL("../data/runtime-fixes.json", import.meta.url), "utf8"));
const copy = (file, fixes) => [...table.baseline[file], ...fixes.flatMap((f) => f.lines)].join("\n");
const llm = table.fixes.filter((f) => f.file === "llm.js");

test("a signature is the code a fix added that upstream still has", () => {
  const added = ["  const kept = cleanTheReply(text);", "const droppedLater = somethingElse();", "// a comment that is long enough", "}"];
  assert.deepEqual(signature({ added, before: "}", head: "const kept = cleanTheReply(text);\n}" }), ["const kept = cleanTheReply(text);"]);
});

test("every saved fix has something to look for", () => {
  for (const f of table.fixes) assert.ok(f.lines.length, f.commit);
});

test("an old copy lacks the fixes and a current one has them", () => {
  assert.deepEqual(compareRuntime(table, { "llm.js": copy("llm.js", []) }).missing, llm.map((f) => f.commit));
  assert.deepEqual(compareRuntime(table, { "llm.js": copy("llm.js", llm) }).present, llm.map((f) => f.commit));
});

test("an absent or rewritten file is unknown, not missing", () => {
  const result = compareRuntime(table, { "llm.js": "export const minified=1" });
  assert.equal(result.unknown.length, table.fixes.length);
  assert.deepEqual(result.missing, []);
});

test("a site that answers every path with its home page has no runtime", async () => {
  assert.equal(await readRuntime("https://a.example/", table, async () => ({ ok: true, text: "<!doctype html>" })), null);
});
