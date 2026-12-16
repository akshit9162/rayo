// Which upstream runtime fixes does a site's own copy of the runtime lack?
// Sites copy the runtime into their folder, so a fix upstream reaches nobody until they copy it again.

const lines = (text) => new Set(text.split("\n").map((l) => l.trim()));
const isCode = (l) => l.length >= 18 && !/^(\/\/|\*|\/\*)/.test(l);

/** The code lines a fix added that were new then and are still upstream now. */
export function signature({ added, before, head }) {
  const [was, is] = [lines(before), lines(head)];
  return added.map((l) => l.trim()).filter((l) => isCode(l) && !was.has(l) && is.has(l));
}

/** Does this copy carry the fix? Half its lines is enough, because owners may edit their copy. */
export function hasFix(fix, text) {
  const have = lines(text);
  return fix.lines.filter((l) => have.has(l)).length / fix.lines.length >= 0.5;
}

/**
 * Compare a site's files with the fixes.
 * A file that is absent, or too different from upstream's to judge, is `unknown`, never `missing`.
 */
export function compareRuntime(table, files) {
  const result = { missing: [], present: [], unknown: [] };
  for (const fix of table.fixes) {
    const text = files[fix.file];
    const base = table.baseline[fix.file];
    const have = text && lines(text);
    const alike = have ? base.filter((l) => have.has(l)).length / base.length : 0;
    result[alike < 0.5 ? "unknown" : hasFix(fix, text) ? "present" : "missing"].push(fix.commit);
  }
  return result;
}

const script = (r) => (r.ok && r.text && !/^\s*</.test(r.text) ? r.text : null);

/** Read a site's public runtime files. Null when it has no runtime at the usual path. */
export async function readRuntime(base, table, get) {
  const dir = new URL("runtime/", base).href;
  const names = [...new Set(table.fixes.map((f) => f.file))];
  const first = script(await get(dir + names[0]));
  if (!first) return null;
  const files = { [names[0]]: first };
  for (const name of names.slice(1)) files[name] = script(await get(dir + name));
  return files;
}
