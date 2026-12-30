import { test } from "node:test";
import assert from "node:assert/strict";
import { visit, readBridge, bridgeAnswers } from "../src/visit.mjs";

test("visit: an allowed peer that only hosts the site's MCP endpoint is not crawled as a site", async () => {
  const manifest = {
    brand: "Knot", llm_router: { base_url: "https://r.example" },
    networks: [],
    allowed_peers: ["https://api.knot.example", "https://partner.example"],
    agent_mcp: { available: true, url: "https://api.knot.example/api/verified/mcp" },
  };
  const get = async (url) => ({ ok: true, status: 200, json: manifest, text: JSON.stringify(manifest), finalUrl: url });
  const { edges } = await visit("https://knot.example/verified/", get, { sha256: async () => "x" });
  assert.deepEqual(edges.filter((e) => e.kind === "peer").map((e) => e.to), ["https://partner.example/"]);
});

const at = (files) => async (url) => (url in files ? { ok: true, status: 200, finalUrl: url, text: files[url], json: url.endsWith(".json") ? JSON.parse(files[url]) : undefined } : { ok: false, status: 404, finalUrl: url });
const B = "https://a.example/b/";
const names = (module) => ({ [B + "agent-manifest.json"]: JSON.stringify({ actions: { module } }) });

test("readBridge: a bridge that cannot all be read is unread", async () => {
  const read = (files) => readBridge(B + "a.html", at(files));
  const module = (text) => ({ ...names("m.js"), [B + "m.js"]: text });
  const many = Array.from({ length: 7 }, (_, i) => `import "./${i}.js";`).join("\n");
  const all = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [B + i + ".js", "//"]));
  for (const files of [{}, names("m.js"), names("http://["), module('import "./gone.js";'), module('export * from "./x.js";'), module('import{a}from"./x.js";'), { ...module(many), ...all }]) {
    assert.equal((await read(files)).unread, true, JSON.stringify(files).slice(0, 100));
  }
  assert.equal((await read(module('import "./0.js";'))).unread, true);
  assert.equal((await read({ ...module('import "./0.js";'), ...all })).unread, undefined);
  assert.deepEqual(await read({ [B + "agent-manifest.json"]: "{}" }), { actions: [], publicCallers: false });
});

test("readBridge: only a module reference it cannot follow makes a bridge unread, not the word from", async () => {
  const unread = async (text) => (await readBridge(B + "a.html", at({ ...names("m.js"), [B + "m.js"]: text, [B + "x.js"]: "//" }))).unread;
  for (const text of ['const msg = "Ships from " + city;', 'const l = Array.from("abc");', `const d = "Flights from 'Delhi' only";`, '// Prices come from "our menu".', '// Reads the menu from "menu.json" once.',
    '// import notes\nfetch("./menu.json");', '/* import a from "./gone.js" */', 'const s = "call import(x) first";', 's.replace(/["\'`]/g, " from ");\nconst t = "x";', '/* c */ import a from "./x.js";', 'import {\n  a, // the "a" part\n  b,\n} from "./x.js";']) {
    assert.equal(await unread(text), undefined, text);
  }
  for (const text of ['import{a}from"./x.js"', 'export*from"./x.js"', 'export { a } from "./x.js";', 'import a from "https://b.example/x.js";', 'import "https://b.example/x.js";', 'import a from "pkg";', 'let a;import{b}from"./x.js"', 'const m = await import("./x.js");', "import(`./x.js`)", 'import /* c */ ("./x.js")']) {
    assert.equal(await unread(text), true, text);
  }
});

test("a bridge that names no module but acts from its own page is unread, with the page fetched once", async () => {
  const page = (effect) => `<script>/*nsdeploy-actions-v1*/ x = [{ name: "pay", effect: "${effect}" }]</script>`;
  const files = (effect) => ({ "https://a.example/agent-manifest.json": JSON.stringify({ networks: [], actions: { bridge: "b/a.html" } }), [B + "agent-manifest.json"]: "{}", [B + "a.html"]: page(effect) });
  const fetched = [];
  const get = (f) => async (url) => (fetched.push(url), at(f)(url));
  const { site } = await visit("https://a.example/", get(files("irreversible")), { sha256: async () => "x" });
  assert.deepEqual([site.bridge.unread, site.bridge.answers], [true, true]);
  assert.equal(fetched.filter((u) => u === B + "a.html").length, 1);
  assert.equal((await visit("https://a.example/", get(files("read")), { sha256: async () => "x" })).site.bridge.unread, undefined);
});

test("bridgeAnswers: a script with a bad URL is an unreadable script, not a failed site", async () => {
  assert.equal(await bridgeAnswers(B + "a.html", at({ [B + "a.html"]: '<script src="http://["></script>' })), null);
});

test("readBridge: an import of named bindings counts only those exports' actions", async () => {
  // Shape of tripmesh-agentic-web: the bridge imports one helper from the site's own action file,
  // which also holds the site's private actions. Only the helper comes into the bridge.
  const site = `export function getPublicDemoScope() { return { ok: true }; }
export const SITE_ACTIONS = [
  { name: "get_trip_state", effect: "read" },
  { name: "update_private_vault", effect: "write" },
];`;
  const bridge = `import { getPublicDemoScope } from '../site-actions.js';
const share=(r,name,run)=>r.register({name,effect:'read',callerOrigins:['*'],execute:run});
export function registerActions(r){share(r,'get_public_demo_scope',()=>getPublicDemoScope());}`;
  const files = { ...names("m.js"), [B + "m.js"]: bridge, "https://a.example/site-actions.js": site };
  const got = await readBridge(B + "a.html", at(files));
  assert.deepEqual(got.actions, [{ name: "get_public_demo_scope", effect: "read" }]);
  assert.equal(got.publicCallers, true);
  // Importing the list itself still counts what is in it.
  const list = `import { SITE_ACTIONS } from '../site-actions.js';
export function registerActions(r){for(const a of SITE_ACTIONS)r.register({...a,callerOrigins:['*']});}`;
  const both = await readBridge(B + "a.html", at({ ...files, [B + "m.js"]: list }));
  assert.deepEqual(both.actions.map((a) => a.name).sort(), ["get_trip_state", "update_private_vault"]);
});
