// The four reads the page's assistant and the bridge both register, so the network's
// instructions fit both. The bridge must not import site-actions.js: crawlers read a bridge
// and its imports as text, and would count that file's page-only actions as shared.

/**
 * :param page: A SearchPage.
 * :return: The action definitions.
 */
export function sharedReads(page) {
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
      name: "search_mcp_events",
      description: "Search the event types that public MCP servers offer through the MCP Events extension, such as \"new order\" or \"build failed\". Returns up to 10 event types, best first, each with its server's name and MCP URL, the event's name and description, how it can be delivered (poll, push or webhook) and its subscription arguments. An agent subscribes to them with its own MCP client; this site cannot. From Rayo's census of the MCP Registry. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 2, maxLength: 200, description: "What should happen, in a few plain words." },
          limit: { type: "integer", minimum: 1, maximum: 10, description: "How many results. Default 5." },
        },
      },
      execute: (args) => page.mcpEvents(args),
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
