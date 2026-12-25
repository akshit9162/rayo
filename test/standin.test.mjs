import assert from "node:assert/strict";
import test from "node:test";
import { STAND_IN_SYSTEM, parseStandIn, standInMessage, standInPrompt, standInResponse } from "../src/standin.mjs";

const body = {
  stream: true,
  messages: [
    { role: "system", content: "You are the front desk." },
    { role: "user", content: "find a refund rule" },
    { role: "assistant", content: null, tool_calls: [{ function: { name: "lookup", arguments: "{\"q\":\"refund\"}" } }] },
    { role: "tool", content: "EU261: up to 600 EUR" },
  ],
  tools: [{ type: "function", function: { name: "lookup", parameters: {} } }],
};

test("the prompt carries the request's system prompt, functions and messages", () => {
  const { system, prompt, tools } = standInPrompt(body);
  assert.equal(system, "You are the front desk.");
  assert.deepEqual(tools.map((t) => t.name), ["lookup"]);
  assert.match(prompt, /<system_prompt>\nYou are the front desk.\n<\/system_prompt>/);
  assert.match(prompt, /\[user\] find a refund rule/);
  assert.match(prompt, /\[assistant\] \[\{"name":"lookup"/);
  assert.match(prompt, /\[tool\] EU261: up to 600 EUR/);
  assert.match(STAND_IN_SYSTEM, /must not try/);
});

test("a reply is read from the JSON object in it, or taken as text", () => {
  assert.deepEqual(parseStandIn('Sure.\n{"text": "", "tool_calls": [{"name": "lookup", "arguments_json": "{}"}]}'), { text: "", tool_calls: [{ name: "lookup", arguments_json: "{}" }] });
  assert.deepEqual(parseStandIn("No JSON here."), { text: "No JSON here.", tool_calls: [] });
  assert.deepEqual(parseStandIn('{"text": "Two \\"quoted\\" lines:\n\n- one\ttab",\n"tool_calls": []}'), { text: 'Two "quoted" lines:\n\n- one\ttab', tool_calls: [] });
  assert.deepEqual(parseStandIn("{broken"), { text: "{broken", tool_calls: [] });
  assert.equal(parseStandIn('{"text":"hi","tool_calls":[{"name":"x","arguments":{"a":1}}]}').tool_calls[0].arguments_json, '{"a":1}');
});

test("calls to functions the request did not offer are dropped", () => {
  const { message, finish, dropped } = standInMessage({ text: "", tool_calls: [{ name: "lookup", arguments_json: "{}" }, { name: "invented", arguments_json: "{}" }] }, [{ name: "lookup" }], "c1");
  assert.equal(finish, "tool_calls");
  assert.deepEqual(dropped, ["invented"]);
  assert.deepEqual(message.tool_calls, [{ index: 0, id: "c1_0", type: "function", function: { name: "lookup", arguments: "{}" } }]);
  const text = standInMessage({ text: "done", tool_calls: [{ name: "invented", arguments_json: "{}" }] }, [], "c2");
  assert.equal(text.finish, "stop");
  assert.equal(text.message.content, "done");
});

test("responses come as JSON or as server-sent events", () => {
  const message = { role: "assistant", content: "hi" };
  const plain = standInResponse(message, "stop", false);
  assert.equal(plain.contentType, "application/json");
  assert.deepEqual(JSON.parse(plain.body).choices[0], { index: 0, message, finish_reason: "stop" });
  const sse = standInResponse(message, "stop", true);
  assert.equal(sse.contentType, "text/event-stream");
  const events = sse.body.trim().split("\n\n");
  assert.equal(events.length, 3);
  assert.deepEqual(JSON.parse(events[0].slice(6)).choices[0].delta, message);
  assert.equal(JSON.parse(events[1].slice(6)).choices[0].finish_reason, "stop");
  assert.equal(events[2], "data: [DONE]");
});
