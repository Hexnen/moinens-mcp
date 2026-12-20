// What an Active Effect is told by a person (or by Claude), as plain data: checks and a readable description.
// No Foundry globals: the MCP server and the tests use it too.
import { activeMarkup, externalAddresses } from "./guard.mjs";
import { isPlain, fail } from "./util.mjs";


export const DURATION_UNITS = ["seconds", "minutes", "hours", "days", "months", "years", "rounds", "turns"];
export const EFFECT_KEYS = ["name", "img", "description", "disabled", "transfer", "origin", "tint", "showIcon", "statuses", "duration", "changes"];
export const CHANGE_KEYS = ["key", "type", "mode", "value", "phase", "priority"];
export const EFFECT_HELP = `name, img (file of this server), description (HTML), disabled, transfer (an item's effect passes to its actor), origin (uuid), tint (#rrggbb), showIcon (0 never, 1 only when temporary, 2 always), statuses (status ids), duration {value, units: ${DURATION_UNITS.join("/")}, expiry}, changes [{key (path on the actor, e.g. system.attributes.hp.max), type (add, subtract, multiply, override, upgrade, downgrade, custom), value, phase (initial/final), priority}]`;

// the numbers of Foundry's older "mode" field
const LEGACY_MODES = ["custom", "multiply", "add", "downgrade", "upgrade", "override"];
const BAD_PATH = /(^|\.)(__proto__|constructor|prototype)(\.|$)|^(-=|==)|\.(-=|==)/;
// modules such as Dynamic Active Effects or Midi QOL run macros and scripts from effect keys (macro.execute, onUseMacroName...)
const CODE_KEY = /macro|(^|[._-])onuse|(^|[._-])on(update|create|delete|apply|remove|turn|round)|(^|[._-])(scripts?|execute\w*|eval)([._-]|$)/i;

/** One change of an effect: checked, and written the way v14 stores it. */
export function changeInput(c, at = "changes[]") {
  if (!isPlain(c)) fail(`${at} must be an object`);
  for (const k of Object.keys(c)) if (!CHANGE_KEYS.includes(k)) fail(`${at}: "${k}" is not a field of a change (known: ${CHANGE_KEYS.join(", ")})`);
  if (typeof c.key !== "string" || !c.key.trim() || c.key.length > 200 || /\s/.test(c.key)) fail(`${at}: key is a path like system.attributes.hp.max`);
  if (BAD_PATH.test(c.key)) fail(`${at}: this key is not allowed`);
  if (CODE_KEY.test(c.key)) fail(`${at}: "${c.key}" would run a macro or script when the effect is applied: that is set by hand in Foundry, never from here`);
  let type = c.type;
  if (type === undefined && c.mode !== undefined) {
    type = LEGACY_MODES[c.mode];
    if (type === undefined) fail(`${at}: mode is a number from 0 to 5; use type instead`);
  }
  type ??= "add";
  if (typeof type !== "string" || !/^(custom\.-?\d+|[a-z0-9]+(\.[a-z0-9]+)*)$/i.test(type) || type.length < 3) fail(`${at}: type is add, subtract, multiply, override, upgrade, downgrade or custom`);
  let value = c.value ?? "";
  if (typeof value === "number" || typeof value === "boolean") value = String(value);
  if (typeof value !== "string") fail(`${at}: value is a number or text (a formula or @reference is text)`);
  if (value.length > 500) fail(`${at}: value is at most 500 characters`);
  const phase = c.phase ?? "initial";
  if (typeof phase !== "string" || !phase.trim()) fail(`${at}: phase is initial or final`);
  const out = { key: c.key, type, value, phase };
  if (c.priority !== undefined && c.priority !== null) {
    if (typeof c.priority !== "number" || !Number.isFinite(c.priority)) fail(`${at}: priority is a number`);
    out.priority = c.priority;
  }
  return out;
}

/** The input of one effect (nested, as the documentation of the tool says) as update data of the document.
 *  Files and status ids are checked by the caller, who knows the server. */
export function effectInput(input, { creating = false } = {}) {
  if (!isPlain(input)) fail("an effect is an object");
  for (const k of Object.keys(input)) if (!EFFECT_KEYS.includes(k)) fail(`effect: "${k}" cannot be set (known: ${EFFECT_KEYS.join(", ")})`);
  const out = {};
  if (input.name !== undefined) {
    if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 || /[\n\t]/.test(input.name)) fail("name is one line of text of at most 200 characters");
    out.name = input.name;
  } else if (creating) fail("a new effect needs a name");
  for (const k of ["disabled", "transfer"]) {
    if (input[k] === undefined) continue;
    if (typeof input[k] !== "boolean") fail(`${k} must be true or false`);
    out[k] = input[k];
  }
  if (input.img !== undefined) out.img = input.img;
  if (input.description !== undefined) {
    if (typeof input.description !== "string") fail("description must be text");
    if (externalAddresses(input.description).length) fail("description: addresses of other servers are not accepted (players' browsers would call them)");
    if (input.description.length > 20_000) fail("description is at most 20000 characters");
    const active = activeMarkup(input.description);
    if (active) fail(`description holds ${active}: scripts and event handlers are not written into effects`);
    out.description = input.description;
  }
  if (input.origin !== undefined) {
    if (input.origin !== null && (typeof input.origin !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(input.origin))) fail("origin is a uuid such as Actor.abc.Item.def");
    out.origin = input.origin;
  }
  if (input.tint !== undefined) {
    if (typeof input.tint !== "string" || !/^#[0-9a-f]{6}$/i.test(input.tint)) fail('tint must be a color like "#aabbcc"');
    out.tint = input.tint;
  }
  if (input.showIcon !== undefined) {
    if (![0, 1, 2].includes(input.showIcon)) fail("showIcon is 0 (never), 1 (only when temporary) or 2 (always)");
    out.showIcon = input.showIcon;
  }
  if (input.statuses !== undefined) {
    if (!Array.isArray(input.statuses) || input.statuses.some((s) => typeof s !== "string" || !s.trim())) fail("statuses is a list of status ids");
    if (input.statuses.length > 50 || input.statuses.some((s) => s.length > 100)) fail("statuses: at most 50 ids of at most 100 characters");
    out.statuses = [...new Set(input.statuses)];
  }
  if (input.duration !== undefined) {
    const d = input.duration;
    if (!isPlain(d)) fail("duration is {value, units, expiry}");
    const duration = {};
    for (const k of Object.keys(d)) if (!["value", "units", "expiry"].includes(k)) fail(`duration: "${k}" is not a field (value, units, expiry)`);
    if (d.value !== undefined) {
      if (d.value !== null && (!Number.isInteger(d.value) || d.value < 0)) fail("duration.value is a whole number from 0, or null");
      duration.value = d.value;
    }
    if (d.units !== undefined) {
      if (!DURATION_UNITS.includes(d.units)) fail(`duration.units is one of: ${DURATION_UNITS.join(", ")}`);
      duration.units = d.units;
    }
    if (d.expiry !== undefined) {
      if (d.expiry !== null && (typeof d.expiry !== "string" || !d.expiry.trim())) fail("duration.expiry is an event such as turnStart, or null");
      duration.expiry = d.expiry;
    }
    out.duration = duration;
  }
  if (input.changes !== undefined) {
    if (!Array.isArray(input.changes) || input.changes.length > 50) fail("changes is a list of at most 50 changes");
    out.system = { changes: input.changes.map((c, i) => changeInput(c, `changes[${i}]`)) };
  }
  return out;
}

const SIGNS = { add: "+", subtract: "−", multiply: "×" };

/** "system.attributes.hp.max: +5" */
export function describeChange(c, pl = false) {
  const value = c.value === "" || c.value === undefined ? "?" : c.value;
  const phase = c.phase && c.phase !== "initial" ? ` (${c.phase})` : "";
  const type = c.type ?? "add";
  const how = SIGNS[type] ? `${SIGNS[type]}${value}`
    : type === "override" ? `= ${value}`
      : type === "upgrade" ? (pl ? `co najmniej ${value}` : `at least ${value}`)
        : type === "downgrade" ? (pl ? `najwyżej ${value}` : `at most ${value}`)
          : `${type} ${value}`;
  return `${c.key}: ${how}${phase}`;
}

const UNIT_PL = { seconds: "s", minutes: "min", hours: "godz.", days: "dni", months: "mies.", years: "lat", rounds: "rund", turns: "tur" };

export function describeDuration(d, pl = false) {
  if (!d || d.value === null || d.value === undefined) return pl ? "bez limitu" : "no limit";
  const unit = pl ? UNIT_PL[d.units] ?? d.units : d.units;
  return `${d.value} ${unit}${d.expiry ? ` (${d.expiry})` : ""}`;
}

/** What the effect does, as lines: for the dry run and the Gamemaster's window. `data` is a stored effect. */
export function describeEffect(data, pl = false) {
  const changes = data.system?.changes ?? data.changes ?? [];
  return {
    name: data.name,
    does: changes.map((c) => describeChange(c, pl)),
    ...(data.statuses?.length ? { statuses: [...data.statuses] } : {}),
    duration: describeDuration(data.duration, pl),
    disabled: !!data.disabled,
    transfer: !!data.transfer,
  };
}

/** Leaf paths of nested update data (arrays and values are leaves): {a: {b: 1}} -> {"a.b": 1}. */
export function leaves(data, path = "", out = {}) {
  for (const [k, v] of Object.entries(data ?? {})) {
    const at = path ? `${path}.${k}` : k;
    if (isPlain(v) && Object.keys(v).length) leaves(v, at, out);
    else out[at] = v;
  }
  return out;
}
