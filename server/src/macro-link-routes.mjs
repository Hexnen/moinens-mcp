// Which change tools write text into the world through the one check of active markup and macro links
// (scripts/macro-links.mjs): Writer.run reads the operations (and compendium entries they copy), Writer.act reads
// everything an extension request sends, and the bridge reads both again (scripts/content-check.mjs). A tool that
// writes another way is listed in EXEMPT with the reason. The contract test (test/macro-link-routes.test.mjs) fails
// for a change tool that is in neither list, so a new tool has to be placed here.

/** tool -> the Writer route(s) it takes. Every request on these routes is checked; kinds with rules of their own
 *  (chat, macros) are named in UNSCANNED of scripts/macro-links.mjs. */
export const CHECKED = {
  // Writer.run: documents as operations (journals, actors, items, tables, playlists, cards, scenes, folders)
  journal_create: "run", journal_update: "run", journal_move: "run", journal_ownership: "run", journal_delete: "run",
  actor_create: "run", actor_import: "run", actor_items: "run", actor_move: "run", actor_ownership: "run", actor_delete: "run",
  actor_update: "run, act", // token image: act (actor_token_image)
  doc_create: "run", doc_update: "run", doc_move: "run", doc_duplicate: "run", doc_delete: "run", bulk_update: "run", bulk_delete: "run",
  // Writer.act: extension requests of the bridge
  scene_set: "act", scene_activate: "act", token_place: "act", scene_add: "act", scene_change: "act", scene_door: "act", scene_remove: "act",
  prototype_token_change: "act", token_status: "act", actor_status: "act", token_actor: "act",
  scene_level_add: "act", scene_level_delete: "act", scene_level_reorder: "act", scene_fog_reset: "act",
  effect_create: "act", effect_update: "act", effect_toggle: "act", effect_delete: "act", token_actor_update: "act", token_items: "act",
  region_behavior_add: "act", region_behavior_change: "act", region_behavior_enable: "act", region_behavior_delete: "act", region_shapes: "act",
  chat_send: "act", chat_roll: "act", chat_edit: "act", chat_delete: "act", chat_clear: "act", roll_request: "act",
  combat_create: "act", combat_add: "act", combat_remove: "act", combat_initiative: "act", combat_turn: "act", combat_combatant: "act",
  combat_goto: "act", combat_switch: "act", combat_group: "act", combat_add_actor: "act", combat_edit_combatant: "act", combat_end: "act",
  pack_create: "act", pack_add: "act", pack_import: "act", pack_update: "act", pack_delete_entries: "act", pack_delete: "act",
  pack_rename: "act", pack_move: "act", pack_move_entries: "act", pack_folder: "act", pack_lock: "act",
  adventure_import: "act", macro_import: "act", macro_create: "act", macro_update: "act", macro_hotbar: "act", macro_delete: "act",
  table_draw: "act", table_reset: "act", table_sound: "act", table_show_journal: "act", table_show_image: "act", table_pause: "act", table_ping: "act",
  cards_move: "act", scene_preload: "act", target_tokens: "act", time_set: "act", actions_run: "act",
  sheet_roll: "act", sheet_followup: "act", sheet_damage: "act",
};

/** Writer.act tools whose call names no existing document to read the stored text of (stale-check.mjs WRITES gives
 *  the targets of the others): tool -> why. Every macro link such a request carries counts as new, so the Gamemaster
 *  confirms it. The others count a link already stored in their targets (same macro, same label) as not new, and
 *  ask too when a target cannot be read (combat tools without a combat named, scene_door all). */
const NEW_ONLY = "makes something new (objects, documents, entries, combats, messages): nothing stored to compare";
const ACTION = "an action at the table or on the world, not an edit of stored text";
const OWN = "chat and macros have rules of their own (UNSCANNED of scripts/macro-links.mjs)";
export const NO_TARGETS = {
  ...Object.fromEntries(["token_place", "scene_add", "combat_create", "pack_create", "pack_add", "pack_import", "adventure_import", "roll_request", "sheet_roll", "sheet_followup"].map((n) => [n, NEW_ONLY])),
  ...Object.fromEntries(["scene_activate", "scene_fog_reset", "scene_preload", "target_tokens", "time_set", "table_draw", "table_reset", "table_sound",
    "table_show_journal", "table_show_image", "table_pause", "table_ping", "cards_move", "sheet_damage"].map((n) => [n, ACTION])),
  ...Object.fromEntries(["pack_delete", "pack_rename", "pack_move", "pack_folder", "pack_lock"].map((n) => [n, "compendium settings and folders: names and switches, not documents read with get"])),
  actions_run: "actions of other modules: only the module knows what they touch",
  ...Object.fromEntries(["chat_send", "chat_roll", "chat_clear", "macro_import", "macro_create", "macro_hotbar"].map((n) => [n, OWN])),
};

/** tool -> why it is not on a checked route. */
export const EXEMPT = {
  undo: "puts back content that was stored before (Writer.run with restore ops, Writer.act marked restores): nothing new is written",
  settings_set: "module settings (Writer.configure): values of options, not document text; every change is shown to the Gamemaster",
  modules_set: "switches modules on or off (Writer.configure): no text is written",
  files_upload: "copies a file from this PC into the Foundry data folder: a file, not document text",
  files_download: "copies a file to this PC: nothing in the world changes",
  files_mkdir: "makes a folder in the Foundry data folder: no text is written",
  world_pull: "copies a world to this PC: nothing in the world changes",
  world_push: "uploads a whole world folder as it is, confirmed as a whole by the Gamemaster: its documents are not refused or confirmed one by one; the plan lists the macro links and active markup found (README, world_push)",
  chat_export: "writes the chat log into a text file on this PC: nothing in the world changes",
  devwatch_snapshot: "records which module files exist, on this PC: nothing in the world changes",
};
