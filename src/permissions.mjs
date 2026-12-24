// What a network may do once a visitor's page calls it: the actions its bridge shares, by
// effect, the other sites and MCP servers it contacts, and who may call its actions.
// Everything comes from the crawl, never from the site's own description of itself.

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url);
  }
};

/**
 * @param {{base: string, bridge: {actions: {name: string, effect: string}[], publicCallers: boolean, unread?: boolean}}} site
 * @param {{url: string, mcp?: string[]}} n
 * @param {{from: string, to: string, kind: string}[]} edges
 */
export function permissionsOf(site, n, edges) {
  const own = new URL(n.url).origin;
  const names = (effect) => site.bridge.actions.filter((a) => a.effect === effect).map((a) => a.name).sort();
  const partners = new Set();
  for (const e of edges) {
    if (e.kind !== "tool" || e.from !== n.url) continue;
    const origin = new URL(e.to).origin;
    if (origin !== own) partners.add(origin);
  }
  return {
    reads: names("read"),
    writes: names("write"),
    irreversible: names("irreversible"),
    partners: [...partners].sort(),
    mcp: [...new Set((n.mcp ?? []).map(hostOf))].sort(),
    callers: site.bridge.actions.length === 0 ? "none" : site.bridge.publicCallers ? "any site" : "named sites",
    ...(site.bridge.unread && { unknown: true }),
  };
}

const list = (xs, max = 4) => (xs.length > max ? `${xs.slice(0, max).join(", ")} and ${xs.length - max} more` : xs.join(", "));

/** One line for a person, as a consent decision needs it. */
export function describePermissions(p) {
  const can = [];
  if (p.irreversible.length) can.push(`cannot-undo actions: ${list(p.irreversible)}`);
  if (p.writes.length) can.push(`changes: ${list(p.writes)}`);
  if (p.reads.length) can.push(`${p.reads.length} read${p.reads.length === 1 ? "" : "s"}`);
  const shared = p.callers === "named sites" ? " (with named sites only)" : "";
  const known = can.length ? `Can do for other sites: ${can.join("; ")}${shared}` : p.unknown ? "" : "Shares no actions";
  const does = [known, p.unknown && "Its shared actions could not all be read"].filter(Boolean).join(". ");
  const contacts = [...p.partners.map(hostOf), ...p.mcp];
  const reach = contacts.length ? `Contacts ${list(contacts)}` : "Contacts no other site";
  return `${does}. ${reach}. Gets only the request text, no chat history or private data.`;
}

/**
 * What a network may do now that it could not before: the signal behind a "permission-widened" event.
 * @returns {string[]} one phrase per new power, empty when nothing widened
 */
export function widened(before, after) {
  if (!before || !after) return [];
  const added = (key) => {
    const had = new Set(before[key]);
    return after[key].filter((x) => !had.has(x));
  };
  const out = [];
  const irr = added("irreversible");
  // An action that went from read to write is new to the writes list.
  const writes = added("writes");
  if (before.unknown) {
    // Nobody can say when these appeared, only that they were not on record.
    const seen = [irr.length && `cannot-undo actions ${irr.join(", ")}`, writes.length && `actions that change things ${writes.join(", ")}`].filter(Boolean);
    if (seen.length && !after.unknown) out.push(`its shared actions can be read again: ${seen.join("; ")}`);
  } else {
    if (irr.length) out.push(`new cannot-undo action${irr.length > 1 ? "s" : ""}: ${irr.join(", ")}`);
    if (writes.length) out.push(`new action${writes.length > 1 ? "s that change" : " that changes"} things: ${writes.join(", ")}`);
  }
  const partners = added("partners");
  if (partners.length) out.push(`now contacts ${partners.map(hostOf).join(", ")}`);
  const mcp = added("mcp");
  if (mcp.length) out.push(`now uses MCP server${mcp.length > 1 ? "s" : ""} ${mcp.join(", ")}`);
  if (!before.unknown && before.callers !== "any site" && after.callers === "any site" && (after.writes.length || after.irreversible.length)) out.push("its changing actions are now open to any site");
  return out;
}
