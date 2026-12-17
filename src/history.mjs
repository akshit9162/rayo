// Each network's daily result, so rank can count how long a site has worked, not only whether
// it works today. data/history.json keeps one entry per crawl day: "YYYY-MM-DD" -> 1 or 0.

// The checks a working network must not fail. A check that does not apply (null) does not count.
export const REQUIRED = ["manifest", "definition", "cors", "integrity", "safety"];
// The track record looks back this many crawl days; history keeps twice that.
export const WINDOW = 30;
const KEEP = WINDOW * 2;
// Fewer days than this is too little to say anything, so the signal is left out.
export const MIN_DAYS = 3;

/** 1 when no required check fails, else 0. */
export function passedToday(checks) {
  return checks.some((c) => REQUIRED.includes(c.id) && c.pass === false) ? 0 : 1;
}

/**
 * Add one day's results to the history. A day already recorded is replaced.
 * @param {{days: Object<string, Object<string, number>>}} history network URL -> date -> 0|1
 * @param {{generatedAt: string, networks: {url: string, checks: object[]}[]}} index
 */
export function recordDay(history, index) {
  const date = index.generatedAt.slice(0, 10);
  const days = { ...(history?.days ?? {}) };
  for (const n of index.networks) {
    const entries = { ...(days[n.url] ?? {}), [date]: passedToday(n.checks) };
    const kept = Object.keys(entries).sort().slice(-KEEP);
    days[n.url] = Object.fromEntries(kept.map((d) => [d, entries[d]]));
  }
  return { updated: index.generatedAt, days };
}

/**
 * Summarise a network's last WINDOW crawl days.
 * @param {Object<string, number>} entries date -> 0|1, including today
 * @returns {{days: number, passed: number, since: string|null, passingSince: string|null, failingSince: string|null, regressions: number, lastFail: string|null}}
 */
export function trackRecord(entries) {
  const dates = Object.keys(entries ?? {}).sort().slice(-WINDOW);
  let passed = 0, regressions = 0, lastFail = null, passingSince = null, failingSince = null, prev = null;
  for (const d of dates) {
    const ok = entries[d] === 1;
    if (ok) passed++;
    else lastFail = d;
    if (prev === 1 && !ok) regressions++;
    if (ok && prev !== 1) passingSince = d;
    if (!ok && prev !== 0) failingSince = d;
    if (ok) failingSince = null;
    else passingSince = null;
    prev = ok ? 1 : 0;
  }
  return { days: dates.length, passed, since: dates[0] ?? null, passingSince, failingSince, regressions, lastFail };
}

/** The rank signal: share of recorded days passed, or null with too few days. */
export function recordSignal(record) {
  return record.days >= MIN_DAYS ? Math.round((record.passed / record.days) * 1000) / 1000 : null;
}

/** One line for a person: "passing 19 of the last 22 crawl days, since 2026-11-28". */
export function describeRecord(record) {
  if (!record.days) return "no history yet";
  if (record.days < MIN_DAYS) return `seen on ${record.days} crawl day${record.days === 1 ? "" : "s"} so far`;
  const streak = record.passingSince ? `, passing since ${record.passingSince}` : `, failing since ${record.failingSince}`;
  const drops = record.regressions ? `, broke ${record.regressions} time${record.regressions === 1 ? "" : "s"}` : "";
  return `passed ${record.passed} of the last ${record.days} crawl days${streak}${drops}`;
}
