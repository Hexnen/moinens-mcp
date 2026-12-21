// Read limits of the Gamemaster, applied by this server: many reads come from its own copy of the world and
// never reach the bridge. Foundry's permissions know nothing of them. Edits are refused by the bridge and
// write/engine.mjs; here only those nothing else sees (files) and tools missing from the table below.
import { AREAS, areaOfType, editStates, readStates } from "../../scripts/areas.mjs";
import { undoEntry } from "./write/engine.mjs";
import { ToolError } from "./tools.mjs";
import { PermissionError, stored, stateOf, assertModules } from "./access.mjs";

const WINDOW = "(Moinens MCP Bridge window in the module settings)";
const WORLD_AREAS = ["actors", "journals", "documents", "compendiums", "scenes", "chat", "combat", "macros", "settings", "files"];

const each = (areas, names) => Object.fromEntries(names.split(" ").map((n) => [n, areas]));
const ofType = (type) => (type ? [areaOfType(type)] : []);
// a folder is hidden or shown by what it holds (see restrict), so it needs nothing of its own
const docType = (a) => (a.type === "Folder" ? [] : ofType(a.type));
const tokenOrActor = (world, a) => (a.token || a.scene ? ["actors", "scenes"] : ["actors"]);
const packAreas = (world, id) => ["compendiums", ...ofType(world.packs.get(id)?.type)];

/** Every tool: the areas it reads (a list, or worked out from the arguments). */
export const TOOL_AREAS = {
  ...each([], "status bridge_status history field_help"), // status and history are cut down instead; field_help is fixed text
  ...each(["actors"], "actor_search actor_get actor_create actor_update actor_items actor_import actor_move actor_ownership actor_delete"),
  ...each(["journals"], "journal_search journal_get journal_create journal_update journal_move journal_ownership journal_delete"),
  ...each(["scenes"], "scene_list scene_get scene_set scene_activate scene_contents token_place scene_add scene_change scene_door scene_remove scene_level_add scene_level_delete scene_level_reorder scene_fog_reset region_behaviors region_behavior_add region_behavior_change region_behavior_enable region_behavior_delete region_shapes"),
  ...each(["actors"], "actor_status prototype_token_get prototype_token_change"),
  ...each(["scenes", "actors"], "token_status token_actor"),
  ...each(tokenOrActor, "effect_list effect_create effect_update effect_toggle effect_delete"),
  ...each(["scenes", "actors"], "token_actor_get token_actor_update token_items"),
  status_list: (world, a) => (a.scene ? ["actors", "scenes"] : ["actors"]),
  ...each(["chat"], "chat_read chat_send chat_roll chat_edit chat_delete chat_clear chat_export"),
  ...each(["table"], "time_get time_set"),
  adventure_import: (world, a) => packAreas(world, a.pack),
  macro_import: (world, a) => packAreas(world, a.pack),
  ...each(["actors", "chat"], "sheet_roll sheet_followup sheet_damage"),
  sheet_rolls: ["actors"],
  ...each(["combat"], "combat_list combat_get combat_create combat_add combat_remove combat_initiative combat_turn combat_combatant combat_end combat_goto combat_switch combat_group combat_edit_combatant"),
  combat_add_actor: ["combat", "actors"],
  ...each(["table"], "table_status table_draw table_reset table_sound table_show_journal table_show_image table_pause table_ping"),
  ...each(["documents"], "cards_status"),
  ...each(["table", "documents"], "cards_move"),
  ...each(["chat", "actors"], "roll_request"),
  ...each(["table", "scenes"], "scene_pull scene_preload target_tokens"),
  ...each(["actions"], "actions_search actions_describe actions_plan actions_run"),
  ...each(["settings"], "modules_list settings_list settings_set modules_set"),
  ...each(["macros"], "macro_list macro_get macro_create macro_update macro_delete macro_hotbar"),
  ...each(["compendiums"], "list_packs pack_info pack_create pack_add pack_update pack_delete_entries pack_delete pack_rename pack_lock pack_move pack_move_entries pack_folder"),
  ...each(["files"], "files_list files_download files_upload files_mkdir world_push"),
  world_pull: WORLD_AREAS, // a whole copy of the world
  pack_import: (world, a) => packAreas(world, a.pack),
  doc_create: (world, a) => (a.type === "Folder" ? ofType(a.subtype) : ofType(a.type)),
  ...each((world, a) => docType(a), "doc_update doc_move doc_duplicate doc_delete bulk_update bulk_delete list_folder describe schema"),
  search: (world, a) => (a.pack ? packAreas(world, a.pack) : (a.types ?? []).map(areaOfType)),
  get: (world, a) => {
    const [head, pkg, name] = String(a.uuid ?? "").split(".");
    if (head === "Compendium") return packAreas(world, `${pkg}.${name}`);
    if (a.uuid) return head === "Folder" ? [] : ofType(head);
    return a.pack ? packAreas(world, a.pack) : docType(a);
  },
  undo: (world, a) => {
    const entry = undoEntry(world.writer.history.list(world.writer.scope), a.id);
    return entry ? entryAreas(world, entry) : [];
  },
};

/** On top of the areas above, when the arguments reach further: what is copied from a compendium is
 *  read there, and some options touch a second area. (TOOL_AREAS stays as it is: undo reads it.) */
const copied = (world, sources) => sources.flatMap((from) => {
  const [head, pkg, name] = String(from ?? "").split(".");
  return head === "Compendium" ? packAreas(world, `${pkg}.${name}`) : [];
});
const SOURCES = {
  sheet_rolls: (world, a) => (a.token ? ["scenes"] : []),
  sheet_roll: (world, a) => (a.token ? ["scenes"] : []),
  sheet_damage: (world, a) => (a.targets?.every((x) => String(x).startsWith("Actor.")) ? [] : ["scenes"]),
  table_show_journal: (world, a) => (a.grant ? ["journals"] : []),
  table_show_image: (world, a) => (a.uuid ? TOOL_AREAS.get(world, { uuid: a.uuid }) : []),
  actor_status: (world, a) => (a.tokens ? ["scenes"] : []),
  actor_update: (world, a) => (a.updatePlaced ? ["scenes"] : []),
  actor_import: (world, a) => copied(world, [a.from]),
  actor_items: (world, a) => copied(world, (a.add ?? []).map((i) => i.from)),
  actor_create: (world, a) => copied(world, (a.items ?? []).map((i) => i.from)),
};

/** Tools that change something no bridge or engine check covers. */
export const EDITS = { files_upload: ["files"], files_mkdir: ["files"] };

/** The modules whose options a call reads or changes (on top of the area "settings"); a dry run only reads. */
const how = (a) => (a.dryRun ? "read" : "edit");
const MODULES = {
  settings_list: (world, a) => (a.module === undefined ? null : [[a.module], "read"]),
  settings_set: (world, a) => [(a.changes ?? [{ module: a.module }]).map((c) => c?.module), how(a)],
  modules_set: (world, a) => [[...(a.enable ?? []), ...(a.disable ?? [])], how(a)],
  undo: (world, a) => {
    const config = undoEntry(world.writer.history.list(world.writer.scope), a.id)?.config;
    return config ? [[...(config.changes ?? []).map((c) => c.module), ...(config.enabled ?? []), ...(config.disabled ?? [])], how(a)] : null;
  },
};

/** By name for the tool families of the console and module watch. */
const FAMILIES = [[/^console(_|$)/, ["console"]], [/^devwatch(_|$)/, ["settings"]]];

export function areasOfTool(name) {
  if (Object.hasOwn(TOOL_AREAS, name)) return TOOL_AREAS[name];
  return FAMILIES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The areas a recorded change shows: its documents, or what its tool works on. */
function entryAreas(world, entry) {
  if (entry.config) return ["settings"];
  const fixed = areasOfTool(entry.tool);
  const out = Array.isArray(fixed) ? [...fixed] : [];
  for (const t of entry.targets ?? []) {
    const doc = t.after ?? t.before ?? t.expected;
    out.push(areaOfType(t.type === "Folder" ? doc?.type : t.type));
  }
  return out;
}

/** The world as far as it may be read: switched off documents are not there. */
function restrict(world, readable) {
  const may = (type) => readable[areaOfType(type)];
  const packs = () => new Map([...world.packs].filter(([, p]) => readable.compendiums && may(p.type)));
  const over = {
    docs: () => new Map([...world.docs].map(([type, docs]) => {
      if (type === "Folder") return [type, new Map([...docs].filter(([, f]) => may(f.type)))];
      return [type, may(type) ? docs : new Map()];
    })),
    packs,
    info: () => (readable.settings || !world.info ? world.info : { ...world.info, modules: undefined }),
    installed: () => (readable.settings ? world.installed : []),
    packDocument: () => async (packId, id) => (packs().has(packId) ? world.packDocument(packId, id) : null),
    raw: () => async (type, ids) => (may(type) ? world.raw(type, ids) : []),
  };
  return new Proxy(world, {
    get(target, prop) {
      if (Object.hasOwn(over, prop)) return over[prop]();
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Run a tool within what the Gamemaster allows. The world must be synced. */
export async function permitted(world, tool, args) {
  const edits = await stored(world, "areas");
  const reads = await stored(world, "reads");
  const readable = readStates(reads, edits);
  const hidden = AREAS.filter((a) => !readable[a]);

  const spec = areasOfTool(tool.name);
  if (spec === null) {
    // a tool this table does not know: nobody can say what it touches
    if (tool.write) throw new PermissionError(`"${tool.name}" has no area assigned, so this change is refused`);
    if (hidden.length) throw new PermissionError(`"${tool.name}" has no area assigned, so it is refused while reading is limited ${WINDOW}`);
  }
  const needed = [...(typeof spec === "function" ? spec(world, args) : spec ?? []), ...(SOURCES[tool.name]?.(world, args) ?? [])];
  const blocked = [...new Set(needed)].filter((a) => !readable[a]);
  if (blocked.length) throw new PermissionError(`the Gamemaster has switched off reading in this area: ${blocked.join(", ")} ${WINDOW}`);
  if (!args.dryRun) {
    const may = editStates(edits);
    const refused = (EDITS[tool.name] ?? []).filter((a) => !may[a]);
    if (refused.length) throw new PermissionError(`the Gamemaster has switched off changes in this area: ${refused.join(", ")} ${WINDOW}`);
  }
  // the options of single modules: only read when the call touches some
  const modules = MODULES[tool.name]?.(world, args);
  // the change whose areas (and modules) were checked, even if a newer one is recorded before the undo gets its turn
  if (tool.name === "undo" && !args.id && (hidden.length || modules)) {
    const id = undoEntry(world.writer.history.list(world.writer.scope))?.id;
    if (id) args = { ...args, id };
  }
  if (modules) assertModules(stateOf({ areas: edits, reads, moduleAccess: await stored(world, "moduleAccess") }), ...modules);
  if (!hidden.length) return tool.run(world, args);

  let value;
  try {
    value = await tool.run(restrict(world, readable), args);
  } catch (e) {
    // "no actor matches" must not read as "there is no such actor"
    throw new ToolError(`${e.message} (reading is switched off for: ${hidden.join(", ")})`);
  }
  if (tool.name === "status") return { ...value, readingSwitchedOff: hidden };
  if (tool.name !== "history") return value;
  const entries = new Map(world.writer.history.list(world.writer.scope).map((e) => [e.id, e]));
  const shown = (change) => {
    const entry = entries.get(change.id);
    const areas = entry ? entryAreas(world, entry) : [];
    return areas.length > 0 && areas.every((a) => readable[a]);
  };
  return { ...value, changes: value.changes.filter(shown) };
}
