// Rayo's page: a search box over the crawled index, and the same search for the assistant.
// The page's own form, the assistant's website_* tools (site-actions.js) and other sites'
// agents (bridge/bridge-actions.js) all call SearchPage, so they share one set of rules.
import { prepare, search } from "./lib/search.mjs";
import { LIMITS, lineUp } from "./lineup.js";
import { searchTools } from "./lib/webmcp-directory.mjs";
import { searchEvents } from "./lib/mcp-events.mjs";

// Resolved on first use: in a Cloudflare Worker (worker/) import.meta.url is not a URL, and the worker passes its index in.
const indexUrl = () => new URL("./data/index.json", import.meta.url).href;
const directoryUrl = () => new URL("./data/webmcp-directory.json", import.meta.url).href;
const eventsDirectoryUrl = () => new URL("./data/mcp-events-directory.json", import.meta.url).href;
const MAX_LIMIT = 10;

/** How to read the index numbers, for a model that sees only the JSON. */
export const statsNote = (stats) =>
  `probed counts networks: ${stats.probed ?? 0} of ${stats.networks}, not sites. Weights are relative shares of the score. A penalty is a factor the score is multiplied by, so 0.2 keeps a fifth of it.`;

/**
 * The crawled index and the searches over it. Holds no visitor data.
 */
export class SearchPage {
  constructor() {
    this.index = null;
    this.prepared = null;
    this.loading = null;
    this.directory = null;
    this.eventsDirectory = null;
  }

  /** Use a WebMCP directory already in memory (tests). */
  useDirectory(directory) {
    this.directory = Promise.resolve(directory);
    return this;
  }

  /**
   * Search the WebMCP tools that live pages register, from Rayo's WebMCP census.
   * Refuses an empty query without searching.
   */
  async webmcpTools({ query, limit = 5 }) {
    const q = String(query ?? "").trim();
    if (q.length < 2) return { ok: false, reason: "Say what the tool should do, in a few words." };
    this.directory ??= fetch(directoryUrl()).then(async (r) => {
      if (!r.ok) throw new Error(`The WebMCP directory answered ${r.status}.`);
      return r.json();
    });
    const dir = await this.directory;
    const results = searchTools(dir, q, { limit: Math.min(Math.max(1, Number(limit) || 5), MAX_LIMIT) });
    return { ok: true, query: q, builtAt: dir.generatedAt, results };
  }

  /** Use an MCP Events directory already in memory (tests). */
  useEventsDirectory(directory) {
    this.eventsDirectory = Promise.resolve(directory);
    return this;
  }

  /**
   * Search the event types that public MCP servers offer through the MCP Events extension,
   * from Rayo's census of the MCP Registry. Refuses an empty query without searching.
   */
  async mcpEvents({ query, limit = 5 }) {
    const q = String(query ?? "").trim();
    if (q.length < 2) return { ok: false, reason: "Say what should happen, in a few words." };
    this.eventsDirectory ??= fetch(eventsDirectoryUrl()).then(async (r) => {
      if (!r.ok) throw new Error(`The MCP Events directory answered ${r.status}.`);
      return r.json();
    });
    const dir = await this.eventsDirectory;
    const results = searchEvents(dir, q, { limit: Math.min(Math.max(1, Number(limit) || 5), MAX_LIMIT) });
    return { ok: true, query: q, builtAt: dir.generatedAt, results };
  }

  /** Use an index already in memory (tests, and the bridge after its own fetch). */
  useIndex(index) {
    this.index = index;
    this.prepared = prepare(index);
    return this;
  }

  /** Fetch data/index.json once. */
  async load() {
    if (this.index) return this;
    this.loading ??= fetch(indexUrl()).then(async (r) => {
      if (!r.ok) throw new Error(`The index answered ${r.status}.`);
      return this.useIndex(await r.json());
    });
    return this.loading;
  }

  /** When the index was built and how much it holds. */
  async info() {
    await this.load();
    const { generatedAt, stats, weights, penalties } = this.index;
    return {
      builtAt: generatedAt,
      ...stats,
      weights,
      penalties,
      note: statsNote(stats),
      page: new URL("./", indexUrl()).href.replace(/data\/$/, ""),
    };
  }

  /**
   * Search networks for a job. Refuses an empty query without searching.
   * Returns compact results the model can read in one go.
   */
  async search({ query, limit = 5, mustAct, callableOnly = false }) {
    const q = String(query ?? "").trim();
    if (q.length < 2) return { ok: false, reason: "Say what job the agent site should do, in a few words." };
    await this.load();
    const hits = search(this.prepared, q, { limit: Math.min(Math.max(1, Number(limit) || 5), MAX_LIMIT), mustAct, callableOnly });
    return {
      ok: true,
      query: q,
      builtAt: this.index.generatedAt,
      // false when no result matches every word of the job: say so instead of offering a near miss.
      fullMatch: hits.some((h) => h.why.coverage === 1),
      results: hits.map((h) => {
        const n = this.network(h.url);
        return {
          networkUrl: h.url,
          name: h.name,
          description: h.description.slice(0, 240),
          score: h.score,
          rank: h.why.rank,
          canAct: h.why.canAct,
          matched: h.why.matched,
          coverage: h.why.coverage,
          cover: h.why.cover,
          failedChecks: n.checks.filter((c) => c.pass === false).map((c) => `${c.id}: ${c.detail}`.slice(0, 200)),
          probes: n.checks.find((c) => c.id === "probes")?.detail ?? "not probed yet",
          trackRecord: n.record?.text ?? "no history yet",
          permissions: n.permissions?.text ?? null,
          linkedFrom: h.why.linkedFrom.length,
        };
      }),
    };
  }

  /** Every check and signal for one network URL from a search result. */
  async report({ networkUrl }) {
    await this.load();
    const n = this.network(networkUrl);
    if (!n) return { ok: false, reason: "That network is not in the index. Use a networkUrl from a search result." };
    const { url, name, brand, description, sampleQueries, cannotDo, siteActions, sharedActions, checks, signals, penalty, score, inbound, sources } = n;
    return { ok: true, networkUrl: url, name: brand || name, description, sampleQueries, cannotDo, siteActions, sharedActions, checks, signals, trackRecord: n.record?.text ?? "no history yet", permissions: n.permissions ?? null, penalty, score, linkedFrom: inbound, foundVia: sources.slice(0, 5) };
  }

  /**
   * Choose up to three sites to ask the same question, and link them to the comparison slots.
   * Contacts no site: the visitor still allows each one on the runtime's card.
   *
   * :param bind: Links slots to network URLs: ({slot: url}) => boolean. A slot it is not
   *   given is cleared, so a site from an earlier job is never asked again.
   */
  async lineUp({ job, limits: asked = [] }, bind) {
    const found = await this.search({ query: job, limit: MAX_LIMIT, callableOnly: true });
    if (!found.ok) return found;
    // The page's limits always hold; a request can only add to them.
    const limits = [...new Set([...(this.limits ?? []), ...asked])].filter((id) => id in LIMITS);
    const { picked: sites, skipped } = lineUp(this, found.results, new URL("./", import.meta.url).origin, limits);
    if (!bind(Object.fromEntries(sites.map((s) => [s.slot, s.networkUrl])))) return { ok: false, reason: "The sites could not be linked. Reload the page and try again." };
    if (!sites.length) {
      return { ok: false, reason: skipped
        ? `${skipped} site${skipped === 1 ? "" : "s"} could do this job, but none within the visitor's limits (${limits.map((id) => LIMITS[id].label.toLowerCase()).join("; ")}), so there is nobody to ask.`
        : "No site in the index both does this job and passes Rayo's checks, so there is nobody to ask." };
    }
    this.lastSites = sites;
    return { ok: true, job: found.query, builtAt: found.builtAt, sites, ...(limits.length ? { limits: limits.map((id) => LIMITS[id].label), leftOutForLimits: skipped } : {}) };
  }

  network(url) {
    return this.index.networks.find((n) => n.url === url) ?? null;
  }
}

/**
 * The page object and its form. Kept apart from SearchPage so the bridge, which has no
 * page, can use the search alone.
 */
export class App {
  static page = new SearchPage();
  /** Links comparison slots to network URLs. The assistant sets it once it has booted (site.js). */
  static bindSlots = () => false;

  static async mount() {
    const form = document.querySelector("#search-form");
    const input = document.querySelector("#q");
    const act = document.querySelector("#must-act");
    const list = document.querySelector("#results");
    const status = document.querySelector("#search-status");
    document.querySelector("#network-url").textContent = new URL("rayo", new URL("./", import.meta.url)).href;
    try {
      const info = await App.page.info();
      document.querySelector("#index-stats").textContent =
        `${info.networks} agent networks on ${info.sites} sites, crawled ${new Date(info.builtAt).toUTCString().slice(5, 16)}. ${info.probed} probed.`;
    } catch (error) {
      status.textContent = "The index could not load. Try again later.";
      return;
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = await App.page.search({ query: input.value, limit: 10, mustAct: act.checked || undefined });
      App.render(list, status, result);
    });
    const q = new URLSearchParams(location.search).get("q");
    if (q) {
      input.value = q;
      form.requestSubmit();
    }
  }

  static render(list, status, result) {
    list.replaceChildren();
    if (!result.ok) {
      status.textContent = result.reason;
      return;
    }
    status.textContent = !result.results.length
      ? `No agent site matches “${result.query}” yet.`
      : result.fullMatch
        ? `${result.results.length} results for “${result.query}”`
        : `No site matches all of “${result.query}”. These match part of it.`;
    for (const r of result.results) {
      const n = App.page.network(r.networkUrl);
      const li = document.createElement("li");
      li.className = "result";
      const h = document.createElement("h3");
      const a = document.createElement("a");
      a.href = n.site;
      a.textContent = r.name;
      h.append(a);
      const url = document.createElement("code");
      url.textContent = r.networkUrl;
      const p = document.createElement("p");
      p.textContent = r.description;
      const meta = document.createElement("p");
      meta.className = "meta";
      meta.textContent = `score ${r.score.toFixed(2)} · rank ${r.rank.toFixed(2)}${r.canAct ? " · can act" : ""}${r.linkedFrom ? ` · linked from ${r.linkedFrom} site${r.linkedFrom > 1 ? "s" : ""}` : ""}`;
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Why it ranks here";
      const ul = document.createElement("ul");
      for (const c of n.checks) {
        const item = document.createElement("li");
        item.className = c.pass === null ? "na" : c.pass ? "pass" : "fail";
        item.textContent = `${c.pass === null ? "–" : c.pass ? "✓" : "✗"} ${c.id}: ${c.detail}`;
        ul.append(item);
      }
      const record = document.createElement("li");
      record.className = "na";
      record.textContent = `– record: ${n.record?.text ?? "no history yet"}`;
      ul.append(record);
      if (n.permissions) {
        const may = document.createElement("li");
        may.className = "na";
        may.textContent = `– permissions: ${n.permissions.text}`;
        ul.append(may);
      }
      details.append(summary, ul);
      li.append(h, url, p, meta, details);
      list.append(li);
    }
  }
}

// The bridge frame imports this module too, and has no search form.
if (typeof window !== "undefined" && document.querySelector("#search-form")) App.mount();
