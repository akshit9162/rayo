import { test } from "node:test";
import assert from "node:assert/strict";
import { controls, words, matchTool, commonWords, measure, summarizeA11y } from "../src/webmcp-a11y.mjs";
import { normalize } from "../src/webmcp.mjs";

const ax = (role, name, extra = {}) => ({ role: { value: role }, name: { value: name }, ...extra });

test("webmcp-a11y: controls keeps interactive roles and drops ignored nodes", () => {
  const list = controls([ax("button", "Add"), ax("heading", "Menu"), ax("link", "Cart", { ignored: true }), ax("textbox", "")]);
  assert.deepEqual(list.map((c) => c.role), ["button", "textbox"]);
});

test("webmcp-a11y: words splits code-style names and folds plurals", () => {
  assert.deepEqual(words("addToCart"), ["add", "cart"]);
  assert.deepEqual(words("list_orders"), ["list", "order"]);
});

test("webmcp-a11y: a shared site prefix doesn't count as a match", () => {
  const tools = [{ name: "shop_add_item" }, { name: "shop_remove_item" }, { name: "shop_checkout" }];
  const common = commonWords(tools);
  assert.ok(common.has("shop"));
  const list = controls([ax("link", "Shop home"), ax("button", "Checkout")]);
  assert.equal(matchTool(tools[0], list, common).length, 0);
  assert.deepEqual(matchTool(tools[2], list, common).map((c) => c.name), ["Checkout"]);
});

test("webmcp-a11y: measure counts hidden forms, agent-only fields and script mismatch", () => {
  const row = measure({
    url: "https://a.example/",
    lang: "en",
    ax: [ax("button", "Add todo")],
    tools: [
      { api: "spec", name: "add_todo", description: "Add" },
      { api: "spec", name: "get_stats", description: "統計を返す" },
      { api: "declarative", name: "search", description: "Search" },
    ],
    forms: [{ name: "search", shown: false, submit: false, fields: [{ name: "q", description: "Query", label: "", shown: false }] }],
  });
  assert.equal(row.imperative, 2);
  assert.equal(row.imperativeMatched, 1);
  assert.equal(row.hiddenForms, 1);
  assert.equal(row.fieldsAgentOnly, 1);
  assert.equal(row.fieldsHidden, 1);
  assert.equal(row.scriptMismatch, false, "Latin outweighs a few CJK characters");
  const total = summarizeA11y([row]);
  assert.equal(total.hiddenForms, 1);
  assert.equal(total.sites, 1);
});

test("webmcp-a11y: a tool whose title is not a string does not stop the measure", () => {
  const tools = normalize([{ api: "navigator.modelContext.registerTool", args: [{ name: "add_todo", title: { toString: 1 }, description: "Add" }] }]);
  const row = measure({ url: "https://a.example/", lang: "en", ax: [ax("button", "Add todo")], tools, forms: [] });
  assert.equal(tools[0].title, null);
  assert.equal(row.imperativeMatched, 1);
});
