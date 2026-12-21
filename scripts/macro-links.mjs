// Links that RUN a macro when somebody clicks them. Foundry turns @UUID[Macro.<id>]{label}, @Macro[<name or id>],
// @UUID/@Compendium references to a compendium macro (also the old form without the document type) and a raw
// <a data-link data-uuid="Macro.<id>"> into one button: the click executes the macro with the clicker's rights.
// Pure (no Foundry globals): chat, the MCP server and the bridge use this one detector, so they cannot drift apart.
import { unentity, activeMarkup } from "./guard.mjs";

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

/** What a link names. */
const key = (link) => link.uuid ?? `name:${link.name}`;

/** A link as compared with the links already stored: the same macro under the same label is not new; a link whose
 *  macro or label changed is. */
export const linkKey = (link) => `${key(link)}\n${link.label ?? ""}`;

/** The keys (linkKey) of the macro links already in stored content (a document, a list of them, any value). */
export const storedLinkKeys = (stored, packType = () => undefined) => new Set(macroLinks(allText(stored), packType).map(linkKey));

/**
 * Macro links a change ADDS to documents: those not already in the stored document the operation writes to (same
 * macro, same label: linkKey).
 * Copies of world documents (`from`, duplicates) and restores (undo) put back content that already existed in the
 * world, so they are not new links; content taken from a compendium (`imported`: the bridge marks it once it has
 * read the entry) is new to the world. `stored(op)` -> the stored top-level document (plain data) or null;
 * `resolve(link)` -> {name, type, uuid, players} of the macro, or a string saying why it cannot be found.
 * Returns [{label, link, macro | problem}].
 */
export function newMacroLinks(ops, { stored, resolve, packType = () => undefined }) {
  const found = [];
  for (const op of ops ?? []) {
    if (op?.action === "delete" || (op?.restore && !op.imported) || op?.from || !op?.data) continue;
    // an old-form reference to a compendium this world does not have is a broken link (warned about elsewhere)
    const links = macroLinks(allText(op.data), packType).filter((l) => !l.unknownPack);
    if (!links.length) continue;
    const before = storedLinkKeys(stored(op), packType);
    found.push(...links.filter((link) => !before.has(linkKey(link))));
  }
  return resolveLinks(found, resolve);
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

/**
 * Requests of the bridge extensions (writes[kind]) whose data is NOT read as document text by the one check every
 * other extension request passes (the server's Writer.act and the bridge's dispatch): kind -> why. Everything an
 * extension writes from its request (effect descriptions, notes, drawings, regions, behaviors, compendium entries,
 * combat, cards...) is checked there; restores reached through undo are marked by the server (`restores`) instead.
 */
export const UNSCANNED = {
  chatSend: "chat: plain text is made inert (no enricher reacts to it) and HTML passes checkRich, which refuses every macro link (chat-rich.mjs)",
  chatEdit: "chat: plain text is made inert (no enricher reacts to it) and HTML passes checkRich, which refuses every macro link (chat-rich.mjs)",
  chat_roll_request: "chat card: the label is made inert by chat.mjs html(); nothing else in it is text",
  macro_create: "a macro is code: its own area (macros) and its own dialog, which shows the code in full; a macro has no rendered text",
  macro_update: "a macro is code: its own area (macros) and its own dialog, which shows the code in full; a macro has no rendered text",
  macro_import: "a macro from a compendium: code shown in full in its own dialog under the macros area; a macro has no rendered text",
  macro_hotbar: "places a macro on the Gamemaster's hotbar: no text is written",
  macro_delete: "deletes a macro: no text is written",
  macro_undo: "puts a macro back as it was (undo of the macro tools): code, under the macros area",
};

/** What imported documents (adventure, compendium entries: [{type, name, data}]) hold that the rules care about: the
 *  first active markup (guard.mjs activeMarkup), or else every macro link, each marked with the document it is in. */
export function scanContent(entries, packType = () => undefined) {
  const links = [];
  for (const { type, name, data } of entries ?? []) {
    const active = activeMarkup(data);
    if (active) return { active: { type, name, what: active }, links: [] };
    // a request's own text (no document name) needs no "where"
    for (const link of macroLinks(allText(data), packType)) if (!link.unknownPack) links.push({ ...link, ...(name ? { in: `${type} "${name}"` } : {}) });
  }
  return { active: null, links };
}

/** The macro links of a change as its result says them (server and bridge alike). */
export const linkedResult = (found) => (found.length ? {
  macroLinks: found.map((f) => ({ label: f.label, macro: f.macro.name, uuid: f.macro.uuid, type: f.macro.type, players: f.macro.players, ...(f.in ? { in: f.in } : {}) })),
  macroLinkNote: "a click on one of these runs the macro with the permissions of whoever clicks; every new macro link is confirmed by the Gamemaster",
} : {});

/** Resolve found links ([{label?, match, ...}]) once each: [{label, link, macro | problem}]. */
export function resolveLinks(found, resolve) {
  const out = new Map();
  for (const link of found) {
    const label = link.label ?? link.name ?? link.uuid;
    const k = `${key(link)}\n${label}`;
    if (out.has(k)) continue;
    const macro = resolve(link);
    out.set(k, { label, link: link.match, ...(link.in ? { in: link.in } : {}), ...(typeof macro === "string" || !macro ? { problem: macro || "no such macro" } : { macro }) });
  }
  return [...out.values()];
}
