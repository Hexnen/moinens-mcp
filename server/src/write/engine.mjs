// Every change goes through here: check it is allowed, keep what was there, execute (directly, or in a
// Gamemaster's tab through the bridge module), read back, report what really changed.
import { applyOps, diff, differences, rootKey, rootOf, same, undoOps, randomId } from "./diff.mjs";

export class WriteError extends Error {}

const MODULE_ID = "moinens-mcp";
const QUERY = `${MODULE_ID}.call`;
const ROOT_TYPES = ["Folder", "Actor", "JournalEntry"];

const NO_TAB = "no Gamemaster browser tab with the Moinens MCP Bridge module answered. Open the world as GM (and check the module's \"allowed accounts\" setting)";

export class Writer {
  #queue = Promise.resolve();

  constructor(world, { history, config, timeouts = {} }) {
    this.world = world;
    this.history = history;
    this.config = config;
    this.timeouts = { ping: 4000, write: 30_000, ...timeouts };
  }

  get scope() {
    return `${this.config.name}--${this.world.info.world.id}`;
  }

  async assertAllowed() {
    if (this.config.readOnly) throw new WriteError('this connection is read-only ("readOnly": true in the MCP config)');
    if (!this.world.info.modules.some((m) => m.id === MODULE_ID)) {
      throw new WriteError("read-only: enable the module \"Moinens MCP Bridge\" (moinens-mcp) in this world to allow changes");
    }
    if (await this.world.setting(`${MODULE_ID}.allowEdits`) !== true) {
      throw new WriteError("read-only: a Gamemaster has to turn on \"Allow Claude to change the world\" in the module settings");
    }
    if (!(this.world.users.get(this.world.info.userId)?.role >= 3)) throw new WriteError("the MCP account needs the Assistant Gamemaster role to change anything");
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
      else changes.push({ document: type, id, name, change: "updated", fields: diff(old, now) });
    }
    return changes;
  }

  #serial(job) {
    const next = this.#queue.then(job);
    this.#queue = next.catch(() => {});
    return next;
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

  async #run({ tool, title, ops, dryRun = false, extra = {}, undoes }) {
    await this.assertAllowed();
    if (!ops.length) throw new WriteError("nothing to change");
    const refs = [...new Map(ops.map((op) => [rootKey(rootOf(op)), rootOf(op)])).values()];
    const deletes = ops.some((op) => op.action === "delete");
    let gm = null;
    if (deletes || ops.some((op) => rootOf(op).type === "Actor")) {
      gm = await this.executor();
      if (!gm) {
        throw new WriteError(deletes
          ? `deleting is blocked without a Gamemaster to confirm it: ${NO_TAB}`
          : `actors can only be changed while the game system is running: ${NO_TAB}`);
      }
      if (!gm.allowEdits) throw new WriteError("edits are switched off in this world (module setting)");
    }

    const requestId = this.history.newId();
    const confirmMs = this.config.confirmSeconds * 1000;
    // ask first, look afterwards: whatever others change while the dialog is open is not part of this change
    if (deletes && !dryRun) {
      try {
        await this.world.query(gm.userId, QUERY, { kind: "confirm", ops, requestId, confirmMs }, confirmMs + 7000);
      } catch (e) {
        throw new WriteError(`nothing was deleted: ${e.message}`);
      }
    }
    const before = await this.#snapshot(refs);

    if (dryRun) {
      let resolved = ops;
      if (gm) resolved = (await this.world.query(gm.userId, QUERY, { kind: "write", ops, dryRun: true, requestId: randomId() }, this.timeouts.write)).ops;
      else for (const op of ops) await this.#direct(op, true);
      return { dryRun: true, nothingWritten: true, ...extra, changes: this.#report(before, applyOps(before, resolved)) };
    }

    const entry = {
      id: requestId, time: new Date().toISOString(), tool, title, status: "pending",
      ...(undoes ? { undoes } : {}),
      targets: refs.map((r) => ({ type: r.type, id: r.id, before: before.get(rootKey(r)) })),
    };
    // kept in case the outcome is never seen: undo must not take somebody else's later edit for ours
    const expected = applyOps(before, ops);
    for (const [i, r] of refs.entries()) entry.targets[i].expected = expected.get(rootKey(r));
    this.history.save(this.scope, entry);

    let error = null;
    try {
      if (gm) {
        await this.world.query(gm.userId, QUERY, { kind: "write", ops, requestId: entry.id }, this.timeouts.write);
      } else {
        for (const op of ops) await this.#direct(op, false);
      }
    } catch (e) {
      error = e;
    }

    const after = await this.#snapshot(refs);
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
    const differs = differences(ops, after);
    return {
      ok: !error,
      ...(error ? { error: error.message, warning: "only part may have been applied; see changes" } : {}),
      ...(changes.length ? { undoId: entry.id } : { note: "nothing needed to change" }),
      ...extra,
      changes,
      ...(differs.length ? { storedDifferently: differs.slice(0, 30) } : {}),
    };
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
    const entry = id ? entries.find((e) => e.id === id) : entries.find((e) => !e.undone && !e.undoes);
    if (!entry) throw new WriteError(id ? `no change "${id}" in the history of this world` : "nothing to undo");
    if (entry.undone && !force) throw new WriteError(`change ${entry.id} is already undone`);
    const current = await this.#snapshot(entry.targets);
    // a change that never reported back (crash, timeout): what it asked for counts as its result
    const targets = entry.targets.map((t) => ("after" in t ? t : { ...t, after: t.expected }));
    const { ops, conflicts } = undoOps(targets, current);
    if (conflicts.length && !force) throw new WriteError(`not undone, somebody changed it since: ${conflicts.join("; ")}. Pass force: true to overwrite.`);
    if (!ops.length) {
      if (!dryRun) this.history.save(this.scope, { ...entry, undone: true }); // or it stays "the latest" forever
      return { ok: true, note: `nothing to undo for ${entry.id}, the documents already look as before` };
    }
    // folders are made first and removed last
    const rank = (op) => (op.type !== "Folder" ? 1 : op.action === "delete" ? 2 : 0);
    ops.sort((a, b) => rank(a) - rank(b));
    const result = await this.#run({ tool: "undo", title: `undo ${entry.title}`, ops, dryRun, undoes: entry.id });
    if (!dryRun && result.ok) {
      entry.undone = true;
      this.history.save(this.scope, entry);
    }
    return result;
  }
}
