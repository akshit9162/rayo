// Verify a publisher's signed trust record (the oatb/0.1 profile): an ES256 signature over the
// record without its signature, as JSON with sorted keys and no whitespace. Web Crypto only, so
// the crawl and the check page run the same code.
//
// The key travels inside the record, so a valid signature proves the record was not changed after
// signing and belongs to this site's address. It does not prove who holds the key.

const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
const enc = new TextEncoder();

/** JSON with sorted keys and no whitespace, as the signer wrote it. */
export function canonicalize(value) {
  // JSON.stringify writes Infinity as null, so a record edited from null to 1e999 would still verify.
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("record numbers must be finite");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(",")}}`;
}

function fromB64url(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const bare = (url) => {
  try {
    const u = new URL(url);
    u.hash = "";
    u.search = "";
    return u.href.replace(/\/$/, "");
  } catch {
    return null;
  }
};

/**
 * Check a trust record served by the site at `siteBase`.
 * Returns { state: "valid" | "invalid" | "unsigned" | "unsupported", detail }.
 */
export async function verifyTrustRecord(record, siteBase) {
  if (!record || typeof record !== "object") return { state: "unsigned", detail: "no trust record" };
  if (!record.signature) return { state: "unsigned", detail: "the trust record is not signed" };
  const text = (v) => (typeof v === "string" ? v : "unknown");
  if (record.signature.alg !== "ES256" || record.key?.kty !== "EC" || record.key?.crv !== "P-256") {
    return { state: "unsupported", detail: `signature algorithm ${text(record.signature.alg)} is not checked` };
  }
  if (bare(record.subject) !== bare(siteBase)) {
    return { state: "invalid", detail: `the record was signed for ${text(record.subject)}, not this site` };
  }
  const { crv, kty, x, y } = record.key;
  const lower = (v) => (typeof v === "string" ? v.toLowerCase() : v);
  try {
    const fingerprint = await sha256Hex(canonicalize({ crv, kty, x, y }));
    if (record.key_id && lower(record.key_id) !== fingerprint) {
      return { state: "invalid", detail: "key_id does not match the key" };
    }
    // Checked by fingerprint, so a revocation list still blocks a record that leaves out its key_id.
    if ([record.revoked_key_ids].flat().map(lower).includes(fingerprint)) {
      return { state: "invalid", detail: "the signing key is listed as revoked" };
    }
    const key = await crypto.subtle.importKey("jwk", { crv, kty, x, y }, ALG, false, ["verify"]);
    const { signature, ...rest } = record;
    const ok = await crypto.subtle.verify(SIGN, key, fromB64url(signature.value), enc.encode(canonicalize(rest)));
    return ok ? { state: "valid", detail: "signature verified" } : { state: "invalid", detail: "the signature does not match the record" };
  } catch {
    return { state: "invalid", detail: "the signature or key is malformed" };
  }
}
