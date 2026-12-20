// Developer tool: snapshots of the world's environment (versions, manifests, setting definitions and
// keybindings), comparison of two of them and a compatibility report. Nothing is written to the world;
// snapshots are JSON files on this computer, next to the undo journal, with secrets already filtered out.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { request } from "./foundry/login.mjs";
import { paginate } from "./text.mjs";
import { ToolError } from "./tools.mjs";

const AUTO_KEPT = 20;
const MANUAL_MAX = 100;
const LARGE = 2000; // longer values are kept as a hash and a preview
const PREVIEW = 300;
const PAGE = 200;
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N} _.-]{0,59}$/u;

/* ---------- collecting ---------- */

const range = (c) => Object.fromEntries(["minimum", "verified", "maximum"]
  .filter((k) => c?.[k] !== undefined && c[k] !== null && c[k] !== "").map((k) => [k, String(c[k])]));

const relations = (list) => [...(list ?? [])]
  .map((r) => ({ id: r.id, type: r.type ?? "module", ...(Object.keys(range(r.compatibility)).length ? { compatibility: range(r.compatibility) } : {}) }))
  .sort((a, b) => String(a.id).localeCompare(String(b.id)));

/** Versions and manifests, from a fresh world dump (needs no browser). */
async function environment(world) {
  const dump = await request(world.connection().socket, "world");
  if (!dump?.world) throw new ToolError("Foundry returned no world data; try again shortly");
  const modules = {};
  for (const m of [...(dump.modules ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    modules[m.id] = {
      title: m.title, version: m.version, active: !!m.active, compatibility: range(m.compatibility),
      requires: relations(m.relationships?.requires), conflicts: relations(m.relationships?.conflicts),
      systems: relations(m.relationships?.systems).map((r) => r.id),
    };
  }
  return {
    core: String(world.info.version ?? dump.release?.version ?? ""),
    system: { id: dump.system?.id, version: dump.system?.version, compatibility: range(dump.system?.compatibility) },
    modules,
  };
}

const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** A value as it is stored: whole when small, otherwise hash, size and beginning. */
function kept(value) {
  const json = JSON.stringify(value);
  if (json === undefined || json.length <= LARGE) return value;
  return { largeValue: true, length: json.length, hash: digest(json), preview: json.slice(0, PREVIEW) };
}

/** Setting definitions and keybindings; only a Gamemaster's browser knows them. */
async function definitions(world) {
  const read = (query) => world.writer.settings(query); // hides credential settings
  const all = [];
  try {
    let first = await read({ all: true, limit: PAGE });
    if (first.settings) {
      all.push(...first.settings);
      while (all.length < first.total) {
        const next = await read({ all: true, limit: PAGE, offset: all.length });
        if (!next.settings?.length) break;
        all.push(...next.settings);
      }
    } else { // an older bridge: module by module
      for (const module of Object.keys(first.modules ?? {})) {
        for (let offset = 0; ;) {
          const page = await read({ module, limit: PAGE, offset });
          all.push(...(page.settings ?? []));
          offset += page.settings?.length ?? 0;
          if (!page.settings?.length || offset >= page.total) break;
        }
      }
    }
  } catch (e) {
    return { settings: null, keybindings: null, note: String(e.message ?? e) };
  }
  // learn every credential before anything is cut or hashed, so the same world always gives the same result
  for (const s of all) world.redactor.data({ [`${s.module}.${s.key}`]: [s.value, s.default] });
  const settings = {};
  for (const s of all) {
    const { module, key, name, hint, value, default: def, ...rest } = s;
    const id = `${module}.${key}`;
    // filtered (by the setting's name too) before hashing and cutting, so that no trace of a secret is stored
    const filtered = (v) => world.redactor.data({ [id]: v })[id];
    settings[id] = {
      module, name, ...rest,
      ...(rest.choices ? { choices: (Array.isArray(rest.choices) ? rest.choices.map(String) : Object.keys(rest.choices)).sort() } : {}),
      ...(value !== undefined ? { value: kept(filtered(value)) } : {}),
      ...(def !== undefined ? { default: kept(filtered(def)) } : {}),
    };
  }
  let keybindings = null;
  try {
    const found = await read({ keybindings: true });
    if (found.keybindings) keybindings = Object.fromEntries(found.keybindings.map(({ id, ...k }) => [id, k]));
  } catch { /* settings are still worth keeping */ }
  return { settings, keybindings };
}

async function current(world, env) {
  const { note, ...defs } = await definitions(world);
  return { ...(env ?? await environment(world)), ...defs, ...(note ? { settingsNote: note } : {}) };
}

/* ---------- storing ---------- */

const folder = (world) => join(world.writer.history.dir, "_devwatch", world.writer.scope.replace(/[^\w.-]+/g, "_"));
const fileOf = (world, name) => join(folder(world), `s-${name.toLowerCase()}.json`);

/** Newest first. */
function snapshots(world) {
  let files;
  try { files = readdirSync(folder(world)); } catch { return []; }
  return files.filter((f) => f.endsWith(".json")).flatMap((f) => {
    try { return [JSON.parse(readFileSync(join(folder(world), f), "utf8"))]; } catch { return []; }
  }).sort((a, b) => b.id.localeCompare(a.id));
}

/** Every string through the shape filter. Not redactor.data: the snapshot is keyed by setting ids, and an
 *  id like "mod.apiKey" would hide the whole definition (values are already filtered in definitions). */
function scrub(world, v) {
  if (typeof v === "string") return world.redactor.text(v);
  if (Array.isArray(v)) return v.map((x) => scrub(world, x));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(world, x)]));
}

function save(world, name, state, auto) {
  mkdirSync(folder(world), { recursive: true });
  const id = world.writer.history.newId();
  const snapshot = scrub(world, { name, id, time: new Date().toISOString(), auto, ...state });
  const file = fileOf(world, name);
  writeFileSync(`${file}.tmp`, JSON.stringify(snapshot));
  renameSync(`${file}.tmp`, file);
  if (auto) for (const old of snapshots(world).filter((s) => s.auto).slice(AUTO_KEPT)) rmSync(fileOf(world, old.name), { force: true });
  return snapshot;
}

const versions = (s) => JSON.stringify([s.core, s.system?.id, s.system?.version, Object.entries(s.modules ?? {}).map(([id, m]) => [id, m.version]).sort()]);

/** Keep a snapshot whenever versions differ from the newest one (or it lacks settings that can be read now).
 *  A failure here never breaks the tool that was called. */
async function automatic(world, env, list, state) {
  try {
    const last = list[0];
    const changed = !last || versions(last) !== versions(env);
    if (!changed && last.settings) return {};
    const now = state ?? await current(world, env);
    if (!changed && !now.settings) return {};
    const name = `auto-${world.writer.history.newId()}`;
    save(world, name, now, true);
    return { autoSnapshot: { name, reason: !last ? "first snapshot of this world" : changed ? "versions changed" : "settings can be read now" } };
  } catch (e) {
    return { autoSnapshotFailed: String(e.message ?? e) };
  }
}

function find(list, name) {
  const hit = list.find((s) => s.name.toLowerCase() === String(name).toLowerCase());
  if (!hit) throw new ToolError(`no snapshot "${name}" (see devwatch_list)`);
  return hit;
}

const header = (s) => ({
  name: s.name, time: s.time, auto: s.auto || undefined, core: s.core, system: `${s.system?.id} ${s.system?.version}`,
  modules: Object.keys(s.modules ?? {}).length, settings: s.settings ? Object.keys(s.settings).length : "not captured",
});

/* ---------- comparing ---------- */

const same = (a, b) => stable(a) === stable(b);
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
}

const short = (v) => {
  const json = JSON.stringify(v);
  return json === undefined || json.length <= PREVIEW ? v : `${json.slice(0, PREVIEW)}… [${v?.length ?? json.length} chars]`;
};

const fields = (a, b, keys) => {
  const out = {};
  for (const k of keys) if (!same(a[k], b[k])) out[k] = { before: short(a[k]), after: short(b[k]) };
  return Object.keys(out).length ? out : null;
};

const union = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].sort();

export function compare(a, b) {
  const changes = [];
  const notes = [];
  if (a.core !== b.core) changes.push({ area: "core", change: "updated", before: a.core, after: b.core });
  if (a.system.id !== b.system.id || a.system.version !== b.system.version) {
    changes.push({ area: "system", id: b.system.id, change: "updated", before: `${a.system.id} ${a.system.version}`, after: `${b.system.id} ${b.system.version}` });
  }
  for (const id of union(a.modules, b.modules)) {
    const x = a.modules[id], y = b.modules[id];
    const add = (change, more) => changes.push({ area: "module", id, change, ...more });
    if (!x || !y) { add(x ? "removed" : "added", { version: (x ?? y).version, active: (x ?? y).active }); continue; }
    if (x.version !== y.version) add("updated", { before: x.version, after: y.version });
    if (x.active !== y.active) add(y.active ? "activated" : "deactivated");
    const manifest = fields(x, y, ["compatibility", "requires", "conflicts", "systems"]);
    if (manifest) add("manifest", { fields: manifest });
  }

  if (!a.settings || !b.settings) {
    notes.push(`settings and keybindings not compared: not captured in ${[!a.settings && "the older side", !b.settings && "the newer side"].filter(Boolean).join(" and ")} (needs a Gamemaster tab)`);
    return { changes, notes };
  }
  // a disabled module registers nothing: its missing settings say nothing about the module
  const registers = (s, ns) => !s.modules[ns] || s.modules[ns].active;
  const skipped = new Set();
  const presence = (area, id, ns, x, y, more) => {
    if (registers(a, ns) && registers(b, ns) && !(!x && !a.modules[ns] && b.modules[ns]) && !(!y && !b.modules[ns] && a.modules[ns])) {
      changes.push({ area, id, change: x ? "removed" : "added", ...more });
    } else skipped.add(ns);
  };
  for (const id of union(a.settings, b.settings)) {
    const x = a.settings[id], y = b.settings[id];
    const { module } = x ?? y;
    if (!x || !y) {
      const s = x ?? y;
      presence("setting", id, module, x, y, { scope: s.scope, type: s.type, default: short(s.default) });
      continue;
    }
    const definition = fields(x, y, ["scope", "type", "choices", "range", "inMenu", "requiresReload"]);
    if (definition) changes.push({ area: "setting", id, change: "definition", fields: definition });
    if (!same(x.default, y.default)) changes.push({ area: "setting", id, change: "default", before: short(x.default), after: short(y.default) });
    if (!same(x.value, y.value) || x.unreadable !== y.unreadable) {
      changes.push({
        area: "setting", id, change: "value", scope: y.scope, before: short(x.value), after: short(y.value),
        ...(x.unreadable || y.unreadable ? { unreadable: { before: x.unreadable, after: y.unreadable } } : {}),
      });
    }
  }
  if (a.keybindings && b.keybindings) {
    for (const id of union(a.keybindings, b.keybindings)) {
      const x = a.keybindings[id], y = b.keybindings[id];
      if (!x || !y) { presence("keybinding", id, id.split(".")[0], x, y, { default: (x ?? y).editable }); continue; }
      const changed = fields(x, y, ["editable", "uneditable", "restricted"]);
      if (changed) changes.push({ area: "keybinding", id, change: "definition", fields: changed });
    }
  } else notes.push("keybindings not compared: not captured on both sides");
  if (skipped.size) notes.push(`settings/keybindings appearing or vanishing only because a module was added, removed or switched are not listed: ${[...skipped].sort().join(", ")}`);
  return { changes, notes };
}

/* ---------- compatibility ---------- */

/** Like Foundry's isNewerVersion: dot separated parts, numbers as numbers. */
function newer(a, b) {
  const x = String(a ?? "").split("."), y = String(b ?? "").split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? "0", q = y[i] ?? "0";
    if (p === q) continue;
    const n = Number(p), m = Number(q);
    if (Number.isFinite(n) && Number.isFinite(m)) { if (n !== m) return n > m; } else return p > q;
  }
  return false;
}

/** A maximum of "14" allows every 14.x; a version is compared only as precisely as the limit is written. */
const above = (version, maximum) => newer(String(version).split(".").slice(0, String(maximum).split(".").length).join("."), maximum);
const outside = (version, c = {}) => {
  if (c.minimum && newer(c.minimum, version)) return `needs at least ${c.minimum}`;
  if (c.maximum && above(version, c.maximum)) return `allows at most ${c.maximum}`;
  return null;
};

export function compatibility(s, { all = false } = {}) {
  const issues = [];
  const generation = String(s.core).split(".")[0];
  const check = (id, kind, c, active) => {
    const add = (severity, problem, detail) => issues.push({ severity, id, kind, problem, detail, ...(active ? {} : { active: false }) });
    if (c.maximum && above(s.core, c.maximum)) add("error", "maximum-exceeded", `maximum ${c.maximum}, running ${s.core}`);
    if (c.minimum && newer(c.minimum, s.core)) add("error", "core-too-old", `minimum ${c.minimum}, running ${s.core}`);
    if (!c.verified) add("info", "not-verified", `no verified version declared, running ${s.core}`);
    else if (Number(c.verified.split(".")[0]) < Number(generation)) add("warning", "not-verified", `verified for ${c.verified}, running ${s.core}`);
  };
  check(s.system.id, "system", s.system.compatibility ?? {}, true);
  for (const [id, m] of Object.entries(s.modules)) {
    if (!m.active && !all) continue;
    check(id, "module", m.compatibility, m.active);
    const add = (severity, problem, detail) => issues.push({ severity, id, kind: "module", problem, detail, ...(m.active ? {} : { active: false }) });
    if (m.systems.length && !m.systems.includes(s.system.id)) add("error", "wrong-system", `for ${m.systems.join(", ")}, this world is ${s.system.id}`);
    for (const r of m.requires) {
      if (r.type === "system") {
        if (r.id !== s.system.id) add("error", "wrong-system", `requires system ${r.id}, this world is ${s.system.id}`);
        else if (outside(s.system.version, r.compatibility)) add("error", "required-system-version", `${r.id} ${s.system.version}: ${outside(s.system.version, r.compatibility)}`);
      } else if (r.type === "module") {
        const need = s.modules[r.id];
        if (!need) add("error", "required-missing", `requires ${r.id}, not installed`);
        else {
          if (!need.active) add("error", "required-inactive", `requires ${r.id}, which is switched off`);
          const why = outside(need.version, r.compatibility);
          if (why) add("error", "required-version", `${r.id} ${need.version}: ${why}`);
        }
      }
    }
    for (const r of m.conflicts) {
      const other = r.type === "system" ? (r.id === s.system.id ? s.system : null) : (s.modules[r.id]?.active ? s.modules[r.id] : null);
      if (other && !outside(other.version, r.compatibility)) add("error", "conflict", `conflicts with ${r.id} ${other.version}`);
    }
  }
  const order = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => order[a.severity] - order[b.severity] || String(a.id).localeCompare(String(b.id)));
}

const count = (list, key) => list.reduce((out, item) => ({ ...out, [key(item)]: (out[key(item)] ?? 0) + 1 }), {});

/* ---------- tools ---------- */

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const offset = { type: "integer", minimum: 0 };
const limit = { type: "integer", minimum: 1, maximum: 100 };
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

export const DEVWATCH_TOOLS = [
  tool("devwatch_snapshot", "Snapshot the environment",
    "For module developers: save a named snapshot (core, system, every installed module's version and manifest, all setting definitions, values and keybindings) on this PC, to compare after updates. Settings need a Gamemaster tab. Does not change the world.",
    object({ name: str("Snapshot name (letters, digits, space, _ . -); default: date and time"), overwrite: { type: "boolean", description: "Replace a snapshot of the same name" } }),
    async (world, a) => {
      const name = a.name ?? new Date().toISOString().slice(0, 19).replace(/:/g, "-");
      if (!NAME.test(name) || name.toLowerCase() === "now" || /^auto-/i.test(name)) throw new ToolError('bad name: up to 60 letters, digits, spaces, _ . - ; not "now" and not starting with "auto-"');
      const list = snapshots(world);
      const exists = list.some((s) => s.name.toLowerCase() === name.toLowerCase());
      if (exists && !a.overwrite) throw new ToolError(`snapshot "${name}" exists; pass overwrite: true to replace it`);
      if (!exists && list.filter((s) => !s.auto).length >= MANUAL_MAX) throw new ToolError(`already ${MANUAL_MAX} snapshots; delete old files in ${folder(world)}`);
      const saved = save(world, name, await current(world), false);
      return { saved: header(saved), ...(saved.settings ? {} : { warning: `saved without settings and keybindings: ${saved.settingsNote}` }) };
    }, { write: true }),
  tool("devwatch_list", "List snapshots", "Saved environment snapshots of this world, newest first. A snapshot is also taken automatically when a devwatch tool notices changed versions.",
    object({ offset, limit }),
    async (world, a) => {
      const auto = await automatic(world, await environment(world), snapshots(world));
      return { ...auto, ...paginate(snapshots(world).map(header), { offset: a.offset, limit: a.limit ?? 30 }) };
    }),
  tool("devwatch_compare", "Compare snapshots",
    "What changed between two snapshots, or a snapshot and now: core/system version, modules added, removed, updated or switched, manifest changes, settings and keybindings added, removed or changed (definition, default, value). Without from: the newest snapshot that is manual or has other versions than now.",
    object({
      from: str("Older snapshot name"), to: str('Newer snapshot name, default "now"'),
      area: { type: "string", enum: ["core", "system", "module", "setting", "keybinding"] },
      module: str("Only this module id (or system id, core), with its settings and keybindings"), offset, limit,
    }),
    async (world, a) => {
      const list = snapshots(world);
      const live = !a.to || a.to === "now";
      const env = await environment(world);
      const to = live ? await current(world, env) : find(list, a.to);
      const now = versions(env);
      // against a saved snapshot only older ones qualify, or it would be compared with itself or backwards
      const older = live ? list : list.filter((s) => s.id.localeCompare(to.id) < 0);
      const other = live ? now : versions(to);
      const from = a.from ? find(list, a.from) : older.find((s) => !s.auto || versions(s) !== other) ?? older[0];
      const auto = await automatic(world, env, list, live ? to : undefined);
      if (!from) return { ...auto, note: "there was no earlier snapshot, so there is nothing to compare with yet" };
      // both sides through today's filter: what is hidden in one must be hidden in the other
      const { changes, notes } = compare(scrub(world, from), scrub(world, to));
      const wanted = changes.filter((c) => (!a.area || c.area === a.area)
        && (!a.module || (c.area === "module" || c.area === "system" ? c.id === a.module : String(c.id ?? "").startsWith(`${a.module}.`))));
      return {
        from: header(from), to: live ? "now" : header(to), ...auto,
        summary: count(changes, (c) => `${c.area} ${c.change}`),
        ...(notes.length ? { notes } : {}),
        ...paginate(wanted, { offset: a.offset, limit: a.limit ?? 50 }),
      };
    }),
  tool("devwatch_report", "Compatibility report",
    "Active modules and the system checked against the running Foundry, system and modules: not verified for this core generation, maximum exceeded, required module missing, off or outdated, wrong system, conflicts.",
    object({ snapshot: str("Check a saved snapshot instead of now"), all: { type: "boolean", description: "Also check switched-off modules" }, offset, limit }),
    async (world, a) => {
      const list = snapshots(world);
      const env = await environment(world);
      const state = a.snapshot ? find(list, a.snapshot) : env;
      const auto = await automatic(world, env, list);
      const issues = compatibility(state, { all: a.all });
      return {
        core: state.core, system: `${state.system.id} ${state.system.version}`, ...auto,
        summary: count(issues, (i) => `${i.severity} ${i.problem}`),
        ...paginate(issues, { offset: a.offset, limit: a.limit ?? 50 }),
      };
    }),
];
