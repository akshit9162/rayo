import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkSite, siteBase } from "../src/check.mjs";

const sha256 = async (t) => createHash("sha256").update(t ?? "", "utf8").digest("hex");
const manifest = {
  brand: "Pizza", llm_router: { base_url: "https://r.example" },
  networks: [{ name: "pizza", front_man: "p", hocon: "./pizza.network.json", description: "Order pizza" }],
};
const network = {
  metadata: { description: "Order pizza" },
  commondefs: { replacement_strings: { rules: "This site cannot take payment." } },
  tools: [{ name: "p", function: { description: "Order pizza for pickup" } }],
};
const web = (files, cors = "*") => async (url) => {
  const path = new URL(url).pathname;
  if (!(path in files)) return { ok: false, status: 404, finalUrl: url, error: "HTTP 404" };
  return { ok: true, status: 200, finalUrl: url, cors, json: files[path], text: JSON.stringify(files[path]) };
};

test("a pasted page, manifest or bare host all check the same site", () => {
  assert.equal(siteBase("pizza.example"), "https://pizza.example/");
  assert.equal(siteBase("https://pizza.example/menu.html?x=1"), "https://pizza.example/");
  assert.equal(siteBase("https://pizza.example/a/agent-manifest.json"), "https://pizza.example/a/");
});

test("a conforming site has nothing it must fix, only ways to rank higher", async () => {
  const r = await checkSite("https://pizza.example/", web({ "/agent-manifest.json": manifest, "/pizza.network.json": network }), { sha256 });
  assert.equal(r.found, true);
  assert.deepEqual(r.required, []);
  assert.ok(r.improve.some((f) => f.includes("bridge")));
  assert.ok(!r.networks[0].checks.some((c) => c.id === "links"));
});

test("missing CORS and a missing manifest each say what to change", async () => {
  const noCors = await checkSite("https://pizza.example/", web({ "/agent-manifest.json": manifest, "/pizza.network.json": network }, null), { sha256 });
  assert.ok(noCors.required.some((f) => f.includes("Access-Control-Allow-Origin")));
  const gone = await checkSite("https://pizza.example/", web({}), { sha256 });
  assert.equal(gone.found, false);
  assert.match(gone.required[0], /No agent-manifest\.json at https:\/\/pizza\.example\/agent-manifest\.json/);
});

test("a long path is cut to its folder without rescanning", () => {
  const start = performance.now();
  siteBase("e.example/" + "a".repeat(200_000) + "/x");
  assert.ok(performance.now() - start < 2000);
});
