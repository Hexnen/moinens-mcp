// Links that RUN a macro when somebody clicks them. Foundry turns @UUID[Macro.<id>]{label}, @Macro[<name or id>],
// @UUID/@Compendium references to a compendium macro (also the old form without the document type) and a raw
// <a data-link data-uuid="Macro.<id>"> into one button: the click executes the macro with the clicker's rights.
// Pure (no Foundry globals): chat, the MCP server and the bridge use this one detector, so they cannot drift apart.
import { unentity } from "./guard.mjs";

/** Content links as Foundry's enricher reads them (only the kinds that can reach a macro). */
const ENRICHER = /@(UUID|Macro|Compendium|Embed)\[([^#\]]+)(?:#([^\]]+))?\](?:\{([^}]+)\})?/g;
/** A raw anchor's target: the click handler reads data-uuid of the closest a[data-link]; document-embed takes uuid. */
const ATTRIBUTE = /(?:^|[\s"'\/])(data-uuid|uuid)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const NAMED = { commat: "@", lsqb: "[", rsqb: "]", lbrack: "[", rbrack: "]", lcub: "{", rcub: "}", lbrace: "{", rbrace: "}", num: "#", period: ".", nbsp: " " };
const ID = /^[A-Za-z0-9]{16}$/;

/** The text as the browser shows it to the enricher: entities read, Markdown escapes ("\[") dropped. */
const readable = (text) => unentity(String(text).replace(/&([a-z]+);/gi, (all, name) => NAMED[name.toLowerCase()] ?? all))
  .replace(/\\([\[\]{}@#.])/g, "$1");

/**
 * What a reference may point at: {uuid} of a world macro, {name} of one, {pack, id|name} of a compendium entry,
 * or null when it cannot be a macro. `packType(collection)` names the document type of a compendium (undefined
 * when unknown: then a reference that does not name another type counts as a macro, to be refused or confirmed).
 */
function target(ref, packType) {
  const parts = ref.trim().split(" ")[0].split(".");
  if (parts[0].toLowerCase() === "macro") return parts.length === 2 ? { uuid: `Macro.${parts[1]}`, id: parts[1] } : null;
  if (parts[0] !== "Compendium" || parts.length < 4) return null;
  const pack = `${parts[1]}.${parts[2]}`;
  const typed = parts.length >= 5;
  const type = packType(pack);
  if (type !== undefined && type !== "Macro") return null;
  if (type === undefined && typed && parts[3].toLowerCase() !== "macro") return null;
  const id = typed ? parts[4] : parts[3];
  // the old form without the type (Compendium.<package>.<pack>.<id>): only the pack says what it is
  const legacy = !typed && parts[2].toLowerCase() !== "macro";
  return { uuid: `Compendium.${pack}.Macro.${id}`, pack, ...(typed || ID.test(id) ? { id } : { name: id }), ...(legacy ? { legacy, ...(type === undefined ? { unknownPack: true } : {}) } : {}) };
}

/** Every link in the text that a click could run as a macro: [{match, label, uuid?, id?, name?, pack?, legacy?}]. */
export function macroLinks(text, packType = () => undefined) {
  if (typeof text !== "string" || !text) return [];
  const source = readable(text);
  const out = [];
  for (const m of source.matchAll(ENRICHER)) {
    const [match, kind, ref, , label] = m;
    let found;
    if (kind === "Macro") found = ID.test(ref.trim()) ? { uuid: `Macro.${ref.trim()}`, id: ref.trim() } : { name: ref.trim() };
    else found = target(kind === "Compendium" ? `Compendium.${ref}` : ref, packType);
    if (found) out.push({ match, ...(label ? { label } : {}), ...found });
  }
  for (const m of source.matchAll(ATTRIBUTE)) {
    const found = target(m[2] ?? m[3] ?? m[4] ?? "", packType);
    if (found) out.push({ match: m[0].trim(), label: "(HTML link)", ...found });
  }
  return out;
}

/** Every string inside a value, one text. */
export function allText(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object") for (const v of Object.values(value)) allText(v, out);
  return out.join("\n");
}

/** What a link names, for comparing with the links already stored. */
const key = (link) => link.uuid ?? `name:${link.name}`;

/**
 * Macro links a change ADDS to documents: those not already in the stored document the operation writes to.
 * Copies (`from`) and restores (undo) put back content that already existed, so they are not new links.
 * `stored(op)` -> the stored top-level document (plain data) or null; `resolve(link)` -> {name, type, uuid,
 * players} of the macro, or a string saying why it cannot be found. Returns [{label, link, macro | problem}].
 */
export function newMacroLinks(ops, { stored, resolve, packType = () => undefined }) {
  const out = [];
  const seen = new Set();
  for (const op of ops ?? []) {
    if (op?.action === "delete" || op?.restore || op?.from || !op?.data) continue;
    // an old-form reference to a compendium this world does not have is a broken link (warned about elsewhere)
    const links = macroLinks(allText(op.data), packType).filter((l) => !l.unknownPack);
    if (!links.length) continue;
    const before = new Set(macroLinks(allText(stored(op)), packType).map(key));
    for (const link of links) {
      const label = link.label ?? link.name ?? link.uuid;
      if (before.has(key(link)) || seen.has(`${key(link)}\n${label}`)) continue;
      seen.add(`${key(link)}\n${label}`);
      const macro = resolve(link);
      out.push({ label, link: link.match, ...(typeof macro === "string" || !macro ? { problem: macro || "no such macro" } : { macro }) });
    }
  }
  return out;
}

/** A world macro by id, or by a name only one macro has. `macros` are plain documents. */
export function findMacro(macros, link) {
  if (link.id) return macros.find((m) => m._id === link.id) ?? `no macro "${link.id}" in this world`;
  const named = macros.filter((m) => m.name === link.name);
  if (named.length === 1) return named[0];
  return named.length ? `several macros are named "${link.name}": link one by id, @UUID[Macro.<id>]` : `no macro named "${link.name}" in this world`;
}

/** Names of the non-GM users who may run a world macro (Foundry: at least LIMITED on it). */
export function macroPlayers(users, ownership) {
  return [...(users ?? [])].filter((u) => !(u.role >= 3) && ((ownership?.[u.id ?? u._id] ?? ownership?.default ?? 0) >= 1)).map((u) => u.name);
}

/** One line of the refusal for links whose macro is missing. */
export const missingMacros = (found) => found.filter((f) => f.problem).map((f) => `${f.link}: ${f.problem}`).join("; ");

export const MACRO_LINK_RULE = "A link that runs a macro when clicked (@UUID[Macro.<id>]{label}, @Macro[...], a compendium macro, <a data-uuid=\"Macro...\">)";
