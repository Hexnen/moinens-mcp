// "actions v1": any module can declare a closed list of actions for the bridge (docs/actions.md), either
// in the hook "moinensMcp.register" or as game.modules.get(id).api.mcp. The list is read again on every
// request. Everything a module says (titles, descriptions, schemas, results, errors) is third-party data:
// it is cut to size here and escaped in dialogs. What players see or what destroys data is confirmed by
// the Gamemaster; an effect that is not declared counts as both.

export const API_VERSION = 1;
export const HOOK = "moinensMcp.register";

export const LIMITS = {
  perModule: 50, total: 300, id: 64, title: 100, description: 1000, schema: 6000, depth: 8,
  args: 20_000, result: 20_000, undo: 20_000, message: 500, planMs: 10_000,
};

import * as view from "./dialog-view.mjs";

const ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FORBIDDEN_KEYS = ["__proto__", "constructor", "prototype"];
const TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];
const KEYWORDS = ["type", "properties", "required", "additionalProperties", "items", "enum", "const",
  "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "title", "description", "default"];

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Plain text of bounded length, without control and direction-override characters. */
function cut(value, max) {
  let text;
  try { text = String(value ?? ""); } catch { return ""; }
  text = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A plain JSON copy of what a module returned, or a note that it cannot be passed on. */
function plain(value, max) {
  let text;
  try { text = JSON.stringify(value); } catch { return { unreadable: "the module returned something that is not JSON" }; }
  if (text === undefined) return null;
  if (text.length > max) return { truncated: true, length: text.length, start: text.slice(0, 2000) };
  return JSON.parse(text);
}

/* ---------- schema (a small subset of JSON Schema) ---------- */

/** Throws on anything the validator below would not enforce: a constraint must not be silently ignored. */
function checkSchema(schema, path = "input", depth = 0) {
  if (!isObject(schema)) throw new Error(`${path}: a schema is an object`);
  if (depth > LIMITS.depth) throw new Error(`${path}: nested too deeply`);
  const unknown = Object.keys(schema).filter((k) => !KEYWORDS.includes(k));
  if (unknown.length) throw new Error(`${path}: unsupported schema keyword "${cut(unknown[0], 30)}"`);
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.some((t) => !TYPES.includes(t))) throw new Error(`${path}: unknown type`);
  if (schema.required !== undefined && !(Array.isArray(schema.required) && schema.required.every((k) => typeof k === "string"))) {
    throw new Error(`${path}: "required" is a list of names`);
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) throw new Error(`${path}: "enum" is a list`);
  for (const key of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== undefined && !Number.isFinite(schema[key])) throw new Error(`${path}: "${key}" is a number`);
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) throw new Error(`${path}: "properties" is an object`);
    for (const [key, sub] of Object.entries(schema.properties)) checkSchema(sub, `${path}.${cut(key, 40)}`, depth + 1);
  }
  if (schema.items !== undefined) checkSchema(schema.items, `${path}[]`, depth + 1);
  const more = schema.additionalProperties;
  if (more !== undefined && typeof more !== "boolean") checkSchema(more, `${path}.*`, depth + 1);
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const fits = (v, type) => (type === "integer" ? Number.isInteger(v) : typeOf(v) === type);

export function validate(schema, value, path = "args", errors = []) {
  if (errors.length >= 10) return errors;
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length && !types.some((t) => fits(value, t))) {
    errors.push(`${path}: expected ${types.join(" or ")}, got ${typeOf(value)}`);
    return errors;
  }
  const same = (a) => JSON.stringify(a) === JSON.stringify(value);
  if (schema.enum && !schema.enum.some(same)) errors.push(`${path}: must be one of ${cut(JSON.stringify(schema.enum), 200)}`);
  if (schema.const !== undefined && !same(schema.const)) errors.push(`${path}: must be ${cut(JSON.stringify(schema.const), 100)}`);
  const range = (n, min, max, what) => {
    if (min !== undefined && n < min) errors.push(`${path}: ${what} at least ${min}`);
    if (max !== undefined && n > max) errors.push(`${path}: ${what} at most ${max}`);
  };
  if (typeof value === "number") range(value, schema.minimum, schema.maximum, "value");
  else if (typeof value === "string") range(value.length, schema.minLength, schema.maxLength, "length");
  else if (Array.isArray(value)) {
    range(value.length, schema.minItems, schema.maxItems, "items");
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, `${path}[${i}]`, errors));
  } else if (isObject(value)) {
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: required`);
    }
    // with declared properties, anything else is a mistake unless the schema says otherwise
    const more = schema.additionalProperties ?? !schema.properties;
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) validate(properties[key], v, `${path}.${key}`, errors);
      else if (isObject(more)) validate(more, v, `${path}.${key}`, errors);
      else if (!more) errors.push(`${path}.${cut(key, 60)}: unknown parameter`);
    }
  }
  return errors;
}

function checkArgs(action, args = {}) {
  if (!isObject(args)) throw new Error("args is an object");
  let forbidden = false;
  const text = JSON.stringify(args, (key, v) => {
    if (FORBIDDEN_KEYS.includes(key)) forbidden = true;
    return v;
  });
  if (forbidden) throw new Error(`args must not have keys named ${FORBIDDEN_KEYS.join(", ")}`);
  if (text.length > LIMITS.args) throw new Error(`args are too large (at most ${LIMITS.args} characters)`);
  const errors = validate(action.input, args);
  if (errors.length) throw new Error(`invalid parameters for ${action.name}: ${errors.join("; ")}`);
  return JSON.parse(text);
}

/* ---------- the registry ---------- */

/** Why the module cannot be used, or null. */
function missing(id, minVersion) {
  const module = game.modules.get(id);
  if (!module) return `module "${id}" is not installed`;
  if (!module.active) return `module "${id}" is installed but not enabled in this world`;
  if (minVersion && foundry.utils.isNewerVersion(minVersion, module.version)) {
    return `module "${id}" is version ${module.version}, this needs ${minVersion} or newer`;
  }
  return null;
}

function parseRequires(value) {
  return [value ?? []].flat().map((r) => {
    if (!isObject(r)) throw new Error('"requires" is {id, minVersion}');
    for (const key of ["id", "minVersion"]) {
      if (r[key] !== undefined && typeof r[key] !== "string") throw new Error(`"requires.${key}" is text`);
    }
    return { id: cut(r.id, LIMITS.id), minVersion: cut(r.minVersion, 30) };
  });
}

function parseAction(owner, source, shared) {
  if (!isObject(source)) throw new Error("an action is an object");
  const { id, run, plan, undo, effects, input = { type: "object", properties: {} } } = source;
  if (typeof id !== "string" || id.length > LIMITS.id || !ACTION_ID.test(id)) throw new Error("bad action id (letters, digits, . _ -)");
  if (typeof run !== "function") throw new Error(`${id}: "run" is missing`);
  for (const [key, fn] of [["plan", plan], ["undo", undo]]) {
    if (fn !== undefined && typeof fn !== "function") throw new Error(`${id}: "${key}" is not a function`);
  }
  const schema = JSON.stringify(input);
  if (!schema || schema.length > LIMITS.schema) throw new Error(`${id}: the input schema is too large`);
  const copy = JSON.parse(schema);
  checkSchema(copy);
  if (copy.type !== "object") throw new Error(`${id}: the input schema must have type "object"`);
  const requires = [...shared, ...parseRequires(source.requires)].map((r) => ({ id: r.id || owner, minVersion: r.minVersion }));
  return {
    name: `${owner}.${id}`,
    module: owner,
    title: cut(source.title, LIMITS.title) || id,
    description: cut(source.description, LIMITS.description),
    input: copy,
    // only an explicit false switches a warning off
    effects: { visible: effects?.visible !== false, destructive: effects?.destructive !== false },
    requires,
    unavailable: requires.map((r) => missing(r.id, r.minVersion)).find(Boolean) ?? null,
    source, run, plan, undo,
  };
}

/** Every registered action by full name, and what was rejected and why. */
export function collect() {
  const actions = new Map();
  const counts = new Map();
  const problems = [];
  const problem = (who, text) => {
    if (problems.length < 20) problems.push(`${cut(who, LIMITS.id)}: ${cut(text, 200)}`);
  };
  const add = (registration, owner) => {
    let id = owner;
    try {
      id ??= registration?.id;
      if (typeof id !== "string" || !id) throw new Error("a registration needs the module id");
      const off = missing(id);
      if (off) throw new Error(off);
      if (owner && registration.id !== undefined && registration.id !== owner) throw new Error("api.mcp names another module id");
      if (registration.apiVersion !== API_VERSION) {
        throw new Error(`actions apiVersion ${cut(registration.apiVersion, 10) || "missing"}, this bridge understands ${API_VERSION}`);
      }
      const shared = parseRequires(registration.requires);
      if (!Array.isArray(registration.actions)) throw new Error('"actions" is a list');
      for (const source of registration.actions) {
        const count = counts.get(id) ?? 0;
        if (count >= LIMITS.perModule || actions.size >= LIMITS.total) {
          problem(id, "too many actions, the rest is ignored");
          break;
        }
        try {
          const action = parseAction(id, source, shared);
          if (actions.has(action.name)) continue; // registered both ways
          actions.set(action.name, action);
          counts.set(id, count + 1);
        } catch (e) {
          problem(id, e.message);
        }
      }
    } catch (e) {
      problem(id ?? "?", e.message);
    }
  };

  let open = true;
  globalThis.Hooks?.callAll(HOOK, Object.freeze({ apiVersion: API_VERSION, register: (r) => { if (open) add(r); } }));
  open = false;
  for (const module of game.modules.values()) {
    if (!module.active) continue;
    let registration;
    try { registration = module.api?.mcp; } catch (e) { problem(module.id, e.message); }
    if (registration) add(registration, module.id);
  }
  return { actions, problems };
}

/** The action, or an error saying which part is missing. */
function find(name) {
  const text = typeof name === "string" ? name : "";
  const action = collect().actions.get(text);
  if (action) return action;
  const owner = text.split(".")[0];
  throw new Error((owner && missing(owner)) || `no action "${cut(text, 140)}" (see actions_search)`);
}

function usable(name) {
  const action = find(name);
  if (action.unavailable) throw new Error(`${action.name} cannot be used: ${action.unavailable}`);
  return action;
}

const needsConfirmation = (action) => action.effects.visible || action.effects.destructive;

const summary = (action) => ({
  name: action.name,
  module: action.module,
  title: action.title,
  description: action.description,
  effects: action.effects,
  confirmedByGamemaster: needsConfirmation(action),
  canPlan: !!action.plan,
  canUndo: !!action.undo,
  ...(action.unavailable ? { unavailable: action.unavailable } : {}),
});

/* ---------- calling a module ---------- */

const LATE = Symbol("late");

/** The result of `job`, or LATE: a hanging module must not hold the bridge's queue. */
async function within(job, ms) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(LATE), Math.max(1, ms)); });
  try {
    return await Promise.race([Promise.resolve().then(job), late]);
  } finally {
    clearTimeout(timer);
  }
}

const timeLeft = (ctx) => (ctx.remaining?.() ?? LIMITS.planMs) - 500;

async function planOf(action, args, ctx) {
  if (!action.plan) return null;
  let out;
  try {
    out = await within(() => action.plan.call(action.source, structuredClone(args), { requestedBy: ctx.user.name, dryRun: true }), Math.min(LIMITS.planMs, timeLeft(ctx)));
  } catch (e) {
    throw new Error(`the plan of ${action.name} failed: ${cut(e?.message ?? e, LIMITS.message)}`);
  }
  if (out === LATE) throw new Error(`the plan of ${action.name} did not finish in time`);
  if (out?.ok === false) throw new Error(`${action.name} cannot be done: ${cut(out.message ?? out.code, LIMITS.message)}`);
  return plain(out, LIMITS.result);
}

async function approve(ctx, title, action, lines, undo) {
  const effects = [
    ...(action.effects.visible ? [say("widoczne dla graczy", "visible to players")] : []),
    ...(action.effects.destructive ? [say("może nieodwracalnie usunąć lub nadpisać dane", "may delete or overwrite data")] : []),
  ].join(", ");
  const rows = [
    `<li><strong>${esc(action.title)}</strong> <small>(<code>${esc(action.name)}</code>)</small>, ${esc(say("moduł", "module"))} ${esc(game.modules.get(action.module)?.title ?? action.module)}</li>`,
    view[action.effects.destructive ? "warning" : "note"](`${say("Skutki", "Effects")}: ${effects || say("brak", "none")}`),
    ...lines.map(([label, value]) => view.field(label, value)),
  ];
  const meta = { players: !!action.effects.visible, danger: !!action.effects.destructive, undo };
  if (!await ctx.confirm(title, rows, undefined, meta)) throw new Error("the action was not confirmed by the Gamemaster");
  // the dialog may have been open for a while: what was shown has to still be what runs
  const now = usable(action.name);
  if (JSON.stringify(summary(now)) !== JSON.stringify(summary(action)) || JSON.stringify(now.input) !== JSON.stringify(action.input)) {
    throw new Error("the action changed while the dialog was open, nothing was done");
  }
}

/** Run `run` or `undo` of a module. A failure is returned, not thrown: part of it may have happened. */
async function perform(action, job, ctx) {
  ctx.inTime(); // emergency stop, area switch, and whether the caller still waits
  let out;
  try {
    out = await within(() => job({
      requestedBy: ctx.user.name,
      confirmed: needsConfirmation(action),
      assertAllowed: () => ctx.inTime(),
    }), timeLeft(ctx));
  } catch (e) {
    return { out: null, error: `the module failed: ${cut(e?.message ?? e, LIMITS.message)}. Part of the action may have happened.` };
  }
  if (out === LATE) return { out: null, error: "the module did not finish in time, the action may still happen: check before retrying" };
  if (out?.ok === false) return { out, error: cut(out.message ?? out.code, LIMITS.message) || "the module reported a failure" };
  return { out, error: null };
}

const fromModule = (out) => {
  const message = cut(out?.message, LIMITS.message);
  const data = out?.data === undefined ? undefined : plain(out.data, LIMITS.result);
  return message || data !== undefined ? { fromModule: { ...(message ? { message } : {}), ...(data !== undefined ? { data } : {}) } } : {};
};

/* ---------- requests ---------- */

export const reads = {
  actions_search: () => {
    const { actions, problems } = collect();
    return { actions: [...actions.values()].map(summary), problems };
  },
  actions_describe: ({ action }) => {
    const found = find(action);
    return { ...summary(found), input: found.input, requires: found.requires };
  },
  actions_plan: async (data, ctx) => {
    const action = usable(data.action);
    const args = checkArgs(action, data.args);
    const plan = await planOf(action, args, ctx);
    return {
      action: action.name, effects: action.effects, confirmedByGamemaster: needsConfirmation(action),
      ...(action.plan ? { fromModule: { plan } } : { note: "this action has no preview; only the parameters were checked" }),
    };
  },
};

export const writes = {
  actions_run: async (data, ctx) => {
    const action = usable(data.action);
    const args = checkArgs(action, data.args);
    if (data.dryRun) return reads.actions_plan(data, ctx);
    if (needsConfirmation(action)) {
      const plan = await planOf(action, args, ctx);
      await approve(ctx, say("Claude chce wykonać akcję", "Claude wants to run an action"), action, [
        [say("Opis od modułu", "The module says"), action.description],
        [say("Parametry", "Parameters"), JSON.stringify(args, null, 1)],
        ...(plan === null ? [] : [[say("Plan", "Plan"), cut(JSON.stringify(plan, null, 1), 4000)]]),
      ], action.undo ? true : action.effects.destructive ? false : undefined);
    }
    const { out, error } = await perform(action, (c) => action.run.call(action.source, args, c), ctx);
    let undoData = null, warning;
    if (action.undo && out?.undo !== undefined && out.undo !== null) {
      let text;
      try { text = JSON.stringify(out.undo); } catch {}
      if (text !== undefined && text.length <= LIMITS.undo) undoData = JSON.parse(text);
      else warning = "the module's undo data is not JSON or too large: this cannot be undone";
    }
    return {
      result: { action: action.name, ...(error ? { ok: false, error } : {}), ...(warning ? { warning } : {}), ...fromModule(out) },
      undo: undoData === null ? null : { kind: "actions_undo", action: action.name, undoData, confirm: true },
    };
  },

  /** Reached through the server's `undo`, with the data kept in its history. */
  actions_undo: async (data, ctx) => {
    const action = usable(data.action);
    if (!action.undo) throw new Error(`${action.name} no longer offers undo`);
    if (data.dryRun) return { preview: { action: action.name, confirmedByGamemaster: needsConfirmation(action) } };
    if (needsConfirmation(action)) {
      await approve(ctx, say("Claude chce cofnąć akcję", "Claude wants to undo an action"), action, [
        [say("Dane cofania", "Undo data"), cut(JSON.stringify(data.undoData, null, 1), 4000)],
      ]);
    }
    const { out, error } = await perform(action, (c) => action.undo.call(action.source, structuredClone(data.undoData), { ...c, force: !!data.force }), ctx);
    return { result: { action: action.name, ...(error ? { ok: false, error } : {}), ...fromModule(out) }, undo: null };
  },
};
