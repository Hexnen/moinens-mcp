// Module settings and module switching, in the Gamemaster's browser (only it knows the definitions).

import * as view from "./dialog-view.mjs";
import { ID } from "./util.mjs";


/** Settings nobody may change from outside: the bridge's own switches and Foundry's permission table. */
export function assertChangeable(module, key) {
  // ["moinens-mcp"] would pass the comparisons below and still name the same setting
  if (typeof module !== "string" || typeof key !== "string") throw new Error("module and key of a setting are text");
  if (module === ID) throw new Error("the bridge's own settings are changed by a Gamemaster only");
  if (module === "core" && key === "permissions") throw new Error("player permissions are changed by a Gamemaster only");
  if (module === "core" && key === "moduleConfiguration") throw new Error("modules are switched with modules_set");
}

/** A setting value as plain JSON data. */
const plain = (value) => {
  if (value === undefined) return null;
  if (value instanceof Set) return [...value].map(plain);
  const source = typeof value?.toObject === "function" ? value.toObject() : value;
  const json = JSON.stringify(source);
  return json === undefined ? null : JSON.parse(json);
};

const current = (module, key) => {
  try { return { value: plain(game.settings.get(module, key)) }; } catch (e) { return { unreadable: String(e.message ?? e) }; }
};

const text = (s) => (s ? game.i18n.localize(s) : undefined);

function typeName(type) {
  const fields = foundry.data.fields;
  if (type instanceof fields.DataField) return type.constructor.name;
  return type?.name ?? "unknown";
}

function describe(s) {
  const fields = foundry.data.fields;
  let choices = s.choices;
  if (!choices && s.type instanceof fields.DataField) {
    choices = s.type.choices;
    // a data field may build its list on demand (core token rings do)
    if (typeof choices === "function") try { choices = choices(); } catch { choices = undefined; }
  }
  const out = {
    module: s.namespace, key: s.key, name: text(s.name), hint: text(s.hint), scope: s.scope, type: typeName(s.type),
    inMenu: !!s.config, ...current(s.namespace, s.key),
  };
  if (s.default !== undefined && typeof s.default !== "function") out.default = plain(s.default);
  if (choices && typeof choices !== "function") {
    out.choices = Array.isArray(choices) ? choices : Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, typeof v === "string" ? text(v) : String(v?.label ?? k)]));
  }
  if (s.range) out.range = s.range;
  if (s.requiresReload) out.requiresReload = true;
  return out;
}

/** The registered keybindings with their default keys (not the user's own assignments). */
const keybindingList = () => [...game.keybindings.actions.entries()].map(([id, a]) => ({
  id, name: text(a.name), editable: plain(a.editable ?? []), uneditable: plain(a.uneditable ?? []), restricted: !!a.restricted,
}));

/** One broken definition must not hide all the others. */
const describeOrNot = (s) => {
  try { return describe(s); } catch (e) { return { module: s.namespace, key: s.key, unreadable: String(e.message ?? e) }; }
};

/** Without a module or search text: how many settings each module has (with `all`: every setting).
 *  `readable(namespace)`: modules whose options the Gamemaster lets be read; the others are left out. */
export function listSettings({ module, search, offset = 0, limit = 60, all: everything = false, keybindings = false } = {}, readable = () => true) {
  if (keybindings) return { keybindings: keybindingList().filter((k) => readable(String(k.id).split(".")[0])) };
  const all = [...game.settings.settings.values()].filter((s) => readable(s.namespace));
  if (!module && !search && !everything) {
    const counts = {};
    for (const s of all) counts[s.namespace] = (counts[s.namespace] ?? 0) + 1;
    return { modules: counts };
  }
  const needle = String(search ?? "").toLowerCase();
  const hits = all.filter((s) => (!module || s.namespace === module)
    && (!needle || [s.namespace, s.key, text(s.name), text(s.hint)].join(" ").toLowerCase().includes(needle)));
  return { total: hits.length, offset, settings: hits.slice(offset, offset + limit).map(describeOrNot) };
}

function validate(s, value) {
  const fields = foundry.data.fields;
  const type = s.type;
  const bad = (why) => { throw new Error(`${s.namespace}.${s.key}: ${why}`); };
  if (value === undefined) bad("no value given");
  const choices = s.choices && typeof s.choices !== "function" ? s.choices : null;
  if (choices) {
    const keys = Array.isArray(choices) ? choices.map(String) : Object.keys(choices);
    if (!keys.includes(String(value))) bad(`must be one of: ${keys.join(", ")}`);
  }
  if (type === Boolean || type instanceof fields.BooleanField) { if (typeof value !== "boolean") bad("must be true or false"); }
  else if (type === Number || type instanceof fields.NumberField) {
    if (typeof value !== "number" || !Number.isFinite(value)) bad("must be a number");
    const { min, max } = s.range ?? type;
    if (typeof min === "number" && value < min) bad(`must be at least ${min}`);
    if (typeof max === "number" && value > max) bad(`must be at most ${max}`);
  } else if (type === String || type instanceof fields.StringField) { if (typeof value !== "string") bad("must be text"); }
  else if (type === Array) { if (!Array.isArray(value)) bad("must be a list"); }
  else if (type === Object) { if (value === null || typeof value !== "object" || Array.isArray(value)) bad("must be an object"); }
  if (type instanceof fields.DataField) {
    const failure = type.validate(foundry.utils.deepClone(value));
    if (failure) bad(String(failure.asError?.().message ?? failure.message ?? failure));
  } else if (type?.prototype instanceof foundry.abstract.DataModel) {
    new type(foundry.utils.deepClone(value), { strict: true });
  }
}

const requiredModules = (module) => [...(module.relationships?.requires ?? [])].filter((r) => (r.type ?? "module") === "module").map((r) => r.id);

/** Which modules are switched on: the stored configuration, which is ahead of this tab until it reloads. */
function switchedOn() {
  const config = game.settings.get("core", "moduleConfiguration") ?? {};
  return (id) => config[id] ?? !!game.modules.get(id).active;
}

/** What switching these modules would do; refuses anything that leaves a dependency unmet. */
function planModules({ enable = [], disable = [] }) {
  for (const id of [...enable, ...disable]) {
    if (!game.modules.get(id)) throw new Error(`no module "${id}" is installed for this world`);
  }
  if (enable.some((id) => disable.includes(id))) throw new Error("a module is both enabled and disabled");
  if (disable.includes(ID)) throw new Error("the bridge module cannot be switched off from outside");
  const active = switchedOn();
  const on = enable.filter((id) => !active(id));
  const off = disable.filter((id) => active(id));
  const after = new Set([...game.modules.values()].filter((m) => active(m.id)).map((m) => m.id));
  on.forEach((id) => after.add(id));
  off.forEach((id) => after.delete(id));
  for (const id of after) {
    const missing = requiredModules(game.modules.get(id)).filter((need) => !after.has(need));
    // only report what this change breaks or starts
    if (missing.length && (on.includes(id) || missing.some((need) => off.includes(need)))) {
      throw new Error(`"${id}" needs ${missing.join(", ")}: switch them together`);
    }
  }
  return { on, off };
}

/** Validate everything, then describe it. Nothing is written here. */
export function planConfiguration({ changes = [], modules = {} }) {
  const planned = changes.map(({ module, key, value }) => {
    assertChangeable(module, key);
    const s = game.settings.settings.get(`${module}.${key}`);
    if (!s) throw new Error(`no setting "${module}.${key}"`);
    validate(s, value);
    const now = current(module, key);
    if (now.unreadable) throw new Error(`${module}.${key} cannot be read: ${now.unreadable}`);
    return { module, key, name: text(s.name), scope: s.scope, before: now.value, after: value, ...(s.requiresReload ? { requiresReload: true } : {}) };
  }).filter((c) => !foundry.utils.objectsEqual({ v: c.before }, { v: c.after }) || JSON.stringify(c.before) !== JSON.stringify(c.after));
  const { on, off } = planModules(modules);
  return { changes: planned, enabled: on, disabled: off };
}

/** `check` throws when nothing more may be written (emergency stop, switched-off area). */
export async function applyConfiguration(plan, check = () => {}) {
  const done = [];
  try {
    for (const c of plan.changes) {
      check();
      await game.settings.set(c.module, c.key, foundry.utils.deepClone(c.after));
      done.push(`${c.module}.${c.key}`);
    }
    if (plan.enabled.length || plan.disabled.length) {
      const config = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration"));
      for (const id of plan.enabled) config[id] = true;
      for (const id of plan.disabled) config[id] = false;
      check();
      await game.settings.set("core", "moduleConfiguration", config);
    }
  } catch (e) {
    throw new Error(`${e.message} (settings applied before the failure: ${done.join(", ") || "none"})`);
  }
}

export async function confirmConfiguration(plan, user, ms) {
  const t = (key) => game.i18n.localize(`MOINENSMCP.Configure.${key}`);
  const { say } = view;
  // the whole value: the Gamemaster must see everything that is approved
  const rows = [
    ...plan.changes.map((c) => view.group({
      type: "Setting", name: `${c.module === "core" ? "Foundry" : game.modules.get(c.module)?.title ?? (c.module === game.system?.id ? game.system.title : c.module)} › ${c.name ?? c.key}`,
      rows: [
        view.change(say("Wartość", "Value"), c.before, c.after),
        ...(c.scope === "client" ? [view.note(say("Ustawienie klienta: zmieni się tylko w tej przeglądarce.", "A client setting: it changes in this browser only."))] : []),
        ...(c.requiresReload ? [view.note(say("Zadziała po przeładowaniu.", "Takes effect after a reload."))] : []),
      ],
      tech: [`${c.module}.${c.key}`],
    })),
    // switching a module off deletes nothing: the badge says what happens
    ...plan.enabled.map((id) => view.group({ kind: "new", badge: say("Włączenie", "Switch on"), type: "Module", name: game.modules.get(id).title, rows: [view.added(t("Enable"))], tech: [id] })),
    ...plan.disabled.map((id) => view.group({ kind: "delete", badge: say("Wyłączenie", "Switch off"), type: "Module", name: game.modules.get(id).title, rows: [view.removed(t("Disable"))], tech: [id] })),
  ];
  return view.ask({ title: t("Title"), headline: t("Title"), rows, by: user.name, undo: true, ms });
}
