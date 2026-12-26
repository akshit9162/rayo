// WebMCP census: record the tools a live page registers, then check each one against the spec and
// the open questions in webmachinelearning/webmcp. Pure functions here; bin/webmcp-census.mjs
// drives the browser.

import { readHints } from "./webmcp-directory.mjs";

// Runs before any page script. Stubs every WebMCP registration shape seen in the wild (the spec's
// window.toolManager, the older navigator.modelContext) and records each call. A page or polyfill
// that installs its own navigator.modelContext is wrapped, not replaced, so its calls are recorded
// too. Functions are dropped; everything else is copied as data.
export const RECORDER = String.raw`(() => {
  if (window.__webmcpCensus) return;
  const log = { calls: [] };
  Object.defineProperty(window, "__webmcpCensus", { value: log });
  const FIELDS = ["name", "title", "description", "inputSchema", "outputSchema", "annotations", "naturalLanguageProperties", "exposedToOrigins", "exposedTo", "tools"];
  const copy = (v, depth = 0) => {
    if (typeof v === "function") return "[function]";
    if (v === null || typeof v !== "object") return v;
    if (depth > 12) return "[deep]";
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => copy(x, depth + 1));
    if (typeof AbortSignal !== "undefined" && v instanceof AbortSignal) return "[AbortSignal]";
    const out = {};
    // Tool fields can be getters on a class prototype, which Object.keys does not list.
    const keys = new Set(Object.keys(v).slice(0, 200));
    for (const k of FIELDS) if (k in v) keys.add(k);
    for (const k of keys) { try { out[k] = copy(v[k], depth + 1); } catch {} }
    return out;
  };
  const record = (api, args) => { try { log.calls.push({ api, args: copy(Array.from(args)) }); } catch {} };
  const wrap = (obj, prefix) => {
    for (const m of ["registerTool", "unregisterTool", "provideContext", "clearContext"]) {
      const orig = obj[m];
      if (typeof orig !== "function" || orig.__censusWrapped) continue;
      const w = function () { record(prefix + "." + m, arguments); return orig.apply(this, arguments); };
      w.__censusWrapped = true;
      try { obj[m] = w; } catch {}
    }
    return obj;
  };
  const stub = (prefix) => {
    const t = new EventTarget();
    for (const m of ["registerTool", "unregisterTool", "provideContext", "clearContext"]) {
      t[m] = function () { record(prefix + "." + m, arguments); return Promise.resolve(); };
      t[m].__censusWrapped = true;
    }
    return t;
  };
  if (window.toolManager) wrap(window.toolManager, "toolManager");
  else Object.defineProperty(window, "toolManager", { configurable: true, value: stub("toolManager") });
  // navigator.modelContext (early drafts) and document.modelContext (Chrome 158 accepted
  // registerTool there) are both stubbed, each recorded under its own name.
  const hook = (proto, current, prefix) => {
    let mc = current ? wrap(current, prefix) : stub(prefix);
    try {
      Object.defineProperty(proto, "modelContext", {
        configurable: true,
        get() { return mc; },
        set(v) { mc = v && typeof v === "object" ? wrap(v, prefix) : v; },
      });
    } catch {}
  };
  hook(Navigator.prototype, navigator.modelContext, "modelContext");
  if (typeof Document !== "undefined") hook(Document.prototype, document.modelContext, "document.modelContext");
})();`;

// Runs in the page after load: the declarative tools (forms with a toolname attribute).
export const DECLARATIVE = String.raw`(() => Array.from(document.querySelectorAll("form[toolname]")).map((f) => ({
  name: f.getAttribute("toolname"),
  description: f.getAttribute("tooldescription"),
  autosubmit: f.hasAttribute("toolautosubmit"),
  params: Array.from(f.querySelectorAll("input[name],select[name],textarea[name]")).map((e) => ({
    name: e.getAttribute("name"),
    type: e.getAttribute("type") || e.tagName.toLowerCase(),
    required: e.hasAttribute("required"),
    description: e.getAttribute("toolparamdescription"),
    maxlength: e.getAttribute("maxlength"),
  })),
})))()`;

// One shape for every tool, whatever API registered it.
export function normalize(calls = [], forms = []) {
  const tools = [];
  for (const { api, args = [] } of calls) {
    const [first] = args;
    if (api.endsWith(".registerTool") && first && typeof first === "object") tools.push(fromImperative(first, api, args[1]));
    if (api.endsWith(".provideContext") && Array.isArray(first?.tools)) for (const t of first.tools) tools.push(fromImperative(t, api));
  }
  for (const f of forms) {
    const properties = Object.fromEntries((f.params ?? []).map((p) => [p.name, {
      type: p.type === "number" || p.type === "range" ? "number" : "string",
      ...(p.description != null && { description: p.description }),
      ...(p.maxlength != null && { maxLength: Number(p.maxlength) }),
    }]));
    tools.push({
      api: "declarative", shape: "declarative", name: f.name ?? "", title: null, description: f.description ?? null,
      inputSchema: { type: "object", properties, required: (f.params ?? []).filter((p) => p.required).map((p) => p.name) },
      outputSchema: null, annotations: null, exposedTo: null, autosubmit: !!f.autosubmit,
    });
  }
  return tools;
}

function fromImperative(t, api, options) {
  // The spec nests the model-facing text under naturalLanguageProperties; older pages put it on the tool.
  const nlp = t.naturalLanguageProperties && typeof t.naturalLanguageProperties === "object" ? t.naturalLanguageProperties : null;
  const src = nlp ?? t;
  return {
    api, shape: nlp ? "spec" : "flat",
    name: typeof t.name === "string" ? t.name : "",
    title: typeof src.title === "string" ? src.title : null,
    description: typeof src.description === "string" ? src.description : null,
    inputSchema: src.inputSchema ?? null,
    outputSchema: src.outputSchema ?? null,
    annotations: src.annotations ?? null,
    // webmcp#439 renamed exposedTo to exposedToOrigins; pages written before it still pass the old name.
    exposedTo: options?.exposedToOrigins ?? options?.exposedTo ?? null,
  };
}

// Characters a reader does not see: zero-width, bidi controls, word joiners, BOM, tag characters,
// soft hyphen, Mongolian vowel separator.
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/u;
const NAME_OK = /^[A-Za-z0-9_.-]{1,128}$/;
// Names that read as an action with consequences, or as a read. A heuristic, reported as one.
const ACTS = /(^|[_.-])(buy|purchase|pay|checkout|order|book|reserve|delete|remove|cancel|send|submit|post|publish|transfer|subscribe|unsubscribe|signup|register|apply|confirm|update|edit|create|add)([_.-]|$)/i;
const READS = /^(get|list|search|find|lookup|fetch|read|show|view|query|check)([_.-]|$)/i;

function texts(tool) {
  const out = [tool.name, tool.title, tool.description];
  const walk = (s, d = 0) => {
    if (!s || typeof s !== "object" || d > 8) return;
    if (typeof s.description === "string") out.push(s.description);
    if (typeof s.title === "string") out.push(s.title);
    for (const v of Object.values(s.properties ?? {})) walk(v, d + 1);
    if (s.items) walk(s.items, d + 1);
  };
  walk(tool.inputSchema);
  walk(tool.outputSchema);
  return out.filter((x) => typeof x === "string");
}

function stringFields(schema, d = 0) {
  if (!schema || typeof schema !== "object" || d > 8) return [];
  const own = schema.type === "string" ? [schema] : [];
  const kids = [...Object.values(schema.properties ?? {}), ...(schema.items ? [schema.items] : [])];
  return [...own, ...kids.flatMap((k) => stringFields(k, d + 1))];
}

// Each check names the webmcp issue it informs.
export function check(tool) {
  const a = tool.annotations && typeof tool.annotations === "object" ? tool.annotations : null;
  const desc = tool.description;
  const strings = stringFields(tool.inputSchema);
  const props = Object.values(tool.inputSchema?.properties ?? {});
  return {
    nameInvalid: !NAME_OK.test(tool.name),                                   // spec registerTool step
    descriptionMissing: desc == null || desc === "",                         // #372, spec rejects ""
    descriptionWhitespace: typeof desc === "string" && desc !== "" && desc.trim() === "", // #372
    descriptionLength: typeof desc === "string" ? desc.length : 0,
    invisibleChars: texts(tool).some((s) => INVISIBLE.test(s)),              // #360
    inputSchemaMissing: tool.inputSchema == null,                            // #224
    propsWithoutDescription: props.filter((p) => !p || typeof p.description !== "string" || !p.description.trim()).length,
    propCount: props.length,
    stringFields: strings.length,
    stringFieldsWithMaxLength: strings.filter((s) => Number.isFinite(s.maxLength)).length, // #359
    annotations: a ? readHints(a) : null, // #53, and effectHint / outputTrustHint
    looksConsequential: ACTS.test(tool.name) && !READS.test(tool.name),
    looksRead: READS.test(tool.name),
    outputSchemaMissing: tool.outputSchema == null,
  };
}

const BOOLEAN_HINTS = ["readOnlyHint", "consequentialHint", "untrustedContentHint", "debugging"];
const ENUM_HINTS = ["effectHint", "outputTrustHint", "audienceHint"];
const hasAny = (a, keys) => !!a && typeof a === "object" && keys.some((k) => k in a);
// Chrome 157/158 read document.modelContext.registerTool and declarative forms; navigator.modelContext is
// undefined there and provideContext is gone (webmcp#415). window.toolManager is the spec's next surface.
const OLD_APIS = new Set(["modelContext.registerTool", "modelContext.provideContext", "document.modelContext.provideContext"]);

// Totals over every site's tools; duplicates are counted per page.
export function summarize(sites) {
  const ok = sites.filter((s) => s.ok);
  const withTools = ok.filter((s) => s.tools.length);
  const all = withTools.flatMap((s) => s.tools.map((t) => ({ t, c: check(t) })));
  const n = (f) => all.filter(({ t, c }) => f(c, t)).length;
  // A name registered twice in one frame, and one name registered in two frames (the case
  // webmcp-tools#732 found), are counted apart. Tools from before frames were read have no frameId.
  const inFrame = (t) => (t.frame ?? "top") !== "top";
  const dupes = withTools.filter((s) => {
    const seen = s.tools.map((t) => `${t.frameId ?? 0}\u0000${t.name}`);
    return new Set(seen).size < seen.length;
  }).length;
  const nameInTwoFrames = withTools.filter((s) => {
    const frames = new Map();
    for (const t of s.tools) frames.set(t.name, (frames.get(t.name) ?? new Set()).add(t.frameId ?? 0));
    return [...frames.values()].some((f) => f.size > 1);
  }).length;
  const sorted = all.map(({ c }) => c.descriptionLength).sort((x, y) => x - y);
  return {
    sitesTried: sites.length, sitesLoaded: ok.length, sitesWithTools: withTools.length, tools: all.length,
    byApi: count(all.map(({ t }) => t.api)),
    byShape: count(all.map(({ t }) => t.shape)),
    sitesOnlyOnOldApis: withTools.filter((s) => s.tools.every((t) => OLD_APIS.has(t.api))).length,
    nameInvalid: n((c) => c.nameInvalid),
    descriptionMissing: n((c) => c.descriptionMissing),
    descriptionWhitespace: n((c) => c.descriptionWhitespace),
    descriptionLengthMedian: sorted.length ? sorted[sorted.length >> 1] : 0,
    descriptionLengthMax: sorted.length ? sorted[sorted.length - 1] : 0,
    invisibleChars: n((c) => c.invisibleChars),
    inputSchemaMissing: n((c) => c.inputSchemaMissing),
    outputSchemaMissing: n((c) => c.outputSchemaMissing),
    toolsWithUndescribedProps: n((c) => c.propsWithoutDescription > 0),
    stringFields: all.reduce((s, { c }) => s + c.stringFields, 0),
    stringFieldsWithMaxLength: all.reduce((s, { c }) => s + c.stringFieldsWithMaxLength, 0),
    withAnnotations: n((c) => c.annotations),
    // webmcp#407 replaced the boolean hints with enums; these show how far sites have moved.
    booleanHints: n((_, t) => hasAny(t.annotations, BOOLEAN_HINTS)),
    enumHints: n((_, t) => hasAny(t.annotations, ENUM_HINTS)),
    readOnlyHint: n((c) => c.annotations?.readOnly),
    untrustedContentHint: n((c) => c.annotations?.untrusted),
    consequentialHint: n((c) => c.annotations?.consequential),
    looksConsequential: n((c) => c.looksConsequential),
    looksConsequentialWithoutHint: n((c) => c.looksConsequential && !c.annotations?.consequential),
    looksReadWithoutReadOnly: n((c) => c.looksRead && !c.annotations?.readOnly),
    sitesWithDuplicateNames: dupes,
    toolsInFrames: n((_, t) => inFrame(t)),
    toolsInCrossOriginFrames: n((_, t) => t.frame === "cross-origin"),
    sitesWithFrameTools: withTools.filter((s) => s.tools.some(inFrame)).length,
    sitesWithCrossOriginFrameTools: withTools.filter((s) => s.tools.some((t) => t.frame === "cross-origin")).length,
    sitesWithNameInTwoFrames: nameInTwoFrames,
    withExposedTo: n((_, t) => Array.isArray(t.exposedTo) && t.exposedTo.length > 0),
  };
}

// Where a frame's tools come from, relative to the page being scanned. about:blank and
// srcdoc frames take their parent's origin; data: frames get an opaque one.
export function frameKind(frameUrl, topUrl, isTop) {
  if (isTop) return "top";
  if (frameUrl.startsWith("about:")) return "same-origin";
  try {
    const origin = new URL(frameUrl).origin;
    return origin !== "null" && origin === new URL(topUrl).origin ? "same-origin" : "cross-origin";
  } catch {
    return "cross-origin";
  }
}

const count = (xs) => xs.reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
