import assert from "node:assert/strict";
import test from "node:test";
import { describeRecord, passedToday, recordDay, recordSignal, trackRecord } from "../src/history.mjs";

const ok = [{ id: "manifest", pass: true }, { id: "integrity", pass: null }, { id: "probes", pass: false }];
const broken = [{ id: "definition", pass: false }];

test("a day passes unless a required check fails; other checks and n/a do not count", () => {
  assert.equal(passedToday(ok), 1);
  assert.equal(passedToday(broken), 0);
});

test("recording a day twice replaces it, and old days fall off", () => {
  let h = { days: {} };
  h = recordDay(h, { generatedAt: "2026-12-01T03:00:00Z", networks: [{ url: "u", checks: broken }] });
  h = recordDay(h, { generatedAt: "2026-12-01T09:00:00Z", networks: [{ url: "u", checks: ok }] });
  assert.deepEqual(h.days.u, { "2026-12-01": 1 });
  for (let d = 1; d <= 70; d++) h = recordDay(h, { generatedAt: new Date(Date.UTC(2027, 0, d)).toISOString(), networks: [{ url: "u", checks: ok }] });
  assert.equal(Object.keys(h.days.u).length, 60);
  assert.ok(!("2026-12-01" in h.days.u));
});

test("the record counts passes, breaks and the current streak", () => {
  const r = trackRecord({ "2026-12-01": 1, "2026-12-02": 1, "2026-12-03": 0, "2026-12-04": 0, "2026-12-05": 1, "2026-12-06": 0 });
  assert.deepEqual(r, { days: 6, passed: 3, since: "2026-12-01", passingSince: null, failingSince: "2026-12-06", regressions: 2, lastFail: "2026-12-06" });
  assert.equal(recordSignal(r), 0.5);
  assert.equal(describeRecord(r), "passed 3 of the last 6 crawl days, failing since 2026-12-06, broke 2 times");
  const good = trackRecord({ "2026-12-01": 0, "2026-12-02": 1, "2026-12-03": 1 });
  assert.equal(describeRecord(good), "passed 2 of the last 3 crawl days, passing since 2026-12-02");
});

test("too few days give no signal", () => {
  const r = trackRecord({ "2026-12-01": 1, "2026-12-02": 1 });
  assert.equal(recordSignal(r), null);
  assert.equal(describeRecord(r), "seen on 2 crawl days so far");
  assert.equal(describeRecord(trackRecord({})), "no history yet");
});
