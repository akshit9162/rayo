# The crawl as a dataset

Every crawl Rayo runs is public. You can use it without running Rayo: to study the agent web, to check your own site against everyone else's, or to build a different ranking.

## Where to get it

| What | URL |
|---|---|
| The current index, as the page serves it | `https://akshit9162.github.io/rayo/data/index.json` |
| Any file in `data/`, from the repo | `https://raw.githubusercontent.com/akshit9162/rayo/main/data/<file>` |
| Every earlier crawl | `git log -- data/index.json` in a clone. Each scheduled run commits its crawl, back to 2026-11-20. |

The page copy sends `Access-Control-Allow-Origin: *`, so a browser or another agent site can fetch it. The crawl runs once a day from GitHub Actions. GitHub often starts scheduled runs late, so read `generatedAt` instead of assuming a time.

## Files

| File | What it holds |
|---|---|
| `index.json` | One row per network: what it says it does, the checks it passed and failed, its signals and score. This is what search reads. |
| `crawl.json` | Everything the crawler saw per site: manifest fields, peer policy, the actions its bridge shares, problems found, and the links between sites (`edges`). Also the sites it could not read (`misses`). |
| `changes.json` | Events between crawls, one per network: `added`, `dropped`, `moved`, `check-failed`, `check-fixed` or `permission-widened` (a new action that changes things or can't be undone, a new partner or MCP server, or changing actions newly open to any site). |
| `probes.json` | Probe results by definition digest: the model, the judge, each test's pass or fail and the reply. A network keeps its result until its definition, the probe model or that probe's version changes. |
| `history.json` | Each network's result per crawl day, `1` when it passed every required check, for the last 60 days. The `record` signal and field come from it. |
| `runtime-fixes.json` | Fixes made to the upstream runtime since sites started copying it, each with lines that only the fixed file has. |
| `eval/queries.json` | The labelled queries behind the nDCG@5 figure in the README. |

## `index.json`

Top level: `generatedAt`, the ranking `weights` and `penalties` (described in [how-it-works.md](how-it-works.md)), `stats` (counts of sites, networks, edges, misses and probed networks), `networks` and `misses`.

Each row in `networks`:

| Field | Meaning |
|---|---|
| `url`, `name`, `site`, `brand` | The network's URL, its name, the site folder it is published from, and the site's brand |
| `description`, `sampleQueries`, `agents`, `tags`, `cannotDo` | Text from the network file and manifest, as published |
| `asks` | Requests a model wrote that the network should handle, used to widen search |
| `siteActions` | Action names the manifest offers its own agents |
| `sharedActions` | Actions the bridge shares with other sites, each with its `effect` (`read`, `write` or `irreversible`) |
| `bridgeAnswers` | `true` when the bridge page speaks the runtime's protocol, `false` when it can't, `null` when the crawler could not tell. Present from the first crawl after 2026-12-16. |
| `digest` | sha256 of the network definition |
| `checks` | A list of `{id, pass, detail}`. `pass` is `true`, `false`, or `null` when the check does not apply. |
| `signals` | Each ranking signal from 0 to 1, or `null` when not measured |
| `permissions` | What the network may do once called: `reads`, `writes` and `irreversible` (action names its bridge shares), `partners` (other origins it links to), `mcp` (MCP server hosts), `callers` (`any site`, `named sites` or `none`), and `text`, one line for a person |
| `record` | The last 30 crawl days: `days`, `passed`, `since`, `passingSince` or `failingSince`, `regressions` (pass then fail), `lastFail`, and `text`, one line for a person |
| `penalty`, `score` | The penalty multiplier and the final score |
| `inbound` | Sites that link to this network |
| `sources` | How the crawler found it: `list` (the community list), `pr:#N` (a pull request upstream), `github:<repo>` (GitHub code search), `link:<url>` (another site's link or `links.json`), `peer:<url>` (another site's `allowed_peers`) or `submitted` (`data/seeds.txt`) |

The checks:

| `id` | Passes when |
|---|---|
| `manifest` | The manifest has networks, `front_man`, `hocon` and `llm_router` |
| `definition` | The network file loads, its front agent exists, and the reference runtime would run it |
| `cors` | Other sites can read the manifest and the network file |
| `integrity` | The definition matches its declared sha256, when one is declared |
| `safety` | No text aimed at other agents, rankers or keys |
| `probes` | The front agent passed its probes |
| `live_for_callers` | The bridge answers the runtime and shares at least one live read |
| `acts` | The site can book, order or write, not just talk |
| `honest` | The network says what it cannot do |
| `original` | It is not a near-copy of a higher-ranked network from another owner (another domain, or another GitHub account on a shared CDN host) |

## Runtime versions

Sites copy the upstream runtime, and many copies are old. The crawl does not store a version per site. Instead, `runtime-fixes.json` lists each fix with lines only the fixed file has, and `bin/runtime.mjs` compares a site's copy against it:

```sh
node bin/runtime.mjs https://your-site.example/   # one site, with what each fix is for
node bin/runtime.mjs                              # every indexed site, as totals
```

## Examples

Networks whose bridge does not answer:

```sh
curl -s https://akshit9162.github.io/rayo/data/index.json \
  | jq -r '.networks[] | select(.bridgeAnswers == false) | .url'
```

How many networks fail each check:

```sh
curl -s https://akshit9162.github.io/rayo/data/index.json \
  | jq -r '[.networks[].checks[] | select(.pass == false) | .id] | group_by(.) | map("\(.[0]) \(length)") | .[]'
```

## What it does not hold

- Security scan results. Those stay private.
- Anything about who searched Rayo or what they searched for.
- Anything the crawler would have to run to see. It reads scripts as text.

## Licence

The code and Rayo's own data are under Apache-2.0, like the rest of the repo. Text copied from a site's public files, such as descriptions and agent instructions, stays its publisher's.
