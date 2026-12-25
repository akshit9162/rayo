# Signed report cards

A report card is what Rayo found about one network on one day, signed by Rayo. An agent that is about to call a site can pass the card along. Whoever receives it can check that Rayo issued it and that nobody edited it, without trusting the agent that passed it on.

## Get one

Call `get_report_card` on the MCP server (`https://rayo-agent.boond-shop.workers.dev/mcp`) with a `networkUrl` from a search result. It returns:

| Field | Meaning |
|---|---|
| `card.v` | `rayo-card-1` |
| `card.network`, `card.name` | The network URL and its name |
| `card.digest` | SHA-256 of the network definition Rayo crawled |
| `card.checks` | Each check's result: `true`, `false` or `null` (does not apply) |
| `card.record` | Crawl days in the window, days passed, and the first day |
| `card.score` | Rayo's score that day |
| `card.indexBuiltAt`, `card.issuedAt` | When the index was built and when the card was signed |
| `signature` | Ed25519 over the card, base64url |
| `kid` | Which key signed it |

## Check one

`verify_report` takes `card` and `signature` and answers `valid` (Rayo signed exactly this card). It also answers `current`, which is false when the network changed after the card was issued, and lists the changes. A valid card can be out of date.

To check without Rayo's server, use the public key at [`.well-known/rayo-signing-key.json`](https://akshit9162.github.io/rayo/.well-known/rayo-signing-key.json). The signed bytes are the card as JSON with object keys sorted at every level and no spaces. `src/card.mjs` does this with WebCrypto:

```js
import { verifyCard } from "./src/card.mjs";
const { key } = await (await fetch("https://akshit9162.github.io/rayo/.well-known/rayo-signing-key.json")).json();
console.log(await verifyCard(card, signature, key)); // true or false
```

The private key is a Cloudflare Worker secret (`RAYO_SIGNING_KEY`) and is not stored anywhere else. If it is ever replaced, the `kid` changes, and cards signed with the old key stop verifying.
