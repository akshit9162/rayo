import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { RECORDER, normalize, check, summarize, frameKind } from "../src/webmcp.mjs";

function page() {
  class Navigator {}
  const navigator = new Navigator();
  const window = { navigator };
  const ctx = vm.createContext({ window, navigator, Navigator, EventTarget, AbortSignal, Object, Array, Promise });
  vm.runInContext(RECORDER, ctx);
  return { ctx, window, navigator, log: () => JSON.parse(JSON.stringify(window.__webmcpCensus.calls)) };
}

test("webmcp: the recorder captures the spec shape and the older navigator.modelContext shape", async () => {
  const p = page();
  vm.runInContext(`
    window.toolManager.registerTool({ name: "book_table", naturalLanguageProperties: { description: "Book", inputSchema: { type: "object" }, outputSchema: {}, annotations: { consequentialHint: true } }, execute: async () => ({}) }, { exposedTo: ["https://a.example"] });
    navigator.modelContext.registerTool({ name: "get_menu", description: "Menu", inputSchema: {}, execute() {} });
    navigator.modelContext.provideContext({ tools: [{ name: "x", description: "y", execute() {} }] });
  `, p.ctx);
  const calls = p.log();
  assert.deepEqual(calls.map((c) => c.api), ["toolManager.registerTool", "modelContext.registerTool", "modelContext.provideContext"]);
  assert.equal(calls[0].args[0].execute, "[function]");
  const tools = normalize(calls);
  assert.deepEqual(tools.map((t) => [t.name, t.shape]), [["book_table", "spec"], ["get_menu", "flat"], ["x", "flat"]]);
  assert.deepEqual(tools[0].exposedTo, ["https://a.example"]);
  assert.equal(tools[0].annotations.consequentialHint, true);
});

test("webmcp: exposedToOrigins, the spec's name since webmcp#439, counts as exposure", () => {
  const p = page();
  vm.runInContext(`
    window.toolManager.registerTool({ name: "a", naturalLanguageProperties: { description: "A", inputSchema: {}, outputSchema: {} }, execute() {} }, { exposedToOrigins: ["https://b.example"] });
  `, p.ctx);
  assert.deepEqual(normalize(p.log())[0].exposedTo, ["https://b.example"]);
});

test("webmcp: the recorder captures document.modelContext.registerTool", () => {
  class Navigator {}
  class Document {}
  const navigator = new Navigator();
  const document = new Document();
  const window = { navigator, document };
  const ctx = vm.createContext({ window, navigator, document, Navigator, Document, EventTarget, AbortSignal, Object, Array, Promise });
  vm.runInContext(RECORDER, ctx);
  vm.runInContext(`document.modelContext.registerTool({ name: "quote", description: "q", execute() {} })`, ctx);
  const calls = JSON.parse(JSON.stringify(window.__webmcpCensus.calls));
  assert.deepEqual(calls.map((c) => c.api), ["document.modelContext.registerTool"]);
  assert.equal(normalize(calls)[0].name, "quote");
});

test("webmcp: tool fields defined as class getters are recorded", () => {
  const p = page();
  vm.runInContext(`
    class T { get name() { return "find_asset"; } get description() { return "Find"; } execute() {} }
    navigator.modelContext.registerTool(new T());
  `, p.ctx);
  const [t] = normalize(p.log());
  assert.equal(t.name, "find_asset");
  assert.equal(t.description, "Find");
});

test("webmcp: a polyfill that installs its own navigator.modelContext is wrapped, and still runs", () => {
  const p = page();
  vm.runInContext(`
    const seen = [];
    navigator.modelContext = { registerTool(t) { seen.push(t.name); return "polyfill"; } };
    window.result = navigator.modelContext.registerTool({ name: "search", description: "s", execute() {} });
    window.seen = seen;
  `, p.ctx);
  assert.equal(p.window.result, "polyfill");
  assert.deepEqual([...p.window.seen], ["search"]);
  assert.deepEqual(p.log().map((c) => c.api), ["modelContext.registerTool"]);
});

test("webmcp: declarative forms become tools with one property per named field", () => {
  const [t] = normalize([], [{ name: "find_flight", description: "Find a flight", autosubmit: true,
    params: [{ name: "from", type: "text", required: true, description: "Origin", maxlength: "3" }, { name: "seats", type: "number", required: false, description: null }] }]);
  assert.equal(t.api, "declarative");
  assert.deepEqual(t.inputSchema.required, ["from"]);
  assert.deepEqual(t.inputSchema.properties.from, { type: "string", description: "Origin", maxLength: 3 });
  const c = check(t);
  assert.equal(c.propsWithoutDescription, 1);
  assert.equal(c.stringFieldsWithMaxLength, 1);
});

test("webmcp: checks flag bad names, blank descriptions, hidden characters and unhinted actions", () => {
  const base = { api: "toolManager.registerTool", shape: "spec", title: null, inputSchema: { type: "object", properties: {} }, outputSchema: null, annotations: null, exposedTo: null };
  assert.equal(check({ ...base, name: "book table", description: "d" }).nameInvalid, true);
  assert.equal(check({ ...base, name: "a".repeat(129), description: "d" }).nameInvalid, true);
  assert.equal(check({ ...base, name: "ok.name-1_x", description: "d" }).nameInvalid, false);
  assert.equal(check({ ...base, name: "t", description: "   " }).descriptionWhitespace, true);
  assert.equal(check({ ...base, name: "t", description: "" }).descriptionMissing, true);
  assert.equal(check({ ...base, name: "t", description: "safe\u200Btext" }).invisibleChars, true);
  assert.equal(check({ ...base, name: "t", description: "d", inputSchema: { type: "object", properties: { q: { type: "string", description: "x\u202Ey" } } } }).invisibleChars, true);
  assert.equal(check({ ...base, name: "t", description: "d", inputSchema: { properties: { q: { description: "x\u{E0041}" } } } }).invisibleChars, true);
  const buy = check({ ...base, name: "checkout_cart", description: "d" });
  assert.equal(buy.looksConsequential, true);
  assert.equal(buy.annotations, null);
  assert.equal(check({ ...base, name: "get_order", description: "d" }).looksConsequential, false);
  assert.equal(check({ ...base, name: "get_order", description: "d" }).looksRead, true);
});

test("webmcp: the summary counts per tool and finds pages that register one name twice", () => {
  const tool = (name, extra = {}) => ({ api: "modelContext.registerTool", shape: "flat", name, title: null, description: "d", inputSchema: {}, outputSchema: null, annotations: null, exposedTo: null, ...extra });
  const s = summarize([
    { url: "https://a.example", ok: true, tools: [tool("delete_item"), tool("delete_item", { annotations: { consequentialHint: true } })] },
    { url: "https://b.example", ok: true, tools: [tool("get_x", { annotations: { readOnlyHint: true } })] },
    { url: "https://c.example", ok: true, tools: [] },
    { url: "https://d.example", ok: false, tools: [] },
  ]);
  assert.equal(s.sitesTried, 4);
  assert.equal(s.sitesLoaded, 3);
  assert.equal(s.sitesWithTools, 2);
  assert.equal(s.tools, 3);
  assert.equal(s.sitesWithDuplicateNames, 1);
  assert.equal(s.looksConsequential, 2);
  assert.equal(s.looksConsequentialWithoutHint, 1);
  assert.equal(s.readOnlyHint, 1);
  assert.equal(s.looksReadWithoutReadOnly, 0);
});

test("webmcp: frameKind tells the top page from same-origin and cross-origin frames", () => {
  const top = "https://shop.example/cart";
  assert.equal(frameKind(top, top, true), "top");
  assert.equal(frameKind("https://shop.example/widget", top, false), "same-origin");
  assert.equal(frameKind("about:blank", top, false), "same-origin");
  assert.equal(frameKind("https://pay.other.example/embed", top, false), "cross-origin");
  assert.equal(frameKind("data:text/html,x", top, false), "cross-origin");
});

test("webmcp: the summary counts tools in frames and names registered in two frames", () => {
  const tool = (name, frameId, frame) => ({ api: "toolManager.registerTool", shape: "spec", name, description: "d", inputSchema: {}, annotations: null, exposedTo: null, frameId, frame });
  const s = summarize([
    { url: "https://a.example", ok: true, tools: [tool("update", 0, "top"), tool("update", 1, "cross-origin"), tool("pay", 1, "cross-origin")] },
    { url: "https://b.example", ok: true, tools: [tool("search", 0, "top"), tool("help", 2, "same-origin")] },
    { url: "https://c.example", ok: true, tools: [tool("x", 0, "top"), tool("x", 0, "top")] },
  ]);
  assert.equal(s.toolsInFrames, 3);
  assert.equal(s.toolsInCrossOriginFrames, 2);
  assert.equal(s.sitesWithFrameTools, 2);
  assert.equal(s.sitesWithCrossOriginFrameTools, 1);
  assert.equal(s.sitesWithNameInTwoFrames, 1);
  assert.equal(s.sitesWithDuplicateNames, 1);
});

test("the census counts effectHint like the old boolean hints", () => {
  const s = summarize([{ url: "https://e.example", ok: true, tools: [
    { name: "delete_item", description: "Delete an item", inputSchema: {}, annotations: { effectHint: "consequential" } },
    { name: "get_items", description: "List items", inputSchema: {}, annotations: { effectHint: "none", outputTrustHint: "untrusted" } },
  ] }]);
  assert.equal(s.consequentialHint, 1);
  assert.equal(s.readOnlyHint, 1);
  assert.equal(s.untrustedContentHint, 1);
  assert.equal(s.looksConsequentialWithoutHint, 0);
});

test("the census counts tools still on the boolean hints apart from tools on the enum hints", () => {
  const s = summarize([{ url: "https://e.example", ok: true, tools: [
    { name: "a", description: "A", inputSchema: {}, annotations: { readOnlyHint: true } },
    { name: "b", description: "B", inputSchema: {}, annotations: { effectHint: "modifies" } },
    { name: "c", description: "C", inputSchema: {}, annotations: { title: "C" } },
  ] }]);
  assert.equal(s.booleanHints, 1);
  assert.equal(s.enumHints, 1);
});

test("the census counts sites whose tools are all on surfaces shipping Chrome does not read", () => {
  const site = (url, ...apis) => ({ url, ok: true, tools: apis.map((api, i) => ({ name: `t${i}`, description: "T", inputSchema: {}, api })) });
  const s = summarize([
    site("https://old.example", "modelContext.registerTool"),
    site("https://provide.example", "modelContext.provideContext", "document.modelContext.provideContext"),
    site("https://both.example", "modelContext.registerTool", "document.modelContext.registerTool"),
    site("https://form.example", "declarative"),
    site("https://next.example", "toolManager.registerTool"),
  ]);
  assert.equal(s.sitesOnlyOnOldApis, 2);
});
