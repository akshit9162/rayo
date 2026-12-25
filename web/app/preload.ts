import { readFileSync } from "node:fs";
import path from "node:path";

const SITE_DIR = path.join(process.cwd(), "..", "site");

/**
 * Every module the assistant loads at startup, relative to the page. Without preloading,
 * the browser finds them one import level at a time, and the chat appears seconds late.
 */
export function assistantModules(entries = ["site.js", "runtime/index.js"]): string[] {
  const found = new Set<string>();
  const queue = [...entries];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (found.has(file)) continue;
    found.add(file);
    const source = readFileSync(path.join(SITE_DIR, file), "utf8");
    for (const [, target] of source.matchAll(/^(?:import|export|\})[^"'\n]*["'](\.{1,2}\/[^"']+)["'];?$/gm)) {
      queue.push(path.posix.join(path.posix.dirname(file), target));
    }
  }
  return [...found].sort();
}
