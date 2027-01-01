import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  splitNetworkUrl, normalizeBase, isCrawlable, parseManifest, parseNetwork, parseLinks,
  parseBridgeActions, relativeImports,
} from "../src/parse.mjs";

const fx = (p) => readFileSync(new URL(`./fixtures/pizza/${p}`, import.meta.url), "utf8");
const BASE = "https://pizza.example/site/";

test("network URL splits into site base and name", () => {
  assert.deepEqual(splitNetworkUrl("https://peer.example/agents/transit?x=1"), {
    base: "https://peer.example/agents/", name: "transit",
  });
  assert.equal(normalizeBase("https://a.example/x"), "https://a.example/x/");
});

test("only public HTTPS URLs are crawlable", () => {
  assert.equal(isCrawlable("https://a.example/n"), true);
  assert.equal(isCrawlable("http://a.example/n"), false);
  assert.equal(isCrawlable("https://localhost/n"), false);
  assert.equal(isCrawlable("not a url"), false);
});

test("manifest: networks resolve against the base", () => {
  const m = parseManifest(JSON.parse(fx("agent-manifest.json")), BASE);
  assert.equal(m.networks.length, 1);
  const [n] = m.networks;
  assert.equal(n.name, "little_oven_pizza");
  assert.equal(n.url, "https://pizza.example/site/little_oven_pizza");
  assert.equal(n.hoconUrl, "https://pizza.example/site/little_oven_pizza.network.json");
  assert.equal(n.frontMan, "little_oven_assistant");
  assert.ok(n.sampleQueries.length > 3);
  assert.equal(m.peerMode, "closed");
  assert.equal(m.actions.bridge, "https://pizza.example/site/bridge/action-bridge.html");
  assert.ok(m.actions.agentTools.includes("place_order"));
  assert.deepEqual(m.problems, []);
});

test("manifest: missing fields are reported, not thrown", () => {
  const m = parseManifest({ networks: [{ name: "x" }] }, BASE);
  assert.ok(m.problems.some((p) => p.includes("front_man")));
  assert.ok(m.problems.some((p) => p.includes("llm_router")));
  assert.deepEqual(parseManifest(null, BASE).networks, []);
});

test("network: agents, peer links and cannot-do text", () => {
  const n = parseNetwork(JSON.parse(fx("little_oven_pizza.network.json")), "little_oven_assistant");
  assert.deepEqual(n.problems, []);
  assert.ok(n.agents.some((a) => a.name === "little_oven_assistant" && a.description));
  assert.ok(n.externalRefs.includes("http://localhost:8081/marrow_point_harbor_tours"));
  assert.ok(n.cannotDo.some((s) => /cannot take payment/.test(s)));
});

test("network: undefined front agent and duplicates are problems", () => {
  const n = parseNetwork({ tools: [{ name: "a", tools: ["b", "https://p.example/n", { url: "https://m.example/mcp" }] }, { name: "a" }] }, "z");
  assert.ok(n.problems.some((p) => p.includes("duplicate agent a")));
  assert.ok(n.problems.some((p) => p.includes("front agent z")));
  assert.deepEqual(n.symbolicRefs, ["b"]);
  assert.deepEqual(n.mcp, ["https://m.example/mcp"]);
});

test("links.json bindings", () => {
  const json = { version: 1, networks: { a: { transit: "https://peer.example/agents/transit" }, b: {} } };
  assert.deepEqual(parseLinks(json, "a"), ["https://peer.example/agents/transit"]);
  assert.deepEqual(parseLinks(json), ["https://peer.example/agents/transit"]);
});

test("bridge actions are read from source text, including imported modules", () => {
  const bridge = fx("bridge/bridge-actions.js");
  const imports = relativeImports(bridge, "https://pizza.example/site/bridge/bridge-actions.js");
  assert.ok(imports.includes("https://pizza.example/site/bridge/order-window.js"));
  const b = parseBridgeActions([bridge, fx("bridge/order-window.js")]);
  assert.deepEqual(b.actions.map((a) => [a.name, a.effect]).sort(), [
    ["get_restaurant_state", "read"], ["place_order", "irreversible"],
  ]);
  assert.equal(b.publicCallers, false);
  // The runtime throws on a string and the bridge never starts; in a comment it means nothing.
  assert.equal(parseBridgeActions(['{ name: "s", effect: "read", callerOrigins: "*" }']).badCallers, true);
  assert.equal(parseBridgeActions(['// callerOrigins: "*"\n{ name: "s", effect: "read", callerOrigins: ["*"] }']).badCallers, undefined);
  assert.equal(parseBridgeActions(['callerOrigins: ["*"], name: "s", effect: "read"']).publicCallers, true);
  assert.equal(parseBridgeActions(['const EVERY_SITE = ["*"];\n{ name: "s", effect: "read", callerOrigins: EVERY_SITE }']).publicCallers, true);
  assert.equal(parseBridgeActions(['const CALLERS = ["*"];\n{ name: "s", effect: "read", callerOrigins: CALLERS }']).publicCallers, true);
  assert.equal(parseBridgeActions(['const EVERY_SITE = ["*"];\n{ name: "s", effect: "read", callerOrigins: OWN_SITES }']).publicCallers, false);
  const template = 'class BridgeActions {\n  static CALLERS = ["https://partner.example"];\n  static EVERY_SITE = ["*"];\n';
  assert.equal(parseBridgeActions([template + '{ name: "s", effect: "read", callerOrigins: BridgeActions.EVERY_SITE } }']).publicCallers, true);
  assert.equal(parseBridgeActions([template + '{ name: "s", effect: "read", callerOrigins: BridgeActions.CALLERS } }']).publicCallers, false);
  assert.equal(parseBridgeActions(['{ name: "s", effect: "read", callerOrigins: isPublicRead ? ["*"] : [new URL(import.meta.url).origin] }']).publicCallers, true);
  assert.equal(parseBridgeActions(['const ANY = ["*"];\n{ name: "s", effect: "read", callerOrigins: open ? PARTNERS : ANY }']).publicCallers, true);
  assert.equal(parseBridgeActions(['{ name: "s", effect: "read", callerOrigins: open ? PARTNERS : [] }']).publicCallers, false);
  assert.deepEqual(parseBridgeActions(['const rule = { name: "FIFO" };\n{ name: "get_graph", effect: "read" }']).actions, [{ name: "get_graph", effect: "read" }]);
});

test("bridge actions built by a helper are read from the helper's calls", () => {
  const names = (b) => b.actions.map((a) => [a.name, a.effect]).sort();
  // Minified, as a bundler serves it: the name is the helper's first parameter.
  const minified = 'var V=["*"],z=(r,e,n,t)=>({name:r,description:e,effect:"read",availability:"bridge",callerOrigins:V,inputSchema:n,execute:t}),'
    + 'G=r=>{r.register(z("list_questions","List.",{},Z)),r.register(z("weigh_levels","Weigh.",{},t0))};';
  const b = parseBridgeActions([minified]);
  assert.deepEqual(names(b), [["list_questions", "read"], ["weigh_levels", "read"]]);
  assert.equal(b.publicCallers, true);
  // Unminified, with the name passed through shorthand.
  const source = 'const EVERY_SITE = ["*"];\nconst shared = (name, description, execute) => ({ name, description, effect: "read", callerOrigins: EVERY_SITE, execute });\n'
    + 'actions.register(shared("list_questions", "List.", list));';
  assert.deepEqual(names(parseBridgeActions([source])), [["list_questions", "read"]]);
  // A helper that changes things is credited as such, so its actions never pass as reads.
  const writes = parseBridgeActions(['function act(name, run) { return { name, effect: "write", execute: run }; }\nregister(act("send_order", go));']);
  assert.deepEqual(names(writes), [["send_order", "write"]]);
  assert.equal(writes.unread, undefined);
  // A helper whose effect comes from the caller is not guessed.
  assert.deepEqual(parseBridgeActions(['const a = (name, effect) => ({ name, effect });\nregister(a("x", "read"));']).actions, []);
});

test("submitted seeds: one https URL per line, comments and other schemes skipped", async () => {
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { seedsFromFile } = await import("../src/seeds.mjs");
  const file = join(mkdtempSync(join(tmpdir(), "rayo-")), "seeds.txt");
  writeFileSync(file, "# a comment\nhttps://shop.example/\nhttps://other.example/agent/net.network.json # inline\nhttp://plain.example/\n\n");
  assert.deepEqual(seedsFromFile(file), [
    { base: "https://shop.example/", source: "submitted" },
    { base: "https://other.example/agent/", source: "submitted" },
  ]);
  assert.deepEqual(seedsFromFile(join(tmpdir(), "rayo-missing-seeds.txt")), []);
});

test("a network whose agent lists an undefined tool is refused, as the runtime refuses it; a link slot is fine", () => {
  const net = { tools: [{ name: "front", tools: ["website_read", "/partner", "https://a.example/x", "slot"] }, { name: "website_read", toolbox: "website_read" }], link_slots: { slot: "A partner" } };
  assert.deepEqual(parseNetwork(net, "front").problems, []);
  const broken = parseNetwork({ ...net, tools: net.tools.slice(0, 1) }, "front");
  assert.match(broken.problems[0], /refuses to run it: agents list website_read,/);
});

test("manifest: a name that leaves the site's folder is skipped, and at most 100 networks are read", () => {
  const net = (name) => ({ name, front_man: "f", hocon: "n.json" });
  const bad = ["https://victim.example/n", "//victim.example/n", "../n", "/n", "rag:v2", "javascript:alert(1)", "http://[", ".", 5, { toString: 1 }];
  const m = parseManifest({ llm_router: {}, networks: [...bad, "<network_name>"].map(net) }, BASE);
  assert.deepEqual(m.networks.map((n) => n.name), ["<network_name>"]);
  assert.equal(m.problems.length, bad.length);
  const many = parseManifest({ llm_router: {}, networks: Array.from({ length: 101 }, (_, i) => net(`n${i}`)) }, BASE);
  assert.equal(many.networks.length, 100);
  assert.match(many.problems[0], /lists 101 networks/);
});

test("hostile text of 200 KB is read in under 2 s", () => {
  const start = performance.now();
  for (const unit of ["a", " ", "import ", "callerOrigins:?", 'name:"a" ', "x=[ ", "{", "\n"]) {
    const text = unit.repeat(Math.ceil(200_000 / unit.length));
    parseBridgeActions([text]);
    relativeImports(text, "https://a.example/b.js");
  }
  assert.ok(performance.now() - start < 2000);
});

test("a choice of callers padded with spaces or question marks is read in linear time", () => {
  const pad = " ".repeat(300);
  const start = performance.now();
  for (const unit of [`callerOrigins:${pad}?${pad}${"a".repeat(300)}`, `callerOrigins:${pad}${"?".repeat(300)}\n;`, 'xname:"a"', "callerOrigins:?:", "effect:", "(/", '"\\']) {
    parseBridgeActions([unit.repeat(Math.ceil(200_000 / unit.length))]);
  }
  assert.ok(performance.now() - start < 2000);
  assert.equal(parseBridgeActions(['const ANY = ["*"];\n{ name: "s", effect: "read", callerOrigins: open ? ANY : other?.sites }']).publicCallers, true);
});

test("an effect that is not one plain word marks the bridge unread; variables and schemas do not", () => {
  const action = (e) => `export const a = [{ name: "book", description: "d", ${e}, callerOrigins: ["*"] }];`;
  for (const source of [...['effect: LIVE ? "write" : "read"', 'effect: LIVE\n ? "write"\n : "read"', 'effect: /* c */ "write"', '["effect"]: "write"', 'effect: ("write")'].map(action),
    'class A { name = "book"; effect = "write"; }', 'class A {\n  name = "book"\n  effect = "write"\n}', 'a.effect = "write";', 'a["effect"] = "irreversible";']) {
    assert.equal(parseBridgeActions([source]).unread, true, source);
  }
  for (const source of [...["effect: WRITE", "effect: action.effect", 'effect: "read"', 'effect: { type: "string", enum: ["read", "write"] }', '// effect: LIVE ? "write" : "read"\n effect: "read"'].map(action),
    'const effect = form.x === "read" ? "read" : "write";', 'const { name, effect = "write", callerOrigins = [] } = d;', 'function f({ effect = "write" }) {}', 'const say = "sets effect: either \'read\' or \'write\'";']) {
    assert.equal(parseBridgeActions([source]).unread, undefined, source);
  }
});

test("a changing effect the parser cannot credit marks the bridge unread", () => {
  for (const source of ['{"name": "pay", "effect": "irreversible"}', '{ effect: "write", name: "pay" }', `{ name: "pay", description: "${"x".repeat(1300)}", effect: "write" }`, '{ name: "pay", effect: "read" }, { name: "pay", effect: "write" }']) {
    assert.equal(parseBridgeActions([source]).unread, true, source.slice(0, 60));
  }
  assert.equal(parseBridgeActions(['{ name: "pay", effect: "write" }, { name: "pay", effect: "write" }, { effect: "read", name: "x" }']).unread, undefined);
});
