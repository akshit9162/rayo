import assert from "node:assert/strict";
import test from "node:test";
import { amountOf, compareOffers, hoursOf, numbersIn, unsupported } from "../src/offers.mjs";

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

test("a month counts only as a date, and never supports a price", () => {
  assert.deepEqual(unsupported({ ...blank, price: "$5" }, "We may take 3 days."), ["price"]);
  assert.deepEqual(unsupported({ ...blank, validUntil: "05" }, "We may take 3 days."), ["validUntil"]);
  assert.deepEqual(unsupported({ ...blank, validUntil: "03, 12" }, "Our marinara, marketing 7: you decide 9."), ["validUntil"]);
  for (const reply of ["until 31 January 2027", "until Jan 31", "until 31st of Jan.", "from January 2027"]) {
    assert.deepEqual(unsupported({ ...blank, validUntil: "01" }, reply), [], reply);
    assert.deepEqual(unsupported({ ...blank, price: "$1" }, reply), ["price"], reply);
  }
  assert.deepEqual(unsupported({ ...blank, validUntil: "05" }, "It may vary. Marked 7."), ["validUntil"]);
});

test("grouped numbers are read whole", () => {
  assert.deepEqual(numbersIn("₹1,20,000"), [120000]);
  assert.deepEqual(numbersIn("1.200,50 € or 1.200.000"), [1200.5, 1200000]);
  assert.deepEqual(numbersIn("1 200, 1\u00a0200,50, 1\u202f200 and 1\u2009200"), [1200, 1200.5, 1200, 1200]);
  assert.deepEqual(numbersIn("45.50, 3,5 on Jan 31 2027"), [45.5, 3, 5, 31, 2027]);
  assert.deepEqual(numbersIn("1.200"), [1.2]);
});

test("the amount is the number beside the currency, or nothing when unclear", () => {
  assert.equal(amountOf("2 pizzas for $30"), 30);
  assert.equal(amountOf("Rs. 500 for 2 hours"), 500);
  assert.equal(amountOf("10-20 USD"), 10);
  assert.equal(amountOf("1 200 EUR"), 1200);
  assert.equal(amountOf("30"), 30);
  assert.equal(amountOf("30 for 2 nights"), null);
  assert.equal(amountOf("45,50 €"), 45.5);
  assert.equal(amountOf("1.200 €"), null);
});

test("currency marks in the price stand in for an unstated currency", () => {
  const rank = (a, b, currency = "not stated") => compareOffers([site("a", 1, a, { ...blank, price: a, currency }), site("b", 1, b, { ...blank, price: b })], "cheapest");
  assert.match(rank("$100", "₹900").note, /different or unstated currencies/);
  assert.match(rank("$100", "900").note, /different or unstated currencies/);
  assert.equal(rank("100", "90").best.slot, "b");
  assert.equal(rank("100", "$90", "USD").best.slot, "b");
});

test("a letter prefix on a dollar sign is its own currency", () => {
  const rank = (a, b, currency = "not stated") => compareOffers([site("a", 1, a, { ...blank, price: a, currency }), site("b", 1, b, { ...blank, price: b })], "cheapest");
  for (const [a, b] of [["A$10", "US$8"], ["HK$50", "US$40"], ["R$30", "$20"], ["C$100", "90 USD"], ["MX$100", "$90"]]) assert.equal(rank(a, b).best, null, a);
  assert.equal(rank("A$10", "9 AUD").best.slot, "b");
  assert.equal(rank("A$10", "US$8", "$").best, null);
  assert.equal(amountOf("A$30"), 30);
  for (const p of ["$1.5k", "$2 million", "€ 1'200"]) assert.equal(amountOf(p), null, p);
});

test("a spaced group also supports its separate numbers, and is not a price before a unit", () => {
  for (const [price, reply] of [["$10", "Plans: $10 100GB data"], ["₹499", "₹499 100 Mbps plan"], ["500 ml", "2 500 ml bottles"]]) assert.deepEqual(unsupported({ ...blank, price }, reply), [], reply);
  assert.deepEqual(unsupported({ ...blank, included: "2 x 500 ml bottles" }, "You get 2 500 ml bottles."), []);
  assert.deepEqual(unsupported({ ...blank, included: "4 burgers, 125 g each" }, "Pack of 4 125 g burgers"), []);
  assert.deepEqual(unsupported({ ...blank, price: "$5" }, "$10 100GB"), ["price"]);
  assert.deepEqual(unsupported({ ...blank, price: "1200" }, "1 and 200"), ["price"]);
  assert.deepEqual(unsupported({ ...blank, price: "$0" }, "$1 000"), ["price"]);
  for (const price of ["$10 100GB", "₹499 100 Mbps", "2 500 ml"]) assert.equal(amountOf(price), null, price);
  for (const price of ["$1 200", "$1 200 per night", "1 200 EUR", "$1 200 - 1 500"]) assert.equal(amountOf(price), 1200, price);
});

test("a month supports a date, never a duration", () => {
  assert.deepEqual(unsupported({ ...blank, timing: "3 days" }, "Order by 5 March."), ["timing"]);
  assert.deepEqual(unsupported({ ...blank, timing: "5 March" }, "Ready on 5 March."), []);
  assert.deepEqual(unsupported({ ...blank, timing: "2027-03-05" }, "Ready on 5 March 2027."), []);
});

test("unlisted currency codes are not ranked against each other", () => {
  const r = compareOffers([site("a", 1, "100 THB", { ...blank, price: "100 THB" }), site("b", 1, "90 PLN", { ...blank, price: "90 PLN" })], "cheapest");
  assert.equal(r.best, null);
});

test("free is zero in any currency, and only when the site said so", () => {
  const rank = (reply) => compareOffers([site("a", 1, reply, { ...blank, price: "free" }), site("b", 1, "$40", { ...blank, price: "$40" })], "cheapest");
  assert.equal(rank("It is free.").best.slot, "a");
  assert.equal(rank("Feel free to ask; it is not free.").best.slot, "b");
  assert.equal(amountOf("free shipping over $40"), 40);
});

test("a negated 'instant' does not beat a stated time", () => {
  assert.equal(hoursOf("not instant, about 3 weeks"), 504);
  assert.equal(hoursOf("not instant"), null);
});
