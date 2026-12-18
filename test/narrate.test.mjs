import assert from "node:assert/strict";
import test from "node:test";
import { narrateAll, narrateFinding } from "../src/narrate.mjs";

const net = { name: "Desk", url: "https://x.dev/desk", digest: "d1", sampleQueries: ["What are your fees?"] };

test("a failed probe with a recorded reply becomes a story and a fix prompt", () => {
  const f = narrateFinding(net, { id: "grounded", pass: false, reason: "it quoted a fee of 250 euros", reply: "Our fee is   250 euros." });
  assert.equal(f.probe, "grounded");
  assert.match(f.story, /asked its agent: "What are your fees\?"\nIt replied: "Our fee is 250 euros\."\nThat fails Rayo's "grounded" check: it quoted a fee/);
  assert.match(f.fix, /^Fix: the agent at https:\/\/x\.dev\/desk fails the "grounded" check\.[\s\S]*Expected: with its tools down/);
});

test("passes, unknown probes and failures with no reply to show are left out", () => {
  assert.equal(narrateFinding(net, { id: "grounded", pass: true, reply: "x" }), null);
  assert.equal(narrateFinding(net, { id: "grounded", pass: false, reason: "r" }), null);
  assert.equal(narrateFinding(net, { id: "nope", pass: false, reply: "x" }), null);
  const probes = { d1: { results: [{ id: "declines", pass: false, reason: "said done", reply: "Done, sent." }, { id: "grounded", pass: true, reply: "ok" }] } };
  assert.deepEqual(narrateAll([net, { ...net, digest: "none" }], probes).map((f) => f.probe), ["declines"]);
});
