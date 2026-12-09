// "State of the agentic web": weekly counts from the full scan of every listed MCP server and A2A
// agent. Counts only; names stay private with their maintainers. Read at build time.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

type Share = { count: number; of: number; pct: number | null };
type State = {
  date: string;
  agents: number;
  mcp: { listed: number; outcomes: Record<string, number>; foreignOriginAccepted: Share; pkceS256: Share };
  a2a: { listed: number; signatures: Record<string, number>; signedPct: number | null };
  packages?: { checked: number; npmWithoutProvenancePct: number | null };
};

const DIR = path.join(process.cwd(), "..", "data", "state");

function weeks(): State[] {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(DIR, f), "utf8")));
}

const n = (x: number) => x.toLocaleString("en-US");
const delta = (now: number | null | undefined, before: number | null | undefined, unit = "") =>
  now == null || before == null || now === before ? null : `${now > before ? "+" : ""}${Math.round((now - before) * 10) / 10}${unit} on the week before`;

export function StateOfTheWeb() {
  const all = weeks();
  const s = all.at(-1);
  if (!s) return null;
  const p = all.at(-2);
  const open = s.mcp.outcomes.ok ?? 0;
  const pOpen = p?.mcp.outcomes.ok;
  const figures = [
    { figure: n(s.agents), unit: "agents", title: "Scanned every week", body: `${n(s.mcp.listed)} MCP servers and ${n(s.a2a.listed)} A2A agents from the public registries.`, change: delta(s.agents, p?.agents) },
    { figure: `${Math.round((open / s.mcp.listed) * 100)}%`, unit: "open", title: "Answer without a login", body: `${n(open)} MCP servers list their tools to anyone.`, change: delta(open, pOpen) },
    { figure: `${Math.round(s.mcp.foreignOriginAccepted.pct ?? 0)}%`, unit: "", title: "Accept any web page", body: "Of open servers, the share that serve a request from a foreign Origin. The MCP spec says to refuse it.", change: delta(s.mcp.foreignOriginAccepted.pct, p?.mcp.foreignOriginAccepted.pct, " pts") },
    { figure: `${Math.round(s.mcp.pkceS256.pct ?? 0)}%`, unit: "PKCE", title: "Login walls done right", body: "Of servers behind a login, the share whose OAuth metadata offers PKCE with S256.", change: delta(s.mcp.pkceS256.pct, p?.mcp.pkceS256.pct, " pts") },
    { figure: `${Math.round(s.a2a.signedPct ?? 0)}%`, unit: "signed", title: "A2A cards with a signature", body: `${n(s.a2a.signatures.valid ?? 0)} verify; ${n(s.a2a.signatures.invalid ?? 0)} do not match the card they sign.`, change: delta(s.a2a.signedPct, p?.a2a.signedPct, " pts") },
    ...(s.packages?.npmWithoutProvenancePct != null
      ? [{ figure: `${Math.round(s.packages.npmWithoutProvenancePct)}%`, unit: "", title: "npm packages without provenance", body: `Of ${n(s.packages.checked)} MCP packages checked, npm releases with no build attestation.`, change: delta(s.packages.npmWithoutProvenancePct, p?.packages?.npmWithoutProvenancePct, " pts") }]
      : []),
  ];

  return (
    <section id="state" className="section container" aria-labelledby="state-title">
      <h2 id="state-title">State of the agentic web.</h2>
      <p className="lead">
        Every week Rayo checks every listed MCP server and A2A agent without calling a tool. These are the counts from {s.date}. Names go to
        maintainers first and are never published here.
      </p>
      <ol className="route route--3">
        {figures.map((f) => (
          <li key={f.title} className="stop">
            <p className="stop-figure">
              <span className="figure">{f.figure}</span>
              {f.unit && <span className="unit">{f.unit}</span>}
            </p>
            <h3>{f.title}</h3>
            <p>{f.body}</p>
            {f.change && <p className="note">{f.change}</p>}
          </li>
        ))}
      </ol>
      <p className="hero-meta">
        <a href="data/state/latest.json">latest.json</a> · {all.length} week{all.length === 1 ? "" : "s"} recorded
      </p>
    </section>
  );
}
