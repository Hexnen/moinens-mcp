// The compendium tools against the bridge's pack handlers, on Foundry's own Item data model and a fake
// compendium store (skipped where Foundry is not installed; set FOUNDRY_APP to its resources/app folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { PACK_TOOLS } from "../src/packs-tools.mjs";

const app = process.env.FOUNDRY_APP ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app";
const installed = existsSync(join(app, "common/server.mjs"));
const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);

let handlers, BaseItem;

if (installed) {
  await import(pathToFileURL(join(app, "common/server.mjs")).href);
  const base = globalThis.foundry;
  globalThis.logger ??= console;
  BaseItem = base.documents.BaseItem;
  handlers = await import("../../scripts/packs.mjs");
  globalThis.CONFIG = { Item: { documentClass: BaseItem } };
}

const ITEM = "itemWORLD0000000";
const id = (n) => `entry${n}`.padEnd(16, "0");

async function make({ lang = "en" } = {}) {
  const h = await setup();
  const state = { answer: true, dialogs: [], whileOpen: null, socket: h.socket(), world: {} };

  class Pack {
    docs = new Map();       // id -> source
    folderDocs = new Map();
    invalidDocumentIds = new Set();
    constructor(metadata, config = {}) {
      this.metadata = { packageType: "world", packageName: "w", system: "sys", ...metadata };
      this.collection = `${this.metadata.packageType === "world" ? "world" : this.metadata.packageName}.${this.metadata.name}`;
      this.config = config;
    }
    get documentName() { return this.metadata.type; }
    get locked() { return this.config.locked ?? this.metadata.packageType !== "world"; }
    get ownership() { return this.config.ownership ?? this.metadata.ownership ?? { PLAYER: "OBSERVER", ASSISTANT: "OWNER" }; }
    get folders() { return { contents: [...this.folderDocs.values()].map((f) => ({ id: f._id, toObject: () => structuredClone(f) })) }; }
    async configure(c) {
      for (const [k, v] of Object.entries(c)) if (v === undefined) delete this.config[k]; else this.config[k] = v;
    }
    get index() { return [...this.docs.values()].map((d) => ({ _id: d._id, name: d.name, type: d.type })); }
    async getIndex() { return this.index; }
    async getDocuments(query = {}) {
      return [...this.docs.values()].filter((d) => !query._id__in || query._id__in.includes(d._id))
        .map((d) => new BaseItem(structuredClone(d), { pack: this.collection }));
    }
    async deleteCompendium() {
      assert.ok(!this.locked, "a locked compendium cannot be deleted");
      game.packs.delete(this.collection);
      state.socket.receive("manageCompendium", { request: { action: "delete" }, result: this.collection });
    }
  }

  const unlockedPack = (name) => {
    const pack = game.packs.get(name);
    assert.ok(pack && !pack.locked, `${name} is locked or missing`);
    return pack;
  };
  const changed = (pack, type = "Item") => state.socket.receive("modifyDocument", { type, action: "update", operation: { pack: pack.collection }, result: [] });

  // the document classes the bridge writes through
  const worldItems = new Map();
  const cls = {
    Item: class extends BaseItem {
      static async createDocuments(data, { pack } = {}) {
        const docs = data.map((d) => new BaseItem(structuredClone(d)));
        if (pack) { const p = unlockedPack(pack); docs.forEach((d) => p.docs.set(d.id, d.toObject())); changed(p); }
        else docs.forEach((d) => worldItems.set(d.id, d));
        return docs;
      }
      static async updateDocuments(updates, { pack }) {
        const p = unlockedPack(pack);
        for (const u of updates) {
          const doc = new BaseItem(structuredClone(p.docs.get(u._id)));
          doc.updateSource(structuredClone(u));
          p.docs.set(u._id, doc.toObject());
        }
        changed(p);
        return updates;
      }
      static async deleteDocuments(ids, { pack } = {}) {
        const store = pack ? unlockedPack(pack).docs : worldItems;
        ids.forEach((i) => store.delete(i));
        if (pack) changed(game.packs.get(pack));
        return ids;
      }
    },
    Folder: class {
      static async createDocuments(data, { pack } = {}) {
        for (const d of data) if (pack) unlockedPack(pack).folderDocs.set(d._id, structuredClone(d));
          else game.folders.set(d._id, { id: d._id, ...d });
        return data.map((d) => ({ id: d._id }));
      }
      static async deleteDocuments(ids) { ids.forEach((i) => game.folders.delete(i)); return ids; }
    },
  };
  globalThis.getDocumentClass = (name) => cls[name];
  globalThis.fromUuid = async (uuid) => {
    const parts = uuid.split(".");
    if (parts[0] === "Item") return state.sources.get(parts[1]) ?? null;
    const source = game.packs.get(`${parts[1]}.${parts[2]}`)?.docs.get(parts.at(-1));
    return source ? withCompendium(new BaseItem(structuredClone(source))) : null;
  };
  const withCompendium = (doc) => Object.assign(doc, {
    toCompendium: () => { const data = doc.toObject(); delete data._id; return data; },
  });

  const packs = new Map();
  const collections = new Map([["Item", {
    get: (i) => worldItems.get(i),
    contents: undefined,
    [Symbol.iterator]: () => worldItems.values(),
    fromCompendium: (doc) => { const data = doc.toObject(); delete data._id; return data; },
  }]]);
  globalThis.game = {
    i18n: { lang, localize: (s) => s }, settings: { get: () => true }, packs, collections,
    folders: new Map(), release: { version: "14.363" },
    model: { Item: { gear: { price: 0, note: "" } } }, documentTypes: { Item: ["gear"], Folder: ["base"] },
  };
  state.sources = new Map([[ITEM, withCompendium(new BaseItem({ _id: ITEM, name: "Lantern", type: "gear", system: { price: 3 } }))]]);
  const collectionsApi = {
    CompendiumCollection: {
      async createCompendium(metadata, { source } = {}) {
        const pack = new Pack({ ...metadata, packageType: "world" });
        assert.ok(!packs.has(pack.collection), "the compendium already exists");
        if (source) {
          pack.docs = new Map(structuredClone([...packs.get(source).docs]));
          pack.folderDocs = new Map(structuredClone([...packs.get(source).folderDocs]));
        }
        packs.set(pack.collection, pack);
        state.socket.receive("manageCompendium", { request: { action: "create" }, result: { id: pack.collection, ...pack.metadata, index: pack.index, folders: [] } });
        return pack;
      },
    },
  };

  globalThis.foundry = { ...globalThis.foundry, documents: { ...globalThis.foundry.documents, collections: collectionsApi } };

  const add = (metadata, entries = [], config) => {
    const pack = new Pack(metadata, config);
    for (const [n, name] of entries.entries()) {
      pack.docs.set(id(n), new BaseItem({ _id: id(n), name, type: "gear", system: { price: n } }).toObject());
    }
    packs.set(pack.collection, pack);
    h.world.packs.set(pack.collection, {
      id: pack.collection, type: metadata.type, label: metadata.label, package: pack.metadata.packageName, packageType: pack.metadata.packageType,
      index: new Map(pack.index.map((e) => [e._id, e])), folders: [],
    });
    return pack;
  };

  // reading compendiums over the socket, and the Gamemaster's tab
  const socket = state.socket;
  const emit = socket.emit.bind(socket);
  socket.emit = (event, ...args) => {
    if (event === "modifyDocument" && args[0].operation.pack && args[0].action === "get") {
      const [{ type, operation }, ack] = args;
      const pack = packs.get(operation.pack);
      return ack({ result: type === "Folder" ? [...pack.folderDocs.values()] : operation.index ? pack.index : [] }), true;
    }
    if (event === "userQuery" && args[3].kind?.startsWith("pack_")) {
      const [, , , data, , ack] = args;
      if (!socket.gmTab) return true;
      const ctx = {
        user: { name: "MCP" }, inTime: () => {},
        confirm: async (title, rows) => { state.dialogs.push({ title, rows }); await state.whileOpen?.(); return state.answer; },
      };
      handlers.writes[data.kind](structuredClone(data), ctx).then(
        (value) => ack({ status: "fulfilled", value: data.dryRun ? value : JSON.parse(JSON.stringify(value)) }),
        (e) => ack({ status: "rejected", reason: e.message }),
      );
      return true;
    }
    return emit(event, ...args);
  };
  socket.gmTab = true;

  const call = async (name, args = {}) => {
    const tool = PACK_TOOLS.find((t) => t.name === name) ?? (await import("../src/write-tools.mjs")).WRITE_TOOLS.find((t) => t.name === name);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const names = (packId) => [...packs.get(packId).docs.values()].map((d) => d.name).sort();
  const mine = () => add({ name: "mine", label: "Mine", type: "Item" }, ["Rope", "Torch"]);
  return { h, state, call, add, mine, packs, worldItems, names, undo: (undoId, more) => call("undo", { id: undoId, ...more }) };
}

run("packs of modules and macro contents are refused, on both sides", async () => {
  const t = await make();
  t.add({ name: "things", label: "Theirs", type: "Item", packageType: "module", packageName: "on" }, ["Rope"]);
  t.add({ name: "macros", label: "Macros", type: "Macro" });
  for (const [tool, args] of [
    ["pack_delete_entries", { pack: "on.things", entries: ["Rope"] }], ["pack_delete", { pack: "on.things" }],
    ["pack_lock", { pack: "on.things", locked: false }], ["pack_rename", { pack: "on.things", label: "x" }],
  ]) assert.match((await t.call(tool, args)).error, /lost on update/, tool);
  assert.match((await t.call("pack_add", { pack: "world.macros", documents: ["Item.x"] })).error, /macro/);
  const ctx = { confirm: async () => true, inTime: () => {} };
  await assert.rejects(handlers.writes.pack_delete({ pack: "on.things" }, ctx), /lost on update/);
  await assert.rejects(handlers.writes.pack_restore({ pack: "world.macros", documents: [] }, ctx), /macros/);
  assert.equal(t.state.dialogs.length, 0);
});

run("create, add without a dialog for a hidden pack, undo both", async () => {
  const t = await make();
  const made = await t.call("pack_create", { label: "Loot Box", type: "Item" });
  assert.equal(made.pack, "world.loot-box", JSON.stringify(made));
  assert.deepEqual(t.packs.get("world.loot-box").ownership, { PLAYER: "NONE", ASSISTANT: "OWNER" });
  const dry = await t.call("pack_add", { pack: "Loot Box", documents: [`Item.${ITEM}`], dryRun: true });
  assert.deepEqual(dry.add, ["Lantern"], JSON.stringify(dry));
  assert.equal(t.packs.get("world.loot-box").docs.size, 0);
  const added = await t.call("pack_add", { pack: "world.loot-box", documents: [`Item.${ITEM}`] });
  assert.equal(added.added[0].name, "Lantern", JSON.stringify(added));
  assert.equal(t.state.dialogs.length, 0);
  await t.h.world.sync();
  assert.equal(t.h.world.packs.get("world.loot-box").index.size, 1, "the cache follows the write");

  assert.match((await t.undo(made.undoId)).error, /has entries now/);
  const undone = await t.undo(added.undoId);
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.deepEqual(t.names("world.loot-box"), []);
  assert.ok((await t.undo(made.undoId)).ok);
  assert.equal(t.packs.has("world.loot-box"), false);
  assert.equal(t.h.world.packs.has("world.loot-box"), false);
});

run("adding where players look, or into a locked pack, asks; the lock comes back", async () => {
  const t = await make();
  const pack = t.mine();
  pack.config.locked = true;
  t.state.answer = false;
  assert.match((await t.call("pack_add", { pack: "world.mine", documents: [`Item.${ITEM}`] })).error, /not confirmed/);
  assert.equal(pack.docs.size, 2);
  assert.equal(pack.locked, true);
  t.state.answer = true;
  assert.ok((await t.call("pack_add", { pack: "world.mine", documents: [`Item.${ITEM}`] })).ok);
  assert.equal(pack.docs.size, 3);
  assert.equal(pack.locked, true);
  const rows = t.state.dialogs.at(-1).rows.join("");
  assert.match(rows, /locked/);
  assert.match(rows, /Players can see/);
});

run("delete entries: full list in the dialog, locked again, undo brings them back with their ids", async () => {
  const t = await make({ lang: "pl" });
  const pack = t.mine();
  pack.config.locked = true;
  const before = structuredClone(pack.docs.get(id(0)));
  const out = await t.call("pack_delete_entries", { pack: "world.mine", entries: ["Rope", "Torch"] });
  assert.equal(out.deleted.length, 2, JSON.stringify(out));
  assert.equal(pack.docs.size, 0);
  assert.equal(pack.locked, true);
  const rows = t.state.dialogs[0].rows.join("");
  assert.match(rows, /Rope.*Torch/);
  assert.match(rows, /Można to cofnąć/);
  const undone = await t.undo(out.undoId);
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.deepEqual(t.names("world.mine"), ["Rope", "Torch"]);
  assert.deepEqual(pack.docs.get(id(0)).system, before.system);
  assert.equal(pack.locked, true);
});

run("the pack changing while the dialog is open stops the change", async () => {
  const t = await make();
  const pack = t.mine();
  t.state.whileOpen = () => { pack.docs.get(id(0)).name = "Chain"; };
  assert.match((await t.call("pack_delete_entries", { pack: "world.mine", entries: [id(0)] })).error, /changed while the dialog/);
  assert.equal(pack.docs.size, 2);
});

run("update: preview, refused keys, write, undo, and undo refusing later edits", async () => {
  const t = await make();
  const pack = t.mine();
  const change = (changes, more) => t.call("pack_update", { pack: "world.mine", updates: [{ entry: "Rope", changes }], ...more });
  const dry = await change({ "system.price": 9 }, { dryRun: true });
  assert.deepEqual(dry.changes[0].fields, [{ path: "system.price", before: 0, after: 9 }], JSON.stringify(dry));
  assert.equal(pack.docs.get(id(0)).system.price, 0);
  assert.match((await change({ "flags.x.macro": "alert(1)" })).error, /can carry code/);
  assert.match((await change({ system: { nope: 1 } })).error, /no such field/);
  assert.match((await change({ nonsense: 1 })).error, /dropped/);
  assert.match((await change({ type: "weapon" })).error, /cannot be changed/);
  const out = await change({ name: "Silk rope", "system.price": 9 });
  assert.ok(out.undoId, JSON.stringify(out));
  assert.equal(pack.docs.get(id(0)).name, "Silk rope");
  pack.docs.get(id(0)).system.price = 100;
  assert.match((await t.undo(out.undoId)).error, /changed it since/);
  const forced = await t.undo(out.undoId, { force: true });
  assert.ok(forced.ok, JSON.stringify(forced));
  assert.equal(pack.docs.get(id(0)).name, "Rope");
  assert.equal(pack.docs.get(id(0)).system.price, 0);
});

run("delete a pack and restore it with entries, folders and lock", async () => {
  const t = await make();
  const pack = t.mine();
  pack.folderDocs.set("folderINPACK0000", { _id: "folderINPACK0000", name: "Tools", type: "Item" });
  pack.config.locked = true;
  const dry = await t.call("pack_delete", { pack: "world.mine", dryRun: true });
  assert.equal(dry.canUndo, true, JSON.stringify(dry));
  assert.ok(t.packs.has("world.mine"));
  const out = await t.call("pack_delete", { pack: "world.mine" });
  assert.equal(out.deleted, "world.mine", JSON.stringify(out));
  assert.equal(t.packs.has("world.mine"), false);
  await t.h.world.sync();
  assert.equal(t.h.world.packs.has("world.mine"), false);
  const undone = await t.undo(out.undoId);
  assert.ok(undone.ok, JSON.stringify(undone));
  const back = t.packs.get("world.mine");
  assert.deepEqual(t.names("world.mine"), ["Rope", "Torch"]);
  assert.equal(back.folderDocs.size, 1);
  assert.equal(back.locked, true);
});

run("a pack too big to keep is said to be irreversible", async () => {
  const t = await make();
  const pack = t.mine();
  pack.docs.get(id(0)).system.note = "x".repeat(handlers.UNDO_CAP);
  const out = await t.call("pack_delete", { pack: "world.mine" });
  assert.ok(out.ok && !out.undoId, JSON.stringify(out).slice(0, 500));
  assert.match(out.note, /cannot be undone/);
  assert.match(t.state.dialogs[0].rows.join(""), /CANNOT BE UNDONE/);
});

run("rename copies under a new id, removes the old one, and can be undone", async () => {
  const t = await make();
  t.mine().config.locked = true;
  const out = await t.call("pack_rename", { pack: "world.mine", label: "Camp gear" });
  assert.equal(out.newPack, "world.camp-gear", JSON.stringify(out));
  assert.deepEqual([...t.packs.keys()], ["world.camp-gear"]);
  assert.equal(t.packs.get("world.camp-gear").locked, true);
  assert.deepEqual([...t.h.world.packs.keys()].filter((k) => k.startsWith("world.")), ["world.camp-gear"]);
  const undone = await t.undo(out.undoId);
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.deepEqual([...t.packs.keys()], ["world.mine"]);
  assert.deepEqual(t.names("world.mine"), ["Rope", "Torch"]);
});

run("lock and unlock: unlocking asks, undo restores the state", async () => {
  const t = await make();
  const pack = t.mine();
  const out = await t.call("pack_lock", { pack: "world.mine", locked: true });
  assert.equal(pack.locked, true, JSON.stringify(out));
  assert.equal(t.state.dialogs.length, 0);
  assert.ok((await t.call("pack_lock", { pack: "world.mine", locked: false })).ok);
  assert.equal(t.state.dialogs.length, 1);
  const info = await t.call("pack_info", {});
  assert.equal(info.world.find((p) => p.id === "world.mine").writable, true, JSON.stringify(info));
});

run("import into the world, into a new folder, and undo it", async () => {
  const t = await make();
  t.add({ name: "things", label: "Theirs", type: "Item", packageType: "module", packageName: "on" }, ["Rope", "Torch"]);
  const out = await t.call("pack_import", { pack: "on.things", folder: "Camp", createFolder: true });
  assert.equal(out.imported.length, 2, JSON.stringify(out));
  assert.equal(t.worldItems.size, 2);
  assert.equal(game.folders.size, 1);
  assert.equal([...t.worldItems.values()][0]._source.folder, [...game.folders.keys()][0]);
  const undone = await t.undo(out.undoId);
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.equal(t.worldItems.size, 0);
  assert.equal(game.folders.size, 0);
  assert.equal(t.state.dialogs.length, 1);
});
