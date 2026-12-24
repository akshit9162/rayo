// Compare what agent sites offered, in code: every number in an offer must appear in that
// site's own reply, and the best pick follows the visitor's priority, not the model's taste.

export const NOT_STATED = "not stated";
// The offer fields, in table order. conditions is a list; the rest are short strings.
export const FIELDS = ["price", "currency", "included", "timing", "conditions", "validUntil"];
export const PRIORITIES = ["cheapest", "fastest", "fewest_conditions", "none"];

const stated = (v) => typeof v === "string" && v.trim() !== "" && v.trim().toLowerCase() !== NOT_STATED;

// Space, European and repeated-dot grouping are matched whole; the last branch is the everyday "1,200.50".
const NUMBER = /(?<![\d.,])(?:\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d{1,3}(?:\.\d{3})+,\d{1,2}(?!\d)|\d{1,3}(?:\.\d{3}){2,}(?![.\d]))|\d[\d,]*(?:\.\d+)?/g;

function valuesOf(token) {
  let t = token.replace(/\s/g, "");
  if ((t !== token && /,\d{1,2}$/.test(t)) || /\.\d{3}[.,]/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  // A comma groups digits before three of them, or in Indian style (1,20,000); any other comma separates numbers.
  return t.split(/,(?!(?:\d\d,)*\d{3}(?!\d))/).filter(Boolean).map((part) => Number(part.replace(/,/g, ""))).filter(Number.isFinite);
}

/** Every number in a text, as values: "1,200.50" -> 1200.5, "€45" -> 45, "2027-01-31" -> 2027, 1, 31. */
export function numbersIn(text) {
  return [...String(text ?? "").matchAll(NUMBER)].flatMap((m) => valuesOf(m[0]));
}

// A month counts only beside a day or year, so the verb "may" and words like "marinara" add nothing.
const MONTHS = ["jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "june?", "july?", "aug(?:ust)?", "sep(?:t(?:ember)?)?", "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?"];
const DAY_OR_YEAR = "(?:\\d{4}|\\d{1,2}(?:st|nd|rd|th)?)";
function monthsIn(text) {
  return MONTHS.flatMap((m, i) => (new RegExp(`(?<![\\d.,])\\b${DAY_OR_YEAR}[\\s-]*(?:of\\s+)?${m}\\b|\\b${m}\\b[\\s.,-]*${DAY_OR_YEAR}(?![a-z\\d])`, "i").test(text) ? [i + 1] : []));
}

/**
 * The fields of one offer whose numbers its site never said.
 * @param {object} offer the fields of FIELDS, each a string or "not stated" (conditions: a list)
 * @param {string|null} reply everything the site said, or null when it did not answer
 * @returns {string[]} field names, in FIELDS order
 */
export function unsupported(offer, reply) {
  const said = new Set(numbersIn(reply));
  const saidInDates = new Set([...said, ...monthsIn(String(reply ?? ""))]);
  const flagged = [];
  for (const field of FIELDS) {
    const values = field === "conditions" ? (offer.conditions ?? []) : [offer[field]];
    const nums = values.filter(stated).flatMap(numbersIn);
    const known = field === "timing" || field === "validUntil" ? saidInDates : said;
    if (reply == null ? values.some(stated) : nums.some((n) => !known.has(n))) flagged.push(field);
  }
  return flagged;
}

const CURRENCY = "(?:(?:US)?\\$|[€£₹¥₩]|(?<![a-z])(?:USD|EUR|GBP|INR|JPY|CNY|AUD|CAD|CHF|SGD|AED|NZD|HKD|Rs\\.?)(?![a-z]))";
const SYMBOLS = { $: "USD", US$: "USD", "€": "EUR", "£": "GBP", "₹": "INR", RS: "INR", "RS.": "INR" };
function currencyOf(text) {
  const mark = String(text).match(new RegExp(CURRENCY, "i"))?.[0].toUpperCase();
  return mark && (SYMBOLS[mark] ?? mark);
}

/** The amount in a price: the number beside a currency mark, else the only number. Null when that would be a guess. */
export function amountOf(price) {
  if (!stated(price)) return null;
  const numbers = [...price.matchAll(NUMBER)];
  const before = new RegExp(`${CURRENCY}\\s*$`, "i");
  // The optional range keeps "10-20 USD" at its low end.
  const after = new RegExp(`^(?:\\s*(?:-|–|to)\\s*[\\d.,]+)?\\s*${CURRENCY}`, "i");
  const marked = numbers.find((m) => before.test(price.slice(0, m.index)) || after.test(price.slice(m.index + m[0].length)));
  const token = (marked ?? (numbers.length === 1 ? numbers[0] : null))?.[0];
  // "1.200" is 1.2 to one writer and 1200 to another.
  if (!token || /^[1-9]\d{0,2}\.\d{3}$/.test(token)) return null;
  const values = valuesOf(token);
  return values.length === 1 ? values[0] : null;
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
    const currencies = new Set(scored.map(({ r }) => {
      const { currency, price } = r.offer;
      return stated(currency) ? (currencyOf(currency) ?? currency.trim().toUpperCase()) : (currencyOf(price) ?? "?");
    }));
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
