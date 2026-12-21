// The generic document tools, with the real bridge running over fake Foundry globals.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { DOCUMENT_TOOLS } from "../src/documents-tools.mjs";
import { merge, expand } from "../src/write/diff.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import { checkOp, unsafe, playersSee, isBulk, MAX_BULK } from "../../scripts/guard.mjs";

const KEYS = { Actor: "actors", JournalEntry: "journal", Item: "items", Folder: "folders", RollTable: "tables", Playlist: "playlists", Cards: "cards", Scene: "scenes" };
const FIELDS = { Item: "items", JournalEntryPage: "pages", TableResult: "results", PlaylistSound: "sounds", Card: "cards" };
const copy = (v) => structuredClone(v);

/** game.*, foundry.*, getDocumentClass as far as bridge.mjs needs them, backed by the fake world's state. */
function fakeFoundry(state, socket, gm) {
  const notify = (type, action, result, parentUuid) => socket.receive("modifyDocument", { type, action, operation: parentUuid ? { parentUuid } : {}, result });
  const collection = (list, wrap) => {
    const all = () => list().map(wrap);
    return {
      get: (id) => { const raw = list().find((d) => d._id === id); return raw ? wrap(raw) : undefined; },
      some: (f) => all().some(f), filter: (f) => all().filter(f), [Symbol.iterator]: () => all()[Symbol.iterator](),
    };
  };
  function wrap(type, raw, parent) {
    const uuid = parent ? `${parent.documentName}.${parent.id}` : undefined;
    const home = () => (parent ? parent.raw[FIELDS[type]] : state[KEYS[type]]);
    const doc = {
      raw, documentName: type, id: raw._id, name: raw.name, type: raw.type, folder: raw.folder, parent,
      toObject: () => copy(raw),
      clone: () => ({ updateSource() {} }),
      async delete() { home().splice(home().indexOf(raw), 1); notify(type, "delete", [raw._id], uuid); },
      async update(changes, options = {}) {
        const i = home().indexOf(raw);
        home()[i] = options.recursive === false ? { ...raw, ...changes } : merge(raw, expand(changes));
        notify(type, "update", [{ _id: raw._id }], uuid);
      },
      async createEmbeddedDocuments(child, list) {
        (raw[FIELDS[child]] ??= []).push(...copy(list));
        notify(child, "create", list, `${type}.${raw._id}`);
        return list;
      },
    };
    for (const [child, field] of Object.entries(FIELDS)) {
      if (Array.isArray(raw[field])) doc[field] = collection(() => raw[field], (r) => wrap(child, r, doc));
    }
    return doc;
  }
  const game = {
    user: { isGM: true }, i18n: { lang: "pl", format: (k) => k, localize: (k) => k },
    users: [{ id: "gm", isGM: true }, { id: "p1", isGM: false }],
    settings: { get: (_m, key) => (key === "allowEdits" ? true : "MCP") },
    modules: new Map([["moinens-mcp", { version: "0" }]]), model: { Item: { gear: { price: 0 } } },
    documentTypes: { Item: ["base", "gear"], Actor: ["npc"] },
  };
  for (const [type, key] of Object.entries(KEYS)) game[key === "journal" ? "journal" : key] = collection(() => state[key], (r) => wrap(type, r));
  game.combats = collection(() => state.combats, (r) => ({ ...r, scene: r.scene }));
  const fog = [];
  Object.assign(globalThis, {
    game,
    CONFIG: { Item: {}, Actor: {} },
    foundry: {
      utils: {
        deepClone: copy, escapeHTML: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
        mergeObject: (a, b) => merge(a, b), getProperty: (o, path) => path.split(".").reduce((n, k) => n?.[k], o),
      },
      data: { fields: {} },
      applications: { api: { DialogV2: { wait: async (options) => { gm.dialogs.push(options); gm.onDialog?.(); return gm.answer; } } } },
    },
    getDocumentClass: (type) => {
      if (type === "FogExploration") return { database: { get: async (_c, { query }) => fog.filter((f) => f.scene === query.scene) } };
      const cls = function (data) { if (!data.name && type !== "TableResult") throw new Error(`${type}: name required`); };
      cls.create = async (data) => { state[KEYS[type]].push(copy(data)); notify(type, "create", [data]); return data; };
      return cls;
    },
    fromUuid: async () => null,
  });
  return { fog };
}

async function world() {
  const s = await setup();
  const { state } = s;
  state.items.push(
    { _id: "it1", name: "Rope", type: "gear", folder: null, system: { price: 1 }, ownership: { default: 0 } },
    { _id: "it2", name: "Lamp", type: "gear", folder: null, system: { price: 2 }, ownership: { default: 0 } },
    { _id: "it3", name: "Map", type: "gear", folder: null, system: { price: 3 }, ownership: { default: 2 } },
  );
  state.tables.push({ _id: "t1", name: "Loot", formula: "1d2", folder: null, ownership: { default: 0 }, results: [{ _id: "r1", type: "text", name: "", description: "<p>Coin</p>", weight: 2, range: [1, 2] }] });
  state.playlists.push({ _id: "pl1", name: "Tavern", folder: null, playing: false, ownership: { default: 0 }, sounds: [{ _id: "s1", name: "Lute", path: "a.ogg", playing: false, volume: 0.5 }] });
  state.scenes.push(
    { _id: "sc1", name: "Cellar", active: false, navigation: true, folder: null, ownership: { default: 0 }, tokens: [{ _id: "tk1" }], walls: [], sounds: [{ _id: "amb" }], regions: [] },
    { _id: "sc2", name: "Now", active: true, navigation: true, folder: null, ownership: { default: 0 }, regions: [] },
  );
  state.cards.push({ _id: "c1", name: "Deck", type: "deck", folder: null, ownership: { default: 0 }, cards: [{ _id: "k1", name: "Ace", drawn: true }] });

  s.world.writer.timeouts.write = 30_000; // the real bridge keeps a second in reserve
  const socket = s.socket();
  const gm = { answer: "yes", dialogs: [], writes: [] };
  const extra = fakeFoundry(state, socket, gm);
  const bridge = createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
  const emit = socket.emit.bind(socket);
  socket.emit = (event, ...args) => {
    const [first, ack] = args;
    if (event === "modifyDocument" && first.action === "get" && first.type !== "Setting") {
      return ack({ result: copy(state[KEYS[first.type]].filter((d) => first.operation.query._id__in.includes(d._id))) }), true;
    }
    if (event === "userQuery" && socket.gmTab) {
      const [, , , data, options, answer] = args;
      gm.writes.push(data.kind);
      bridge(JSON.parse(JSON.stringify(data)), { user: { id: "gm", name: "MCP", role: 3 }, timeout: options.timeout })
        .then((value) => answer({ status: "fulfilled", value }), (e) => answer({ status: "rejected", reason: e.message }));
      return true;
    }
    return emit(event, ...args);
  };
  socket.apply = (type, action, operation) => {
    let list;
    if (operation.parentUuid) {
      const [rootType, rootId] = operation.parentUuid.split(".");
      list = state[KEYS[rootType]].find((d) => d._id === rootId)[FIELDS[type]] ??= [];
    } else list = state[KEYS[type]];
    if (action === "create") list.push(...copy(operation.data));
    if (action === "delete") for (const id of operation.ids) list.splice(list.findIndex((d) => d._id === id), 1);
    if (action === "update") {
      for (const u of operation.updates) {
        const i = list.findIndex((d) => d._id === u._id);
        list[i] = operation.recursive === false ? { ...list[i], ...copy(u) } : merge(list[i], expand(u));
      }
    }
  };
  // the documents added above reach the server's cache as if another client had made them
  for (const [type, key] of Object.entries(KEYS)) socket.receive("modifyDocument", { type, action: "update", operation: {}, result: state[key] });
  const call = async (name, args = {}) => {
    const tool = DOCUMENT_TOOLS.find((t) => t.name === name);
    if (!tool) return s.call(name, args);
    const result = await callTool(s.world, tool, args);
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  const of = (type, id) => state[KEYS[type]].find((d) => d._id === id);
  return { ...s, call, gm, of, socket: () => socket, ...extra, done: () => s.world.close() };
}

test("tables and playlists nobody sees are edited without a tab; undo restores", async () => {
  const w = await world();
  const before = copy(w.of("RollTable", "t1"));
  const preview = await w.call("doc_update", { type: "RollTable", doc: "Loot", add: [{ description: "Gem" }], dryRun: true });
  assert.equal(preview.changes[0].change, "updated", JSON.stringify(preview));
  assert.deepEqual(w.of("RollTable", "t1"), before);
  const out = await w.call("doc_update", { type: "RollTable", doc: "t1", changes: { formula: "1d3" }, add: [{ description: "Gem" }], edit: [{ ref: "Coin", changes: { description: "Gold" } }] });
  assert.ok(out.ok, JSON.stringify(out));
  assert.deepEqual(w.of("RollTable", "t1").results[1].range, [3, 3]);
  // taking the added result back is a deletion
  assert.match((await w.call("undo")).error, /blocked without a Gamemaster/);
  w.socket().gmTab = true;
  assert.ok((await w.call("undo")).ok);
  assert.deepEqual(w.of("RollTable", "t1"), before);
  w.socket().gmTab = false;
  w.gm.dialogs.length = 0;

  const made = await w.call("doc_create", { type: "RollTable", name: "New", children: [{ description: "a", weight: 3 }, { description: "b" }] });
  assert.ok(made.ok, JSON.stringify(made));
  const table = w.state.tables.at(-1);
  assert.equal(table.formula, "1d4");
  assert.deepEqual(table.results.map((r) => r.range), [[1, 3], [4, 4]]);
  assert.equal(w.gm.dialogs.length, 0);
  assert.match((await w.call("undo")).error, /blocked without a Gamemaster/);
  w.done();
});

test("audio is never started, a playing sound is not removed", async () => {
  const w = await world();
  w.socket().gmTab = true;
  assert.match((await w.call("doc_update", { type: "Playlist", doc: "pl1", changes: { playing: true } })).error, /cannot be written/);
  assert.match((await w.call("doc_update", { type: "Playlist", doc: "pl1", edit: [{ ref: "Lute", changes: { playing: true } }] })).error, /cannot be written/);
  assert.match((await w.call("doc_create", { type: "Playlist", name: "P", children: [{ name: "x", path: "x.ogg", playing: true }] })).error, /cannot be written/);
  w.of("Playlist", "pl1").sounds[0].playing = true;
  w.socket().receive("modifyDocument", { type: "Playlist", action: "update", operation: {}, result: [{ _id: "pl1" }] });
  assert.match((await w.call("doc_delete", { type: "Playlist", doc: "pl1" })).error, /playing/);
  assert.match((await w.call("doc_update", { type: "Playlist", doc: "pl1", remove: ["Lute"] })).error, /playing/);
  // the volume of a playing sound is heard at once: confirmed
  w.gm.answer = "no";
  assert.match((await w.call("doc_update", { type: "Playlist", doc: "pl1", edit: [{ ref: "Lute", changes: { volume: 1 } }] })).error, /nothing was changed/);
  assert.equal(w.of("Playlist", "pl1").sounds[0].volume, 0.5);
  const copied = await w.call("doc_duplicate", { type: "Playlist", doc: "pl1" });
  assert.ok(copied.ok, JSON.stringify(copied));
  assert.equal(w.state.playlists.at(-1).sounds[0].playing, false);
  w.done();
});

test("what players see is confirmed, with full escaped values", async () => {
  const w = await world();
  w.socket().gmTab = true;
  const hidden = await w.call("doc_update", { type: "Item", doc: "Rope", changes: { "system.price": 5 } });
  assert.ok(hidden.ok, JSON.stringify(hidden));
  assert.equal(w.gm.dialogs.length, 0);
  const seen = await w.call("doc_update", { type: "Item", doc: "Map", changes: { name: "<b>Big map</b>" } });
  assert.ok(seen.ok, JSON.stringify(seen));
  assert.equal(w.gm.dialogs.length, 1);
  assert.ok(w.gm.dialogs[0].content.includes("Map</span> → ") && w.gm.dialogs[0].content.includes("&lt;b&gt;Big map"), w.gm.dialogs[0].content);
  assert.match((await w.call("doc_update", { type: "Item", doc: "Rope", changes: { "system.nope": 1 } })).error, /no such field/);
  assert.match((await w.call("doc_update", { type: "Item", doc: "Rope", changes: { flags: { x: 1 } } })).error, /cannot be written/);
  w.done();
});

test("bulk update and delete: always confirmed with the list, capped, undone completely", async () => {
  const w = await world();
  const items = copy(w.state.items);
  assert.match((await w.call("bulk_delete", { type: "Item", filter: { all: true } })).error, /blocked without a Gamemaster/);
  w.socket().gmTab = true;
  assert.match((await w.call("bulk_delete", { type: "Item", filter: {} })).error, /filter is empty/);
  w.gm.answer = "no";
  assert.match((await w.call("bulk_delete", { type: "Item", filter: { all: true } })).error, /nothing was deleted/);
  assert.equal(w.state.items.length, 3);
  w.gm.answer = "yes";
  const moved = await w.call("bulk_update", { type: "Item", docs: ["Rope", "Lamp"], changes: { folder: "Gear/Old" }, createFolder: true });
  assert.ok(moved.ok, JSON.stringify(moved));
  assert.equal(w.state.folders.filter((f) => f.type === "Item").length, 2);
  assert.ok(w.state.items[0].folder && w.state.items[0].folder === w.state.items[1].folder);
  const dialog = w.gm.dialogs.at(-1).content;
  assert.ok(dialog.includes("Rope") && dialog.includes("Lamp"));
  assert.ok((await w.call("undo")).ok);
  assert.deepEqual(w.state.items.map((i) => i.folder), [null, null, null]);
  assert.equal(w.state.folders.filter((f) => f.type === "Item").length, 0);

  const gone = await w.call("bulk_delete", { type: "Item", filter: { subtype: "gear" } });
  assert.ok(gone.ok, JSON.stringify(gone));
  assert.equal(w.state.items.length, 0);
  assert.ok((await w.call("undo")).ok);
  assert.deepEqual([...w.state.items].sort((a, b) => a._id.localeCompare(b._id)), items);

  for (let i = 0; i < MAX_BULK; i++) w.state.items.push({ _id: `x${i}`, name: `x${i}`, type: "gear", folder: null });
  w.socket().receive("modifyDocument", { type: "Item", action: "create", operation: {}, result: w.state.items });
  assert.match((await w.call("bulk_delete", { type: "Item", filter: { all: true } })).error, /at most 100/);
  w.done();
});

test("scenes: copy, delete and undo; refused when something would be lost", async () => {
  const w = await world();
  w.socket().gmTab = true;
  assert.match((await w.call("doc_delete", { type: "Scene", doc: "Now" })).error, /active scene/);
  const dup = await w.call("doc_duplicate", { type: "Scene", doc: "Cellar", name: "Cellar 2" });
  assert.ok(dup.ok, JSON.stringify(dup));
  const made = w.state.scenes.at(-1);
  assert.deepEqual([made.name, made.active, made.navigation, made.tokens, made.sounds], ["Cellar 2", false, false, [{ _id: "tk1" }], [{ _id: "amb" }]]);
  assert.ok((await w.call("undo")).ok);
  assert.equal(w.state.scenes.length, 2);

  w.fog.push({ scene: "sc1" });
  assert.match((await w.call("doc_delete", { type: "Scene", doc: "sc1" })).error, /fog of war/);
  w.fog.length = 0;
  w.state.combats.push({ _id: "cb", scene: "sc1" });
  assert.match((await w.call("doc_delete", { type: "Scene", doc: "sc1" })).error, /combat/);
  w.state.combats.length = 0;
  const full = copy(w.of("Scene", "sc1"));
  assert.ok((await w.call("doc_delete", { type: "Scene", doc: "sc1" })).ok);
  assert.ok((await w.call("undo")).ok);
  assert.deepEqual(w.of("Scene", "sc1"), full);

  w.of("Scene", "sc1").regions = [{ _id: "g", behaviors: [{ _id: "b", type: "executeScript" }] }];
  w.socket().receive("modifyDocument", { type: "Scene", action: "update", operation: {}, result: [{ _id: "sc1" }] });
  assert.match((await w.call("doc_duplicate", { type: "Scene", doc: "sc1" })).error, /scripts or macros/);
  w.done();
});

test("folders and card stacks: only what can be undone is deleted", async () => {
  const w = await world();
  w.socket().gmTab = true;
  assert.match((await w.call("doc_delete", { type: "Cards", doc: "Deck" })).error, /drawn or dealt/);
  assert.match((await w.call("doc_update", { type: "Cards", doc: "Deck", remove: ["Ace"] })).error, /drawn or dealt/);
  assert.match((await w.call("doc_delete", { type: "Folder", doc: "Villains" })).error, /not empty/);
  const made = await w.call("doc_create", { type: "Folder", name: "Traps", subtype: "RollTable" });
  assert.ok(made.ok, JSON.stringify(made));
  const id = w.state.folders.at(-1)._id;
  assert.ok((await w.call("doc_move", { type: "RollTable", doc: "Loot", folder: "Traps" })).ok);
  assert.equal(w.of("RollTable", "t1").folder, id);
  assert.match((await w.call("doc_move", { type: "Folder", doc: "Villains", folder: "Villains/Minions" })).error, /inside itself/);
  w.done();
});

test("bridge: a bulk or visible change without the confirmation step is refused", async () => {
  const w = await world();
  const bridge = createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
  const user = { id: "gm", name: "MCP", role: 3 };
  const op = (id) => ({ action: "update", type: "Item", id, parent: null, data: { sort: 1 } });
  await assert.rejects(bridge({ kind: "write", ops: [op("it1"), op("it2")], requestId: "a" }, { user }), /not confirmed/);
  await assert.rejects(bridge({ kind: "write", ops: [op("it3")], requestId: "b" }, { user }), /not confirmed/);
  assert.deepEqual(await bridge({ kind: "write", ops: [op("it1")], requestId: "c" }, { user }), { done: 1 });
  w.done();
});

test("pure rules", () => {
  for (const bad of [
    { type: "Macro", action: "create", id: "m", data: { name: "m" } },
    { type: "Scene", action: "update", id: "s", data: { weather: "rain" } },
    { type: "Scene", action: "create", id: "s", data: { name: "s", active: true } },
    { type: "RollTable", action: "update", id: "t", data: { results: [] } },
    { type: "Item", action: "create", id: "i", data: { name: "i", type: "gear", effects: [] } },
    { type: "Card", action: "create", id: "k", data: { name: "k" } },
  ]) assert.throws(() => checkOp(bad), undefined, JSON.stringify(bad));
  assert.ok(playersSee({ ownership: { default: 0, p: 2 } }, ["p"]));
  assert.ok(!playersSee({ ownership: { default: 0, gm: 3 } }, ["p"]));
  assert.ok(!playersSee({ navigation: false, ownership: { default: 2 } }, []));
  assert.ok(!isBulk([{ type: "Folder", action: "create", id: "f" }, { type: "Item", action: "update", id: "i" }]));
  assert.equal(unsafe({ type: "Cards", action: "delete", id: "c" }, { _id: "c", cards: [{ _id: "k", origin: "c" }] }), null);
});

test("a new scene with a picture and activation is one dialog that says so", async () => {
  const { gm, state, call, socket } = await world();
  socket().gmTab = true;
  globalThis.foundry.applications.apps = { FilePicker: { implementation: { browse: async () => ({ files: ["maps/cave.webp"] }) } } };
  globalThis.foundry.canvas = { loadTexture: async () => ({ width: 1600, height: 900 }) };
  const classes = globalThis.getDocumentClass;
  const activated = [];
  globalThis.getDocumentClass = (type) => {
    const cls = classes(type);
    if (type !== "Scene") return cls;
    const scene = function () {};
    scene.create = async (data) => Object.assign(await cls.create(data), { activate: async () => { activated.push(data._id); } });
    return scene;
  };
  const args = { type: "Scene", name: "Cave", background: "maps/cave.webp", grid: { size: 50 }, activate: true };
  const preview = await call("doc_create", { ...args, dryRun: true });
  assert.equal(preview.gamemasterAsked, true, preview.error);
  assert.deepEqual([preview.changes[0].data.width, preview.changes[0].data.height], [1600, 900]);
  assert.equal(preview.previousActiveScene.name, "Now");
  assert.equal(gm.dialogs.length, 0);
  const done = await call("doc_create", args);
  assert.equal(done.ok, true, done.error);
  assert.equal(gm.dialogs.length, 1);
  assert.match(gm.dialogs[0].content, /aktywowana/);
  const made = state.scenes.at(-1);
  assert.deepEqual([made.active, made.grid.size, made.levels[0].background.src], [false, 50, "maps/cave.webp"]);
  assert.deepEqual(activated, [made._id]);
});

test("an actor gets permissions and token settings at creation", async () => {
  const { state, call, socket } = await world();
  socket().gmTab = true;
  globalThis.foundry.applications.apps = { FilePicker: { implementation: { browse: async () => ({ files: ["t.webp"] }) } } };
  const made = await call("actor_create", { name: "Orc", type: "npc", users: { GM: "owner" }, default: "limited", token: { src: "t.webp", disposition: "hostile" } });
  assert.equal(made.ok, true, made.error);
  const actor = state.actors.at(-1);
  assert.deepEqual(actor.ownership, { default: 1, gm: 3 });
  assert.deepEqual([actor.prototypeToken.texture.src, actor.prototypeToken.disposition], ["t.webp", -1]);
  assert.match((await call("actor_create", { name: "O2", type: "npc", token: { flags: {} } })).error, /cannot be set on a prototype token.*field_help \{topic: "prototype_token"\}/);
});

test("macro and compendium folders: create, rename, delete; macro folders need the macros area", async () => {
  const w = await world();
  w.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({}) });
  assert.match((await w.call("doc_create", { type: "Folder", name: "Quakes", subtype: "Macro" })).error, /macros/);
  assert.equal(w.state.folders.filter((f) => f.type === "Macro").length, 0);
  w.state.settings.at(-1).value = JSON.stringify({ macros: true });
  // deletions are confirmed in the Gamemaster's tab
  w.socket().gmTab = true;
  Object.assign(globalThis.game, { macros: [], packs: [] });
  const stored = globalThis.game.settings.get;
  globalThis.game.settings.get = (m, key) => (key === "areas" ? { macros: true } : stored(m, key));
  for (const subtype of ["Macro", "Compendium"]) {
    const made = await w.call("doc_create", { type: "Folder", name: `${subtype} box`, subtype });
    assert.ok(made.ok, JSON.stringify(made));
    const renamed = await w.call("doc_update", { type: "Folder", doc: `${subtype} box`, changes: { name: `${subtype} crate` } });
    assert.ok(renamed.ok, JSON.stringify(renamed));
    const gone = await w.call("doc_delete", { type: "Folder", doc: `${subtype} crate` });
    assert.ok(gone.ok, JSON.stringify(gone));
    const back = await w.call("undo", { id: gone.undoId });
    assert.ok(back.ok, JSON.stringify(back));
  }
});
