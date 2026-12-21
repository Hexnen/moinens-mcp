// Areas, presets and which area a document type belongs to; the options of each module. Pure: the module and
// the MCP server both use it, so that what the window shows and what the server enforces cannot drift apart.
import { isPlain } from "./util.mjs";

export const AREAS = ["actors", "journals", "documents", "compendiums", "scenes", "chat", "combat", "table", "actions", "settings", "files", "macros", "console"];
// nothing to edit there
const READ_ONLY = ["console"];
export const EDIT_AREAS = AREAS.filter((a) => !READ_ONLY.includes(a));
// edits are off until the Gamemaster ticks them: what is written there is code
export const OPT_IN = ["macros"];

const TYPE_AREA = {
  Actor: "actors", Item: "actors", JournalEntry: "journals", JournalEntryPage: "journals", JournalEntryCategory: "journals",
  Scene: "scenes", ChatMessage: "chat", Combat: "combat", Combatant: "combat", Compendium: "compendiums", Macro: "macros",
};
export const areaOfType = (type) => (Object.hasOwn(TYPE_AREA, type) ? TYPE_AREA[type] : "documents");

export const PRESETS = {
  off: { read: [], edit: [] },
  readonly: { read: AREAS, edit: [] },
  game: { read: AREAS, edit: ["actors", "journals", "scenes", "chat", "combat", "table", "actions"] },
  prep: { read: AREAS, edit: ["actors", "journals", "documents", "compendiums", "scenes", "files"] },
  standard: { read: AREAS, edit: EDIT_AREAS.filter((a) => !OPT_IN.includes(a)) },
  full: { read: AREAS, edit: EDIT_AREAS },
};

/** What the edit boxes say; one never saved is on, except the opt-in ones. */
export const editStates = (stored) => Object.fromEntries(EDIT_AREAS.map((a) => [a, OPT_IN.includes(a) ? stored?.[a] === true : stored?.[a] !== false]));

/** What may be read: everything not switched off, and whatever may be edited. */
export function readStates(storedReads, storedEdits) {
  const edits = editStates(storedEdits);
  return Object.fromEntries(AREAS.map((a) => [a, storedReads?.[a] !== false || edits[a] === true]));
}

export const presetStates = (id) => ({
  reads: Object.fromEntries(AREAS.map((a) => [a, PRESETS[id].read.includes(a)])),
  areas: Object.fromEntries(EDIT_AREAS.map((a) => [a, PRESETS[id].edit.includes(a)])),
});

/** The preset the boxes show, or "custom". */
export function presetOf(reads, areas) {
  return Object.keys(PRESETS).find((id) => {
    const p = presetStates(id);
    return AREAS.every((a) => p.reads[a] === !!reads[a]) && EDIT_AREAS.every((a) => p.areas[a] === !!areas[a]);
  }) ?? "custom";
}

/* ---------- options of each module (settings_list, settings_set, modules_set) ---------- */

// Stored as { "*": {read, edit}, "<module id>": {read, edit} }: a module without its own entry follows "*", and
// with nothing stored everything follows the area "settings" (as before there was a table). Only narrows the area.
export const ANY_MODULE = "*";
// the system rolls from the character sheet belong to (sheet_* tools)
export const SHEET_SYSTEM = "invincible";

const entryOf = (stored, id) => {
  const own = (key) => (isPlain(stored) && Object.hasOwn(stored, key) && isPlain(stored[key]) ? stored[key] : null);
  return own(String(id)) ?? own(ANY_MODULE) ?? {};
};

/** What the two boxes of a module say, before the area decides (editing implies reading, as for areas). */
export function moduleBoxes(stored, id) {
  const entry = entryOf(stored, id);
  const edit = entry.edit !== false;
  return { read: entry.read !== false || edit, edit };
}

/** May the options of this module be read and changed? `reads` and `edits` are the area states. */
export function moduleState(stored, id, reads, edits) {
  const boxes = moduleBoxes(stored, id);
  const edit = edits?.settings === true && boxes.edit;
  return { read: reads?.settings === true && (boxes.read || edit), edit };
}

/** "edit", "read" or "off" for one module. */
export const moduleLevel = (state) => (state.edit ? "edit" : state.read ? "read" : "off");

export const MODULE_PRESETS = {
  all: {},
  readonly: { [ANY_MODULE]: { read: true, edit: false } },
  off: { [ANY_MODULE]: { read: false, edit: false } },
};

/** The preset the module boxes show, or "custom" (a module with boxes of its own). */
export function modulePresetOf(stored) {
  const same = (a, b) => a.read === b.read && a.edit === b.edit;
  const base = moduleBoxes(stored, ANY_MODULE);
  const own = isPlain(stored) ? Object.keys(stored).filter((k) => k !== ANY_MODULE) : [];
  if (own.some((id) => !same(moduleBoxes(stored, id), base))) return "custom";
  return Object.keys(MODULE_PRESETS).find((id) => same(moduleBoxes(MODULE_PRESETS[id], ANY_MODULE), base)) ?? "custom";
}

/** The stored value after one box of one module was clicked. Ticking Edit ticks Read, unticking Read unticks Edit;
 *  a module that ends up like "*" loses its own entry, so that the preset is recognised again. */
export function withModuleBox(stored, id, column, on) {
  if (typeof id !== "string" || id === ANY_MODULE || /^(__proto__|constructor|prototype)$/.test(id)) return stored;
  const now = moduleBoxes(stored, id);
  const next = column === "edit" ? { read: on ? true : now.read, edit: !!on } : { read: !!on, edit: on ? now.edit : false };
  const out = isPlain(stored) ? { ...stored } : {};
  const base = moduleBoxes(stored, ANY_MODULE);
  if (next.read === base.read && next.edit === base.edit) delete out[id];
  else out[id] = next;
  return out;
}
