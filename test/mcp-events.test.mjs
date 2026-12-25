import { test } from "node:test";
import assert from "node:assert/strict";
import { advertised, eventType, eventsDirectory, rpcReply, searchEvents, pushProbeTarget, unsupportedAnswer, EVENTS_EXTENSION } from "../src/mcp-events.mjs";

test("Events is advertised as an extension, as the design sketch's top-level key, or not at all", () => {
  assert.equal(advertised({ extensions: { [EVENTS_EXTENSION]: {} } }), "extension");
  assert.equal(advertised({ events: { listChanged: true } }), "sketch");
  assert.equal(advertised({ tools: {}, extensions: { "io.example/other": {} } }), null);
  assert.equal(advertised(undefined), null);
  assert.equal(advertised({ extensions: { [EVENTS_EXTENSION]: true } }), null, "settings must be an object");
});

test("an event type keeps its name, title, one-line description, known delivery modes and argument names", () => {
  const e = eventType({
    name: "incident.created",
    title: "Incident created",
    description: "Fires when\n  a new incident\tis created",
    delivery: ["webhook", "carrier-pigeon", "poll"],
    inputSchema: { properties: { severity: {}, service: {} } },
    payloadSchema: { properties: { secret: {} } },
  });
  assert.deepEqual(e, { name: "incident.created", title: "Incident created", description: "Fires when a new incident is created", delivery: ["poll", "webhook"], arguments: ["severity", "service"] });
  assert.equal(eventType({ description: "no name" }), null);
  assert.equal(eventType({ name: "  " }), null);
});

const census = {
  at: "2026-12-25T00:00:00Z",
  servers: [
    { name: "io.example/pager", url: "https://pager.example/mcp", status: "ok", advertised: "extension", checkedAt: "x", events: [
      { name: "incident.created", title: "Incident created", description: "A new incident is opened", delivery: ["webhook"], arguments: ["severity"] },
    ] },
    { name: "io.example/mail", url: "https://mail.example/mcp", status: "ok", advertised: "sketch", events: [
      { name: "email.received", description: "A new email arrives in the inbox", delivery: ["poll"], arguments: [] },
    ] },
    { name: "io.example/quiet", url: "https://quiet.example/mcp", status: "ok", advertised: "extension", events: [] },
    { name: "io.example/tools", url: "https://tools.example/mcp", status: "no-events", advertised: null },
  ],
};

test("the directory lists only servers with event types, sorted, without probe detail", () => {
  const dir = eventsDirectory(census);
  assert.equal(dir.probed, 4);
  assert.equal(dir.advertising, 3);
  assert.deepEqual(dir.servers.map((s) => s.name), ["io.example/mail", "io.example/pager"]);
  assert.ok(!("checkedAt" in dir.servers[1]) && !("status" in dir.servers[1]));
});

test("search finds an event type by what it reports, with its server", () => {
  const [hit] = searchEvents(eventsDirectory(census), "new email");
  assert.equal(hit.server, "io.example/mail");
  assert.equal(hit.name, "email.received");
  assert.deepEqual(hit.delivery, ["poll"]);
  assert.deepEqual(searchEvents(eventsDirectory(census), "stock price"), []);
});

test("a reply is read from plain JSON or from the SSE event that answers our id", () => {
  assert.deepEqual(rpcReply('{"jsonrpc":"2.0","id":3,"result":{}}', "application/json", 3), { jsonrpc: "2.0", id: 3, result: {} });
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":7,\ndata: "result":{"ok":true}}\n\n';
  assert.deepEqual(rpcReply(sse, "text/event-stream; charset=utf-8", 7), { jsonrpc: "2.0", id: 7, result: { ok: true } });
  assert.equal(rpcReply("<html>", "text/html", 1), null);
});

test("the push check picks a type that does not offer push, and reads the answer as SEP-3415 asks", () => {
  assert.equal(pushProbeTarget([{ name: "a", delivery: ["push", "poll"] }, { name: "b", delivery: ["poll"] }]), "b");
  assert.equal(pushProbeTarget([{ name: "a", delivery: ["push"] }]), null);
  assert.equal(unsupportedAnswer({ error: { code: -32026, message: "Unsupported" } }), "unsupported");
  assert.equal(unsupportedAnswer({ error: { code: -32601, message: "Method not found" } }), "method-not-found");
  assert.equal(unsupportedAnswer({ error: { code: -32602, message: "Invalid params" } }), "other-error");
  assert.equal(unsupportedAnswer({ result: {} }), "accepted");
  assert.equal(unsupportedAnswer(null), "no-answer");
});
