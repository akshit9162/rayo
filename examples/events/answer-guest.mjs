#!/usr/bin/env node
// Answer one guest question with the site's own agent. fourtheye runs this with the event on
// stdin (an MCP Events occurrence: the question is at data.data.question). The page runs in a
// real browser with `claude -p` standing in for the model (bin/stand-in.mjs), and every consent
// card is declined: nobody is watching this run, so nothing that needs a yes gets one.
//
//   node examples/events/answer-guest.mjs <site URL or built folder> < event.json
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const site = process.argv[2];
const event = JSON.parse(readFileSync(0, "utf8"));
const question = event?.data?.data?.question;
if (!site || typeof question !== "string" || !question.trim()) {
  console.error("usage: answer-guest.mjs <site> < event.json (an event whose data.data.question is the question)");
  process.exit(2);
}
const standIn = fileURLToPath(new URL("../../bin/stand-in.mjs", import.meta.url));
// PLAYWRIGHT_DIR and CHROME_PATH pass through to stand-in in the environment.
execFileSync(process.execPath, [standIn, site, "--message", question, "--consent", "decline"], { stdio: "inherit" });
