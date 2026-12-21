// The one check of text that a request adds to the world, in the Gamemaster's browser: active markup is refused and
// links that RUN a macro when clicked need the macros area and an existing macro (scripts/macro-links.mjs). Used by
// the bridge for document writes and for every extension request, and by the handlers that import content from a
// compendium (packs.mjs pack_import, adventure.mjs). The server checks the same before it sends (Writer.run/act).
import { activeRefusal } from "./guard.mjs";
import { findMacro, macroPlayers, missingMacros, scanContent, resolveLinks, linkKey, storedLinkKeys, MACRO_LINK_RULE, UNSCANNED } from "./macro-links.mjs";
import { areaStates } from "./admin.mjs";

export const packType = (id) => game.packs?.get(id)?.documentName;

/** The macro a link names, in this world: {name, type, uuid, players}, or why it cannot be found. `more`: macros
 *  that are about to be created by the same request (an adventure's own macros, kept ids). */
export function resolveMacro(link, more = []) {
  if (link.pack) {
    const pack = game.packs.get(link.pack);
    if (!pack) return `no compendium "${link.pack}" in this world`;
    const entry = link.id ? pack.index.get(link.id) : pack.index.find((e) => e.name === link.name);
    if (!entry) return `no macro "${link.id ?? link.name}" in compendium "${link.pack}"`;
    return { name: entry.name, type: entry.type, uuid: `Compendium.${link.pack}.Macro.${entry._id}`, players: null };
  }
  const users = [...game.users].map((u) => ({ id: u.id, name: u.name, role: u.role }));
  const macro = findMacro([...game.macros.contents.map((m) => m.toObject()), ...more], link);
  return typeof macro === "string" ? macro : { name: macro.name, type: macro.type, uuid: `Macro.${macro._id}`, players: macroPlayers(users, macro.ownership) };
}

/** Found macro links, refused unless every macro exists and (with `area`) the macros area is on. */
export function checkMacroLinks(found, { area = true } = {}) {
  const links = [...new Map(found.map((f) => [`${f.label}\n${f.macro?.uuid ?? f.link}`, f])).values()];
  // the area first: with it off, the macros of an adventure are left out and links to them would look broken
  if (links.length && area && !areaStates().macros) {
    throw new Error(`${MACRO_LINK_RULE} needs the "macros" area: the Gamemaster has switched off changes in this area: macros (Moinens MCP Bridge window in the module settings)`);
  }
  const missing = missingMacros(links);
  if (missing) throw new Error(`${MACRO_LINK_RULE} must name a macro that exists: ${missing}`);
  return links;
}

/** The one check of every extension request (writes[kind]) and of content it imports: active markup is refused and
 *  macro links obey the rule of document writes. `entries`: [{type, name, data}]; `more`: macros the same request
 *  creates; `stored`: keys (linkKey) of links already stored where the request writes, which are not new. The
 *  server's Writer.act checks a request the same way before sending it. */
export function contentLinks(entries, { area = true, more = [], stored = null } = {}) {
  const scanned = scanContent(entries, packType);
  if (scanned.active) throw new Error(activeRefusal(scanned.active.name ? `${scanned.active.type} "${scanned.active.name}"` : scanned.active.type, scanned.active.what));
  const added = stored ? scanned.links.filter((link) => !stored.has(linkKey(link))) : scanned.links;
  return checkMacroLinks(resolveLinks(added, (link) => resolveMacro(link, more)), { area });
}

/** The links already stored in the documents an edit changes (`linkTargets`: their uuids, named by the server, which
 *  finds them as the read-before-write check does), read here from this world. null when there are none or one
 *  cannot be read: then every link of the request counts as new and is confirmed. */
async function storedLinks(uuids) {
  if (!Array.isArray(uuids) || !uuids.length) return null;
  const docs = [];
  for (const uuid of uuids) {
    let doc = null;
    try { doc = typeof uuid === "string" ? await fromUuid(uuid) : null; } catch { /* unreadable: counted as new */ }
    if (typeof doc?.toObject !== "function") return null;
    docs.push(doc.toObject());
  }
  return storedLinkKeys(docs, packType);
}

/** The macro links in what an extension request itself sends (an effect description, a note, a compendium change...)
 *  that are not already stored where it writes. Restores reached through undo (`restores`, set by the server) and the
 *  kinds in UNSCANNED are not read. */
export async function requestLinks(data) {
  if (data.restores || Object.hasOwn(UNSCANNED, data.kind)) return [];
  return contentLinks([{ type: data.kind, name: "", data }], { area: !data.dryRun, stored: await storedLinks(data.linkTargets) });
}

/**
 * Extension requests whose handler, before every write, either asks the Gamemaster through ctx.confirm or passes
 * ctx.inTime(). For these the section "Links that RUN a macro" goes into the handler's own dialog (one window), and a
 * handler that has no reason to ask stops at ctx.inTime() before writing; the bridge then shows the links in a dialog
 * of their own and runs the handler again (bridge.mjs). Every other kind gets that dialog first, before its handler
 * runs. A kind is added here only after reading its handler.
 */
export const LINKS_IN_HANDLER_DIALOG = new Set([
  "scene.update", // scenes.mjs updateScene: ctx.confirm when asked, ctx.inTime() before writing
  "scene_place_create", "scene_place_update", // placeables.mjs approve(): ctx.confirm when there is a reason, then ctx.inTime()
  "actor_effect_change", "scene_effect_change", // effects.mjs: tokens.mjs approve(), embedded.mjs applyPlan() calls ctx.inTime() per write
  "actor_prototype_update", // tokens.mjs updatePrototypes: approve(), ctx.inTime() per actor
  "scene_unlinked_update", "scene_unlinked_items", // token-actor.mjs: approve(), ctx.inTime() / applyPlan()
  "scene_behavior_add", "scene_behavior_update", "scene_behavior_enable", // behaviors.mjs: always confirmUnchanged()
  "pack_update", // packs.mjs: always approve() (ctx.confirm, then ctx.inTime()) before writing; nothing to change writes nothing
]);
