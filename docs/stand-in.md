# Testing an agent site with a stand-in model

`bin/stand-in.mjs` runs one chat turn on an agent site's page in a real browser. Each request the page sends to `/chat/completions` is answered by `claude -p`, so the test runs on a Claude subscription and needs no router key. Everything else is real: the page's runtime runs the tool calls, shows the consent cards and calls partner sites.

It works on any page built with the `agentify-website` chat widget, not only Rayo's.

## Setup

- `claude` on your PATH, signed in.
- Playwright: `npm i --no-save playwright` in this repo, or `--playwright <dir>` for a folder that has it.
- Chrome is optional. Without `--chrome` or `CHROME_PATH`, Playwright's own Chromium is used (`npx playwright install chromium`).

## Examples

A live site:

```sh
node bin/stand-in.mjs https://your-site.example/ --message "What can you do?"
```

A built folder, served at a made-up https origin, since some partners refuse http callers:

```sh
node bin/stand-in.mjs web/out --origin https://rayo.example \
  --fill "#job=Is it safe to connect to an unknown agent site?" \
  --click 'button[value="compare"]' \
  --shot run.png --out run.json
```

Decline the card for one partner and allow the rest:

```sh
node bin/stand-in.mjs https://your-site.example/ --message "Compare refund rules" --decline "Agent Atlas"
```

Consent cards are allowed unless their text contains `--decline`. The confirm dialog a site opens before an irreversible action (a booking, a cancellation) counts as a card too. `--consent decline` declines every one of them, for runs nobody is watching, such as one an event started ([examples/events](../examples/events/README.md)). A declined dialog is closed with Escape, so it works whatever the site calls its buttons.

The run prints each consent card, the chat's final text and any page errors. It exits 0 when the turn finished, 1 when it timed out or the page made no model call within a minute. `--out` saves every model call with the functions offered, the results of the last calls, the functions called and any the stand-in invented, which are dropped.

## How it answers

For each request it sends `claude -p` the request's system prompt, functions and messages, and asks for the next assistant turn as one JSON object: `{"text", "tool_calls": [{"name", "arguments_json"}]}`. It turns that into a chat-completions reply, streamed or not, as the page asked. `claude` runs with no tools of its own. If it still tries to call one, the reply is asked for again, up to three times.

Two things this gets you that a scripted model does not: the agents' instructions are actually followed or not, as a small model would, and the reply text is new each run. It is a test model, though. Results on `claude-haiku-5-5` say little about how a site does on the model its visitors pick.
