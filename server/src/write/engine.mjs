// Every change goes through here: check it is allowed, keep what was there, execute (directly, or in a
// Gamemaster's tab through the bridge module), read back, report what really changed.
import { areaOfType, editStates } from "../../../scripts/areas.mjs";
import { applyOps, diff, differences, rootKey, rootOf, same, undoOps, randomId } from "./diff.mjs";
import { isSecretSetting } from "../redact.mjs";
import { ownershipByName } from "../tools.mjs";
import { prune } from "../text.mjs";
import { activeMarkup, activeRefusal, externalAddresses, isBulk, playersSee } from "../../../scripts/guard.mjs";
import { whyNoEdits, freshState, readableSettings } from "../access.mjs";
import { addedMacroLinks } from "../journal-links.mjs";
import { parseKey, embedded } from "../doc-keys.mjs";
import { toolCall } from "../call-context.mjs";
import { allText, macroLinks, missingMacros, scanContent, linkedResult, MACRO_LINK_RULE, UNSCANNED } from "../../../scripts/macro-links.mjs";

export class WriteError extends Error {}


const HELD = ["pages", "items", "effects", "results", "sounds", "cards", "tokens", "walls", "lights", "tiles", "notes", "drawings", "regions", "levels", "combatants"];

/** What goes with a deleted document: how many of each, and the first names. */
function contents(doc) {
  const found = HELD.filter((k) => Array.isArray(doc?.[k]) && doc[k].length).map((k) => {
    const names = doc[k].map((e) => e.name).filter(Boolean);
    return [k, { count: doc[k].length, ...(names.length ? { names: names.slice(0, 10) } : {}) }];
  });
  return found.length ? { contains: Object.fromEntries(found) } : {};
}

const MODULE_ID = "moinens-mcp";
const UPDATE = "update the \"Moinens MCP Bridge\" module in this world to version 0.9.0 or newer and reload the Gamemaster tab";

/** Additions to requests an older bridge already knows: it would drop them without a word. */
const NEWER = {
  combat_create: (d) => d.initiative || d.start,
  table_show_journal: (d) => d.grant,
  scene_place_update: (d) => d.animate,
  macro_create: (d) => d.folder !== undefined,
  macro_update: (d) => d.folder !== undefined || d.ids,
  pack_create: (d) => d.folder !== undefined,
  pack_add: (d) => d.newFolder,
  "scene.update": (d) => d.scenes,
  scene_status: (d) => d.actors,
  confirm: (d) => d.ops?.some((op) => op.activate || op.token),
  write: (d) => d.ops?.some((op) => op.activate || op.token),
};

/** A real bridge says its version in the ping; one that says no `features` predates the additions. */
function assertKnows(gm, data) {
  if (gm.version !== undefined && !(gm.features >= 1) && NEWER[data.kind]?.(data)) throw new WriteError(UPDATE);
}
const REDACTED = "[REDACTED]";
const holdsText = (v) => (typeof v === "string" ? v !== "" : !!v && typeof v === "object" && Object.values(v).some(holdsText));
const QUERY = `${MODULE_ID}.call`;
const ROOT_TYPES = ["Folder", "Actor", "JournalEntry", "Item", "RollTable", "Playlist", "Cards", "Scene"];
// these need the running game (system data models, client-side rules): only a Gamemaster tab writes them
const TAB_TYPES = ["Actor", "Item", "Cards", "Scene"];

const NO_TAB = "no Gamemaster browser tab with the Moinens MCP Bridge module answered. Open the world as GM (and check the module's \"allowed accounts\" setting)";

/** The change an undo takes back: the one with this id, else the latest that can be. One whose answer never
 *  came (or that cannot be undone) has no undo data and must not stand in the way of older ones.
 *  Shared with permissions.mjs, so that what is checked is what gets undone. */
export const undoEntry = (entries, id) => (id ? entries.find((e) => e.id === id)
  : entries.find((e) => !e.undone && !e.undoes && (e.config || e.targets.length || e.custom?.undo)));

/** The refusal of an undo whose documents were changed since. Each conflict names the later change made through
 *  this server that touched it (undo that one first), or says that it was changed outside this server.
 *  `conflicts`: [{text, ref}]; `touches(laterEntry, ref)`. */
export function undoConflict(entries, entry, conflicts, touches) {
  const at = entries.findIndex((e) => e.id === entry.id);
  const later = (at < 0 ? [] : entries.slice(0, at)).filter((e) => !e.undone && !e.undoes);
  const own = [];
  const other = [];
  for (const c of conflicts) {
    const by = later.find((e) => touches(e, c.ref));
    if (by) own.push(`${c.text}: by a later change made through this server, undoId ${by.id} (${by.tool}${by.title ? ` ${by.title}` : ""}, ${String(by.time ?? "").slice(11, 19)} UTC)`);
    else other.push(c.text);
  }
  const ids = [...new Set(own.map((t) => / undoId (\S+) /.exec(t)[1]))];
  return [
    `not undone (${entry.id}):`,
    ...own.map((t) => `- ${t}`),
    ...(other.length ? [`- somebody changed it since, outside this server (in Foundry or another program): ${other.join("; ")}`] : []),
    ids.length ? `Undo ${ids.map((id) => `"${id}"`).join(", then ")} first (undo {id}), or pass force: true to overwrite.` : "Pass force: true to overwrite.",
  ].join("\n");
}

const targetsRef = (e, ref) => (e.targets ?? []).some((t) => `${t.type}.${t.id}` === ref);
const settingRef = (e, ref) => (e.config?.changes ?? []).some((c) => `${c.module}.${c.key}` === ref);

export class Writer {
  #queue = Promise.resolve();

  constructor(world, { history, config, timeouts = {} }) {
    this.world = world;
    this.history = history;
    this.config = config;
    this.timeouts = { ping: 4000, write: 30_000, ...timeouts };
  }

  get scope() {
    // the connection can drop while a change is under way, and what became of it still has to be recorded
    return `${this.config.name}--${this.world.info?.world.id ?? this.world.worldId}`;
  }

  async assertAllowed() {
    // the copy of the world is dropped when Foundry asks its clients to reload (after a module switch),
    // possibly while this change was waiting for its turn
    if (!this.world.info) await this.world.sync();
    // read-only by configuration: the setting is not even read
    const why = whyNoEdits(this.world, this.config.readOnly || await this.world.setting(`${MODULE_ID}.allowEdits`) === true, this.config);
    if (why) throw new WriteError(why);
  }

  /** The GM user whose tab will execute, or null. Each candidate is pinged: "online" does not mean a tab is open. */
  async executor() {
    const candidates = [...this.world.users.values()].filter((u) => u.role >= 3 && u.active)
      .sort((a, b) => b.role - a.role || a.id.localeCompare(b.id));
    let refused = null;
    for (const user of candidates) {
      try {
        const pong = await this.world.query(user.id, QUERY, { kind: "ping" }, this.timeouts.ping);
        return { userId: user.id, ...pong };
      } catch (e) {
        if (e.code === "rejected") refused = e.message;
        else if (e.code !== "no-answer") throw e;
      }
    }
    if (refused) throw new WriteError(`the bridge refused: ${refused}`);
    return null;
  }

  async schema(type, subtype) {
    const gm = await this.executor();
    if (!gm) throw new WriteError(`${NO_TAB}. Without it use "describe" (fields inferred from existing data).`);
    return this.world.query(gm.userId, QUERY, { kind: "schema", type, subtype }, this.timeouts.write);
  }

  async #snapshot(refs) {
    const docs = new Map(refs.map((r) => [rootKey(r), null]));
    for (const type of ROOT_TYPES) {
      const ids = refs.filter((r) => r.type === type).map((r) => r.id);
      for (const doc of await this.world.raw(type, ids)) docs.set(`${type}.${doc._id}`, doc);
    }
    return docs;
  }

  #report(before, after) {
    const changes = [];
    for (const [key, old] of before) {
      const now = after.get(key);
      if (same(old, now)) continue;
      const [type, id] = key.split(".");
      const name = (now ?? old).name;
      if (!old || !now) changes.push({ document: type, id, name, change: old ? "deleted" : "created" });
      else changes.push({ document: type, id, name, change: "updated", fields: diff(old, now).map((f) => this.#field(f)) });
    }
    return changes;
  }

  #field({ path, before, after }) {
    // permissions read as user names and level words
    const owner = /^(.*\bownership)(?:\.([^.]+))?$/.exec(path);
    if (owner) {
      const [, head, id] = owner;
      const value = (v) => (v === undefined || v === null ? v : id ? ownershipByName(this.world, { [id]: v })[this.#userName(id)] : ownershipByName(this.world, v));
      return { path: id ? `${head}.${this.#userName(id)}` : head, before: value(before), after: value(after) };
    }
    return { path, before: this.#shown(path, before), after: this.#shown(path, after) };
  }

  #userName(id) {
    return id === "default" ? id : this.world.users.get(id)?.name ?? id;
  }

  /** A preview also shows what a new document would hold and what goes with a deleted one. */
  #preview(before, after) {
    return this.#report(before, after).map((c) => {
      const key = `${c.document}.${c.id}`;
      if (c.change === "created") return { ...c, data: prune(after.get(key), { maxString: 200, maxArray: 10, maxDepth: 5 }) };
      return c.change === "deleted" ? { ...c, ...contents(before.get(key)) } : c;
    });
  }

  /** A value of a report, hidden when its path names a credential: the outgoing filter only sees "before", "after"... */
  #shown(path, value) {
    const keys = path.split(".").filter(Boolean);
    let out = this.world.redactor.data(keys.reduceRight((inner, key) => ({ [key]: inner }), value));
    for (const key of keys) out = out?.[key];
    return out;
  }

  #serial(job) {
    const next = this.#queue.then(job);
    this.#queue = next.catch(() => {});
    return next;
  }

  /** Module settings (read): only the Gamemaster's browser knows the definitions. */
  async settings(query) {
    const gm = await this.executor();
    if (!gm) throw new WriteError(`settings can only be read while the world runs in a browser: ${NO_TAB}`);
    // modules whose options the Gamemaster does not let be read stay out (the bridge leaves them out too)
    const found = readableSettings(await freshState(this.world), await this.#bridge(gm, { kind: "settings", ...query }));
    for (const s of found.settings ?? []) {
      if (!isSecretSetting(`${s.module}.${s.key}`)) continue;
      // a key of the setting's own list of choices is part of its definition, not a credential
      const choices = new Set(Array.isArray(s.choices) ? s.choices.map(String) : Object.keys(s.choices ?? {}));
      for (const field of ["value", "default"]) s[field] = this.#hide(s[field], choices);
    }
    return found;
  }

  /** Every string inside the value of a credential setting, keys of the structure kept. */
  #hide(value, choices) {
    if (Array.isArray(value)) return value.map((v) => this.#hide(v, choices));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.#hide(v, choices)]));
    if (typeof value !== "string" || !value || choices.has(value)) return value;
    this.world.redactor.addSecret(value);
    return REDACTED;
  }

  async #bridge(gm, data, timeout = this.timeouts.write) {
    assertKnows(gm, data);
    try {
      return await this.world.query(gm.userId, QUERY, data, timeout);
    } catch (e) {
      if (/unknown request/.test(e.message)) throw new WriteError(UPDATE);
      throw e;
    }
  }

  /** A question for an extension of the bridge ({kind, ...}). */
  async ask(data) {
    const gm = await this.executor();
    if (!gm) throw new WriteError(`this needs the world running in a browser: ${NO_TAB}`);
    return this.#bridge(gm, data);
  }

  /** A change made by an extension of the bridge, recorded for undo. With confirm: true the handler
   *  asks the Gamemaster, so the wait is longer. With dryRun the handler must write nothing. */
  act({ tool, title, data, confirm = false }) {
    // the tool call this request belongs to (its arguments name the documents it edits), read before the queue
    const call = toolCall.getStore();
    return this.#serial(() => this.#act({ tool, title, data, confirm, call: call?.tool === tool ? call : null }));
  }

  async #act({ tool, title, data, confirm, undoes, call = null }) {
    await this.assertAllowed();
    // the same rule as for #run, on everything the request would write: an undo restores what was there
    const { macroLinked, targets } = undoes ? { macroLinked: [] } : await this.#requestLinks(data, tool, call);
    confirm ||= macroLinked.length > 0;
    const gm = await this.executor();
    if (!gm) throw new WriteError(`this needs the world running in a browser: ${NO_TAB}`);
    if (!gm.allowEdits) throw new WriteError("edits are switched off in this world (module setting)");
    const id = this.history.newId();
    const confirmMs = this.config.confirmSeconds * 1000;
    // restores and linkTargets: set here only, never taken from the tool's arguments; the bridge leaves restored text
    // unchecked and reads the targets itself for links already stored there
    const request = { ...data, restores: !!undoes, linkTargets: targets?.uuids ?? [], requestId: id, ...(confirm ? { confirmMs } : {}) };
    // a handler's own preview says whether it would ask; macro links always make the bridge ask
    if (data.dryRun) return { dryRun: true, nothingWritten: true, gamemasterAsked: !!confirm, ...(await this.#bridge(gm, request)), ...(macroLinked.length ? { gamemasterAsked: true } : {}), ...linkedResult(macroLinked) };
    const entry = { id, time: new Date().toISOString(), tool, title, status: "pending", targets: [], ...(undoes ? { undoes } : {}) };
    this.history.save(this.scope, entry);
    let answer;
    try {
      answer = await this.#bridge(gm, request, confirm ? confirmMs + 15_000 : this.timeouts.write);
    } catch (e) {
      if (e.code !== "no-answer" && e.code !== "unreachable") {
        this.history.remove(this.scope, id);
        throw new WriteError(e.message);
      }
      this.history.save(this.scope, { ...entry, status: "unknown" });
      throw new WriteError(`${e.message}. It may still happen, check before retrying.`);
    }
    this.history.save(this.scope, { ...entry, status: "done", custom: { undo: answer?.undo ?? null } });
    return { ok: true, ...(answer?.undo ? { undoId: id } : undoes ? {} : { note: "this cannot be undone" }), ...answer?.result, ...linkedResult(macroLinked) };
  }

  /** An extension request (Writer.act): active markup anywhere in what it sends is refused, and its macro links obey
   *  the rule of #run. A link already stored in the documents the tool call edits (targets, same macro and label) is
   *  not new; without targets every macro link in the request counts as new. Kinds in UNSCANNED (chat, macros) have
   *  rules of their own. The bridge checks the same again (scripts/bridge.mjs, content-check.mjs requestLinks).
   *  -> {macroLinked, targets}: the new links, and the targets read (only when the request holds links). */
  async #requestLinks(data, tool, call) {
    if (Object.hasOwn(UNSCANNED, data?.kind)) return { macroLinked: [] };
    const scanned = scanContent([{ type: data.kind, name: "", data }], (id) => this.world.packs?.get(id)?.type);
    if (scanned.active) throw new WriteError(activeRefusal(tool ?? data.kind, scanned.active.what));
    if (!scanned.links.length) return { macroLinked: [] };
    const targets = await this.#linkTargets(call);
    const op = { action: "create", type: data.kind, id: "", data };
    return { macroLinked: await this.#checkLinks(addedMacroLinks(this.world, [op], new Map(targets ? [[rootKey(rootOf(op)), targets.docs]] : []))), targets };
  }

  /** The existing documents a tool call edits ({uuids, docs}, as stored now), or null when they are not known or one
   *  of them cannot be read: then every macro link of the request is new (asked). Routes without targets: NO_TARGETS
   *  of macro-link-routes.mjs. */
  async #linkTargets(call) {
    let keys = [];
    try { keys = call?.targets() ?? []; } catch { /* not known: asked */ }
    const uuids = [...new Set(keys.map((k) => String(k).split("#")[0]))];
    if (!uuids.length) return null;
    const docs = [];
    for (const uuid of uuids) {
      const doc = await this.#stored(uuid);
      if (!doc) return null;
      docs.push(doc);
    }
    return { uuids, docs };
  }

  /** The stored document a uuid names, embedded ones included ("Scene.s.Note.n", "Compendium.p.q.Actor.a.Item.i"),
   *  or null. A compendium uuid of the old form (Compendium.p.q.id) is read too. */
  async #stored(uuid) {
    const parts = String(uuid).split(".");
    if (parts[0] === "Compendium" && parts.length === 4) parts.splice(3, 0, this.world.packs?.get(`${parts[1]}.${parts[2]}`)?.type);
    if (parts.length < 2 || parts.length % 2 !== (parts[0] === "Compendium" ? 1 : 0) || parts.some((p) => !p)) return null;
    try {
      const key = parseKey(parts.join("."));
      if (key.kind === "setting") return null;
      if (key.kind === "pack" && this.world.packs?.get(key.pack)?.type !== key.type) return null;
      const [root] = key.kind === "pack" ? [await this.world.packDocument(key.pack, key.id)] : await this.world.raw(key.type, [key.id]);
      return embedded(root, key.chain) ?? null;
    } catch {
      return null;
    }
  }

  /** Change module settings and switch modules, one change at a time, confirmed in Foundry. */
  configure(request) {
    return this.#serial(() => this.#configure(request));
  }

  async #configure({ tool, changes = [], modules = {}, dryRun = false, undoes, expect, force = false }) {
    await this.assertAllowed();
    const gm = await this.executor();
    if (!gm) throw new WriteError(`settings can only be changed while the world runs in a browser: ${NO_TAB}`);
    if (!gm.allowEdits) throw new WriteError("edits are switched off in this world (module setting)");
    for (const c of changes) {
      if (JSON.stringify(c.value)?.includes(REDACTED)) throw new WriteError(`${c.module}.${c.key}: a filtered value cannot be written back`);
    }
    const plan = await this.#bridge(gm, { kind: "configure", changes, modules, dryRun: true, requestId: randomId() });
    for (const c of plan.changes) {
      const name = `${c.module}.${c.key}`;
      // never write credentials, nor values that hold some: a filtered copy would destroy them
      if ((isSecretSetting(name) && holdsText(c.before)) || !same(this.world.redactor.data({ v: c.before }).v, c.before)) {
        throw new WriteError(`${name} holds a credential and is changed by hand`);
      }
    }
    if (expect && !force) {
      const moved = plan.changes.filter((c) => !same(c.before, expect.get(`${c.module}.${c.key}`))).map((c) => `${c.module}.${c.key}`);
      if (moved.length) throw new WriteError(undoConflict(this.history.list(this.scope), { id: undoes }, moved.map((m) => ({ text: `${m} was changed since`, ref: m })), settingRef));
    }
    const summary = {
      changes: plan.changes, enabled: plan.enabled, disabled: plan.disabled,
      ...(plan.enabled.length || plan.disabled.length || plan.changes.some((c) => c.requiresReload) ? { reload: "browser tabs have to be reloaded (F5) for this to take effect" } : {}),
    };
    const nothing = !plan.changes.length && !plan.enabled.length && !plan.disabled.length;
    if (dryRun) return { dryRun: true, nothingWritten: true, gamemasterAsked: !nothing, ...summary };
    if (nothing) return { ok: true, note: "nothing needed to change" };

    const entry = {
      id: this.history.newId(), time: new Date().toISOString(), tool, status: "pending", targets: [], config: plan,
      title: [...plan.changes.map((c) => `${c.module}.${c.key}`), ...plan.enabled.map((m) => `+${m}`), ...plan.disabled.map((m) => `-${m}`)].join(", "),
      ...(undoes ? { undoes } : {}),
    };
    this.history.save(this.scope, entry);
    const confirmMs = this.config.confirmSeconds * 1000;
    try {
      await this.world.query(gm.userId, QUERY, { kind: "configure", changes, modules, confirmMs, requestId: entry.id }, confirmMs + 15_000);
    } catch (e) {
      const unknown = e.code === "no-answer" || e.code === "unreachable";
      const partial = /applied before the failure: (?!none)/.test(e.message);
      if (!unknown && !partial) {
        this.history.remove(this.scope, entry.id);
        throw new WriteError(`nothing was changed: ${e.message}`);
      }
      this.history.save(this.scope, { ...entry, status: unknown ? "unknown" : "partial" });
      throw new WriteError(`${e.message}. It may have been applied, check settings_list before retrying (undo id ${entry.id}).`);
    }
    this.history.save(this.scope, { ...entry, status: "done" });
    return { ok: true, undoId: entry.id, ...summary };
  }

  /** Put settings and module switches back (runs inside the queue already). */
  async #undoConfig(entry, { force, dryRun }) {
    const { changes, enabled, disabled } = entry.config;
    const result = await this.#configure({
      tool: "undo", undoes: entry.id, dryRun, force,
      changes: changes.map((c) => ({ module: c.module, key: c.key, value: c.before })),
      modules: { enable: disabled, disable: enabled },
      expect: new Map(changes.map((c) => [`${c.module}.${c.key}`, c.after])),
    });
    if (!dryRun && result.ok) this.#markUndone(entry);
    return result;
  }

  /** Taking back an undo applies the earlier change again, so that one can be undone once more (and so on up). */
  #markUndone(entry) {
    const all = new Map(this.history.list(this.scope).map((e) => [e.id, e]));
    let undone = true;
    for (let e = all.get(entry.id) ?? entry; e; e = all.get(e.undoes), undone = !undone) this.history.save(this.scope, { ...e, undone });
  }

  /** One change at a time: the recorded before/after must belong to this change alone. A plan given as a
   *  function is also built inside the queue, so it never starts from what the previous change replaces. */
  run(plan) {
    return this.#serial(async () => {
      if (typeof plan !== "function") return this.#run(plan);
      await this.world.sync();
      return this.#run(await plan());
    });
  }

  async #run({ tool, title, ops, dryRun = false, extra = {}, undoes, confirm = false, watch = false, tab = false }) {
    await this.assertAllowed();
    if (!ops.length) throw new WriteError("nothing to change");
    // content taken from a compendium is new to the world: it is read here so that the same rules apply to it
    const scanned = await this.#withImported(ops);
    // the bridge refuses active markup (checkOp); journals are written without it, so the same rule is applied here
    for (const op of scanned) {
      const active = op.action !== "delete" && (!op.restore || op.imported) && activeMarkup(op.data);
      if (active) throw new WriteError(activeRefusal(op.imported ? `${op.type} "${op.data.name ?? op.id}" from ${op.imported}` : op.type, active));
    }
    // macros are code: only the macro_* requests of the bridge write them, each shown to the Gamemaster
    if (ops.some((op) => rootOf(op).type === "Macro" || op.type === "Macro")) throw new WriteError("macros are only written with macro_create, macro_update and macro_delete");
    const refs = [...new Map(ops.map((op) => [rootKey(rootOf(op)), rootOf(op)])).values()];
    const deletes = ops.some((op) => op.action === "delete");
    // a link that runs a macro when clicked: the macro must exist, the macros area be on, the Gamemaster confirm
    const macroLinked = await this.#macroLinks(scanned, refs);
    // Asked in Foundry: deletions, several documents at once, and (watch) what players would notice at once
    let ask = deletes || confirm || isBulk(ops) || ops.some((op) => op.activate) || macroLinked.length > 0;
    if (!ask && watch) {
      const now = await this.#snapshot(refs);
      const players = [...this.world.users.values()].filter((u) => !(u.role >= 3)).map((u) => u.id);
      ask = [now, applyOps(now, ops)].some((docs) => [...docs.values()].some((doc) => playersSee(doc, players)));
    }
    // a new address of another server is called by whoever views the document: the Gamemaster reads it first
    const external = ask ? [] : externalAddresses(ops.map((op) => op.data));
    if (external.length) {
      const known = new Set(externalAddresses([...(await this.#snapshot(refs)).values()]));
      ask = external.some((address) => !known.has(address));
    }
    let gm = null;
    // tab: the text needs the browser (Markdown is turned into HTML there)
    if ((ask && (!dryRun || deletes)) || tab || ops.some((op) => TAB_TYPES.includes(rootOf(op).type))) {
      gm = await this.executor();
      if (!gm) {
        throw new WriteError(deletes
          ? `deleting is blocked without a Gamemaster to confirm it: ${NO_TAB}`
          : ask ? `this change has to be confirmed by a Gamemaster: ${NO_TAB}`
            : `${[...new Set(refs.map((r) => r.type))].join(", ")} documents can only be changed while the game system is running: ${NO_TAB}`);
      }
      if (!gm.allowEdits) throw new WriteError("edits are switched off in this world (module setting)");
      assertKnows(gm, { kind: "write", ops });
    }

    const requestId = this.history.newId();
    const confirmMs = this.config.confirmSeconds * 1000;
    // ask first, look afterwards: whatever others change while the dialog is open is not part of this change
    if (ask && !dryRun) {
      try {
        await this.world.query(gm.userId, QUERY, { kind: "confirm", ops, requestId, confirmMs }, confirmMs + 7000);
      } catch (e) {
        throw new WriteError(`nothing was ${deletes ? "deleted" : "changed"}: ${e.message}`);
      }
    }
    const before = await this.#snapshot(refs);

    // without a Gamemaster tab the bridge cannot refuse a switched-off area, so the server does
    if (!gm && !dryRun) {
      const edits = await this.#editAreas();
      const areaOf = (op) => {
        const root = rootOf(op);
        const type = root.type === "Folder" ? op.data?.type ?? before.get(rootKey(root))?.type : root.type;
        return areaOfType(type);
      };
      const off = [...new Set(ops.map(areaOf))].filter((a) => !edits[a]);
      if (off.length) throw new WriteError(`the Gamemaster has switched off changes in this area: ${off.join(", ")}`);
    }

    if (dryRun) {
      let resolved = ops;
      if (gm) resolved = (await this.world.query(gm.userId, QUERY, { kind: "write", ops, dryRun: true, requestId: randomId() }, this.timeouts.write)).ops;
      else for (const op of ops) await this.#direct(op, true);
      return { dryRun: true, nothingWritten: true, gamemasterAsked: ask, ...extra, ...linkedResult(macroLinked), changes: this.#preview(before, applyOps(before, resolved)) };
    }

    const entry = {
      id: requestId, time: new Date().toISOString(), tool, title, status: "pending",
      ...(undoes ? { undoes } : {}), ...(watch ? { watch } : {}), ...(confirm ? { confirm } : {}),
      targets: refs.map((r) => ({ type: r.type, id: r.id, before: before.get(rootKey(r)) })),
    };
    // kept in case the outcome is never seen: undo must not take somebody else's later edit for ours
    const expected = applyOps(before, ops);
    for (const [i, r] of refs.entries()) entry.targets[i].expected = expected.get(rootKey(r));
    this.history.save(this.scope, entry);

    let error = null;
    const writeTimeout = Math.max(this.timeouts.write, ops.length * 1000);
    try {
      if (gm) {
        await this.world.query(gm.userId, QUERY, { kind: "write", ops, requestId: entry.id }, writeTimeout);
      } else {
        for (const op of ops) await this.#direct(op, false);
      }
    } catch (e) {
      error = e;
    }

    let after;
    try {
      after = await this.#snapshot(refs);
    } catch (e) {
      // sent, but the result cannot be read back: the entry stays without "after", as for a change never answered
      this.history.save(this.scope, { ...entry, status: "unknown" });
      throw new WriteError(`${(error ?? e).message}. The change may have been made, check before retrying (undo id ${entry.id}).`);
    }
    const unknown = error?.code === "no-answer" || error?.code === "unreachable";
    // without an answer the change may still be on its way: leave "after" open, undo then takes what it finds
    if (!unknown) for (const [i, r] of refs.entries()) entry.targets[i].after = after.get(rootKey(r));
    const changes = this.#report(before, after);
    entry.status = error ? (unknown ? "unknown" : changes.length ? "partial" : "failed") : "done";
    entry.title ||= changes.map((c) => `${c.document} "${c.name}"`).join(", ");
    if (entry.status === "failed" || (!error && !changes.length)) this.history.remove(this.scope, entry.id);
    else this.history.save(this.scope, entry);

    if (error && !changes.length) {
      if (unknown) throw new WriteError(`${error.message}. Nothing has changed so far, but it may still happen: check before retrying (undo id ${entry.id}).`);
      throw new WriteError(error.message);
    }
    const differs = differences(ops, after).map((d) => ({ path: d.path, asked: this.#shown(d.path, d.asked), stored: this.#shown(d.path, d.stored) }));
    return {
      ok: !error,
      ...(error ? { error: error.message, warning: "only part may have been applied; see changes" } : {}),
      ...(changes.length ? { undoId: entry.id } : { note: "nothing needed to change" }),
      ...extra,
      ...linkedResult(macroLinked),
      changes,
      ...(differs.length ? { storedDifferently: differs.slice(0, 30) } : {}),
    };
  }

  /** What the Gamemaster's area boxes say (the opt-in areas, macros, are off unless ticked): the bridge's own rule. */
  async #editAreas() {
    const stored = await this.world.setting(`${MODULE_ID}.areas`);
    return editStates(typeof stored === "string" ? JSON.parse(stored) : stored);
  }

  /** Macro links this change adds, checked: every macro exists and the macros area is on. The bridge checks the
   *  same again with its own copy of the world, and its dialog lists them; here they make the change confirmed. */
  async #macroLinks(ops, refs) {
    if (!ops.some((op) => op.action !== "delete" && (!op.restore || op.imported) && macroLinks(allText(op.data)).length)) return [];
    return this.#checkLinks(addedMacroLinks(this.world, ops, await this.#snapshot(refs)));
  }

  /** The ops with a compendium source (`from`, not a copy of a world document) read in: {..., data: entry + the
   *  op's own data, imported: <uuid>}. The bridge does the same with the entry it really copies (prepare). */
  async #withImported(ops) {
    return Promise.all(ops.map(async (op) => {
      if (typeof op.from !== "string" || op.duplicate || op.from.split(".")[0] !== "Compendium") return op;
      // an embedded one (Compendium.p.q.Actor.a.Item.i) too: the bridge copies it by its uuid, and checks it
      const entry = await this.#stored(op.from);
      if (!entry) throw new WriteError(`"${op.from}" cannot be read: no such document in a compendium of this world (a compendium uuid is Compendium.<package>.<pack>.<Type>.<id>, and .<Type>.<id> for a document inside an entry)`);
      return { ...op, from: undefined, imported: op.from, data: { ...entry, ...op.data } };
    }));
  }

  /** Every macro exists and the macros area is on, or the change is refused. */
  async #checkLinks(found) {
    if (!found.length) return found;
    const missing = missingMacros(found);
    if (missing) throw new WriteError(`${MACRO_LINK_RULE} must name a macro that exists: ${missing}. macro_list shows the macros; write @UUID[Macro.<id>]{label} or @UUID[macro:<name>]{label}`);
    if (!(await this.#editAreas()).macros) {
      throw new WriteError(`${MACRO_LINK_RULE} runs code with the clicker's rights, so it needs the "macros" area: the Gamemaster has switched off changes in this area: macros (Moinens MCP Bridge window in the module settings). Links: ${found.map((f) => `"${f.label}" -> ${f.macro.name}`).join(", ")}`);
    }
    return found;
  }

  /** A write over our own socket (journals and journal folders): no system rules are involved. */
  async #direct(op, dryRun) {
    const operation = {
      ...(op.parent ? { parentUuid: `${op.parent.type}.${op.parent.id}` } : {}),
      // a dry run without broadcast:false is applied by every other client as if it were real
      ...(dryRun ? { dryRun: true, broadcast: false } : {}),
    };
    if (op.action === "create") Object.assign(operation, { data: [{ ...op.data, _id: op.id }], keepId: true });
    else if (op.action === "update") Object.assign(operation, { updates: [{ ...op.data, _id: op.id }] }, op.replace ? { recursive: false, diff: false } : {});
    else operation.ids = [op.id];
    // a preview of a page in a journal that does not exist yet cannot be asked from the server
    if (dryRun && op.parent && !(await this.world.raw(op.parent.type, [op.parent.id])).length) return;
    await this.world.modify(op.type, op.action, operation);
    if (op.restore && op.action === "create" && !dryRun) await this.#restoreOwnership(op);
  }

  /** Foundry makes the creator an owner of what it creates; a restored document gets its old permissions back. */
  async #restoreOwnership({ type, id, parent, data }) {
    const put = (docType, entries, where) => this.world.modify(docType, "update", { ...where, updates: entries, recursive: false, diff: false });
    const owned = (docs) => docs.filter((d) => d.ownership).map((d) => ({ _id: d._id, ownership: d.ownership }));
    const own = owned([{ ...data, _id: id }]);
    if (own.length) await put(type, own, parent ? { parentUuid: `${parent.type}.${parent.id}` } : {});
    const pages = type === "JournalEntry" ? owned(data.pages ?? []) : [];
    if (pages.length) await put("JournalEntryPage", pages, { parentUuid: `JournalEntry.${id}` });
  }

  summary(limit = 20) {
    return this.history.list(this.scope).slice(0, limit).map((e) => ({
      id: e.id, time: e.time, tool: e.tool, title: e.title, status: e.status,
      ...(e.undone ? { undone: true } : {}), ...(e.undoes ? { undoes: e.undoes } : {}),
      documents: e.targets.map((t) => ({ document: t.type, id: t.id, name: (t.after ?? t.before)?.name })),
    }));
  }

  undo(args) {
    return this.#serial(() => this.#undo(args));
  }

  async #undo({ id, force = false, dryRun = false } = {}) {
    await this.world.sync();
    await this.assertAllowed();
    const entries = this.history.list(this.scope);
    const entry = undoEntry(entries, id);
    if (!entry) throw new WriteError(id ? `no change "${id}" in the history of this world` : "nothing to undo");
    if (entry.undone && !force) throw new WriteError(`change ${entry.id} is already undone`);
    if (entry.config) return this.#undoConfig(entry, { force, dryRun });
    if ("custom" in entry || (!entry.targets.length && entry.status !== "done")) {
      const reverse = entry.custom?.undo;
      if (!reverse) throw new WriteError(`change ${entry.id} (${entry.tool}) cannot be undone`);
      const result = await this.#act({ tool: "undo", title: `undo ${entry.title}`, data: { ...reverse, force, dryRun }, confirm: !!reverse.confirm, undoes: entry.id });
      if (!dryRun && result.ok) this.#markUndone(entry);
      return result;
    }
    const current = await this.#snapshot(entry.targets);
    // a change that never reported back (crash, timeout): what it asked for counts as its result
    const targets = entry.targets.map((t) => ("after" in t ? t : { ...t, after: t.expected }));
    const { ops, conflicts } = undoOps(targets, current);
    if (conflicts.length && !force) {
      throw new WriteError(undoConflict(entries, entry, conflicts.map((text) => ({ text, ref: /^[A-Za-z]+\.[^.\s]+/.exec(text)?.[0] })), targetsRef));
    }
    if (!ops.length) {
      if (!dryRun) this.#markUndone(entry); // or it stays "the latest" forever
      return { ok: true, note: `nothing to undo for ${entry.id}, ${conflicts.length ? `left as it is: ${conflicts.join("; ")}` : "the documents already look as before"}` };
    }
    // folders are made first and removed last
    const rank = (op) => (op.type !== "Folder" ? 1 : op.action === "delete" ? 2 : 0);
    ops.sort((a, b) => rank(a) - rank(b));
    const result = await this.#run({ tool: "undo", title: `undo ${entry.title}`, ops, dryRun, undoes: entry.id, watch: entry.watch, confirm: entry.confirm });
    if (!dryRun && result.ok) this.#markUndone(entry);
    return result;
  }
}
