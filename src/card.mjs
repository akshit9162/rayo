// Rayo-signed report cards: what Rayo found about one network on one day, signed with
// Ed25519 so another agent can check that Rayo issued it and that nobody edited it.
// Uses WebCrypto only, so the same code runs in Node and in the Cloudflare Worker.

export const CARD_VERSION = "rayo-card-1";
export const ALG = "Ed25519";

/** JSON with object keys sorted at every level, so a card always signs to the same bytes. */
export function canonical(value) {
  // JSON.stringify writes Infinity as null, so a card with 1e999 would verify after an edit.
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("card numbers must be finite");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/**
 * The card for one index row. Every field comes from the crawl.
 * @param {object} n a network from data/index.json
 * @param {string} indexBuiltAt the index's generatedAt
 * @param {string} issuedAt when the card is signed
 */
export function cardFor(n, indexBuiltAt, issuedAt) {
  return {
    v: CARD_VERSION,
    network: n.url,
    name: n.brand || n.name,
    digest: n.digest ?? null,
    checks: Object.fromEntries(n.checks.map((c) => [c.id, c.pass])),
    record: n.record ? { days: n.record.days, passed: n.record.passed, since: n.record.since } : null,
    score: n.score,
    indexBuiltAt,
    issuedAt,
  };
}

/** The public half of a private Ed25519 JWK. */
export const publicJwk = ({ kty, crv, x }) => ({ kty, crv, x });

/** A short id for a public key: the first 16 hex digits of SHA-256 over its x. */
export async function keyId(jwk) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(jwk.x));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signCard(card, privateJwk) {
  const key = await crypto.subtle.importKey("jwk", privateJwk, { name: ALG }, false, ["sign"]);
  return b64url(await crypto.subtle.sign(ALG, key, new TextEncoder().encode(canonical(card))));
}

/** true only for a well-formed signature by this key over exactly this card. */
export async function verifyCard(card, signature, jwk) {
  try {
    const key = await crypto.subtle.importKey("jwk", publicJwk(jwk), { name: ALG }, false, ["verify"]);
    return await crypto.subtle.verify(ALG, key, fromB64url(String(signature)), new TextEncoder().encode(canonical(card)));
  } catch {
    return false;
  }
}

/**
 * How a signed card differs from the network today: a valid card can still be out of date.
 * @returns {string[]} one phrase per difference, empty when the card still holds
 */
export function sinceCard(card, n) {
  if (!n) return ["the network is no longer in Rayo's index"];
  const out = [];
  if ((n.digest ?? null) !== card.digest) out.push("its network definition has changed since the card was issued");
  for (const c of n.checks) {
    if (c.id in card.checks && card.checks[c.id] !== c.pass) out.push(`${c.id} was ${String(card.checks[c.id])}, now ${String(c.pass)}`);
  }
  return out;
}
