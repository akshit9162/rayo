"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { Check } from "./rows";
import { CheckLine } from "./search";

type Result = {
  base: string;
  found: boolean;
  miss?: { status: number; error?: string };
  networks: { url: string; name: string; checks: Check[] }[];
  required: string[];
  improve: string[];
};
type Indexed = { rank: number; of: number; score: number; name: string } | { miss: string } | null;

// The browser reads the site directly, the same files an agent on another site would read. A read that
// fails here (status 0) means the site is down or sends no CORS header; the crawl's record says which.
async function browserGet(url: string) {
  try {
    const r = await fetch(url, { redirect: "follow", cache: "no-store" });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: r.ok, status: r.status, finalUrl: r.url, cors: "*", json, text, lastModified: r.headers.get("last-modified") };
  } catch {
    return { ok: false, status: 0, finalUrl: url, error: "the browser could not read it" };
  }
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text ?? ""));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function inIndex(base: string): Promise<Indexed> {
  const index = await fetch(new URL("data/index.json", document.baseURI)).then((r) => r.json());
  const at = index.networks.findIndex((n: { site: string }) => n.site === base);
  if (at >= 0) return { rank: at + 1, of: index.networks.length, score: index.networks[at].score, name: index.networks[at].name };
  const miss = index.misses.find((m: { base: string }) => m.base === base);
  return miss ? { miss: miss.error ?? `HTTP ${miss.status}` } : null;
}

export function SiteCheck() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [indexed, setIndexed] = useState<Indexed>(null);
  const [error, setError] = useState("");

  // ?check=<site> (the link in Rayo's notes to publishers) fills the box and runs the check on load.
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("check");
    if (!asked) return;
    setUrl(asked);
    void check(asked);
  }, []);

  async function run(e: FormEvent) {
    e.preventDefault();
    await check(url);
  }

  async function check(target: string) {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const mod = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ new URL("lib/check.mjs", document.baseURI).href);
      const r: Result = await mod.checkSite(target, browserGet, { sha256 });
      setResult(r);
      setIndexed(await inIndex(r.base).catch(() => null));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="site-check">
      <form className="find-box" onSubmit={run} role="search" aria-label="Check an agent site">
        <input type="search" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-site.example/" aria-label="Your site's URL" required />
        <button className="btn btn--soft" type="submit" disabled={busy}>
          {busy ? "Checking…" : "Check"}
        </button>
      </form>
      {error && <p className="handoff" role="alert">{error}</p>}
      {result && (
        <div className="plate check-plate" aria-live="polite">
          <p className="plate-head">
            <span>{result.base}</span>
            <span>{result.found ? `${result.networks.length} network${result.networks.length === 1 ? "" : "s"} read` : "not readable"}</span>
          </p>
          <div className="check-body">
            <p>
              {indexed && "rank" in indexed
                ? `In today's index: ${indexed.name} ranks ${indexed.rank} of ${indexed.of} (score ${indexed.score.toFixed(2)}).`
                : indexed && "miss" in indexed
                  ? `Today's crawl found this site but could not read it: ${indexed.miss}.`
                  : "Not in today's index. Once it passes, link it from a listed site or the community list and the next daily crawl picks it up."}
            </p>
            {result.required.length > 0 && (
              <>
                <h3>Must fix</h3>
                <ul className="fixes">{result.required.map((f) => <li key={f}>{f}</li>)}</ul>
              </>
            )}
            {result.found && result.required.length === 0 && <h3>Nothing to fix: every required check passes.</h3>}
            {result.improve.length > 0 && (
              <>
                <h3>Would rank higher</h3>
                <ul className="fixes">{result.improve.map((f) => <li key={f}>{f}</li>)}</ul>
              </>
            )}
            <p className="check-follow">
              Follow what Rayo sees change on this site: <a href={`feeds/${new URL(result.base).host.replace(/[^a-z0-9.-]/gi, "-")}.xml`}>Atom feed</a> (it appears with the first change), or add your GitHub handle to{" "}
              <a href="https://github.com/akshit9162/rayo/blob/main/data/watch.json">data/watch.json</a> to be mentioned when it does.
            </p>
            {result.networks.map((n) => (
              <details key={n.url} className="evidence">
                <summary>Every check for {n.name}</summary>
                <ul>{n.checks.map((c) => <CheckLine key={c.id} check={c} />)}</ul>
              </details>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
