// Files the pipeline reads and writes under data/.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { buildIndex } from "./rank.mjs";
import { recordDay } from "./history.mjs";

const DATA = new URL("../data/", import.meta.url);
const path = (name) => new URL(name, DATA);

export function readJson(name, fallback) {
  return existsSync(path(name)) ? JSON.parse(readFileSync(path(name), "utf8")) : fallback;
}

export function writeJson(name, value) {
  mkdirSync(DATA, { recursive: true });
  writeFileSync(path(name), `${JSON.stringify(value, null, 1)}\n`);
}

/**
 * Rebuild data/index.json from data/crawl.json, data/probes.json, data/expansions.json and
 * data/history.json, then record today's results in data/history.json.
 */
export function writeIndex() {
  const history = readJson("history.json", { days: {} });
  const index = buildIndex(readJson("crawl.json"), { probes: readJson("probes.json", {}), expansions: readJson("expansions.json", {}), history });
  writeJson("index.json", index);
  writeJson("history.json", recordDay(history, index));
  return index;
}
