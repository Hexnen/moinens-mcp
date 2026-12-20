// Areas, presets and which area a document type belongs to. Pure: the module and the MCP server both use it,
// so that what the window shows and what the server enforces cannot drift apart.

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
