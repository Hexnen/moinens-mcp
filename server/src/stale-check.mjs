// Read before write: for each MCP session, what every document looked like when this session last read it.
// A change to a document the session has read is refused when somebody else changed that document since,
// and the refusal says what changed. The session's own successful changes (and undos) move the baseline, so
// consecutive edits pass. force: true skips the check; a dry run says whether the change would be refused.
// Order of the protections: permissions (permitted), then this check, then the Gamemaster's dialog (which
// has its own "changed while the dialog was open" check), then the undo journal's own conflict check.
import { createHash } from "node:crypto";
import { diff, isPlain } from "./write/diff.mjs";
import { resolve, docs, ToolError } from "./tools.mjs";
import { undoEntry } from "./write/engine.mjs";
import { selection } from "./documents-tools.mjs";
import { findPack, entryId } from "./packs-tools.mjs";
import { force as FORCE } from "./schema.mjs";
import { TYPES as PLACEABLE, findObject } from "../../scripts/placeable-data.mjs";
import { uuidTail } from "../../scripts/match.mjs";

export class StaleError extends ToolError {}

/** Fields never compared, wherever they are in a document. They change without anybody editing what was read:
 *  _stats (modification time and user, kept to say who/when), sort (sidebar and list order: dragging an
 *  entry renumbers its neighbours), _movementHistory and _regions (a token's path and the regions it is in,
 *  derived from its position, which is compared itself), pausedTime (where a playing sound is). */
export const VOLATILE = ["_stats", "sort", "_movementHistory", "_regions", "pausedTime"];
const IGNORED = new Set(VOLATILE);

/** Embedded document type -> field of its parent. */
const FIELD = {
  Item: "items", ActiveEffect: "effects", JournalEntryPage: "pages", JournalEntryCategory: "categories",
  TableResult: "results", PlaylistSound: "sounds", Card: "cards", Combatant: "combatants", CombatantGroup: "groups",
  RegionBehavior: "behaviors", Level: "levels",
  ...Object.fromEntries(Object.values(PLACEABLE).map((t) => [t.doc, t.coll])), MeasuredTemplate: "templates",
};
/** What is placed on a scene is a document of its own here: a token that moves does not change "the scene". */
const PLACED = [...Object.values(PLACEABLE).map((t) => t.coll), "templates"];
/** Facets: part of a document. "#actor" = a token's own actor data (which actor, linked or not, its delta). */
const FACETS = { actor: (d) => ({ actorId: d.actorId ?? null, actorLink: !!d.actorLink, delta: d.delta ?? null }) };

const MAX_ENTRIES = 400;
const MAX_CHARS = 20_000_000; // all baselines together
const MAX_KEPT = 1_000_000;   // one baseline bigger than this keeps only a hash
const MAX_SHOWN = 15;         // changes listed in a refusal
const MAX_UNDO = 200;

const strip = (v) => (Array.isArray(v) ? v.map(strip)
  : isPlain(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !IGNORED.has(k)).map(([k, x]) => [k, strip(x)])) : v);

/** "Actor.a.Item.i#facet", "Compendium.pkg.pack.Item.c", "Setting.module.key". */
export function parseKey(key) {
  const [path, facet] = String(key).split("#");
  const parts = path.split(".");
  const pairs = (list) => Array.from({ length: Math.floor(list.length / 2) }, (_, i) => [list[2 * i], list[2 * i + 1]]);
  if (parts[0] === "Setting") return { kind: "setting", module: parts[1], key: parts.slice(2).join("."), root: path, chain: [], facet };
  if (parts[0] === "Compendium") return { kind: "pack", pack: `${parts[1]}.${parts[2]}`, type: parts[3], id: parts[4], root: parts.slice(0, 5).join("."), chain: pairs(parts.slice(5)), facet };
  return { kind: "world", type: parts[0], id: parts[1], root: parts.slice(0, 2).join("."), chain: pairs(parts.slice(2)), facet };
}

/** Does a change of one concern the other: the same document, or one contains the other. A scene does not
 *  contain what is placed on it, and settings contain nothing. */
export function related(a, b) {
  const [x] = String(a).split("#");
  const [y] = String(b).split("#");
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  if (!long.startsWith(`${short}.`) || short.startsWith("Setting.")) return false;
  return !/^(Compendium\.[^.]+\.[^.]+\.)?Scene\.[^.]+$/.test(short);
}

/** The part of a stored root document a key means, as compared (volatile fields left out), with its _stats. */
export function pick(root, key) {
  const { chain, facet, type } = parseKey(key);
  let doc = root;
  for (const [embedded, id] of chain) {
    const list = doc?.[FIELD[embedded]];
    doc = Array.isArray(list) ? list.find((e) => (e._id ?? e.id) === id) : undefined;
    if (!doc) return { value: undefined };
  }
  if (!doc) return { value: undefined };
  const stats = doc._stats ?? root?._stats;
  let value = doc;
  if (!chain.length && type === "Scene") value = Object.fromEntries(Object.entries(doc).filter(([k]) => !PLACED.includes(k)));
  if (facet) value = FACETS[facet]?.(doc) ?? value;
  return { value: strip(value), stats };
}

/** The documents behind the keys as they are now, read from Foundry itself (never the server's copy, which
 *  can lag behind by a broadcast). Keys that cannot be read right now are left out: they are not checked. */
export async function fetchCurrent(world, keys) {
  const out = new Map();
  const parsed = keys.map((key) => [key, parseKey(key)]);
  const roots = new Map(); // root -> stored document or null
  const byType = new Map();
  for (const [, p] of parsed) {
    if (p.kind !== "world" || roots.has(p.root)) continue;
    roots.set(p.root, null);
    if (!byType.has(p.type)) byType.set(p.type, []);
    byType.get(p.type).push(p.id);
  }
  const unreadable = new Set();
  for (const [type, ids] of byType) {
    try {
      for (const doc of await world.raw(type, ids)) roots.set(`${type}.${doc._id}`, world.redactor.data(doc));
    } catch { ids.forEach((id) => unreadable.add(`${type}.${id}`)); }
  }
  const settings = new Map(); // module -> Map key -> value
  for (const [key, p] of parsed) {
    try {
      if (p.kind === "world") {
        if (!unreadable.has(p.root)) out.set(key, pick(roots.get(p.root), key));
      } else if (p.kind === "pack") {
        out.set(key, pick(await world.packDocument(p.pack, p.id), key));
      } else {
        if (!settings.has(p.module)) {
          const found = await world.writer.settings({ module: p.module });
          settings.set(p.module, new Map((found?.settings ?? []).filter((s) => s.module === p.module && "value" in s).map((s) => [s.key, s.value])));
        }
        const values = settings.get(p.module);
        if (values.has(p.key)) out.set(key, { value: values.get(p.key) });
      }
    } catch { /* not readable now (no Gamemaster tab for settings, compendium gone): not checked */ }
  }
  return out;
}

const short = (v) => {
  if (v === undefined || v === null) return "(none)";
  const text = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};
const ago = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** Who changed it last and when, if Foundry recorded it after the read. */
function byWhom(world, stats, since) {
  const when = Number(stats?.modifiedTime);
  if (!when || when < since) return "";
  const who = stats.lastModifiedBy ? world.users?.get(stats.lastModifiedBy)?.name ?? stats.lastModifiedBy : null;
  return `, last changed${who ? ` by ${who}` : ""} at ${new Date(when).toISOString().slice(11, 19)} UTC`;
}

/** The refusal text: per document, what changed (field: before -> now), at most MAX_SHOWN lines in all. */
export function describeStale(world, stale, { now = Date.now(), tool } = {}) {
  let shown = 0;
  let hidden = 0;
  const lines = [];
  for (const s of stale) {
    const name = (s.now ?? s.before)?.name;
    lines.push(`- ${s.key}${name ? ` "${name}"` : ""} (read ${ago(now - s.at)} ago${byWhom(world, s.stats, s.at)}):`);
    if (s.gone) { lines.push("    deleted since"); continue; }
    if (!s.changes) { lines.push("    changed (too large to list the fields)"); continue; }
    for (const c of s.changes) {
      if (shown >= MAX_SHOWN) { hidden++; continue; }
      shown++;
      lines.push(`    ${c.path || "(whole)"}: ${short(c.before)} -> ${short(c.after)}`);
    }
  }
  if (hidden) lines.push(`  ... and ${hidden} more change(s)`);
  const what = stale.length === 1 ? "the document has" : `${stale.length} documents have`;
  return [
    `Refused${tool ? ` (${tool})` : ""}: ${what} changed since you read it in this session (not by this session's own changes), so nothing was written:`,
    ...lines,
    "Read it again (actor_get, journal_get, get...) and decide on the current state. force: true writes anyway, only when the user wants that.",
  ].join("\n");
}

const hash = (json) => createHash("sha256").update(json).digest("base64");

/** Leave out what cannot be resolved: the tool reports that itself. */
const attempt = (fn) => { try { return (fn() ?? []).filter(Boolean); } catch { return []; } };

/* ---------- which documents a tool reads or writes ---------- */

const idOf = (world, type, ref) => resolve(docs(world, type), ref, type.toLowerCase())._id;
const actorKey = (world, ref) => `Actor.${idOf(world, "Actor", ref)}`;
const journalKey = (world, ref) => `JournalEntry.${idOf(world, "JournalEntry", ref)}`;
const sceneKey = (world, ref) => `Scene.${idOf(world, "Scene", ref)}`;
const macroKey = (world, ref) => `Macro.${idOf(world, "Macro", ref)}`;
const each = (refs, fn) => (refs ?? []).flatMap((ref) => attempt(() => [fn(ref)].flat()));

/** Objects placed on a scene (type as in scene_change: token, wall...), found the way the bridge finds them. */
function placed(world, sceneRef, type, refs) {
  const scene = resolve(docs(world, "Scene"), sceneRef, "scene");
  const kind = PLACEABLE[type];
  if (!kind) return [];
  return each(refs, (ref) => {
    const doc = findObject(scene, type, ref);
    return `Scene.${scene._id}.${kind.doc}.${doc._id ?? doc.id}`;
  });
}

/** A token's own actor data; a linked token's data is the world actor's. */
function tokenKeys(world, sceneRef, tokenRef) {
  const scene = resolve(docs(world, "Scene"), sceneRef, "scene");
  const token = findObject(scene, "token", tokenRef);
  return [`Scene.${scene._id}.Token.${token._id ?? token.id}#actor`, ...(token.actorLink && token.actorId ? [`Actor.${token.actorId}`] : [])];
}

/** Active Effects tools: actor (and its item), or scene + token. */
function effectKeys(world, a) {
  if (a.scene || a.token) return tokenKeys(world, a.scene, a.token);
  const actor = resolve(docs(world, "Actor"), a.actor, "actor");
  if (a.item === undefined) return [`Actor.${actor._id}`];
  return [`Actor.${actor._id}.Item.${resolve(actor.items ?? [], a.item, "item")._id}`];
}

/** Without a combat named, the bridge takes the one the Gamemaster views, which only the browser knows: then
 *  every combat this session has read is checked. */
const combatKeys = (world, a, known) => (a.combat ? [`Combat.${idOf(world, "Combat", a.combat)}`] : known.filter((k) => k.startsWith("Combat.")));

const packEntries = (world, packRef, refs) => {
  const pack = findPack(world, packRef);
  return each(refs, (ref) => `Compendium.${pack.id}.${pack.type}.${entryId(pack, ref)}`);
};

function getKeys(world, a) {
  if (a.uuid) return [a.uuid];
  if (a.pack) return packEntries(world, a.pack, [a.id ?? a.name]);
  if (a.type) return [`${a.type}.${idOf(world, a.type, a.id ?? a.name)}`];
  return [];
}

/** Read tools whose result is a document's content: (world, args, result) -> keys, or {key, value} when the
 *  result itself is the baseline. Lists and searches are not reads of a document. */
export const READS = {
  actor_get: (world, a) => {
    const actor = resolve(docs(world, "Actor"), a.actor, "actor");
    return [a.itemId ? `Actor.${actor._id}.Item.${resolve(actor.items ?? [], a.itemId, "item")._id}` : `Actor.${actor._id}`];
  },
  journal_get: (world, a) => {
    const journal = resolve(docs(world, "JournalEntry"), a.journal, "journal");
    return [a.page ? `JournalEntry.${journal._id}.JournalEntryPage.${resolve(journal.pages ?? [], a.page, "page")._id}` : `JournalEntry.${journal._id}`];
  },
  get: getKeys,
  scene_get: (world, a) => [sceneKey(world, a.scene)],
  combat_get: (world, a, value) => (value?.id ? [`Combat.${value.id}`] : []),
  macro_get: (world, a) => [macroKey(world, a.macro)],
  effect_list: effectKeys,
  token_actor_get: (world, a) => tokenKeys(world, a.scene, a.token),
  status_list: (world, a) => (a.token ? tokenKeys(world, a.scene, a.token) : a.actor ? [actorKey(world, a.actor)] : []),
  prototype_token_get: (world, a) => [actorKey(world, a.actor)],
  scene_contents: (world, a, value) => {
    if (!a.type || !PLACEABLE[a.type] || !Array.isArray(value?.items)) return [];
    const scene = sceneKey(world, a.scene);
    return value.items.map((row) => row?.id && `${scene}.${PLACEABLE[a.type].doc}.${row.id}`);
  },
  region_behaviors: (world, a, value) => {
    const scene = sceneKey(world, a.scene);
    return (value?.regions ?? []).map((r) => r?.id && `${scene}.Region.${r.id}`);
  },
  chat_read: (world, a, value) => (value?.messages ?? []).map((m) => m?.id && `ChatMessage.${m.id}`),
  // the values as shown are the baseline (no second request); a long list of everything is not kept
  settings_list: (world, a, value) => (Array.isArray(value?.settings) && value.settings.length <= 50
    ? value.settings.filter((s) => s && "value" in s).map((s) => ({ key: `Setting.${s.module}.${s.key}`, value: s.value })) : []),
};

/** Change tools that work on existing documents: (world, args, keys with a baseline) -> keys of the documents. */
export const WRITES = {
  ...Object.fromEntries(["journal_update", "journal_move", "journal_ownership", "journal_delete"].map((n) => [n, (world, a) => [journalKey(world, a.journal)]])),
  ...Object.fromEntries(["actor_update", "actor_items", "actor_move", "actor_ownership", "actor_delete"].map((n) => [n, (world, a) => [actorKey(world, a.actor)]])),
  ...Object.fromEntries(["doc_update", "doc_move", "doc_delete"].map((n) => [n, (world, a) => [`${a.type}.${idOf(world, a.type, a.doc)}`]])),
  bulk_update: (world, a) => (a.updates ? each(a.updates, (u) => `${a.type}.${idOf(world, a.type, u.doc)}`) : selection(world, a.type, a).map((d) => `${a.type}.${d._id}`)),
  bulk_delete: (world, a) => selection(world, a.type, a).map((d) => `${a.type}.${d._id}`),
  macro_update: (world, a) => each([a.macro, ...(a.macros ?? [])].filter(Boolean), (ref) => macroKey(world, ref)),
  macro_delete: (world, a) => [macroKey(world, a.macro)],
  pack_update: (world, a) => packEntries(world, a.pack, (a.updates ?? []).map((u) => u.entry)),
  pack_delete_entries: (world, a) => packEntries(world, a.pack, a.entries),
  pack_move_entries: (world, a) => packEntries(world, a.pack, a.entries),
  scene_set: (world, a) => each([a.scene, ...(a.scenes ?? [])].filter(Boolean), (ref) => sceneKey(world, ref)),
  ...Object.fromEntries(["scene_level_add", "scene_level_delete", "scene_level_reorder"].map((n) => [n, (world, a) => [sceneKey(world, a.scene)]])),
  scene_change: (world, a) => placed(world, a.scene, a.type, a.updates ? a.updates.map((u) => u?.ref) : a.objects),
  scene_door: (world, a, known) => (a.all ? known.filter((k) => k.startsWith(`${sceneKey(world, a.scene)}.Wall.`)) : placed(world, a.scene, "wall", a.walls)),
  scene_remove: (world, a) => placed(world, a.scene, a.type, a.objects),
  ...Object.fromEntries(["region_behavior_add", "region_behavior_change", "region_behavior_enable", "region_behavior_delete", "region_shapes"]
    .map((n) => [n, (world, a) => placed(world, a.scene, "region", [a.region])])),
  token_actor: (world, a) => placed(world, a.scene, "token", [a.token]),
  token_status: (world, a) => [...each(a.tokens, (t) => tokenKeys(world, a.scene, t)), ...each(a.actors, (r) => actorKey(world, r))],
  actor_status: (world, a) => [...each(a.tokens, (t) => tokenKeys(world, a.scene, t)), ...each(a.actors, (r) => actorKey(world, r))],
  prototype_token_change: (world, a) => each(a.actors, (r) => actorKey(world, r)),
  ...Object.fromEntries(["effect_create", "effect_update", "effect_toggle", "effect_delete"].map((n) => [n, effectKeys])),
  token_actor_update: (world, a) => each(a.tokens, (t) => tokenKeys(world, a.scene, t)),
  token_items: (world, a) => tokenKeys(world, a.scene, a.token),
  ...Object.fromEntries(["combat_add", "combat_remove", "combat_initiative", "combat_turn", "combat_combatant", "combat_goto", "combat_switch",
    "combat_group", "combat_add_actor", "combat_edit_combatant", "combat_end"].map((n) => [n, combatKeys])),
  chat_edit: (world, a) => [`ChatMessage.${uuidTail(a.id)}`],
  chat_delete: (world, a) => each(a.ids, (id) => `ChatMessage.${uuidTail(id)}`),
  settings_set: (world, a) => (a.changes ?? [{ module: a.module, key: a.key }]).map((c) => c?.module && c.key && `Setting.${c.module}.${c.key}`),
};

/** Change tools that do not take part, and why. */
export const EXEMPT = {
  ...Object.fromEntries(["journal_create", "actor_create", "actor_import", "doc_create", "doc_duplicate", "combat_create", "macro_create",
    "pack_create", "pack_add", "pack_import", "adventure_import", "macro_import", "token_place", "scene_add"]
    .map((n) => [n, "makes new documents (a copy is new too): there is nothing read to compare"])),
  ...Object.fromEntries(["chat_send", "chat_roll", "roll_request", "sheet_roll", "sheet_followup"].map((n) => [n, "posts a new chat message or roll"])),
  sheet_damage: "applies damage by the game system's rules to the targets as they are at that moment; its force already means \"apply again\"",
  table_show_journal: "only shows a journal (grant adds read permission); its force already means \"show without permission\"",
  undo: "the undo journal checks itself whether somebody changed the documents since (its force overwrites); afterwards the baselines are brought up to date",
  ...Object.fromEntries(["files_download", "files_upload", "files_mkdir", "world_pull", "world_push", "chat_export", "devwatch_snapshot"]
    .map((n) => [n, "files and copies on this PC or the server, not world documents"])),
  chat_clear: "clears the log by time, not messages read one by one",
  modules_set: "switches modules on or off: the request itself is the whole state, and the Gamemaster's dialog shows the current one",
  time_set: "the world clock runs on during play and advance is relative",
  ...Object.fromEntries(["scene_activate", "scene_preload", "scene_fog_reset", "target_tokens", "table_draw", "table_reset", "table_sound",
    "table_show_image", "table_pause", "table_ping", "cards_move"].map((n) => [n, "an action at the table, not an edit of values that were read"])),
  macro_hotbar: "the executing Gamemaster's own hotbar (a user, not a document read here)",
  actions_run: "actions of other modules: only the module knows what they touch",
  ...Object.fromEntries(["pack_delete", "pack_rename", "pack_lock", "pack_move", "pack_folder"].map((n) => [n, "compendium settings and folders, not documents read with get"])),
};

/** Add force to the input of every tool that takes part (once, at start). */
export function withForce(tools) {
  for (const tool of tools) {
    if (!WRITES[tool.name]) continue;
    const props = tool.input?.properties;
    if (!props) continue;
    if (props.force && props.force !== FORCE) throw new Error(`${tool.name} has a "force" of its own: it cannot take part in the read-before-write check`);
    props.force = FORCE;
  }
  return tools;
}

/* ---------- the baselines of one session ---------- */

export class StaleCheck {
  #seen = new Map(); // key -> {value | hash, size, at, stats}; Map order = least recently used first
  #chars = 0;
  #undoKeys = new Map(); // undoId -> keys the change worked on (bridge changes record no documents)

  constructor({ maxEntries = MAX_ENTRIES, maxChars = MAX_CHARS, maxKept = MAX_KEPT, now = () => Date.now() } = {}) {
    Object.assign(this, { maxEntries, maxChars, maxKept, now });
  }

  get size() { return this.#seen.size; }
  keys() { return [...this.#seen.keys()]; }
  has(key) { return this.#seen.has(key); }

  /** Keep what a key looks like now (undefined = gone: drop it). */
  remember(key, { value, stats } = {}) {
    this.forget(key);
    if (value === undefined) return;
    const json = JSON.stringify(value) ?? "null";
    const entry = json.length > this.maxKept ? { hash: hash(json), size: 64 } : { value, size: json.length };
    this.#seen.set(key, { ...entry, at: this.now(), stats });
    this.#chars += entry.size;
    for (const [old, e] of this.#seen) {
      if (this.#seen.size <= this.maxEntries && this.#chars <= this.maxChars) break;
      this.#seen.delete(old);
      this.#chars -= e.size;
    }
  }

  forget(key) {
    const e = this.#seen.get(key);
    if (!e) return;
    this.#seen.delete(key);
    this.#chars -= e.size;
  }

  /** Baselines that a change of these keys concerns. */
  concerned(targets) {
    return this.keys().filter((k) => targets.some((t) => related(k, t)));
  }

  /** The documents read in this session that differ now: [{key, at, before, now, changes | gone, stats}]. */
  async check(world, targets) {
    const keys = this.concerned(targets);
    if (!keys.length) return [];
    const current = await fetchCurrent(world, keys);
    const out = [];
    for (const key of keys) {
      const seen = this.#seen.get(key);
      const now = current.get(key);
      if (!seen || !now) continue;
      // used again: the least recently used baselines go first
      this.#seen.delete(key);
      this.#seen.set(key, seen);
      if (now.value === undefined) { out.push({ key, at: seen.at, before: seen.value, gone: true, stats: now.stats }); continue; }
      if (seen.hash) {
        if (hash(JSON.stringify(now.value) ?? "null") !== seen.hash) out.push({ key, at: seen.at, now: now.value, stats: now.stats });
        continue;
      }
      const changes = diff(seen.value, now.value);
      if (changes.length) out.push({ key, at: seen.at, before: seen.value, now: now.value, changes, stats: now.stats });
    }
    return out;
  }

  /** After a read: keep what was read. */
  async read(world, entries) {
    const given = entries.filter((e) => typeof e === "object");
    for (const e of given) this.remember(e.key, { value: e.value });
    const keys = [...new Set(entries.filter((e) => typeof e === "string"))];
    if (!keys.length) return;
    const current = await fetchCurrent(world, keys);
    for (const key of keys) if (current.has(key)) this.remember(key, current.get(key));
  }

  /** After an own change: the baselines it concerns become what is there now. */
  async refresh(world, targets) {
    const keys = this.concerned(targets);
    if (!keys.length) return;
    const current = await fetchCurrent(world, keys);
    for (const key of keys) {
      if (current.has(key)) this.remember(key, current.get(key));
      else this.forget(key); // cannot be read now: better no baseline than a wrong one
    }
  }

  #noteUndo(undoId, keys) {
    if (!undoId) return;
    this.#undoKeys.set(undoId, keys);
    for (const old of this.#undoKeys.keys()) {
      if (this.#undoKeys.size <= MAX_UNDO) break;
      this.#undoKeys.delete(old);
    }
  }

  /** The documents an earlier change through this server worked on. */
  #undoTargets(entry) {
    if (!entry) return [];
    return [
      ...(this.#undoKeys.get(entry.id) ?? []),
      ...(entry.targets ?? []).map((t) => `${t.type}.${t.id}`),
      ...(entry.config?.changes ?? []).map((c) => `Setting.${c.module}.${c.key}`),
    ];
  }

  /** The tool, with this check around it (the same tool when it does not take part). */
  guard(tool) {
    const reads = READS[tool.name];
    const writes = WRITES[tool.name];
    const self = this;
    if (reads && !tool.write) {
      return {
        ...tool,
        async run(world, a) {
          const value = await tool.run(world, a);
          try { await self.read(world, attempt(() => reads(world, a, value))); } catch { /* no baseline */ }
          return value;
        },
      };
    }
    if (tool.name === "undo") {
      return {
        ...tool,
        async run(world, a) {
          let entry = null;
          try { entry = undoEntry(world.writer.history.list(world.writer.scope), a.id); } catch { /* none */ }
          const value = await tool.run(world, a);
          if (!a.dryRun) await self.#afterWrite(world, self.#undoTargets(entry), value);
          return value;
        },
      };
    }
    if (!writes) return tool;
    return {
      ...tool,
      async run(world, a) {
        const { force, ...args } = a;
        const targets = attempt(() => writes(world, args, self.keys()));
        const stale = force ? [] : await self.check(world, targets);
        const refusal = stale.length ? describeStale(world, stale, { now: self.now(), tool: tool.name }) : null;
        if (refusal && !args.dryRun) throw new StaleError(refusal);
        const value = await tool.run(world, args);
        if (refusal) return isPlain(value) ? { ...value, wouldBeRefused: refusal } : value;
        if (!args.dryRun) await self.#afterWrite(world, targets, value);
        return value;
      },
    };
  }

  async #afterWrite(world, targets, value) {
    // the documents the engine reports as changed (a change can reach further than its arguments say)
    const changed = (Array.isArray(value?.changes) ? value.changes : []).filter((c) => c?.document && c?.id).map((c) => `${c.document}.${c.id}`);
    const keys = [...new Set([...targets, ...changed])];
    this.#noteUndo(value?.undoId, keys);
    try { await this.refresh(world, keys); } catch { /* the next check reads again */ }
  }
}
