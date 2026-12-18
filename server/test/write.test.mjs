// Stage 2 without Foundry: the engine against a fake world that stores what is written, and the
// bridge's pure checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { World } from "../src/foundry/world.mjs";

import { callTool } from "../src/server.mjs";
import { TOOLS } from "../src/tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import { Writer } from "../src/write/engine.mjs";
import { History } from "../src/write/history.mjs";
import { applyOps, diff, undoOps, expand, merge } from "../src/write/diff.mjs";
import { isAllowed, checkOp, checkFields, checkTemplate, expand as bridgeExpand } from "../../scripts/guard.mjs";
import { makeDump, FakeSocket, SECRET } from "./fixture.mjs";

const KEYS = { Actor: "actors", JournalEntry: "journal", Folder: "folders" };

/** A FakeSocket that applies writes; `bridge` answers userQuery like the module would. */
class StoreSocket extends FakeSocket {
  gmTab = false;
  confirm = true;
  silentWrite = false;
  writes = [];
  emit(event, ...args) {
    if (event === "modifyDocument" && args[0].action !== "get") {
      const [{ type, action, operation }, ack] = args;
      this.writes.push({ type, action, operation });
      if (!operation.dryRun) this.apply(type, action, operation);
      const result = action === "delete" ? operation.ids : operation.data ?? operation.updates;
      return ack({ type, action, operation, result }), true;
    }
    if (event === "modifyDocument" && args[0].type === "Setting") {
      const found = this.state.settings.filter((s) => s.key === args[0].operation.query.key);
      return args[1]({ result: found }), true;
    }
    if (event === "modifyDocument" && args[0].type === "Folder") {
      const ids = args[0].operation.query._id__in;
      return args[1]({ result: structuredClone(this.state.folders.filter((d) => ids.includes(d._id))) }), true;
    }
    if (event === "userQuery") {
      const [userId, , , data, , ack] = args;
      if (!this.gmTab) return true; // Foundry never answers for a user without a tab
      if (data.kind === "ping") return ack({ status: "fulfilled", value: { allowEdits: true } }), true;
      if (data.dryRun) return ack({ status: "fulfilled", value: { ops: data.ops } }), true;
      if (data.ops.some((o) => o.action === "delete") && !this.confirm) {
        return ack({ status: "rejected", reason: "deletion was not confirmed by the Gamemaster" }), true;
      }
      for (const op of data.ops) {
        const doc = { ...op.data, _id: op.id };
        this.apply(op.type, op.action, {
          parentUuid: op.parent && `${op.parent.type}.${op.parent.id}`,
          data: [doc], updates: [doc], ids: [op.id], recursive: !op.replace,
        });
      }
      if (!this.silentWrite) ack({ status: "fulfilled", value: { done: data.ops.length } });
      else ack({ status: "rejected", reason: "operation has timed out" });
      return true;
    }
    return super.emit(event, ...args);
  }
  apply(type, action, operation) {
    let list, field;
    if (operation.parentUuid) {
      const [rootType, rootId] = operation.parentUuid.split(".");
      const root = this.state[KEYS[rootType]].find((d) => d._id === rootId);
      field = { Item: "items", JournalEntryPage: "pages" }[type];
      list = root[field] ??= [];
    } else list = this.state[KEYS[type]];
    if (action === "create") list.push(...structuredClone(operation.data));
    if (action === "delete") for (const id of operation.ids) list.splice(list.findIndex((d) => d._id === id), 1);
    if (action === "update") {
      for (const u of operation.updates) {
        const i = list.findIndex((d) => d._id === u._id);
        list[i] = operation.recursive === false ? { ...list[i], ...structuredClone(u) } : merge(list[i], expand(u));
      }
    }
  }
}

async function setup({ allowEdits = true, module = true, readOnly = false } = {}) {
  const state = makeDump();
  if (module) state.modules.push({ id: "moinens-mcp", title: "Bridge", version: "0.2.0", active: true });
  state.settings.push({ key: "moinens-mcp.allowEdits", value: JSON.stringify(allowEdits) });
  let socket;
  const config = { name: "test", password: "config-password-777", readOnly, confirmSeconds: 1 };
  const world = new World(config, {
    connect: async () => {
      socket = new StoreSocket(state);
      return { socket, userId: "gm", status: { version: "14.363" } };
    },
  });
  await world.sync();
  const dir = mkdtempSync(join(tmpdir(), "moinens-mcp-test-"));
  world.writer = new Writer(world, { history: new History(dir), config, timeouts: { ping: 20, write: 50 } });
  const call = async (name, args = {}) => {
    const result = await callTool(world, [...TOOLS, ...WRITE_TOOLS].find((t) => t.name === name), args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const journal = () => state.journal.find((j) => j._id === "j1");
  return { world, state, call, journal, dir, socket: () => socket };
}

test("writes are refused unless the module is on and the GM allowed it", async () => {
  for (const [options, why] of [[{ module: false }, /enable the module/], [{ allowEdits: false }, /Allow Claude/], [{ readOnly: true }, /readOnly/]]) {
    const { call, socket, world } = await setup(options);
    assert.match((await call("journal_create", { name: "X" })).error, why);
    assert.match((await call("undo")).error, why);
    assert.equal(socket().writes.length, 0);
    world.close();
  }
});

test("journals are written without a GM tab; a preview writes nothing and is not broadcast", async () => {
  const { call, state, socket, world } = await setup();
  const preview = await call("journal_create", { name: "New", pages: [{ name: "P", content: "a\n\nb" }], dryRun: true });
  assert.equal(preview.changes[0].change, "created");
  assert.equal(state.journal.length, 1);
  assert.ok(socket().writes.every((w) => w.operation.dryRun && w.operation.broadcast === false));

  const made = await call("journal_create", { name: "New", pages: [{ name: "P", content: "a <b>\n\nb" }], folder: "Lore/Places", createFolder: true });
  assert.ok(made.ok && made.undoId, JSON.stringify(made));
  assert.equal(state.journal[1].pages[0].text.content, "<p>a &lt;b&gt;</p><p>b</p>");
  assert.equal(state.folders.filter((f) => f.type === "JournalEntry").length, 2);
  assert.equal((await call("journal_search", { query: "New" })).total, 1, "own writes reach the cache");
  assert.match((await call("journal_delete", { journal: "New" })).error, /blocked without a Gamemaster/);
  assert.match((await call("undo")).error, /blocked/);
  world.close();
});

test("edit a fragment, add and reorder pages, then undo restores exactly", async () => {
  const { call, journal, world } = await setup();
  const before = structuredClone(journal());
  const out = await call("journal_update", {
    journal: "j1", name: "Renamed",
    editPages: [{ page: "Later", find: "<h2>Docks</h2>", replace: "<h2>Harbour</h2>" }],
    addPages: [{ name: "Third", content: "x" }], pageOrder: ["Third", "Later"],
  });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(journal().name, "Renamed");
  assert.equal(journal().pages.find((p) => p.name === "Third").sort, 100000);
  assert.ok(journal().pages.find((p) => p._id === "p2").text.content.startsWith("<h2>Harbour</h2>"));
  assert.match((await call("journal_update", { journal: "j1", editPages: [{ page: "Later", find: "nope", replace: "" }] })).error, /exactly once/);
  // undoing the added page deletes it: needs a GM
  assert.match((await call("undo", { id: out.undoId })).error, /blocked/);
  world.close();
});

test("undo, conflicts, secrets and deletion with a GM tab", async () => {
  const { call, journal, state, socket, world, dir } = await setup();
  const before = structuredClone(journal());
  const edit = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: "more" }] });
  socket().apply("JournalEntry", "update", { updates: [{ _id: "j1", name: "by a human" }] });
  assert.ok((await call("undo", { id: edit.undoId })).ok, "a change elsewhere does not block");
  assert.equal(journal().name, "by a human");
  assert.deepEqual(journal().pages, before.pages);

  const second = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: "more" }] });
  journal().pages.find((p) => p._id === "p2").text.content = "human text";
  assert.match((await call("undo", { id: second.undoId })).error, /changed it since/);

  journal().pages.find((p) => p._id === "p2").text.content = `<p>key ${SECRET}</p>`;
  assert.match((await call("journal_update", { journal: "j1", editPages: [{ page: "p2", content: "new" }] })).error, /credential/);
  assert.match((await call("journal_update", { journal: "j1", name: "[REDACTED]" })).error, /secret/);
  const appended = await call("journal_update", { journal: "j1", editPages: [{ page: "p2", append: "ok" }] });
  assert.ok(appended.ok && !JSON.stringify(appended).includes(SECRET), "no secret in the diff");
  assert.ok(journal().pages.find((p) => p._id === "p2").text.content.includes(SECRET), "and it survives the edit");

  socket().gmTab = true;
  socket().confirm = false;
  assert.match((await call("journal_delete", { journal: "j1" })).error, /not confirmed/);
  assert.equal(state.journal.length, 1);
  socket().confirm = true;
  const full = structuredClone(journal());
  const gone = await call("journal_delete", { journal: "j1" });
  assert.equal(state.journal.length, 0);
  assert.equal(gone.changes[0].change, "deleted");
  assert.ok((await call("undo")).ok);
  assert.deepEqual(state.journal[0], full);
  const history = await call("history");
  assert.ok(history.changes.some((c) => c.undone) && history.changes[0].tool === "undo");
  assert.ok(!JSON.stringify(history).includes(SECRET));
  assert.ok(readdirSync(join(dir, "test--w")).length, "kept on disk");
  world.close();
});

test("actors need the GM tab; an unanswered write is reported and can be undone", async () => {
  const { call, state, socket, world } = await setup();
  assert.match((await call("actor_create", { name: "N", type: "npc" })).error, /game system is running/);
  socket().gmTab = true;
  const made = await call("actor_create", { name: "N", type: "npc", system: { "a.b": 2 }, items: [{ name: "Fly", type: "power" }] });
  assert.ok(made.ok, JSON.stringify(made));
  const actor = state.actors.at(-1);
  assert.deepEqual([actor.system.a.b, actor.items[0].name], [2, "Fly"]);
  assert.ok((await call("undo")).ok);
  assert.equal(state.actors.length, 3);

  socket().silentWrite = true;
  const late = await call("actor_update", { actor: "a2", name: "Late" });
  assert.equal(late.ok, false);
  assert.match(late.error, /timed out/);
  socket().silentWrite = false;
  assert.ok((await call("undo", { id: late.undoId })).ok);
  assert.equal(state.actors.find((a) => a._id === "a2").name, "Guard");
  world.close();
});

test("bridge: only allowed Assistant GMs; only actors, journals and their parts", () => {
  const list = "MCP, abc";
  assert.ok(isAllowed({ id: "x", name: "MCP", role: 3 }, list));
  assert.ok(isAllowed({ id: "abc", name: "Other", role: 4 }, list));
  assert.ok(!isAllowed({ id: "x", name: "MCP", role: 1 }, list), "a player with the right name");
  assert.ok(!isAllowed({ id: "y", name: "Player", role: 4 }, list));
  assert.ok(!isAllowed({ id: "x", name: "MCP", role: 3 }, ""));
  assert.ok(!isAllowed(undefined, list));
  const bad = [
    { type: "User", action: "update", id: "u" }, { type: "Setting", action: "create", id: "s" }, { type: "Macro", action: "create", id: "m" },
    { type: "toString", action: "create", id: "m" }, { type: "Item", action: "create", id: "i" },
    { type: "Actor", action: "update", id: "a", data: { flags: {} } }, { type: "Actor", action: "update", id: "a", data: { type: "npc" } },
    { type: "Folder", action: "create", id: "f", data: { type: "Macro" } },
  ];
  for (const op of bad) assert.throws(() => checkOp(op), undefined, JSON.stringify(op));
  checkOp({ type: "Item", action: "create", id: "i", parent: { type: "Actor", id: "a" }, data: { name: "n" } });
});

test("bridge: bad system data is rejected", () => {
  const f = (name, extra) => ({ name, ...extra });
  const fields = { hp: f("NumberField", { min: 0, max: 12, integer: true }), on: f("BooleanField"), bio: f("HTMLField"), a: f("SchemaField", { fields: { b: f("NumberField") } }) };
  const kind = (x) => x.name;
  assert.deepEqual(checkFields(fields, bridgeExpand({ "a.b": "3", hp: 1, bio: "x", on: true }), kind), []);
  for (const data of [{ nope: 1 }, { hp: "abc" }, { hp: {} }, { hp: 99 }, { hp: -1 }, { hp: 1.5 }, { on: "yes" }, { bio: {} }, { a: 5 }, { "-=hp": null }, { a: { c: 1 } }]) {
    assert.equal(checkFields(fields, data, kind).length, 1, JSON.stringify(data));
  }
  assert.equal(checkTemplate({ hp: 1, a: { b: true } }, { hp: "x", a: { b: 1 }, z: 1 }).length, 3);
});

test("diff and preview helpers", () => {
  const before = { _id: "a", name: "A", system: { x: 1, y: 2 }, items: [{ _id: "i", name: "I" }], _stats: { t: 1 } };
  const after = applyOps(new Map([["Actor.a", before]]), [{ type: "Actor", action: "update", id: "a", data: { "system.x": 3 } }]).get("Actor.a");
  assert.deepEqual(diff(before, after), [{ path: "system.x", before: 1, after: 3 }]);
  assert.deepEqual(undoOps([{ type: "Actor", id: "a", before, after }], new Map([["Actor.a", after]])).ops[0].data, { system: { x: 1, y: 2 } });
  assert.throws(() => expand({ "__proto__.x": 1 }));
});

test("the vendored sync library is byte-identical", () => {
  const dir = fileURLToPath(new URL("../../scripts/shared/sync/", import.meta.url));
  const manifest = JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8"));
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".mjs")).sort(), Object.keys(manifest.files).sort());
  const canonical = fileURLToPath(new URL("../../../../dev-shared/moinen-sync/src/", import.meta.url));
  for (const [name, hash] of Object.entries(manifest.files)) {
    const bytes = readFileSync(join(dir, name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash, `${name} was edited`);
    if (existsSync(join(canonical, name))) assert.ok(bytes.equals(readFileSync(join(canonical, name))), `${name} differs from dev-shared; vendor again`);
  }
});

test("module translations have the same keys", () => {
  const read = (l) => Object.keys(JSON.parse(readFileSync(new URL(`../../lang/${l}.json`, import.meta.url), "utf8"))).sort();
  assert.deepEqual(read("pl"), read("en"));
});

