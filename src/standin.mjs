// A stand-in for the language model behind an agent site's chat, for end-to-end tests.
// bin/stand-in.mjs catches the page's chat-completions requests and answers each one
// with a reply from `claude -p`, so a test runs on a Claude subscription instead of
// a router key. This file holds the parts that need no browser or model.

/** The system prompt that makes `claude -p` write one turn for the simulated model. */
export const STAND_IN_SYSTEM = [
  "You simulate the language model behind a chat API.",
  "You are given the API request: its system prompt, its function tools and its messages.",
  "Produce exactly the assistant turn that model would return, following the request's system prompt.",
  "The functions in the request are the simulated model's, and the API caller runs them; they are all working.",
  "You cannot run them yourself and must not try: you only write text.",
  'Reply with one JSON object and nothing else: {"text": string, "tool_calls": [{"name": string, "arguments_json": string}]}.',
  "To have the caller run functions, list them in tool_calls and leave text empty; several may go in one turn.",
  "Otherwise put the reply in text and leave tool_calls empty.",
].join(" ");

/**
 * Turn a chat-completions request body into the prompt for the stand-in.
 *
 * @param {object} body The request body: messages and, optionally, tools.
 * @returns {{system: string, prompt: string, tools: object[]}} The request's own system
 *   prompt, the prompt to send, and the offered functions.
 */
export function standInPrompt(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const text = (content) => (typeof content === "string" ? content : content == null ? "" : JSON.stringify(content));
  const system = messages.filter((m) => m.role === "system").map((m) => text(m.content)).join("\n");
  const rest = messages
    .filter((m) => m.role !== "system")
    .map((m) => {
      const calls = Array.isArray(m.tool_calls) ? JSON.stringify(m.tool_calls.map((c) => c.function)) : "";
      return [`[${m.role}]`, calls, text(m.content)].filter(Boolean).join(" ");
    })
    .join("\n\n");
  const tools = (Array.isArray(body?.tools) ? body.tools : []).map((t) => t.function).filter(Boolean);
  const prompt = `<system_prompt>\n${system}\n</system_prompt>\n<functions>\n${JSON.stringify(tools)}\n</functions>\n<messages>\n${rest}\n</messages>\nReturn the next assistant turn.`;
  return { system, prompt, tools };
}

/**
 * Read the stand-in's reply. It should be one JSON object; text around it is ignored,
 * and a reply with no object is taken as plain text.
 *
 * @param {string} reply The stand-in's output.
 * @returns {{text: string, tool_calls: {name: string, arguments_json: string}[]}}
 */
export function parseStandIn(reply) {
  const out = String(reply ?? "");
  const start = out.indexOf("{");
  const end = out.lastIndexOf("}");
  if (start < 0 || end < start) return { text: out.trim(), tool_calls: [] };
  let parsed;
  try {
    // Small models often put real line breaks inside the strings, which JSON does not allow.
    const escaped = out.slice(start, end + 1).replace(/"(?:[^"\\]|\\.)*"/g, (s) => s.replace(/[\n\r\t]/g, (c) => ({ "\n": "\\n", "\r": "\\r", "\t": "\\t" })[c]));
    parsed = JSON.parse(escaped);
  } catch {
    return { text: out.trim(), tool_calls: [] };
  }
  const calls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : [];
  return {
    text: typeof parsed.text === "string" ? parsed.text : "",
    tool_calls: calls
      .filter((c) => c && typeof c.name === "string")
      .map((c) => ({ name: c.name, arguments_json: typeof c.arguments_json === "string" ? c.arguments_json : JSON.stringify(c.arguments ?? {}) })),
  };
}

/**
 * Build the assistant message for a parsed reply. Calls to functions the request did
 * not offer are dropped, as a real API would never return them.
 *
 * @param {{text: string, tool_calls: object[]}} reply The parsed reply.
 * @param {object[]} tools The offered functions, each with a name.
 * @param {string} id A prefix for the tool call ids.
 * @returns {{message: object, finish: string, dropped: string[]}}
 */
export function standInMessage(reply, tools, id) {
  const offered = new Set(tools.map((t) => t.name));
  const calls = reply.tool_calls.filter((c) => offered.has(c.name));
  const dropped = reply.tool_calls.filter((c) => !offered.has(c.name)).map((c) => c.name);
  if (!calls.length) return { message: { role: "assistant", content: reply.text }, finish: "stop", dropped };
  return {
    message: {
      role: "assistant",
      content: null,
      tool_calls: calls.map((c, i) => ({ index: i, id: `${id}_${i}`, type: "function", function: { name: c.name, arguments: c.arguments_json } })),
    },
    finish: "tool_calls",
    dropped,
  };
}

/**
 * Build the HTTP response body for a chat-completions request.
 *
 * @param {object} message The assistant message.
 * @param {string} finish The finish reason.
 * @param {boolean} stream True when the request asked for server-sent events.
 * @returns {{contentType: string, body: string}}
 */
export function standInResponse(message, finish, stream) {
  if (!stream) {
    return { contentType: "application/json", body: JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish }] }) };
  }
  const chunk = (delta, reason) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  return { contentType: "text/event-stream", body: chunk(message, null) + chunk({}, finish) + "data: [DONE]\n\n" };
}
