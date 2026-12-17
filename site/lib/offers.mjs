// Compare what agent sites offered, in code: every number in an offer must appear in that
// site's own reply, and the best pick follows the visitor's priority, not the model's taste.

export const NOT_STATED = "not stated";
// The offer fields, in table order. conditions is a list; the rest are short strings.
export const FIELDS = ["price", "currency", "included", "timing", "conditions", "validUntil"];
export const PRIORITIES = ["cheapest", "fastest", "fewest_conditions", "none"];

const stated = (v) => typeof v === "string" && v.trim() !== "" && v.trim().toLowerCase() !== NOT_STATED;

/** Every number in a text, as values: "1,200.50" -> 1200.5, "€45" -> 45, "2027-01-31" -> 2027, 1, 31. */
export function numbersIn(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    // A comma followed by exactly three digits groups thousands; any other comma separates numbers.
    for (const part of m[0].split(/,(?!\d{3}(?:\D|$))/)) {
      const n = Number(part.replace(/,/g, ""));
      if (Number.isFinite(n) && part !== "") out.push(n);
    }
  }
  return out;
}

// The months, so a date written "31 January 2027" also counts as containing 1.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function replyNumbers(reply) {
  const found = new Set(numbersIn(reply));
  const lower = String(reply ?? "").toLowerCase();
  MONTHS.forEach((m, i) => {
    if (new RegExp(`\\b${m}[a-z]*\\b`).test(lower)) found.add(i + 1);
  });
  return found;
}

/**
 * The fields of one offer whose numbers its site never said.
 * @param {object} offer the fields of FIELDS, each a string or "not stated" (conditions: a list)
 * @param {string|null} reply everything the site said, or null when it did not answer
 * @returns {string[]} field names, in FIELDS order
 */
export function unsupported(offer, reply) {
  const said = replyNumbers(reply);
  const flagged = [];
  for (const field of FIELDS) {
    const values = field === "conditions" ? (offer.conditions ?? []) : [offer[field]];
    const nums = values.filter(stated).flatMap(numbersIn);
    if (reply == null ? values.some(stated) : nums.some((n) => !said.has(n))) flagged.push(field);
  }
  return flagged;
}

/** The first amount in a price, or null. */
export function amountOf(price) {
  return stated(price) ? (numbersIn(price)[0] ?? null) : null;
}

const UNIT_HOURS = { minute: 1 / 60, min: 1 / 60, hour: 1, hr: 1, h: 1, day: 24, week: 168, wk: 168, month: 720 };
/** How long until done, in hours: "3-5 business days" -> 120, "same day" -> 24, "instant" -> 0. Null when unclear. */
export function hoursOf(timing) {
  if (!stated(timing)) return null;
  const t = timing.toLowerCase();
  if (/\b(instant|immediate|right away|at once)/.test(t)) return 0;
  if (/\bsame[- ]day\b|\btoday\b/.test(t)) return 24;
  const m = t.match(/(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(?:business\s+|working\s+)?(minute|min|hour|hr|h|day|week|wk|month)s?\b/);
  if (!m) return null;
  return Number(m[2] ?? m[1]) * UNIT_HOURS[m[3]];
}

const PICKS = {
  cheapest: { value: (r) => amountOf(r.offer.price), what: (r) => `the lowest price it stated, ${r.offer.price}` },
  fastest: { value: (r) => hoursOf(r.offer.timing), what: (r) => `the shortest time it stated, ${r.offer.timing}` },
  fewest_conditions: { value: (r) => (r.answered ? (r.offer.conditions ?? []).filter(stated).length : null), what: (r) => `the fewest conditions (${(r.offer.conditions ?? []).filter(stated).length})` },
};

/**
 * One row per site plus the best pick for the visitor's priority.
 * @param {{slot: string, name: string, page: string, rank: number, sharesLiveData: boolean, reply: string|null, offer: object}[]} sites
 * @param {string} priority one of PRIORITIES
 */
export function compareOffers(sites, priority = "none") {
  const rows = sites.map((s) => {
    const answered = s.reply != null && s.reply.trim() !== "";
    return {
      slot: s.slot,
      name: s.name,
      page: s.page,
      rank: s.rank,
      answered,
      offer: s.offer,
      source: s.sharesLiveData ? "live data" : "the agent's own words",
      notInItsAnswer: answered ? unsupported(s.offer, s.reply) : [],
    };
  });
  // Only an offer that states something, all of whose numbers check out, can be picked.
  const eligible = rows.filter((r) => r.answered && r.notInItsAnswer.length === 0 && FIELDS.some((f) => f !== "currency" && [r.offer[f]].flat().some(stated)));
  const byRank = (a, b) => b.rank - a.rank;
  const pick = PICKS[priority];
  if (!pick) {
    const top = [...eligible].sort(byRank)[0];
    return {
      rows,
      priority: "none",
      best: top ? { slot: top.slot, name: top.name, reason: "no priority was given, so the best-ranked site whose answer checks out" } : null,
      ...(top ? {} : { note: "No site stated an offer that checks out." }),
    };
  }
  let scored = eligible.map((r) => ({ r, v: pick.value(r) })).filter((x) => x.v != null);
  if (priority === "cheapest") {
    const currencies = new Set(scored.map((x) => (stated(x.r.offer.currency) ? x.r.offer.currency.trim().toUpperCase() : "?")));
    if (currencies.size > 1) return { rows, priority, best: null, note: "The prices are in different or unstated currencies, so Rayo does not rank them." };
  }
  scored.sort((a, b) => a.v - b.v || byRank(a.r, b.r));
  const best = scored[0]?.r;
  return {
    rows,
    priority,
    best: best ? { slot: best.slot, name: best.name, reason: pick.what(best) } : null,
    ...(best ? {} : { note: `No answer that checks out states a ${priority === "cheapest" ? "price" : priority === "fastest" ? "time" : "set of conditions"}.` }),
  };
}
