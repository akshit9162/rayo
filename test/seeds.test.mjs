import { test } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const reply = (args) => args.includes("search/code")
  ? { items: ["bad/repo", "good/site"].map((r) => ({ repository: { full_name: r }, path: "agent-manifest.json" })) }
  : { homepage: args[1] === "repos/bad/repo" ? "https://[" : "https://good.example", has_pages: false };
// seeds.mjs promisifies execFile on import, so the stand-in for gh must be in place first.
cp.execFile = Object.assign(() => {}, { [promisify.custom]: async (_cmd, args) => ({ stdout: JSON.stringify(reply(args)) }) });
syncBuiltinESMExports();
const { seedsFromFile, seedsFromGitHub } = await import("../src/seeds.mjs");

test("one unparsable repo homepage skips only that repo", async () => {
  assert.deepEqual(await seedsFromGitHub(), [{ base: "https://good.example/", source: "github:good/site" }]);
});

test("one unparsable line in the seeds file skips only that line", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rayo-seeds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "seeds.txt");
  writeFileSync(file, "https://%zz/\nhttps://good.example/\n");
  assert.deepEqual(seedsFromFile(file), [{ base: "https://good.example/", source: "submitted" }]);
});
