import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchResource, readCapped } from "../src/fetch.mjs";

test("fetchResource stops reading once the body passes 2 MB", async () => {
  const real = globalThis.fetch;
  let sent = 0;
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull(c) { if (sent++ >= 50) return c.close(); c.enqueue(new Uint8Array(1 << 20)); },
    cancel() { cancelled = true; },
  }));
  try {
    assert.equal((await fetchResource("https://big.example/")).error, "too large");
    assert.ok(cancelled && sent < 10, `pulled ${sent} MB`);
  } finally {
    globalThis.fetch = real;
  }
});

test("readCapped joins split characters and allows exactly max bytes", async () => {
  const bytes = new TextEncoder().encode("é€");
  const split = () => new Response(new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(Uint8Array.of(b)); c.close(); } }));
  assert.equal(await readCapped(split(), bytes.length), "é€");
  assert.equal(await readCapped(split(), bytes.length - 1), null);
  assert.equal(await readCapped(new Response(null), 1), "");
});
