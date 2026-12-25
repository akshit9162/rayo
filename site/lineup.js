// Picks the agent sites Rayo asks when a visitor wants answers compared. The choice is made
// here, from the crawl's evidence, so a model can neither pick a site nor invent one.

/** The network's comparison slots (rayo.hocon, link_slots), in the order they are filled. */
export const SLOTS = ["site_1", "site_2", "site_3"];

// A site that fails one of these is never asked: it cannot run, or may not be what it says.
const MUST_PASS = ["manifest", "definition", "cors", "integrity", "safety", "original"];
// A site must match this share of the job's meaning (the search's own floor for an answer), and
// this share of what the best match does. Otherwise a bakery is asked about pizza.
const MIN_COVER = 0.37;
const MIN_OF_BEST = 2 / 3;

/**
 * Limits a visitor can put on the sites Rayo asks, each a test of a network's permissions.
 * A network with no permissions recorded, or with unknown ones, fails every limit, so a limit never lets through
 * a site Rayo knows nothing about.
 */
export const LIMITS = {
  read_only: { label: "Only sites that can't change anything", ok: (p) => !p.writes.length && !p.irreversible.length },
  no_irreversible: { label: "No actions that can't be undone", ok: (p) => !p.irreversible.length },
  no_onward_calls: { label: "Only sites that contact no other site", ok: (p) => !p.partners.length && !p.mcp.length },
};
const allowed = (n, limits) => limits.every((id) => n.permissions && !n.permissions.unknown && LIMITS[id]?.ok(n.permissions));

/**
 * The best site for each comparison slot, at most one per origin, since the visitor allows
 * each origin once and the runtime asks each network once per message.
 *
 * :param page: A loaded SearchPage.
 * :param results: Results of page.search(), best first.
 * :param self: This page's origin, which is never asked.
 * :param limits: Names from LIMITS that every site asked must meet.
 * :return: One entry per filled slot, and how many sites the limits ruled out.
 */
export function lineUp(page, results, self, limits = []) {
  const skipped = new Set();
  const floor = Math.max(MIN_COVER, MIN_OF_BEST * Math.max(0, ...results.map((r) => r.cover)));
  const origins = new Set([self]);
  const picked = [];
  for (const r of results) {
    if (picked.length === SLOTS.length) break;
    const n = page.network(r.networkUrl);
    const origin = new URL(n.url).origin;
    if (origins.has(origin) || r.cover < floor) continue;
    const result = (id) => n.checks.find((c) => c.id === id)?.pass;
    if (MUST_PASS.some((id) => result(id) === false)) continue;
    // Its bridge never answers, so the visitor would have to open a window to go on.
    if (n.bridgeAnswers === false) continue;
    if (!allowed(n, limits)) {
      skipped.add(origin);
      continue;
    }
    origins.add(origin);
    picked.push({
      slot: SLOTS[picked.length],
      name: n.brand || n.name,
      networkUrl: n.url,
      page: n.site,
      description: n.description.slice(0, 160),
      evidence: {
        rank: n.score,
        probes: n.checks.find((c) => c.id === "probes")?.detail ?? "not probed yet",
        trackRecord: n.record?.text ?? "no history yet",
        permissions: n.permissions?.text ?? null,
        sharesLiveData: result("live_for_callers") === true,
        canAct: n.signals.acts > 0,
        saysItCannot: n.cannotDo[0]?.slice(0, 200) ?? null,
      },
    });
  }
  return { picked, skipped: skipped.size };
}
