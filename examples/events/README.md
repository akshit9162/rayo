# An event wakes a site's agent

A guest asks a question somewhere the site doesn't watch: a booking platform's inbox, a form, a note from a phone call. Something turns it into an [MCP Events](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/3415-events-extension.md) event, and the site's own agent answers it with the same tools a visitor would use in the chat.

Three files:

- `guest-inbox-server.js` is a small MCP server over stdio with one event type, `guest.question`. It sends three questions, one every 5 seconds (`QUESTION_EVERY_MS`).
- `guest-question.json` is a [fourtheye](https://github.com/akshit9162/fourtheye) listener: it subscribes to `guest.question` with push delivery, allows 10 runs an hour, and stops after a day.
- `answer-guest.mjs` reads the event on stdin and runs one chat turn on the site with `bin/stand-in.mjs`, so `claude -p` stands in for the model and no router key is needed.

Nobody watches these runs, so every confirmation is declined (`--consent decline`). The agent can look things up and answer, but a booking, a cancellation or a call to another site's agent stops at the point where it would ask a person.

## Try it

From the repository root, with a built agent site (any example from the agentic-web repository works):

```sh
export RAYO_SITE=/path/to/agentic-web/examples/guesthouse_agentified
fourtheye try examples/events/guest-question.json 16    # what it would act on, without running anything
fourtheye run &                                         # then add the listener to run it for real
fourtheye add examples/events/guest-question.json
```

The listener's paths are relative, so start `fourtheye run` from the repository root. `stand-in` needs Playwright. Set `PLAYWRIGHT_DIR` to a folder whose `node_modules` has it, and `CHROME_PATH` if Playwright's own browser isn't installed.

To answer one question without fourtheye:

```sh
echo '{"data":{"data":{"question":"Do you allow dogs?"}}}' | node examples/events/answer-guest.mjs "$RAYO_SITE"
```
