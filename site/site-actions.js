// Registers Rayo's operations with the agent runtime. agent-manifest.json loads this
// module through "actions.module". Only the names in "actions.agentTools" become model
// tools, called website_<name>. Every action only reads the public index.
import { App } from "./script.js";
import { compareOffers, FIELDS, NOT_STATED, PRIORITIES } from "./lib/offers.mjs";

/**
 * The page's searches as actions the assistant can call. They wrap SearchPage, so the
 * assistant, the page's form and other sites' agents share one set of rules.
 */
export class SiteActions {
  static registerActions(actions) {
    for (const definition of SiteActions.definitions(App.page)) actions.register(definition);
    actions.register(SiteActions.lineUp(App));
    actions.register(SiteActions.compareOffers(App));
  }

  /**
   * Checks the offers the model read out of each site's reply against what the site said,
   * and picks the best one for the visitor's priority. Page-only, like line_up_sites:
   * the replies it checks against are the ones this page's runtime received.
   */
  static compareOffers(app) {
    const text = { type: "string", maxLength: 300 };
    return {
      name: "compare_offers",
      description: `Check each lined-up site's offer and pick the best one for the visitor. Give one offer per site that was asked, with every field copied from that site's reply in its own words and numbers, or "${NOT_STATED}". Returns the rows, which fields have numbers the site never said, whether each answer comes from live data, and the best pick. Contacts no site.`,
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["priority", "offers"],
        properties: {
          priority: { type: "string", enum: PRIORITIES, description: "What the visitor said matters most; none when they did not say." },
          offers: {
            type: "array",
            maxItems: 3,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["slot", ...FIELDS],
              properties: {
                slot: { type: "string", enum: ["site_1", "site_2", "site_3"] },
                price: text, currency: text, included: text, timing: text,
                conditions: { type: "array", maxItems: 10, items: text },
                validUntil: text,
              },
            },
          },
        },
      },
      execute: ({ priority, offers }) => {
        const sites = app.page.lastSites ?? [];
        if (!sites.length) return { ok: false, reason: "No sites are lined up. Call website_line_up_sites first." };
        const bySlot = new Map(offers.map((o) => [o.slot, o]));
        const empty = Object.fromEntries(FIELDS.map((f) => [f, f === "conditions" ? [] : NOT_STATED]));
        const rows = sites.map((s) => ({
          slot: s.slot,
          name: s.name,
          page: s.page,
          rank: s.evidence.rank,
          sharesLiveData: s.evidence.sharesLiveData,
          reply: app.replies?.get(new URL(s.networkUrl).host) ?? null,
          offer: { ...empty, ...(bySlot.get(s.slot) ?? {}) },
        }));
        return { ok: true, ...compareOffers(rows, priority) };
      },
    };
  }

  /**
   * Links the comparison slots on this page. It is not shared through the bridge, because
   * the slots belong to the page the visitor is on.
   *
   * :param app: The page object, with its SearchPage and bindSlots().
   * :return: The action definition.
   */
  static lineUp(app) {
    return {
      name: "line_up_sites",
      description: "Choose up to 3 agent sites for one job and link them to the tools site_1, site_2 and site_3. Returns each site's slot, name, page and the evidence Rayo has for it. Contacts no site. Call it once, before asking any site.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["job"],
        properties: {
          job: { type: "string", minLength: 2, maxLength: 200, description: "The job in a few plain words, without names, dates or other details." },
          limits: { type: "array", maxItems: 3, items: { type: "string", enum: ["read_only", "no_irreversible", "no_onward_calls"] }, description: "Limits the visitor asked for: read_only (sites that can't change anything), no_irreversible (no actions that can't be undone), no_onward_calls (sites that contact no other site). The page's own limits always apply as well." },
        },
      },
      execute: (args) => app.page.lineUp(args, (links) => app.bindSlots(links)),
    };
  }

  /**
   * The four shared reads. The bridge registers the same definitions, so the network's
   * instructions fit both.
   *
   * :param page: A SearchPage.
   * :return: The action definitions.
   */
  static definitions(page) {
    return [
      {
        name: "search_agentic_web",
        description: "Search the crawled index of open agentic websites for a job, such as \"order pizza\" or \"check a contract\". Returns up to 10 networks, best first, each with its networkUrl (what another agent site calls), score, whether it can act (book, order) or only talk, the checks it failed and its probe results. Changes nothing. Call it before naming any site.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: {
            query: { type: "string", minLength: 2, maxLength: 200, description: "The job in a few plain words, without the visitor's personal details." },
            limit: { type: "integer", minimum: 1, maximum: 10, description: "How many results. Default 5." },
            mustAct: { type: "boolean", description: "true for only sites that can take actions such as bookings or orders. Leave it out to let the query decide." },
            callableOnly: { type: "boolean", description: "true for only networks another site can load (CORS open)." },
          },
        },
        execute: (args) => page.search(args),
      },
      {
        name: "get_network_report",
        description: "Read every check and signal for one network: conformance, integrity, safety, probes, links from other sites, shared actions and what it cannot do. Changes nothing. Call it with a networkUrl from website_search_agentic_web when the visitor asks why a site ranks where it does or whether it is safe to link to.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["networkUrl"],
          properties: {
            networkUrl: { type: "string", minLength: 8, maxLength: 400, description: "A networkUrl exactly as website_search_agentic_web returned it." },
          },
        },
        execute: (args) => page.report(args),
      },
      {
        name: "search_webmcp_tools",
        description: "Search the WebMCP tools that live web pages register for in-browser agents, such as \"add to cart\" or \"search flights\". Returns up to 10 tools, best first, each with the page that registers it (site), its name, its description and the words it matched. These are page tools, not agent networks: a visitor uses them in a browser with a WebMCP agent, and this site cannot call them. From Rayo's WebMCP census, one page load per site. Changes nothing.",
        effect: "read",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: {
            query: { type: "string", minLength: 2, maxLength: 200, description: "What the tool should do, in a few plain words." },
            limit: { type: "integer", minimum: 1, maximum: 10, description: "How many results. Default 5." },
          },
        },
        execute: (args) => page.webmcpTools(args),
      },
      {
        name: "get_index_info",
        description: "Read when the index was built, how many sites, networks and links it holds, how many were probed, and the ranking weights and penalties. Changes nothing. Call it when the visitor asks how Rayo works, how fresh it is, or how ranking is decided.",
        effect: "read",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: () => page.info(),
      },
    ];
  }
}

export const registerActions = SiteActions.registerActions;
