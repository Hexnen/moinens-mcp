// What the agent can do right now, so that it knows from the start: per area read/edit/off, the options of each
// module, the modules some tools need, and which tools are listed at all. Listing only makes the list shorter:
// every call is still checked by permitted() and the bridge, whatever was listed.
import { AREAS, EDIT_AREAS, ANY_MODULE, SHEET_SYSTEM, moduleState, moduleLevel } from "../../scripts/areas.mjs";
import { areasOfTool, EDITS } from "./permissions.mjs";
import { cachedState, freshState, whyNoEdits, PermissionError } from "./access.mjs";
import { ROLES } from "./tools.mjs";
/** Listed whatever is switched off: they say what is allowed, or work on whatever may be read. */
export const ALWAYS = new Set(["status", "bridge_status", "field_help", "describe", "schema", "history", "undo"]);
/** Tools about the options of modules: listed while at least one module's options may be read / changed. */
const MODULE_TOOLS = { settings_list: "read", settings_set: "edit", modules_set: "edit" };
/** Tools that only work with a certain game system or with modules that offer something; null = available. */
const NEEDS = [
  [/^sheet_/, (env) => (env.system === undefined || env.system === SHEET_SYSTEM ? null : `only in worlds of the game system "${SHEET_SYSTEM}" (this one: "${env.system}")`)],
  [/^actions_/, (env) => (env.actionModules && !env.actionModules.length ? "no enabled module offers actions" : null)],
];

/** The read-before-write check of this server (stale-check.mjs). */
export const READ_BEFORE_WRITE = "writes are checked against what you read in this session: a document somebody else changed since is refused with the list of changes (read it again; force: true skips)";

const NOTE = "Set by the Gamemaster in Foundry; it can change at any time. Tools of what is switched off are not listed. After a refusal, call status again.";

/** The areas a tool always reads, whatever its arguments (for tools that work them out from the arguments). */
function leastAreas(spec, world) {
  if (Array.isArray(spec)) return spec;
  try { return spec(world, {}) ?? []; } catch { return []; }
}

function envOf(world, state) {
  return {
    system: world.info?.system?.id,
    actionModules: world.bridgeInfo?.actionModules ?? null,
    noEdits: whyNoEdits(world, state.allowEdits),
    edits: state.edits,
  };
}

/** Every module the options table covers, as far as this server knows them. */
const moduleIds = (world) => [...new Set(["core", world.info?.system?.id, ...(world.installed ?? []).map((m) => m.id)].filter(Boolean))];

/** Some module's options may be read / changed. */
function anyModule(world, state, what) {
  return [ANY_MODULE, ...Object.keys(state.modules), ...moduleIds(world)].some((id) => moduleState(state.modules, id, state.reads, state.edits)[what]);
}

/** Why a tool is not listed, or null. */
function hiddenBecause(tool, world, state, env) {
  if (ALWAYS.has(tool.name) || tool.offline) return null; // offline tools never pass the area check
  const spec = areasOfTool(tool.name);
  if (spec === null) return tool.write || AREAS.some((a) => !state.reads[a]) ? "no area assigned" : null;
  const unread = leastAreas(spec, world).filter((a) => !state.reads[a]);
  if (unread.length) return `reading is switched off: ${unread.join(", ")}`;
  for (const [pattern, why] of NEEDS) if (pattern.test(tool.name) && why(env)) return why(env);
  if (MODULE_TOOLS[tool.name] && !anyModule(world, state, MODULE_TOOLS[tool.name])) return "the options of every module are switched off";
  // "local" writes only write on this PC (a copy, an export, a snapshot): only reading is checked for them
  if (!tool.write || tool.local) return null;
  if (env.noEdits) return env.noEdits;
  // a tool that changes several areas is listed while one of them may be changed (the call is checked anyway)
  const changes = EDITS[tool.name] ?? (Array.isArray(spec) ? spec : EDIT_AREAS);
  return changes.some((a) => env.edits[a]) ? null : `editing is switched off: ${changes.join(", ")}`;
}

/** Names of the tools to list, or null when nothing is known yet (then everything is listed). */
export function listedNames(world, tools) {
  const state = cachedState(world);
  if (!state) return null;
  const env = envOf(world, state);
  return new Set(tools.filter((t) => !hiddenBecause(t, world, state, env)).map((t) => t.name));
}

/** "edit", "read" or "off" for every area, as it is for this connection right now. */
function areaLevels(state, noEdits) {
  return Object.fromEntries(AREAS.map((a) => [a, !noEdits && state.edits[a] ? "edit" : state.reads[a] ? "read" : "off"]));
}

/** The options of the modules: the level most have, the modules that differ, how many of each. */
function moduleLevels(world, state, noEdits) {
  const level = (id) => {
    const s = moduleState(state.modules, id, state.reads, state.edits);
    return moduleLevel({ read: s.read, edit: s.edit && !noEdits });
  };
  const all = Object.fromEntries(moduleIds(world).map((id) => [id, level(id)]));
  const counts = { edit: 0, read: 0, off: 0 };
  for (const l of Object.values(all)) counts[l]++;
  const usual = level(ANY_MODULE);
  const exceptions = Object.entries(all).filter(([, l]) => l !== usual);
  return {
    default: usual,
    ...(exceptions.length ? { exceptions: Object.fromEntries(exceptions.slice(0, 40)) } : {}),
    ...(exceptions.length > 40 ? { moreExceptions: exceptions.length - 40 } : {}),
    counts,
  };
}

/** What the bridge said about itself (bridge_status): kept for the tool list. */
export function rememberBridge(world, answer) {
  if (!answer || !("actionModules" in answer)) return;
  const before = JSON.stringify(world.bridgeInfo);
  world.bridgeInfo = { actionModules: Array.isArray(answer.actionModules) ? answer.actionModules : null };
  if (JSON.stringify(world.bridgeInfo) !== before) world.changed?.();
}

/** The capabilities part of status and bridge_status. */
export async function capabilities(world, tools) {
  const state = await freshState(world);
  const env = envOf(world, state);
  const me = world.info && world.users.get(world.info.userId);
  const listed = tools.filter((t) => !hiddenBecause(t, world, state, env));
  const out = {
    note: NOTE,
    ...(me ? { account: { name: me.name, role: ROLES[me.role] ?? me.role } } : {}),
    changes: env.noEdits ? { allowed: false, why: env.noEdits } : { allowed: true, check: READ_BEFORE_WRITE },
    areas: areaLevels(state, env.noEdits),
    moduleOptions: state.reads.settings ? moduleLevels(world, state, env.noEdits) : "off",
    tools: { listed: listed.length, hidden: tools.length - listed.length },
  };
  const unavailable = NEEDS.map(([pattern, why]) => [String(pattern.source).replace(/^\^/, "").replace(/_$/, "_*"), why(env)]).filter(([, why]) => why);
  if (unavailable.length) out.unavailable = Object.fromEntries(unavailable);
  if (state.reads.actions) {
    out.actionModules = env.actionModules ?? "unknown until a Gamemaster tab answers (bridge_status)";
  }
  if (env.system) out.gameSystem = env.system;
  return out;
}

/** One line for a refusal: what is allowed now. */
export async function capabilityLine(world) {
  const state = await freshState(world);
  const noEdits = whyNoEdits(world, state.allowEdits);
  const levels = areaLevels(state, noEdits);
  const by = (l) => AREAS.filter((a) => levels[a] === l);
  const part = (label, list) => (list.length ? `${label}: ${list.join(", ")}` : null);
  let modules = null;
  if (state.reads.settings) {
    const m = moduleLevels(world, state, noEdits);
    const other = Object.entries(m.exceptions ?? {}).map(([id, l]) => `${id} ${l}`);
    modules = `module options: ${m.default}${other.length ? ` (except ${other.join(", ")}${m.moreExceptions ? ` +${m.moreExceptions}` : ""})` : ""}`;
  }
  const parts = [noEdits ? `changes off (${noEdits})` : null, part("edit", by("edit")), part("read only", by("read")), part("off", by("off")), modules].filter(Boolean);
  return `Allowed now (set by the Gamemaster, can change; status shows more): ${parts.join("; ")}.`;
}

// the refusals of this server, the engine and the bridge (not "reading is switched off for", which only
// explains an ordinary error)
const REFUSAL = /the Gamemaster has switched off|^read-only|read-only \(|edits are switched off|has no area assigned/;

/** Is this error a refusal because of what the Gamemaster allows? */
export const isRefusal = (e) => e instanceof PermissionError || REFUSAL.test(String(e?.message ?? e));
