// Document keys ("Actor.a.Item.i", "Compendium.pkg.pack.Item.c", "Setting.module.key") and the embedded documents
// they name. Shared by the read-before-write check (stale-check.mjs) and the link check of journals (journal-links.mjs).
import { TYPES as PLACEABLE } from "../../scripts/placeable-data.mjs";

/** Embedded document type -> field of its parent. */
export const FIELD = {
  Item: "items", ActiveEffect: "effects", JournalEntryPage: "pages", JournalEntryCategory: "categories",
  TableResult: "results", PlaylistSound: "sounds", Card: "cards", Combatant: "combatants", CombatantGroup: "groups",
  RegionBehavior: "behaviors", Level: "levels",
  ...Object.fromEntries(Object.values(PLACEABLE).map((t) => [t.doc, t.coll])), MeasuredTemplate: "templates",
};

/** "Actor.a.Item.i#facet", "Compendium.pkg.pack.Item.c", "Setting.module.key". */
export function parseKey(key) {
  const [path, facet] = String(key).split("#");
  const parts = path.split(".");
  const pairs = (list) => Array.from({ length: Math.floor(list.length / 2) }, (_, i) => [list[2 * i], list[2 * i + 1]]);
  if (parts[0] === "Setting") return { kind: "setting", module: parts[1], key: parts.slice(2).join("."), root: path, chain: [], facet };
  if (parts[0] === "Compendium") return { kind: "pack", pack: `${parts[1]}.${parts[2]}`, type: parts[3], id: parts[4], root: parts.slice(0, 5).join("."), chain: pairs(parts.slice(5)), facet };
  return { kind: "world", type: parts[0], id: parts[1], root: parts.slice(0, 2).join("."), chain: pairs(parts.slice(2)), facet };
}

/** The embedded document a chain of [type, id] pairs names inside a stored root document, or undefined. */
export function embedded(root, chain) {
  let doc = root;
  for (const [type, id] of chain) {
    const list = doc?.[FIELD[type]];
    doc = Array.isArray(list) ? list.find((e) => (e._id ?? e.id) === id) : undefined;
    if (!doc) return undefined;
  }
  return doc ?? undefined;
}
