#!/usr/bin/env node
// A small MCP server over stdio with one event type, "guest.question": a question that came in
// through some channel the site doesn't watch (a booking platform's inbox, a form, a phone note).
// It speaks only what fourtheye needs from the Events extension: discovery, events/list and push
// delivery with events/stream. Every QUESTION_EVERY_MS (default 5s) the next question arrives.
import { createInterface } from "node:readline";

const EXT = "io.modelcontextprotocol/events";
const SUB = "io.modelcontextprotocol/subscriptionId";
const QUESTIONS = [
  "Is there a room for two people from 2 to 4 January 2027?",
  "What time is check-in, and can we leave bags before it?",
  "Do you allow dogs?",
];
const log = []; // the event log; a cursor is the index of the next question
const streams = new Map(); // events/stream request id -> deliver(question, index)
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);

const methods = {
  "server/discover": () => ({
    resultType: "complete",
    supportedVersions: ["2026-07-28"],
    capabilities: { extensions: { [EXT]: {} } },
    _meta: { "io.modelcontextprotocol/serverInfo": { name: "guest-inbox", version: "0.1.0" } },
  }),
  "events/list": () => ({
    resultType: "complete",
    events: [{
      name: "guest.question",
      description: "A guest asked a question outside the site",
      delivery: ["push"],
      inputSchema: { type: "object", properties: {} },
      payloadSchema: { type: "object", properties: { id: { type: "number" }, question: { type: "string" } } },
    }],
  }),
};

function openStream(id, params) {
  const note = (method, p) => send({ jsonrpc: "2.0", method, params: { ...p, _meta: { [SUB]: id } } });
  const from = params.cursor == null ? log.length : Number(params.cursor);
  note("notifications/events/active", { cursor: String(from), truncated: false, heartbeatMs: 30_000 });
  const deliver = (q, i) => note("notifications/events/event", { eventId: `question-${q.id}`, name: "guest.question", timestamp: q.at, data: q, cursor: String(i + 1) });
  log.slice(from).forEach((q, k) => deliver(q, from + k));
  streams.set(id, deliver);
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "notifications/cancelled") return streams.delete(msg.params.requestId);
  if (msg.method === "events/stream") return openStream(msg.id, msg.params ?? {});
  if (msg.id === undefined) return;
  const fn = methods[msg.method];
  send(fn ? { jsonrpc: "2.0", id: msg.id, result: fn(msg.params ?? {}) } : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
}).on("close", () => process.exit(0));

const timer = setInterval(() => {
  const q = { id: log.length + 1, question: QUESTIONS[log.length], at: new Date().toISOString() };
  log.push(q);
  for (const deliver of streams.values()) deliver(q, log.length - 1);
  if (log.length === QUESTIONS.length) clearInterval(timer);
}, Number(process.env.QUESTION_EVERY_MS ?? 5000));
