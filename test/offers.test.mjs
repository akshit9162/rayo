import assert from "node:assert/strict";
import test from "node:test";
import { compareOffers, hoursOf, numbersIn, unsupported } from "../src/offers.mjs";

test("numbers are read the way people write them", () => {
  assert.deepEqual(numbersIn("€1,200.50 or 45, 60 and 2027-01-31"), [1200.5, 45, 60, 2027, 1, 31]);
  assert.deepEqual(numbersIn("no numbers"), []);
});

test("an offer's numbers must appear in the site's own reply", () => {
  const reply = "Compensation is EUR 400 for flights over 1,500 km. Claim within 2 years; valid until 31 January 2027.";
  const offer = { price: "400", currency: "EUR", included: "flights over 1,500 km", timing: "not stated", conditions: ["claim within 2 years"], validUntil: "2027-01-31" };
  assert.deepEqual(unsupported(offer, reply), []);
  assert.deepEqual(unsupported({ ...offer, price: "600" }, reply), ["price"], "a planted price is caught");
  assert.deepEqual(unsupported({ ...offer, conditions: ["claim within 3 years"] }, reply), ["conditions"]);
  assert.deepEqual(unsupported(offer, null), ["price", "currency", "included", "conditions", "validUntil"], "no reply supports nothing");
});

test("timings become hours; unclear ones stay unknown", () => {
  assert.equal(hoursOf("3-5 business days"), 120);
  assert.equal(hoursOf("within 48 hours"), 48);
  assert.equal(hoursOf("same day"), 24);
  assert.equal(hoursOf("instant"), 0);
  assert.equal(hoursOf("soon"), null);
  assert.equal(hoursOf("not stated"), null);
});

const site = (slot, rank, reply, offer, sharesLiveData = false) => ({ slot, name: slot, page: `https://${slot}.example/`, rank, sharesLiveData, reply, offer });
const blank = { currency: "not stated", included: "not stated", timing: "not stated", conditions: [], validUntil: "not stated" };

test("the best pick follows the priority and skips answers that do not check out", () => {
  const sites = [
    site("a", 0.9, "It costs 120 USD and takes 5 days.", { ...blank, price: "120", currency: "USD", timing: "5 days" }, true),
    site("b", 0.5, "It costs 90 USD and takes 2 days. You must sign up and pay upfront.", { ...blank, price: "90", currency: "USD", timing: "2 days", conditions: ["sign up", "pay upfront"] }),
    site("c", 0.7, "It costs 100 USD.", { ...blank, price: "60", currency: "USD" }),
    site("d", 0.8, null, { ...blank, price: "50", currency: "USD" }),
  ];
  const cheap = compareOffers(sites, "cheapest");
  assert.deepEqual(cheap.best, { slot: "b", name: "b", reason: "the lowest price it stated, 90" });
  assert.deepEqual(cheap.rows.find((r) => r.slot === "c").notInItsAnswer, ["price"]);
  assert.equal(cheap.rows.find((r) => r.slot === "d").answered, false);
  assert.equal(cheap.rows[0].source, "live data");
  assert.equal(cheap.rows[1].source, "the agent's own words");
  assert.equal(compareOffers(sites, "fastest").best.slot, "b");
  assert.equal(compareOffers(sites, "fewest_conditions").best.slot, "a");
  assert.equal(compareOffers(sites, "none").best.slot, "a", "with no priority, the best-ranked answer that checks out");
});

test("a site that stated nothing is never the best fit", () => {
  const r = compareOffers([site("a", 0.9, "I can't quote that.", { ...blank, price: "not stated", conditions: ["not stated"] })], "none");
  assert.equal(r.best, null);
  assert.equal(r.note, "No site stated an offer that checks out.");
});

test("prices in different currencies are not ranked", () => {
  const r = compareOffers([site("a", 1, "100 USD", { ...blank, price: "100", currency: "USD" }), site("b", 1, "90 EUR", { ...blank, price: "90", currency: "EUR" })], "cheapest");
  assert.equal(r.best, null);
  assert.match(r.note, /different or unstated currencies/);
});
