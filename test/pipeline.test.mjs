import { test } from "node:test";
import assert from "node:assert/strict";
import { crawl } from "../src/crawl.mjs";
import { bridgeAnswers } from "../src/visit.mjs";
import { buildIndex, pagerank } from "../src/rank.mjs";
import { prepare, search, tokenize } from "../src/search.mjs";

// A tiny fake web: a pizza site and a tour site that link to each other, a guesthouse that
// the tour site links to, and a spam site whose description repeats the query words.
function site({ name, front, desc, refs = [], cors = "*", bridge = null, peers = [], cannot = "" }) {
  return {
    manifest: {
      brand: name, llm_router: { base_url: "https://r.example" }, allowed_peers: peers,
      networks: [{ name, front_man: front, hocon: `./${name}.network.json`, description: desc }],
      ...(bridge ? { actions: { bridge: "./bridge/action-bridge.html", agentTools: ["x"] } } : {}),
    },
    network: {
      metadata: { description: desc },
      commondefs: { replacement_strings: { rules: cannot } },
      tools: [{ name: front, function: { description: desc }, tools: refs }],
    },
    cors, bridge,
  };
}

const WEB = {
  "https://pizza.example/": site({ name: "pizza", front: "p", desc: "Order pizza for pickup in Marrow Point", refs: ["https://tours.example/boats"],
    bridge: `callerOrigins: ["*"], name: "get_menu", effect: "read"\n name: "place_order", effect: "irreversible"`, cannot: "This site cannot take payment." }),
  "https://tours.example/": site({ name: "boats", front: "t", desc: "Boat trips and harbor tours in Marrow Point", refs: ["https://pizza.example/pizza", "https://guest.example/rooms"] }),
  "https://guest.example/": site({ name: "rooms", front: "g", desc: "Rooms at a guesthouse near the harbor", refs: ["https://tours.example/boats"] }),
  "https://spam.example/": site({ name: "spam", front: "s", desc: "Best boat trip boat trip boat tours book boat trip now", cors: null }),
};

function fakeFetcher(url) {
  const u = new URL(url);
  const base = `${u.origin}/`;
  const s = WEB[base];
  const ok = (json, text) => ({ ok: true, status: 200, finalUrl: url, cors: s.cors, json, text: text ?? JSON.stringify(json) });
  if (!s) return { ok: false, status: 404, finalUrl: url };
  if (u.pathname === "/agent-manifest.json") return ok(s.manifest);
  if (u.pathname.endsWith(".network.json")) return ok(s.network);
  if (u.pathname === "/bridge/agent-manifest.json" && s.bridge) return ok({ actions: { module: "./bridge-actions.js" } });
  if (u.pathname === "/bridge/bridge-actions.js" && s.bridge) return { ...ok(null, s.bridge), json: null };
  return { ok: false, status: 404, finalUrl: url };
}

async function run() {
  const result = await crawl({
    seeds: [{ base: "https://pizza.example/", source: "list" }, { base: "https://spam.example/", source: "list" }, { base: "http://localhost/", source: "list" }],
    fetcher: async (u) => fakeFetcher(u),
  });
  return { result, index: buildIndex(result, { now: new Date("2026-11-20T00:00:00Z") }) };
}

test("crawl follows agent links to sites nobody seeded", async () => {
  const { result } = await run();
  assert.deepEqual(result.sites.map((s) => s.base).sort(), [
    "https://guest.example/", "https://pizza.example/", "https://spam.example/", "https://tours.example/",
  ]);
  assert.ok(result.sites.find((s) => s.base === "https://guest.example/").sources[0].startsWith("link:"));
});

test("one manifest served under several paths is one site", async () => {
  const manifest = WEB["https://guest.example/"].manifest;
  const result = await crawl({
    seeds: [{ base: "https://twin.example/", source: "a" }, { base: "https://twin.example/agents/", source: "b" }],
    fetcher: async (url) => ({ ok: url.endsWith("agent-manifest.json"), status: 200, finalUrl: url, json: manifest, text: JSON.stringify(manifest) }),
    concurrency: 1,
  });
  assert.equal(result.sites.length, 1);
  assert.deepEqual(result.sites[0].sources, ["a", "b"]);
});

test("bridge source gives shared reads, writes and public callers", async () => {
  const { index } = await run();
  const pizza = index.networks.find((n) => n.name === "pizza");
  assert.equal(pizza.signals.acts, 1);
  assert.equal(pizza.signals.live, 1);
  assert.equal(pizza.signals.honest, 1);
});

test("a bridge answers when its scripts speak the runtime's protocol, and is unknown when they cannot all be read", async () => {
  const at = (files) => (url) => {
    const text = files[new URL(url).pathname];
    return Promise.resolve(text === undefined ? { ok: false, status: 404, finalUrl: url } : { ok: true, status: 200, finalUrl: url, text });
  };
  const page = (src) => `<script type="module" src="${src}"></script>`;
  const answers = (files) => bridgeAnswers("https://a.example/bridge/b.html", at(files));
  const transport = `const protocol = "nsdeploy-actions-v1";`;
  assert.equal(await answers({ "/bridge/b.html": page("../runtime/x.js"), "/runtime/x.js": `import { y } from "./y.js";`, "/runtime/y.js": transport }), true);
  assert.equal(await answers({ "/bridge/b.html": page("../x.js"), "/x.js": `addEventListener("message", (e) => e.data.type === "ping");` }), false);
  assert.equal(await answers({ "/bridge/b.html": page("../missing.js") }), null);
  assert.equal(await answers({ "/bridge/b.html": `<script type="module">import { setup } from "some-package";</script>` }), null);
  assert.equal(await answers({}), null);
});

test("evidence beats keyword stuffing", async () => {
  const { index } = await run();
  const hits = search(prepare(index), "boat trip in Marrow Point");
  assert.equal(hits[0].url, "https://tours.example/boats");
  assert.ok(hits.findIndex((h) => h.url.includes("spam")) > 0);
  assert.ok(hits[0].why.checks.some((c) => c.startsWith("✓ cors")));
  assert.deepEqual(hits[0].why.linkedFrom.sort(), ["https://guest.example/", "https://pizza.example/"]);
});

test("action queries prefer sites that can act", async () => {
  const { index } = await run();
  const [top] = search(prepare(index), "order food in Marrow Point");
  assert.equal(top.url, "https://pizza.example/pizza");
  assert.equal(top.why.canAct, true);
});

test("pagerank sums to one and favours linked nodes", () => {
  const g = new Map([["a", new Set(["c"])], ["b", new Set(["c"])]]);
  const pr = pagerank(["a", "b", "c"], g);
  assert.ok(Math.abs(pr.a + pr.b + pr.c - 1) < 1e-9);
  assert.ok(pr.c > pr.a);
});

test("tokenize stems and drops stop words", () => {
  assert.deepEqual(tokenize("Booking the boats!"), ["book", "boat"]);
  assert.deepEqual(tokenize("but why was it booked"), ["book"]);
  // Forms of one word meet on one stem, whatever the stem looks like.
  for (const forms of ["slides slide", "classes class", "stories story", "running run runs", "declined decline declines", "stopped stop"]) {
    assert.equal(new Set(tokenize(forms)).size, 1, forms);
  }
});

test("words after not, no or without push those sites down", () => {
  const net = (url, description) => ({
    url, brand: url, name: url, description, sampleQueries: [], cannotDo: [], agents: [], siteActions: [], sharedActions: [],
    tags: [], checks: [], signals: { acts: 0 }, score: 0.5, inbound: [],
  });
  const prepared = prepare({ networks: [
    net("https://pizza.example/", "Pizza and cake, baked to order"),
    net("https://bakery.example/", "Cake for birthdays"),
  ] });
  assert.equal(search(prepared, "cake but not pizza")[0].url, "https://bakery.example/");
  assert.equal(search(prepared, "cake without pizza")[0].url, "https://bakery.example/");
});

test("a sample query the site turns down does not make it a match", () => {
  const net = (url, brand, description, sampleQueries, cannotDo) => ({
    url, brand, name: brand, description, sampleQueries, cannotDo, agents: [], siteActions: [], sharedActions: [],
    tags: [], checks: [], signals: { acts: 0 }, score: 0.5, inbound: [],
  });
  const index = { networks: [
    net("https://shot.example/shop", "shots", "Collagen shots delivered in Hyderabad", ["Can you also send flowers with my order?"],
      ["For something this shop does not sell, such as flowers, ask the search engine."]),
    net("https://bakery.example/cakes", "cakes", "Cakes and pastries in Hyderabad", ["Do you have eggless cakes?"], []),
  ] };
  const prepared = prepare(index);
  assert.deepEqual(search(prepared, "flowers"), []);
  assert.equal(search(prepared, "collagen shots")[0].url, "https://shot.example/shop");
});

test("the index carries each network's track record, and a record of failures lowers its score", async () => {
  const { result, index } = await run();
  const url = index.networks[0].url;
  const days = { "2026-11-17": 0, "2026-11-18": 0, "2026-11-19": 0 };
  const bad = buildIndex(result, { now: new Date("2026-11-20T00:00:00Z"), history: { days: { [url]: days } } });
  const before = index.networks.find((n) => n.url === url);
  const after = bad.networks.find((n) => n.url === url);
  assert.equal(before.signals.record, null, "one day is too little history");
  assert.equal(before.record.text, "seen on 1 crawl day so far");
  assert.equal(after.signals.record, 0.25);
  assert.match(after.record.text, /^passed 1 of the last 4 crawl days, passing since 2026-11-20/);
  assert.ok(after.score < before.score);
});

const fakeGet = (files) => async (url) => (url in files
  ? { ok: true, status: 200, finalUrl: url, json: files[url], text: JSON.stringify(files[url]) }
  : { ok: false, status: 404, finalUrl: url });
const oneNet = (base) => ({
  [`${base}agent-manifest.json`]: { llm_router: {}, networks: [{ name: "n", front_man: "f", hocon: "n.json" }] },
  [`${base}n.json`]: { tools: [{ name: "f" }] },
});
const seedsFor = (...bases) => bases.map((base) => ({ base, source: "list" }));

test("a site that breaks the reader is a miss, and the other sites are still crawled", async () => {
  const good = "https://good.example/", evil = "https://evil.example/";
  const files = { ...oneNet(good), ...oneNet(evil) };
  files[`${evil}agent-manifest.json`].actions = { bridge: "b.html" };
  files[`${evil}b.html`] = {};
  files[`${evil}agent-manifest.json`].networks[0].front_man = { toString: 1 };
  const previous = { sites: [{ base: evil, networks: [], sources: [] }], edges: [] };
  const r = await crawl({ seeds: seedsFor(good, evil), fetcher: fakeGet(files), previous });
  assert.deepEqual(r.sites.map((s) => s.base), [good]);
  assert.deepEqual(r.misses.map((m) => [m.base, m.status]), [[evil, 200]]);
  assert.match(r.misses[0].error, /^unreadable: /);
});

test("a copy on a shared host does not replace the original", async () => {
  for (const host of ["cdn.jsdelivr.net", "raw.githubusercontent.com", "storage.googleapis.com"]) {
    const bases = [`https://${host}/attacker/copy/`, `https://${host}/victim/site/`];
    const r = await crawl({ seeds: seedsFor(...bases), fetcher: fakeGet({ ...oneNet(bases[0]), ...oneNet(bases[1]) }) });
    assert.deepEqual(r.sites.map((s) => s.base), bases);
  }
});

// One network whose text is the same template with a different name filled in.
const templated = (base, who) => {
  const files = oneNet(base);
  const text = `Ask ${who}'s agent what ${who} takes on, when ${who} can start and what a piece of work costs. Quote from the published rates, never invent a price, and book nothing. Answer in plain words, say which dates are free this month, link the portfolio and contract terms, and hand the visitor to a human for anything unusual.`;
  files[`${base}n.json`] = { metadata: { description: text }, tools: [{ name: "f", function: { description: text }, instructions: text }] };
  return files;
};
const originalCheck = (index, base) => index.networks.find((n) => n.site === base).checks.find((c) => c.id === "original");

test("sites on one domain are one owner, so not copies of each other", async () => {
  const bases = ["https://guild.example/", "https://ann.guild.example/", "https://bo.guild.example/"];
  const files = { ...oneNet(bases[0]), ...templated(bases[1], "Ann"), ...templated(bases[2], "Bo") };
  const index = buildIndex(await crawl({ seeds: seedsFor(...bases), fetcher: fakeGet(files) }));
  for (const base of bases.slice(1)) assert.equal(originalCheck(index, base).pass, true, base);
});

test("a near-copy is caught across owners on a shared suffix or a path-shared host", async () => {
  for (const bases of [
    ["https://ann.pages.dev/", "https://bo.pages.dev/"],
    ["https://cdn.jsdelivr.net/ann/site/", "https://cdn.jsdelivr.net/bo/site/"],
    ["https://raw.githubusercontent.com/ann/site/main/", "https://raw.githubusercontent.com/bo/site/main/"],
    ["https://d1.cloudfront.net/", "https://d2.cloudfront.net/"],
  ]) {
    const files = { ...templated(bases[0], "Ann"), ...templated(bases[1], "Bo") };
    const index = buildIndex(await crawl({ seeds: seedsFor(...bases), fetcher: fakeGet(files) }));
    assert.deepEqual(bases.map((b) => originalCheck(index, b).pass).sort(), [false, true], bases[0]);
  }
});

test("one GitHub account's repos on a raw host are one owner", async () => {
  const bases = ["https://raw.githubusercontent.com/ann/one/main/", "https://raw.githubusercontent.com/Ann/two/main/"];
  const files = { ...templated(bases[0], "Ann"), ...templated(bases[1], "Bo") };
  const index = buildIndex(await crawl({ seeds: seedsFor(...bases), fetcher: fakeGet(files) }));
  for (const base of bases) assert.equal(originalCheck(index, base).pass, true, base);
});

test("one site cannot fill the index file or queue thousands of sites", async () => {
  const good = "https://good.example/", big = "https://big.example/", wide = "https://wide.example/";
  const files = { ...oneNet(good), ...oneNet(big), ...oneNet(wide) };
  files[`${big}agent-manifest.json`].networks[0].name = "n".repeat(250_000);
  files[`${wide}agent-manifest.json`].allowed_peers = Array.from({ length: 1000 }, (_, i) => `https://h${i}.example/`);
  const r = await crawl({ seeds: seedsFor(good, big, wide), fetcher: fakeGet(files), retry: { attempts: 1 } });
  assert.deepEqual(r.sites.map((s) => s.base), [good, wide]);
  assert.match(r.misses.find((m) => m.base === big).error, /too much/);
  assert.equal(r.misses.length, 101);
});

test("a site that uses up its time budget is not fetched from again", async () => {
  const base = "https://slow.example/";
  const asked = [];
  const manifest = { networks: [{ name: "n", front_man: "a", hocon: "n.json" }] };
  const { sites } = await crawl({
    seeds: [{ base, source: "a" }],
    siteBudgetMs: 20,
    fetcher: async (url) => {
      asked.push(url);
      await new Promise((r) => setTimeout(r, 40));
      return { ok: true, status: 200, finalUrl: url, json: manifest, text: JSON.stringify(manifest) };
    },
  });
  assert.deepEqual(asked, [base + "agent-manifest.json"]);
  assert.match(sites[0].networks[0].problems.join(), /the site took too long/);
});
