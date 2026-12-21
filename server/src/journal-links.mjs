// Links and headings of journal pages, read the way Foundry 14 reads them: the slug of a heading (the "#slug" of a
// link to it), the headings a page has, every @UUID[...] link checked against the world, and the page placeholder
// @UUID[page:<page name or id>#slug] that journal_create/journal_update turn into the page's real uuid.
// Pure planning and checking: nothing here writes.
import { CHAR_MAP } from "./foundry/slug-chars.mjs";
import { FIELD, parseKey, embedded } from "./doc-keys.mjs";
import { decodeEntities, attribute, fold } from "./text.mjs";
import { rootKey, rootOf } from "./write/diff.mjs";
import { ToolError } from "./tools.mjs";
import { newMacroLinks, findMacro, macroPlayers } from "../../scripts/macro-links.mjs";

/** String#slugify of Foundry (common/primitives/string.mjs) with its default options. */
export function slugify(text) {
  let slug = [...String(text)].reduce((out, ch) => out + (CHAR_MAP[ch] || ch), "").trim().toLowerCase();
  return slug.replace(/[\s-]+/g, "-");
}

/** JournalEntryPage.slugifyHeading: the slug of a heading's text (quotes dropped, at most 64 characters). */
export const slugifyHeading = (text) => slugify(text).replace(/["']/g, "").substring(0, 64);

/** A heading's text as the browser shows it: tags dropped, entities read, links as their label. */
function headingText(inner, label) {
  const text = decodeEntities(String(inner).replace(/<[^>]*>/g, ""))
    .replace(/@UUID\[([^#\]]+)(?:#[^\]]+)?\](?:\{([^}]*)\})?/g, (_, uuid, name) => name ?? label(uuid) ?? uuid);
  return text;
}

/** Headings of HTML in document order: [{level, text, id}], those marked data-no-toc left out (Foundry skips them). */
function htmlHeadings(html, label) {
  const out = [];
  for (const m of String(html ?? "").matchAll(/<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1\s*>/gi)) {
    if (/[\s/]data-no-toc\b/i.test(m[2])) continue;
    out.push({ level: Number(m[1]), text: headingText(m[3], label), id: attribute(`<h ${m[2]}>`, "id") });
  }
  return out;
}

/** Headings of Markdown source (ATX "# Title" lines). Foundry's converter gives them no id. */
function markdownHeadings(source) {
  const out = [];
  let fence = false;
  for (const line of String(source ?? "").split(/\r?\n/)) {
    if (/^ {0,3}(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!m) continue;
    const text = m[2].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "");
    out.push({ level: m[1].length, text: decodeEntities(text) });
  }
  return out;
}

/**
 * The headings of a page with the slugs Foundry gives them when it shows the page: the page title (shown unless
 * title.show is false) is the first heading and takes its slug first; a heading's id attribute is its slug; a slug
 * used before gets "$1", "$2"... `label(uuid)` names a link without a label (optional).
 */
export function pageHeadings(page, label = () => undefined) {
  if (!page || (page.type ?? "text") !== "text") return [];
  const text = page.text ?? {};
  const markdownOnly = text.format === 2 && typeof text.markdown === "string" && !text.content;
  const found = markdownOnly ? markdownHeadings(text.markdown) : htmlHeadings(text.content, label);
  const taken = new Set();
  const take = (slug) => {
    let out = slug;
    if (taken.has(out)) { let i = 1; while (taken.has(`${slug}$${i}`)) i++; out = `${slug}$${i}`; }
    taken.add(out);
    return out;
  };
  if (page.title?.show !== false) take(slugifyHeading(page.name ?? ""));
  return found.map((h) => ({ level: h.level, text: h.text.replace(/\s+/g, " ").trim(), slug: take(h.id || slugifyHeading(h.text)) }));
}

/* ---------- links ---------- */

/** Foundry's content link: @Type[target#hash]{label} (TextEditor.enrichContentLinks). */
const LINK = /@(UUID|Actor|Cards|Item|Scene|JournalEntry|Macro|RollTable|PlaylistSound|Compendium)\[([^#\]]+)(?:#([^\]]+))?\](?:\{([^}]+)\})?/g;

/** Every content link in a text: [{match, kind, target, hash, label}]. */
export function linksIn(text) {
  return [...String(text ?? "").matchAll(LINK)].map((m) => ({ match: m[0], kind: m[1], target: m[2].trim(), hash: m[3], label: m[4] }));
}

/** The text of a page as written: HTML, or the Markdown source of a Markdown page. */
const sourceOf = (page) => [page?.text?.content, page?.text?.format === 2 ? page?.text?.markdown : undefined].filter((t) => typeof t === "string").join("\n");

/**
 * What a uuid points to: {doc} when found, {broken: why}, or {unchecked: why} when it cannot be checked cheaply.
 * `planned` (Map "Type.id" -> document) holds the documents of this change as they will be.
 */
export function lookup(world, uuid, planned = new Map()) {
  if (uuid.startsWith(".")) return { unchecked: "a relative uuid (resolved against the page that holds it)" };
  const key = parseKey(uuid);
  if (key.kind === "setting") return { unchecked: "not a document" };
  if (key.chain.some(([type]) => !FIELD[type])) return { unchecked: "embedded document type not checked" };
  if (key.kind === "pack") {
    const pack = world.packs?.get(key.pack);
    if (!pack) return { broken: `no compendium "${key.pack}" in this world` };
    const id = key.id ?? key.type; // the old form Compendium.pkg.pack.id
    if (key.id && pack.type && key.type !== pack.type) return { broken: `compendium "${key.pack}" holds ${pack.type} documents, not ${key.type}` };
    if (!pack.index?.size) return { unchecked: `the index of compendium "${key.pack}" is not loaded` };
    const entry = pack.index.get(id);
    if (!entry) return { broken: `no entry "${id}" in compendium "${key.pack}"` };
    return key.chain.length ? { unchecked: "a document inside a compendium entry" } : { doc: entry };
  }
  const own = planned.get(key.root);
  const collection = world.docs?.get(key.type);
  if (!own && !collection) return { unchecked: `${key.type} documents are not checked` };
  const root = own ?? collection.get(key.id);
  if (!root) return { broken: `no ${key.type} "${key.id}" in this world` };
  const doc = embedded(root, key.chain);
  if (!doc) {
    const [type, id] = key.chain.find((_, i) => !embedded(root, key.chain.slice(0, i + 1)));
    return { broken: `${key.type} "${root.name}" has no ${type} "${id}"` };
  }
  return { doc, type: key.chain.at(-1)?.[0] ?? key.type, root };
}

/**
 * Check the links of the texts a change writes. `texts`: [{where, text, old}] (old = the text before, whose
 * links are not reported again). Returns {warnings, notChecked}. Never throws: a warning never blocks a write.
 */
export function checkLinks(world, texts, planned = new Map()) {
  const warnings = [];
  const notChecked = [];
  const label = (uuid) => { const found = lookup(world, uuid, planned); return found.doc?.name; };
  const seen = new Set();
  for (const { where, text, old } of texts) {
    const before = new Set(linksIn(old).map((l) => l.match));
    for (const link of linksIn(text)) {
      if (before.has(link.match) || seen.has(`${where}\n${link.match}`)) continue;
      seen.add(`${where}\n${link.match}`);
      if (link.kind === "Macro") continue; // a macro link: the engine resolves it or refuses the change (addedMacroLinks)
      if (link.kind !== "UUID") { notChecked.push(`${link.match} (${where}): old link form, not checked; write @UUID[<uuid>]{label}`); continue; }
      if (/^page:/i.test(link.target)) { warnings.push(`${link.match} (${where}): no page "${link.target.slice(5)}" in this journal for the placeholder`); continue; }
      let found;
      try { found = lookup(world, link.target, planned); } catch { found = { unchecked: "could not be read" }; }
      if (found.broken) { warnings.push(`broken link ${link.match} (${where}): ${found.broken}`); continue; }
      if (found.unchecked) { notChecked.push(`${link.match} (${where}): ${found.unchecked}`); continue; }
      if (link.hash === undefined) continue;
      if (found.type !== "JournalEntryPage") { warnings.push(`${link.match} (${where}): "#${link.hash}" only works on a link to a page (JournalEntry.<id>.JournalEntryPage.<id>#slug); Foundry ignores it here`); continue; }
      if (found.doc.type && found.doc.type !== "text") { warnings.push(`${link.match} (${where}): "#${link.hash}" points into a ${found.doc.type} page, which has no headings`); continue; }
      const slugs = pageHeadings(found.doc, label).map((h) => h.slug);
      if (slugs.includes(link.hash)) continue;
      const near = slugs.find((s) => s === slugifyHeading(link.hash)) ?? slugs.find((s) => fold(s) === fold(link.hash));
      warnings.push(`bad anchor ${link.match} (${where}): page "${found.doc.name}" has no heading with slug "${link.hash}"${near ? `; did you mean "#${near}"?` : ""} (its slugs: ${slugs.slice(0, 20).join(", ") || "none"}${slugs.length > 20 ? ", ..." : ""})`);
    }
  }
  return { warnings, notChecked };
}

/* ---------- the page placeholder ---------- */

const PLACEHOLDER = /@UUID\[page:([^#\]]+)(#[^\]]+)?\]/gi;

/** The page a placeholder names among the journal's pages (as they will be): exact id, else one exact name (any case). */
function placeholderPage(pages, ref) {
  const want = ref.trim();
  const byId = pages.filter((p) => p._id === want);
  if (byId.length === 1) return byId[0];
  const byName = pages.filter((p) => fold(p.name ?? "") === fold(want));
  return byName.length === 1 ? byName[0] : null;
}

/** Replace @UUID[page:<name or id>#slug] with the page's uuid in a text. Unknown pages stay (checkLinks warns). */
export function resolvePlaceholders(text, journalId, pages) {
  if (typeof text !== "string" || !/@UUID\[page:/i.test(text)) return text;
  return text.replace(PLACEHOLDER, (all, ref, hash = "") => {
    const page = placeholderPage(pages, ref);
    return page ? `@UUID[JournalEntry.${journalId}.JournalEntryPage.${page._id}${hash}]` : all;
  });
}

/** The pages of a journal as a result lists them: id, uuid, name, type and the headings with their slugs. */
export function pageList(journal, world, planned = new Map()) {
  const label = (uuid) => lookup(world, uuid, planned).doc?.name;
  return [...(journal?.pages ?? [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)).map((p) => {
    const headings = pageHeadings(p, label);
    return { id: p._id, uuid: `JournalEntry.${journal._id}.JournalEntryPage.${p._id}`, name: p.name, type: p.type ?? "text", ...(headings.length ? { headings } : {}) };
  });
}

/* ---------- links that run a macro ---------- */

/**
 * The macro links a change adds (scripts/macro-links.mjs), each resolved in this world: [{label, link, macro |
 * problem}], macro = {name, type, uuid, players}. `stored` (Map "Type.id" -> document) holds the documents as
 * they are now, so that links already there are not new.
 */
export function addedMacroLinks(world, ops, stored = new Map()) {
  const macros = [...(world.docs?.get("Macro")?.values() ?? [])];
  const users = [...(world.users?.values() ?? [])];
  return newMacroLinks(ops, {
    packType: (id) => world.packs?.get(id)?.type,
    stored: (op) => stored.get(rootKey(rootOf(op))) ?? null,
    resolve(link) {
      if (link.pack) {
        const pack = world.packs?.get(link.pack);
        if (!pack) return `no compendium "${link.pack}" in this world`;
        if (!pack.index?.size) return `the index of compendium "${link.pack}" is not loaded`;
        const entry = link.id ? pack.index.get(link.id) : [...pack.index.values()].find((e) => e.name === link.name);
        if (!entry) return `no macro "${link.id ?? link.name}" in compendium "${link.pack}"`;
        return { name: entry.name, ...(entry.type ? { type: entry.type } : {}), uuid: `Compendium.${link.pack}.Macro.${entry._id}`, players: "as the compendium's permissions allow" };
      }
      const found = findMacro(macros, link);
      if (typeof found === "string") return found;
      return { name: found.name, type: found.type ?? "script", uuid: `Macro.${found._id}`, players: macroPlayers(users, found.ownership) };
    },
  });
}

const MACRO_PLACEHOLDER = /@UUID\[macro:([^#\]]+)\]/gi;

/** @UUID[macro:<name or id>]{label} -> @UUID[Macro.<id>]{label}: a world macro by id, exact name, or a name only one
 *  macro has in any case. One that names no macro is refused (a macro link is never written blind). */
export function resolveMacroPlaceholders(text, world) {
  if (typeof text !== "string" || !/@UUID\[macro:/i.test(text)) return text;
  const macros = [...(world.docs?.get("Macro")?.values() ?? [])];
  return text.replace(MACRO_PLACEHOLDER, (all, ref) => {
    const want = ref.trim();
    let found = findMacro(macros, /^[A-Za-z0-9]{16}$/.test(want) && macros.some((m) => m._id === want) ? { id: want } : { name: want });
    if (typeof found === "string") {
      const folded = macros.filter((m) => fold(m.name ?? "") === fold(want));
      if (folded.length === 1) found = folded[0];
    }
    if (typeof found === "string") throw new ToolError(`${all}: ${found} (macro_list lists the macros)`);
    return `@UUID[Macro.${found._id}]`;
  });
}

export { sourceOf };
