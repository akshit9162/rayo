import assert from "node:assert/strict";
import test from "node:test";
import { diffIndex } from "../src/changes.mjs";
import { describePermissions, permissionsOf, widened } from "../src/permissions.mjs";

const site = (actions, publicCallers = true) => ({ base: "https://a.example/", bridge: { actions, publicCallers } });
const n = { url: "https://a.example/desk", mcp: ["https://tools.example/mcp"] };
const edges = [
  { from: "https://a.example/desk", to: "https://b.example/b_desk", kind: "tool" },
  { from: "https://a.example/desk", to: "https://a.example/other", kind: "tool" },
  { from: "https://a.example/desk", to: "https://c.example/", kind: "peer" },
  { from: "https://z.example/z", to: "https://d.example/d", kind: "tool" },
];

test("permissions come from shared actions, outgoing links and MCP servers", () => {
  const p = permissionsOf(site([{ name: "book", effect: "irreversible" }, { name: "hold", effect: "write" }, { name: "list", effect: "read" }]), n, edges);
  assert.deepEqual(p, { reads: ["list"], writes: ["hold"], irreversible: ["book"], partners: ["https://b.example"], mcp: ["tools.example"], callers: "any site" });
  assert.equal(describePermissions(p), "Can do for other sites: cannot-undo actions: book; changes: hold; 1 read. Contacts b.example, tools.example. Gets only the request text, no chat history or private data.");
  const none = permissionsOf(site([]), { url: "https://a.example/desk" }, []);
  assert.equal(none.callers, "none");
  assert.equal(describePermissions(none), "Shares no actions. Contacts no other site. Gets only the request text, no chat history or private data.");
  assert.match(describePermissions(permissionsOf(site([{ name: "list", effect: "read" }], false), n, [])), /1 read \(with named sites only\)/);
});

test("new powers are named; losing powers is not a widening", () => {
  const before = { reads: ["list"], writes: [], irreversible: [], partners: [], mcp: [], callers: "named sites" };
  const after = { reads: [], writes: ["list"], irreversible: ["cancel"], partners: ["https://b.example"], mcp: ["tools.example"], callers: "any site" };
  assert.deepEqual(widened(before, after), [
    "new cannot-undo action: cancel",
    "new action that changes things: list",
    "now contacts b.example",
    "now uses MCP server tools.example",
    "its changing actions are now open to any site",
  ]);
  assert.deepEqual(widened(after, before), []);
  assert.deepEqual(widened(undefined, after), [], "an index from before permissions were recorded gives no event");
});

test("the daily diff reports a permission-widened event", () => {
  const net = (permissions) => ({ url: "https://a.example/desk", name: "desk", site: "https://a.example/", checks: [], permissions });
  const prev = { generatedAt: "2026-12-16T00:00:00Z", networks: [net({ reads: [], writes: [], irreversible: [], partners: [], mcp: [], callers: "any site" })], misses: [] };
  const next = { generatedAt: "2026-12-17T00:00:00Z", networks: [net({ reads: [], writes: [], irreversible: ["cancel_booking"], partners: [], mcp: [], callers: "any site" })], misses: [] };
  assert.deepEqual(diffIndex(prev, next), [{ date: "2026-12-17", origin: "https://a.example", kind: "permission-widened", network: "https://a.example/desk", detail: "new cannot-undo action: cancel_booking" }]);
});

test("unread actions are unknown: said in words, and what is readable again is not called new", () => {
  const unread = { base: "https://a.example/", bridge: { actions: [], publicCallers: false, unread: true } };
  const p = permissionsOf(unread, { url: "https://a.example/desk" }, []);
  assert.equal(p.unknown, true);
  assert.equal(describePermissions(p), "Its shared actions could not all be read. Contacts no other site. Gets only the request text, no chat history or private data.");
  const known = { ...p, unknown: undefined, callers: "any site" };
  assert.deepEqual(widened(p, { ...known, reads: ["list"] }), []);
  assert.deepEqual(widened(p, { ...known, writes: ["book"], irreversible: ["pay"] }), ["its shared actions can be read again: cannot-undo actions pay; actions that change things book"]);
  assert.deepEqual(widened({ ...p, writes: ["book"] }, { ...known, writes: ["book"] }), [], "it was already on record");
  assert.deepEqual(widened(p, { ...p, writes: ["book"] }), [], "still unread");
});
