// What the Gamemaster allows, read from the bridge's world settings: fresh for every check, or as last received
// (for the tool list only). The rules themselves are in scripts/areas.mjs, shared with the bridge.
import { editStates, readStates, moduleState } from "../../scripts/areas.mjs";
import { ID, isPlain } from "../../scripts/util.mjs";
import { ToolError } from "./tools.mjs";

/** A refusal because of a permission: the answer also says what is allowed now. */
export class PermissionError extends ToolError {}

const parsed = (value) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
};

/** A setting of the bridge as stored now (undefined: never saved). What cannot be read refuses the call. */
export const stored = async (world, key) => {
  const value = await world.setting(`${ID}.${key}`);
  return typeof value === "string" ? JSON.parse(value) : value;
};

/** The states from the stored values (what is not stored follows the defaults of scripts/areas.mjs). */
export const stateOf = ({ areas, reads, moduleAccess, allowEdits }) => ({
  reads: readStates(reads, areas),
  edits: editStates(areas),
  modules: isPlain(moduleAccess) ? moduleAccess : {},
  allowEdits: allowEdits === true,
});

const KEYS = ["areas", "reads", "moduleAccess", "allowEdits"];

/** Everything the Gamemaster switches, read from Foundry right now. */
export async function freshState(world) {
  const values = await Promise.all(KEYS.map((k) => stored(world, k)));
  return stateOf(Object.fromEntries(KEYS.map((k, i) => [k, values[i]])));
}

/** The same as last received, or null before the first world dump (then nobody knows). */
export function cachedState(world) {
  if (!world.settingsKnown) return null;
  return stateOf(Object.fromEntries(KEYS.map((k) => [k, parsed(world.cachedSetting(`${ID}.${k}`))])));
}

/** Why nothing can be changed through this connection, or null. The order and texts are those changes have
 *  always been refused with (write/engine.mjs). */
export function whyNoEdits(world, allowEdits, config = world.config) {
  if (config?.readOnly) return 'this connection is read-only ("readOnly": true in the MCP config)';
  if (world.info && !world.info.modules.some((m) => m.id === ID)) return 'read-only: enable the module "Moinens MCP Bridge" (moinens-mcp) in this world to allow changes';
  if (!allowEdits) return 'read-only: a Gamemaster has to turn on "Allow Claude to change the world" in the module settings';
  if (world.info && !(world.users.get(world.info.userId)?.role >= 3)) return "the MCP account needs the Assistant Gamemaster role to change anything";
  return null;
}

/** May the options of this module be read ("read") or changed ("edit")? */
export const moduleAllowed = (state, id, what) => moduleState(state.modules, id, state.reads, state.edits)[what] === true;

/** Refuses when one of these modules' options may not be read or changed. */
export function assertModules(state, ids, what) {
  const off = [...new Set(ids.filter((id) => typeof id === "string"))].filter((id) => !moduleAllowed(state, id, what));
  if (off.length) {
    throw new PermissionError(`the Gamemaster has switched off ${what === "edit" ? "changing" : "reading"} the options of module: ${off.join(", ")} (Moinens MCP Bridge window in the module settings)`);
  }
}

/** A settings answer of the bridge without the modules whose options may not be read (the bridge leaves them
 *  out too; this is the server's own check). */
export function readableSettings(state, found) {
  const may = (id) => moduleAllowed(state, String(id), "read");
  const out = { ...found };
  if (Array.isArray(found.settings)) out.settings = found.settings.filter((s) => may(s.module));
  if (isPlain(found.modules)) out.modules = Object.fromEntries(Object.entries(found.modules).filter(([id]) => may(id)));
  if (Array.isArray(found.keybindings)) out.keybindings = found.keybindings.filter((k) => may(String(k.id).split(".")[0]));
  return out;
}
