import { test } from "node:test";
import assert from "node:assert/strict";
import { visit } from "../src/visit.mjs";

test("visit: an allowed peer that only hosts the site's MCP endpoint is not crawled as a site", async () => {
  const manifest = {
    brand: "Knot", llm_router: { base_url: "https://r.example" },
    networks: [],
    allowed_peers: ["https://api.knot.example", "https://partner.example"],
    agent_mcp: { available: true, url: "https://api.knot.example/api/verified/mcp" },
  };
  const get = async (url) => ({ ok: true, status: 200, json: manifest, text: JSON.stringify(manifest), finalUrl: url });
  const { edges } = await visit("https://knot.example/verified/", get, { sha256: async () => "x" });
  assert.deepEqual(edges.filter((e) => e.kind === "peer").map((e) => e.to), ["https://partner.example/"]);
});
