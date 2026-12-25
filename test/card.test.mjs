import { test } from "node:test";
import assert from "node:assert/strict";
import { canonical, signCard, verifyCard } from "../src/card.mjs";

test("card: an altered number that JSON reads as Infinity does not verify", async () => {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const card = { v: "rayo-card-1", score: 0.9 };
  const sig = await signCard(card, privateJwk);
  assert.equal(await verifyCard(card, sig, jwk), true);
  const altered = JSON.parse(JSON.stringify(card).replace("0.9", "1e999"));
  assert.equal(await verifyCard(altered, sig, jwk), false);
  assert.throws(() => canonical({ score: Infinity }), TypeError);
});
