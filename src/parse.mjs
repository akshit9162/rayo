// Pure parsers for the public files of an agent site. No network access here.

const EFFECTS = new Set(["read", "write", "irreversible"]);
// The most any real site lists is 13; each one costs a fetch with retries.
const MAX_NETWORKS = 100;
const MAX_EXPANDED = 200_000;

/** The site base for a peer-network URL: everything up to the last path segment. */
export function splitNetworkUrl(url) {
  const u = new URL(url);
  u.hash = "";
  u.search = "";
  const parts = u.pathname.split("/");
  const name = parts.pop();
  u.pathname = parts.join("/") + "/";
  return { base: u.href, name };
}

/** Normalise a site base so the same site always gets the same key. */
export function normalizeBase(base) {
  const u = new URL(base);
  u.hash = "";
  u.search = "";
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  return u.href;
}

export function isCrawlable(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return !["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** Parse agent-manifest.json fetched from `base`. */
export function parseManifest(json, base) {
  const problems = [];
  if (!json || typeof json !== "object") return { networks: [], problems: ["manifest is not a JSON object"] };
  const networks = [];
  const listed = Array.isArray(json.networks) ? json.networks : [];
  if (listed.length > MAX_NETWORKS) problems.push(`manifest lists ${listed.length} networks; only the first ${MAX_NETWORKS} are read`);
  for (const n of listed.slice(0, MAX_NETWORKS)) {
    const name = str(n?.name);
    if (!name) problems.push("a network has no name");
    if (!n?.front_man) problems.push(`network ${name || "?"} has no front_man`);
    if (!n?.hocon) problems.push(`network ${name || "?"} has no hocon`);
    if (!name) continue;
    // The name becomes the network's identity, so it must not reach another folder, origin or scheme.
    const url = safeUrl(name, base);
    if (!url?.startsWith(base) || url === base) {
      problems.push(`network ${name} is not a name under the site's own folder; skipped`);
      continue;
    }
    let hoconUrl = null;
    try {
      hoconUrl = n.hocon ? new URL(n.hocon, base).href : null;
    } catch {
      problems.push(`network ${n.name} has an invalid hocon URL`);
    }
    networks.push({
      name,
      url,
      frontMan: n.front_man ?? null,
      hoconUrl,
      description: str(n.description),
      sampleQueries: strings(n.sample_queries),
      tags: strings(n.tags),
    });
  }
  if (networks.length === 0) problems.push("manifest lists no networks");
  if (!json.llm_router) problems.push("manifest has no llm_router");
  const policy = json.peer_policy ?? {};
  return {
    brand: str(json.brand) || str(json.brand?.name),
    trust: parseTrust(json.trust),
    networks,
    allowedPeers: strings(json.allowed_peers),
    peerMode: typeof policy === "object" ? policy.mode ?? null : null,
    actions: {
      module: json.actions?.module ? safeUrl(json.actions.module, base) : null,
      bridge: json.actions?.bridge ? safeUrl(json.actions.bridge, base) : null,
      agentTools: strings(json.actions?.agentTools),
    },
    problems,
  };
}

/**
 * Digests a publisher declares for its own networks, as in the oatb trust profile:
 * trust.claims.networks[].sha256 and trust.expires_at. The signature itself is not checked.
 */
export function parseTrust(trust) {
  if (!trust || typeof trust !== "object") return null;
  const digests = {};
  for (const n of Array.isArray(trust.claims?.networks) ? trust.claims.networks : []) {
    if (n?.name && typeof n.sha256 === "string") digests[n.name] = n.sha256.toLowerCase();
  }
  // An expiry that is there but is not text must not read as "never expires".
  const expiresAt = trust.expires_at == null ? null : str(trust.expires_at) || "unreadable";
  return { profile: str(trust.profile), expiresAt, digests };
}

/** The front agent's instructions with {placeholders} filled from commondefs.replacement_strings. */
export function frontInstructions(json, frontMan) {
  const agent = (Array.isArray(json?.tools) ? json.tools : []).find((t) => t?.name === frontMan);
  const text = str(agent?.instructions);
  const repl = json?.commondefs?.replacement_strings ?? {};
  // A long value repeated many times would otherwise pass the longest string JavaScript can hold.
  let left = MAX_EXPANDED;
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, (m, k) => {
    const value = (typeof repl[k] === "string" ? repl[k] : m).slice(0, left);
    left -= value.length;
    return value;
  }).slice(0, MAX_EXPANDED);
}

/** Every string in a JSON value, for scanning. */
export function allStrings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === "object") Object.entries(v).forEach(([k, x]) => (out.push(k), allStrings(x, out)));
  return out;
}

/** Parse a resolved network definition. `frontMan` comes from the manifest. */
export function parseNetwork(json, frontMan) {
  const problems = [];
  const tools = Array.isArray(json?.tools) ? json.tools : [];
  if (tools.length === 0) problems.push("network has no tools (agents)");
  const names = new Set();
  const agents = [];
  const externalRefs = new Set();
  const symbolicRefs = new Set();
  const mcp = new Set();
  for (const t of tools) {
    if (!t?.name) {
      problems.push("an agent has no name");
      continue;
    }
    if (names.has(t.name)) problems.push(`duplicate agent ${t.name}`);
    names.add(t.name);
    agents.push({ name: t.name, description: str(t.function?.description) });
  }
  for (const t of tools) {
    for (const ref of Array.isArray(t?.tools) ? t.tools : []) {
      if (typeof ref === "string") {
        if (/^https?:\/\//.test(ref)) externalRefs.add(ref);
        else if (!names.has(ref) && !ref.startsWith("/")) symbolicRefs.add(ref);
      } else if (ref && typeof ref.url === "string") {
        mcp.add(ref.url);
      }
    }
  }
  for (const url of Object.keys(json?.link_labels ?? {})) externalRefs.add(url);
  // The runtime refuses the whole network when an agent lists a tool nobody defines (its
  // validate_missing_nodes), so no site can call it. Link slots are bound later and are fine.
  const slots = new Set(Object.keys(json?.link_slots ?? {}));
  const missing = [...symbolicRefs].filter((ref) => !slots.has(ref));
  if (missing.length) problems.push(`the runtime refuses to run it: agents list ${missing.slice(0, 4).join(", ")}${missing.length > 4 ? ` and ${missing.length - 4} more` : ""}, which the network does not define`);
  if (frontMan && !names.has(frontMan)) problems.push(`front agent ${frontMan} is not defined`);
  return {
    description: str(json?.metadata?.description),
    sampleQueries: strings(json?.metadata?.sample_queries),
    agents,
    externalRefs: [...externalRefs],
    symbolicRefs: [...symbolicRefs],
    mcp: [...mcp],
    cannotDo: cannotDoSentences(json),
    problems,
  };
}

/** Peer URLs bound in links.json for one network (or all networks when name is omitted). */
export function parseLinks(json, networkName) {
  const nets = json?.networks ?? {};
  const maps = networkName ? [nets[networkName] ?? {}] : Object.values(nets);
  return maps.flatMap((m) => Object.values(m ?? {}).filter((v) => typeof v === "string"));
}

/**
 * Read shared bridge actions out of JavaScript source as text. The code is never run.
 * `sources` is the bridge module plus any modules it imports.
 */
export function parseBridgeActions(sources) {
  // This text is hostile and up to 2 MB: no pattern here may have two neighbouring runs that match the same characters.
  const text = sources.join("\n");
  const actions = new Map();
  const credited = new Set();
  // Names still waiting for their effect. Another quoted name before the effect means the earlier
  // ones named something else, such as a schema's strategy.
  let open = [];
  for (const m of text.matchAll(/name:\s{0,300}["'`](?:([A-Za-z0-9_]+)["'`])?|effect:\s{0,300}["'`]([a-z]{1,300})["'`]/g)) {
    const end = m.index + m[0].length;
    if (!m[2]) {
      if (!/\w/.test(text[m.index - 1] ?? "")) open = [];
      if (m[1]) open.push({ name: m[1], end });
      continue;
    }
    const name = open.find((o) => m.index - o.end <= 1200)?.name;
    open = [];
    if (!name || !EFFECTS.has(m[2])) continue;
    if (!actions.has(name)) actions.set(name, { name, effect: m[2] });
    if (actions.get(name).effect === m[2]) credited.add(end);
  }
  for (const { name, effect, end } of helperActions(text)) {
    if (!actions.has(name)) actions.set(name, { name, effect });
    if (actions.get(name).effect === effect) credited.add(end);
  }
  // A changing effect written in a way the pattern above does not credit: what the site shares is unknown.
  const unread = [...text.matchAll(/(?<![\w$])effect["'`]?\s{0,300}:\s{0,300}["'`](?:write|irreversible)["'`]/g)]
    .some((m) => !credited.has(m.index + m[0].length)) || hasOddEffect(maskSource(text), credited);
  // Count ["*"] written inline or through a constant, e.g. const EVERY_SITE = ["*"] or static EVERY_SITE = ["*"].
  const everySite = new Set([...text.matchAll(/(?<![\w$])([A-Za-z_$][\w$]{0,300})\s{0,300}=\s{0,300}\[\s{0,300}["']\*["']\s{0,300}\]/g)].map((m) => m[1]));
  // A dotted reference such as BridgeActions.EVERY_SITE (the upstream template) names its last part.
  const callers = [...text.matchAll(/callerOrigins:\s{0,300}([A-Za-z_$][\w$.]*|\[\s{0,300}["']\*["'])/g)].map((m) => m[1].split(".").pop());
  const opensAll = (v) => /^\[\s{0,300}["']\*["']\s{0,300}\]/.test(v) || everySite.has(v.split(".").pop());
  const publicCallers = callers.some((c) => c.startsWith("[") || everySite.has(c)) || callerChoices(text).some(opensAll);
  // The runtime refuses a string such as callerOrigins: "*" and the whole bridge fails to start.
  const badCallers = /(?<![\w$])callerOrigins["'`]?\s{0,300}:\s{0,300}["'`]/.test(maskSource(text));
  return { actions: [...actions.values()], publicCallers, ...(unread && { unread }), ...(badCallers && { badCallers }) };
}

/**
 * Actions made by a helper with a parameter that becomes the name and an effect written in it, such as
 * const shared = (name, run) => ({ name, effect: "read", execute: run }), then register(shared("list_menu", menu)),
 * or share = (registry, name, run) => registry.register({ name, effect: "read" }), then share(r, "list_menu", menu).
 * Bundlers write the same thing as z=(r,e)=>({name:r,effect:"read",...}). Each call's argument in that place names one action.
 */
function helperActions(text) {
  const found = [];
  const heads = /(?<![\w$.])(?:function\s{1,300}([A-Za-z_$][\w$]{0,300})\s{0,300}|([A-Za-z_$][\w$]{0,300})\s{0,300}=\s{0,300}(?:function\s{0,300})?)\(\s{0,300}([A-Za-z_$][\w$]{0,300}(?:\s{0,300},\s{0,300}[A-Za-z_$][\w$]{0,300}){0,5})\s{0,300}[,)=]/g;
  for (const h of text.matchAll(heads)) {
    const helper = h[1] ?? h[2];
    const params = h[3].split(",").map((p) => p.trim());
    const body = text.slice(h.index + h[0].length, h.index + h[0].length + 600);
    const at = params.findIndex((param) => new RegExp(`name:\\s{0,300}${param.replace(/\$/g, "\\$")}(?![\\w$])`).test(body)
      || (param === "name" && /[{,]\s{0,300}name\s{0,300}[,}]/.test(body)));
    const effect = /(?<![\w$])effect:\s{0,300}["'`]([a-z]{1,300})["'`]/.exec(body);
    if (at === -1 || !effect || !EFFECTS.has(effect[1])) continue;
    const end = h.index + h[0].length + effect.index + effect[0].length;
    const skip = "(?:[A-Za-z_$][\\w$.]{0,300}\\s{0,300},\\s{0,300})".repeat(at);
    const calls = new RegExp(`(?<![\\w$.])${helper.replace(/\$/g, "\\$")}\\(\\s{0,300}${skip}["'\`]([A-Za-z0-9_]{1,300})["'\`]`, "g");
    for (const c of text.matchAll(calls)) found.push({ name: c[1], effect: effect[1], end });
  }
  return found;
}

/** Both sides of each choice such as callerOrigins: isPublicRead ? ["*"] : [ownOrigin], which opens the actions it picks. */
function callerChoices(text) {
  const key = "callerOrigins:";
  const out = [];
  let at = text.indexOf(key);
  while (at !== -1) {
    at += key.length;
    const rest = text.slice(at, at + 600);
    const stop = rest.search(/[;{}]/);
    const test = rest.match(/^[^,;{}[\]]*/)[0];
    // From the last "?" back, so optional chaining after the choice (other?.x) is passed over.
    for (let q = test.lastIndexOf("?"); q !== -1; q = q ? test.lastIndexOf("?", q - 1) : -1) {
      const colon = rest.indexOf(":", q + 1);
      if (colon <= q + 1 || (stop !== -1 && colon > stop)) continue;
      const other = rest.slice(colon + 1).match(/^[^,;{}]*/)[0];
      if (!other) continue;
      out.push(rest.slice(q + 1, colon).trim(), other.trim());
      at += colon + 1 + other.length;
      break;
    }
    at = text.indexOf(key, at);
  }
  return out;
}

// Comments, strings, templates, escapes and regex literals. Closing marks are optional so a match
// never fails and rescans. A regex literal is one only where a value can start; elsewhere "/" divides.
const TOKENS = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?|\\[\s\S]|(?<=(?:[(,=:[!&|?;]|\breturn)\s{0,5})\/(?:\\.|[^/\\\n])+\/?/g;

/** The source at the same length, with comments blanked and the text of strings hidden, except single words. */
export function maskSource(text) {
  return text.replace(TOKENS, (m) => {
    const quoted = /["'`]/.test(m[0]) && m.length > 1 && m.endsWith(m[0]);
    if (!quoted) return " ".repeat(m.length);
    return /^\w*$/.test(m.slice(1, -1)) ? m : m[0] + "_".repeat(m.length - 2) + m[0];
  });
}

/** Is an effect set by something other than one plain word, such as LIVE ? "write" : "read", or in a class field? */
function hasOddEffect(code, credited) {
  for (const m of code.matchAll(/(?<![\w$])(?:(["'`])effect\1(\s*\])?|effect)\s*([:=])(?![=>])\s*/g)) {
    const start = m.index + m[0].length;
    const field = m[3] === "=";
    const value = code.slice(start, start + 300).match(field ? /^[^,;{}\n]*/ : /^[^,;{}]*/)[0].trimEnd();
    const before = code.slice(Math.max(0, m.index - 100), m.index);
    const prev = before.trimEnd();
    if (field && !m[2] && !prev.endsWith(".")) {
      // const effect = "write" and the default in ({ effect = "write" }) set a variable, not an action's field.
      const statement = /(?:[;{}]|\bstatic)$/.test(prev) || (before.slice(prev.length).includes("\n") && !/[,([=]$/.test(prev));
      if (!statement || /^\s*(?:,|\}\s*[=),:])/.test(code.slice(start + value.length, start + value.length + 100))) continue;
    }
    if (!field && /(?:\bcase|\?)$/.test(prev)) continue;
    const word = value.match(/^(["'`])(\w*)\1$/);
    if (word ? /^(?:write|irreversible)$/.test(word[2]) && !credited.has(start + value.length)
      : field ? /(["'`])(?:write|irreversible)\1/.test(value)
      : !value.startsWith("[") && /["'`]/.test(value)) return true;
  }
  return false;
}

/** Relative module imports in a JS source, resolved against its URL. */
export function relativeImports(source, url) {
  const out = [];
  // The path is optional so a match never fails and rescans: one pass over any input.
  for (const m of source.matchAll(/import\s[^"'`]*(?:["'`](\.{1,2}\/[^"'`]+)["'`])?/g)) if (m[1]) out.push(new URL(m[1], url).href);
  return out;
}

function cannotDoSentences(json) {
  const out = new Set();
  const visit = (v) => {
    if (typeof v === "string") {
      for (const s of v.split(/(?<=\.)\s+|\n/)) {
        if (/\b(cannot|can't|can not|does not|doesn't)\b/i.test(s) && s.length < 800) out.add(s.trim());
      }
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(json?.commondefs);
  return [...out].slice(0, 5);
}

function safeUrl(ref, base) {
  try {
    return new URL(ref, base).href;
  } catch {
    return null;
  }
}
const str = (v) => (typeof v === "string" ? v : "");
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
