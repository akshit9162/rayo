// HTTP fetcher for public agent artifacts. Sends no credentials, caps size and time.

const MAX_BYTES = 2_000_000;
export const CRAWLER_ORIGIN = "https://rayo.example";
export const USER_AGENT = "RayoCrawler/0.1 (+open agentic web search)";

/** A Request's or Response's body as text, or null once it passes max bytes; the rest is never read. */
export async function readCapped({ body }, max) {
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Fetch a URL and report status, final URL, CORS header and body. Never throws. */
export async function fetchResource(url, { timeoutMs = 15_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      credentials: "omit",
      signal: ctrl.signal,
      headers: { Origin: CRAWLER_ORIGIN, "User-Agent": USER_AGENT, Accept: "application/json, text/javascript, */*" },
    });
    const text = await readCapped(res, MAX_BYTES);
    if (text === null) return { ok: false, status: res.status, finalUrl: res.url, error: "too large" };
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || url,
      cors: res.headers.get("access-control-allow-origin"),
      lastModified: res.headers.get("last-modified"),
      text,
      json,
    };
  } catch (e) {
    return { ok: false, status: 0, finalUrl: url, error: e.name === "AbortError" ? "timeout" : String(e.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}
