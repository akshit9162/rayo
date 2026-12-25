// Does a page that offers WebMCP tools also offer the same functions to people?
//
// The W3C TAG's review of WebMCP (w3ctag/design-reviews#1238) worries that tools create
// "an agent-only description of a page's functionality that might be unreachable by human
// users or screen readers", that agent-facing and human-facing descriptions drift apart,
// and that imperative tools carry only the page's language. These functions measure those
// three things from a page's accessibility tree, its declarative forms and its tools.

// Roles a person can operate. Links count: many sites expose an action as a link.
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch",
  "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option",
  "listbox", "treeitem",
]);

// Words that say nothing about which function a tool or control is.
const STOP = new Set([
  "a", "an", "the", "to", "for", "by", "of", "with", "and", "or", "in", "on", "at", "from",
  "my", "your", "this", "that", "all", "get", "set", "tool", "tools", "data", "info",
  "current", "page", "value", "values", "details", "detail", "webmcp", "mcp",
]);

// Interactive controls a person can reach in a CDP Accessibility.getFullAXTree result.
export function controls(nodes = []) {
  const out = [];
  for (const n of nodes) {
    if (n.ignored) continue;
    const role = n.role?.value;
    if (!INTERACTIVE.has(role)) continue;
    const name = String(n.name?.value ?? "").trim();
    out.push({ role, name });
  }
  return out;
}

// Content words of an identifier or a label: split camelCase, snake_case and kebab-case,
// lower-case, drop stop words, and fold a plural "s".
export function words(text) {
  return String(text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}

// The controls whose accessible name shares a content word with the tool's name or title.
// An estimate: a shared word is evidence that a person can do the same thing, not proof.
// `common` holds words to ignore, such as a prefix every tool on the site shares.
export function matchTool(tool, list, common = new Set()) {
  const want = new Set(words(`${tool.name ?? ""} ${tool.title ?? ""}`).filter((w) => !common.has(w)));
  if (!want.size) return [];
  return list.filter((c) => words(c.name).some((w) => want.has(w)));
}

// Unicode script that a language's text is normally written in.
const SCRIPT_OF_LANG = {
  ja: "Japanese", zh: "Han", ko: "Hangul", ru: "Cyrillic", uk: "Cyrillic", bg: "Cyrillic",
  sr: "Cyrillic", ar: "Arabic", fa: "Arabic", ur: "Arabic", hi: "Devanagari", mr: "Devanagari",
  ne: "Devanagari", th: "Thai", el: "Greek", he: "Hebrew", bn: "Bengali", ta: "Tamil",
};
const SCRIPTS = [
  ["Japanese", /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ["Han", /\p{Script=Han}/gu],
  ["Hangul", /\p{Script=Hangul}/gu],
  ["Cyrillic", /\p{Script=Cyrillic}/gu],
  ["Arabic", /\p{Script=Arabic}/gu],
  ["Devanagari", /\p{Script=Devanagari}/gu],
  ["Thai", /\p{Script=Thai}/gu],
  ["Greek", /\p{Script=Greek}/gu],
  ["Hebrew", /\p{Script=Hebrew}/gu],
  ["Bengali", /\p{Script=Bengali}/gu],
  ["Tamil", /\p{Script=Tamil}/gu],
  ["Latin", /\p{Script=Latin}/gu],
];

// The script most letters of the text are in, or null when it has none. Japanese text
// mixes kana and Han, so kana and Han count together as Japanese when there is any kana.
export function script(text) {
  const counts = new Map(SCRIPTS.map(([name, re]) => [name, (String(text ?? "").match(re) ?? []).length]));
  if (counts.get("Japanese") > 0) {
    counts.set("Japanese", counts.get("Japanese") + counts.get("Han"));
    counts.delete("Han");
  }
  const [name, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? name : null;
}

// The script a page's lang attribute implies, or null when it has none.
export function langScript(lang) {
  const primary = String(lang ?? "").trim().toLowerCase().split("-")[0];
  if (!primary) return null;
  return SCRIPT_OF_LANG[primary] ?? "Latin";
}

// In-page: each declarative tool form, with what a person gets for it and its fields.
// The accessible name here follows accname's main sources (aria-labelledby, aria-label,
// <label>, title, placeholder), not every rule of the spec.
export const DECLARATIVE_A11Y = String.raw`(() => {
  const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[aria-hidden=true],[inert]");
  // [name, the source it came from], so the census can say which fields only an ARIA attribute names (#286).
  const named = (el) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) { const t = by.split(/\s+/).map((id) => text(document.getElementById(id))).join(" ").trim(); if (t) return [t, "aria-labelledby"]; }
    const aria = (el.getAttribute("aria-label") ?? "").trim();
    if (aria) return [aria, "aria-label"];
    const own = Array.from(el.labels ?? []).map(text).join(" ").trim();
    if (own) return [own, "label"];
    for (const attr of ["title", "placeholder"]) { const v = (el.getAttribute(attr) ?? "").trim(); if (v) return [v, attr]; }
    return ["", null];
  };
  return Array.from(document.querySelectorAll("form[toolname]")).map((f) => ({
    name: f.getAttribute("toolname"),
    description: f.getAttribute("tooldescription"),
    shown: shown(f),
    formLabel: (f.getAttribute("aria-label") ?? "").trim() || text(f.querySelector("legend")) || text(f.querySelector("h1,h2,h3,h4,h5,h6")),
    submit: Array.from(f.querySelectorAll("button,input[type=submit]")).some((b) => shown(b)),
    fields: Array.from(f.querySelectorAll("input[name],select[name],textarea[name]"))
      .filter((e) => e.type !== "hidden")
      .map((e) => { const [label, labelFrom] = named(e); return { name: e.getAttribute("name"), description: e.getAttribute("toolparamdescription"), label, labelFrom, shown: shown(e) }; }),
  }));
})()`;

// Per-site measures from what the a11y pass recorded.
// Words in at least half the tools' names, when there are three or more: a site's shared
// prefix ("shop_", "agents_") says nothing about which function a tool is.
export function commonWords(tools) {
  if (tools.length < 3) return new Set();
  const seen = new Map();
  for (const t of tools) for (const w of new Set(words(t.name))) seen.set(w, (seen.get(w) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n >= tools.length / 2).map(([w]) => w));
}

// One entry per tool name: a site that registers a tool through two APIs has one tool.
function unique(tools) {
  const byName = new Map();
  for (const t of tools) if (!byName.has(t.name) || t.api === "declarative") byName.set(t.name, t);
  return [...byName.values()];
}

export function measure(site) {
  const list = controls(site.ax);
  const tools = unique(site.tools ?? []);
  const imperative = tools.filter((t) => t.api !== "declarative");
  const common = commonWords(tools);
  const matched = imperative.filter((t) => matchTool(t, list, common).length > 0);
  const fields = (site.forms ?? []).flatMap((f) => f.fields);
  const toolText = tools.map((t) => `${t.title ?? ""} ${t.description ?? ""}`).join(" ");
  const pageScript = langScript(site.lang);
  const textScript = script(toolText);
  return {
    url: site.url,
    tools: tools.length,
    imperative: imperative.length,
    controls: list.length,
    unnamedControls: list.filter((c) => !c.name).length,
    imperativeMatched: matched.length,
    forms: (site.forms ?? []).length,
    hiddenForms: (site.forms ?? []).filter((f) => !f.shown).length,
    formsWithoutSubmit: (site.forms ?? []).filter((f) => f.shown && !f.submit).length,
    fields: fields.length,
    fieldsAgentOnly: fields.filter((x) => x.description && !x.label).length,
    fieldsHidden: fields.filter((x) => !x.shown).length,
    lang: site.lang || null,
    langMissing: !site.lang,
    scriptMismatch: !!(pageScript && textScript && pageScript !== textScript),
  };
}

// Totals across sites. Counts only: the per-site rows stay local.
export function summarizeA11y(rows) {
  const sum = (k) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
  const sites = (f) => rows.filter(f).length;
  return {
    sites: rows.length,
    sitesNoControls: sites((r) => r.controls === 0),
    sitesFewControls: sites((r) => r.controls > 0 && r.controls < r.tools),
    imperativeTools: sum("imperative"),
    imperativeMatched: sum("imperativeMatched"),
    sitesNoImperativeMatch: sites((r) => r.imperative > 0 && r.imperativeMatched === 0),
    forms: sum("forms"),
    hiddenForms: sum("hiddenForms"),
    formsWithoutSubmit: sum("formsWithoutSubmit"),
    fields: sum("fields"),
    fieldsAgentOnly: sum("fieldsAgentOnly"),
    fieldsHidden: sum("fieldsHidden"),
    langMissing: sites((r) => r.langMissing),
    scriptMismatch: sites((r) => r.scriptMismatch),
  };
}
