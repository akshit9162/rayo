import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize, verifyTrustRecord } from "../src/trust.mjs";
import { parseTrust } from "../src/parse.mjs";
import { integrityOf } from "../src/rank.mjs";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const hex = async (text) => Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");

async function signed(base, extra = {}) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { crv, kty, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const record = {
    version: 1, profile: "oatb/0.1", subject: base, key_id: await hex(canonicalize({ crv, kty, x, y })), key: { kty, crv, x, y },
    issued_at: "2026-12-01T00:00:00Z", expires_at: "2027-12-01T00:00:00Z",
    claims: { networks: [{ name: "shop", sha256: "ab".repeat(32) }] }, ...extra,
  };
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(canonicalize(record)));
  return { ...record, signature: { alg: "ES256", value: b64url(sig) } };
}

test("trust: a record signed for this site verifies", async () => {
  const r = await signed("https://shop.example/a");
  assert.equal((await verifyTrustRecord(r, "https://shop.example/a/")).state, "valid");
});

test("trust: a changed claim, another site's record, a bad key_id or a revoked key fail", async () => {
  const r = await signed("https://shop.example/a");
  const changed = { ...r, claims: { networks: [{ name: "shop", sha256: "cd".repeat(32) }] } };
  assert.equal((await verifyTrustRecord(changed, "https://shop.example/a/")).state, "invalid");
  assert.equal((await verifyTrustRecord(r, "https://copycat.example/")).state, "invalid");
  assert.equal((await verifyTrustRecord({ ...r, key_id: "00" }, "https://shop.example/a/")).state, "invalid");
  const revoked = await signed("https://shop.example/a", { revoked_key_ids: ["placeholder"] });
  revoked.revoked_key_ids = [revoked.key_id];
  assert.equal((await verifyTrustRecord(revoked, "https://shop.example/a/")).state, "invalid");
  assert.equal((await verifyTrustRecord({ ...r, signature: undefined }, "https://shop.example/a/")).state, "unsigned");
});

test("trust: a record that fails verification counts as tampered even when the digest matches", () => {
  const n = { name: "shop", digest: "ab".repeat(32) };
  const now = new Date("2026-12-11");
  const base = { profile: "oatb/0.1", expiresAt: "2027-12-01", digests: { shop: "ab".repeat(32) } };
  assert.equal(integrityOf({ ...base, signature: { state: "valid" } }, n, now).state, "ok");
  assert.match(integrityOf({ ...base, signature: { state: "valid", detail: "signature verified" } }, n, now).detail, /signature verified/);
  assert.equal(integrityOf({ ...base, signature: { state: "invalid", detail: "x" } }, n, now).state, "tampered");
});

test("trust: a revoked key is invalid even when key_id is left out", async () => {
  const r = await signed("https://shop.example/a");
  const { key_id, ...noKeyId } = r;
  const revoked = { ...noKeyId, revoked_key_ids: [await hex(canonicalize(r.key))] };
  assert.equal((await verifyTrustRecord(revoked, "https://shop.example/a/")).state, "invalid");
});

test("trust: non-string subject or alg gives a state, never an exception", async () => {
  const r = await signed("https://shop.example/a");
  const weird = { toString: 1 };
  assert.equal((await verifyTrustRecord({ ...r, subject: weird }, "https://shop.example/a/")).state, "invalid");
  assert.equal((await verifyTrustRecord({ ...r, signature: { alg: weird, value: r.signature.value } }, "https://shop.example/a/")).state, "unsupported");
});

test("trust: a revocation counts as plain text or in capitals, and so does key_id", async () => {
  const site = "https://shop.example/a/";
  const r = await signed("https://shop.example/a");
  assert.equal((await verifyTrustRecord(await signed("https://shop.example/a", { revoked_key_ids: "another key" }), site)).state, "valid");
  for (const revoked_key_ids of [r.key_id, r.key_id.toUpperCase(), [r.key_id.toUpperCase()]]) {
    assert.match((await verifyTrustRecord({ ...r, revoked_key_ids }, site)).detail, /revoked/);
  }
  assert.doesNotMatch((await verifyTrustRecord({ ...r, key_id: r.key_id.toUpperCase() }, site)).detail, /key_id/);
});

test("trust: a number JSON cannot hold fails verification, wherever it sits", async () => {
  const r = await signed("https://shop.example/a", { limit: null });
  assert.equal((await verifyTrustRecord(r, "https://shop.example/a/")).state, "valid");
  assert.equal((await verifyTrustRecord({ ...r, limit: Infinity }, "https://shop.example/a/")).state, "invalid");
  assert.equal((await verifyTrustRecord({ ...r, key: { ...r.key, x: Infinity } }, "https://shop.example/a/")).state, "invalid");
  assert.throws(() => canonicalize([NaN]), TypeError);
});

test("integrity: an expiry date that is not text is expired; only a missing one never expires", () => {
  const state = (expires_at) => integrityOf(parseTrust({ expires_at, claims: { networks: [{ name: "n", sha256: "ab" }] } }), { name: "n", digest: "ab" }, new Date("2026-12-11")).state;
  for (const v of [1577836800, 0, false, ["2020-01-01"], { date: "2020-01-01" }, ""]) assert.equal(state(v), "expired", JSON.stringify(v));
  for (const v of [undefined, null, "2027-01-01"]) assert.equal(state(v), "ok", String(v));
});

test("integrity: a network named like an Object.prototype key has no declared digest", () => {
  const now = new Date("2026-12-11");
  assert.equal(integrityOf({ digests: {} }, { name: "constructor" }, now).state, "none");
  assert.equal(integrityOf({ digests: { constructor: 5 } }, { name: "constructor" }, now).state, "none");
});

test("integrity: an expiry date that cannot be read is expired, not good", () => {
  const now = new Date("2026-12-11");
  const r = integrityOf({ digests: { shop: "ab".repeat(32) }, expiresAt: "expired" }, { name: "shop", digest: "ab".repeat(32) }, now);
  assert.equal(r.state, "expired");
  assert.equal(r.pass, false);
  assert.match(r.detail, /cannot be read/);
});
