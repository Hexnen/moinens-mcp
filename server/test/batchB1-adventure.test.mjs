import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { ADVENTURE_TOOLS } from "../src/adventure-tools.mjs";
import * as admin from "../../scripts/admin.mjs";
import { createBridge } from "../../scripts/bridge.mjs";

let h, settings, dialog, world, packs, imports;
const NAMES = { actors: "Actor", combats: "Combat", items: "Item", journal: "JournalEntry", scenes: "Scene", tables: "RollTable", macros: "Macro", cards: "Cards", playlists: "Playlist", folders: "Folder" };

const adventureData = () => ({
  _id: "adv1", name: "The Heist",
  actors: [{ _id: "aa1", name: "Thug" }, { _id: "aa2", name: "Boss" }],
  scenes: [{ _id: "sc1", name: "Bank", active: true, navigation: true, regions: [] },
    { _id: "sc2", name: "Trap", regions: [{ behaviors: [{ type: "executeScript" }] }] }],
  macros: [{ _id: "mc1", name: "Alarm", type: "script", command: "ui.notifications.warn('x')" }],
  playlists: [{ _id: "pl1", name: "Tune", playing: true, sounds: [{ _id: "s1", playing: true }] }],
  folders: [{ _id: "fo1", name: "Heist", type: "Actor" }],
});

beforeEach(async () => {
  h = await setup();
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: {} };
  dialog = { answer: "yes", shown: [], during: null };
  world = Object.fromEntries(Object.values(NAMES).map((n) => [n, new Map()]));
  imports = [];
  const wrap = (type, d) => ({ ...structuredClone(d), id: d._id, toObject: () => structuredClone(d) });
  const collection = (type) => ({ has: (id) => world[type].has(id), get: (id) => (world[type].has(id) ? wrap(type, world[type].get(id)) : undefined), [Symbol.iterator]: () => [...world[type].values()].map((d) => wrap(type, d))[Symbol.iterator]() });
  const classOf = (type) => ({
    async createDocuments(list) { list.forEach((d) => world[type].set(d._id, structuredClone(d))); return list.map((d) => wrap(type, d)); },
    async updateDocuments(list) { list.forEach((d) => world[type].set(d._id, structuredClone(d))); return list.map((d) => wrap(type, d)); },
    async deleteDocuments(ids) { ids.forEach((id) => world[type].delete(id)); return ids; },
    database: { get: async () => [] },
  });
  const source = adventureData();
  const adventure = {
    ...source, id: "adv1",
    async prepareImport({ importFields = [] }) {
      const toCreate = {}; const toUpdate = {}; let documentCount = 0;
      for (const [field, type] of Object.entries(NAMES)) {
        if (importFields.length && !importFields.includes(field)) continue;
        const docs = structuredClone(source[field] ?? []);
        const [c, u] = [docs.filter((d) => !world[type].has(d._id)), docs.filter((d) => world[type].has(d._id))];
        if (c.length) { toCreate[type] = c; documentCount += c.length; }
        if (u.length) { toUpdate[type] = u; documentCount += u.length; }
      }
      return { toCreate, toUpdate, documentCount };
    },
    async import(options) {
      const data = await this.prepareImport(options);
      for (const fn of options.preImport ?? []) await fn.call(this, data, options);
      imports.push(options);
      const created = {}; const updated = {};
      for (const [type, docs] of Object.entries(data.toCreate)) created[type] = await classOf(type).createDocuments(docs);
      for (const [type, docs] of Object.entries(data.toUpdate)) updated[type] = await classOf(type).updateDocuments(docs);
      return { created, updated };
    },
  };
  packs = new Map([
    ["mod.adv", { collection: "mod.adv", documentName: "Adventure", metadata: { label: "Heists" }, getDocument: async (id) => (id === "adv1" ? adventure : null) }],
    ["mod.mac", { collection: "mod.mac", documentName: "Macro", metadata: { label: "Tools" }, getDocument: async (id) => (id === "mc9" ? { id: "mc9", name: "Rest", type: "script", command: "ui.notifications.info('rest')\r\n", img: "icons/svg/d20.svg" } : null) }],
  ]);
  h.world.packs.set("mod.adv", { id: "mod.adv", type: "Adventure", label: "Heists", index: new Map([["adv1", { _id: "adv1", name: "The Heist" }]]), folders: [] });
  h.world.packs.set("mod.mac", { id: "mod.mac", type: "Macro", label: "Tools", index: new Map([["mc9", { _id: "mc9", name: "Rest" }]]), folders: [] });
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const macroStore = [];
  const folders = [];
  globalThis.game = {
    user: { id: "gm1", isGM: true, hotbar: {} }, world: { id: "w" }, users: [{ id: "p1", name: "Ola", isGM: false }],
    packs: { get: (id) => packs.get(id) },
    collections: { get: (type) => (type === "Macro" ? { has: (id) => macroStore.some((m) => m._id === m), get: (id) => macroStore.find((m) => m._id === id) } : collection(type)) },
    folders: { get: (id) => folders.find((f) => f._id === id), [Symbol.iterator]: () => folders[Symbol.iterator]() },
    macros: { get: (id) => { const d = macroStore.find((m) => m._id === id); return d && { ...d, id: d._id, toObject: () => structuredClone(d), async delete() { macroStore.splice(macroStore.indexOf(d), 1); } }; }, [Symbol.iterator]: () => macroStore[Symbol.iterator]() },
    combats: [], modules: { get: () => ({ version: "1" }) }, i18n: { lang: "en", has: () => false, localize: (k) => k },
    settings: { get: (_m, k) => settings[k], set: async (_m, k, v) => { settings[k] = v; } },
  };
  globalThis.getDocumentClass = (type) => (type === "Macro"
    ? { async create(data) { macroStore.push({ ...structuredClone(data), ownership: { ...data.ownership, gm: 3 } }); return data; } }
    : type === "Folder" ? { async create(d) { folders.push(d); return d; }, async createDocuments(l) { folders.push(...l); return l; }, async deleteDocuments() {} } : classOf(type));
  const files = { data: ["icons-mine/a.webp"], public: ["icons/svg/d20.svg"] };
  globalThis.foundry = {
    utils: { escapeHTML: (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"), deepClone: (v) => structuredClone(v), randomID: () => "x".repeat(16) },
    applications: {
      apps: { FilePicker: { implementation: { browse: async (src, dir) => ({ files: files[src].filter((f) => f.startsWith(`${dir}/`)) }) } } },
      instances: new Map(),
      api: { DialogV2: { wait: async (o) => { dialog.shown.push(o.content); dialog.during?.(); return dialog.answer; } } },
    },
  };
  const bridge = admin.guardCalls(createBridge({ silentUnlessActing: async () => {}, confirm: async () => true }));
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    try {
      return structuredClone(await bridge(structuredClone(data), { user: { id: "u", name: "MCP", role: 3 }, timeout: 10_000 }));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  h.macroStore = macroStore;
});

async function call(name, args = {}) {
  const tool = ADVENTURE_TOOLS.find((t) => t.name === name);
  if (!tool) return h.call(name, args);
  const result = await callTool(h.world, tool, args);
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}

test("dryRun lists what would be created, what is left out and why; nothing is written", async () => {
  const out = await call("adventure_import", { pack: "Heists", adventure: "heist", dryRun: true });
  assert.equal(out.create.Actor.count, 2);
  assert.deepEqual(out.create.Scene.names, ["Bank"]);
  assert.equal(out.create.Macro, undefined);
  assert.ok(out.skipped.some((s) => s.type === "Macro" && /macros area is switched off/.test(s.why)));
  assert.ok(out.skipped.some((s) => s.type === "Scene" && /run scripts/.test(s.why)));
  assert.equal(world.Actor.size, 0);
  assert.equal(dialog.shown.length, 0);
});

test("import: confirmed once, scenes inactive, playlists silent, macros and code scenes left out, undo deletes", async () => {
  const done = await call("adventure_import", { pack: "mod.adv", adventure: "adv1" });
  assert.equal(done.ok, true);
  assert.deepEqual(done.created, { Actor: 2, Scene: 1, Playlist: 1, Folder: 1 });
  assert.equal(world.Macro.size, 0);
  assert.deepEqual([world.Scene.get("sc1").active, world.Scene.get("sc1").navigation], [false, false]);
  assert.equal(world.Playlist.get("pl1").playing, false);
  assert.equal(world.Playlist.get("pl1").sounds[0].playing, false);
  assert.equal(dialog.shown.length, 1);
  assert.match(dialog.shown[0], /Thug/);
  assert.match(dialog.shown[0], /Left out: Macro &quot;Alarm&quot;|Left out: Macro "Alarm"/);
  assert.equal(imports[0].dialog, false);
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true);
  assert.equal(world.Actor.size + world.Scene.size + world.Playlist.size, 0);
});

test("existing documents are never overwritten unless asked; overwriting says so and undo restores them", async () => {
  world.Actor.set("aa1", { _id: "aa1", name: "Old thug" });
  const dry = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", dryRun: true });
  assert.match(dry.blocked, /overwritten/);
  assert.deepEqual(dry.overwrite.Actor.names, ["Thug"]);
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /overwritten[\s\S]*overwrite: true/);
  assert.equal(world.Actor.size, 1);
  assert.equal(dialog.shown.length, 0);
  const done = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", overwrite: true });
  assert.deepEqual(done.overwritten, { Actor: 1 });
  assert.equal(world.Actor.get("aa1").name, "Thug");
  assert.match(dialog.shown[0], /OVERWRITTEN/);
  await call("undo", { id: done.undoId });
  assert.equal(world.Actor.get("aa1").name, "Old thug");
  assert.equal(world.Actor.has("aa2"), false);
});

test("undo of an import that only overwrote (nothing created) restores the old documents", async () => {
  world.Actor.set("aa1", { _id: "aa1", name: "Old thug" });
  world.Actor.set("aa2", { _id: "aa2", name: "Old boss" });
  const done = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["actors"], overwrite: true });
  assert.deepEqual(done.overwritten, { Actor: 2 });
  assert.equal(world.Actor.get("aa1").name, "Thug");
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true, JSON.stringify(undone));
  assert.equal(world.Actor.get("aa1").name, "Old thug");
  assert.equal(world.Actor.get("aa2").name, "Old boss");
});

test("macros are imported only with the macros area on, and the whole code is shown", async () => {
  settings.areas = { macros: true };
  const dry = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["macros"], dryRun: true });
  assert.deepEqual(dry.create.Macro.names, ["Alarm"]);
  const done = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["macros"] });
  assert.deepEqual(done.created, { Macro: 1 });
  assert.match(dialog.shown[0], /ui\.notifications\.warn/);
  assert.equal(world.Macro.get("mc1").ownership.default, 0);
});

test("a switched off area blocks the import, also one that switches off while the dialog is open", async () => {
  settings.areas = { actors: false };
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /actors/);
  assert.equal((await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["scenes"], dryRun: true })).blockedAreas, undefined);
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["actors"], dryRun: true })).blockedAreas, /actors/);
  settings.areas = {};
  dialog.during = () => { settings.areas = { scenes: false }; };
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /switched off changes in this area: scenes/);
  assert.equal(world.Actor.size + world.Scene.size, 0);
  settings.areas = {};
  dialog.during = null;
  dialog.answer = "no";
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /not confirmed/);
  assert.equal(world.Actor.size, 0);
});

test("a changed world while the dialog is open stops the import; wrong packs and fields are refused", async () => {
  dialog.during = () => { world.Actor.set("aa2", { _id: "aa2", name: "Intruder" }); };
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /changed while the dialog was open|overwritten/);
  assert.equal(world.Actor.get("aa2").name, "Intruder");
  assert.match((await call("adventure_import", { pack: "Tools", adventure: "x" })).error, /no Adventure compendium/);
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "zzz" })).error, /no mod\.adv entry/);
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1", fields: ["bogus"] })).error, /bogus|fields/);
});

test("macro_import copies a compendium macro under the macros rules", async () => {
  assert.match((await call("macro_import", { pack: "Tools", macro: "Rest" })).error, /switched off.*macros/);
  assert.equal(h.macroStore.length, 0);
  settings.areas = { macros: true };
  const dry = await call("macro_import", { pack: "Tools", macro: "Rest", dryRun: true });
  assert.equal(dry.name, "Rest");
  assert.equal(h.macroStore.length, 0);
  dialog.answer = "no";
  assert.match((await call("macro_import", { pack: "Tools", macro: "Rest" })).error, /not confirmed/);
  dialog.answer = "yes";
  const done = await call("macro_import", { pack: "Tools", macro: "Rest", name: "Rest (copy)" });
  assert.equal(done.ok, true);
  const made = h.macroStore.at(-1);
  assert.equal([made.name, made.command, made.ownership.default].join("|"), "Rest (copy)|ui.notifications.info('rest')\n|0");
  assert.match(dialog.shown.at(-1), /Tools \(mod\.mac\)/);
  assert.match(dialog.shown.at(-1), /ui\.notifications\.info/);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(h.macroStore.length, 0);
  assert.match((await call("macro_import", { pack: "Heists", macro: "x" })).error, /no Macro compendium/);
});

test("every tool of batch B1 has an area, so none is refused as unknown", async () => {
  const { areasOfTool } = await import("../src/permissions.mjs");
  const { CHAT_MORE_TOOLS } = await import("../src/chat-more-tools.mjs");
  const { TIME_TOOLS } = await import("../src/time-tools.mjs");
  for (const t of [...CHAT_MORE_TOOLS, ...TIME_TOOLS, ...ADVENTURE_TOOLS]) assert.notEqual(areasOfTool(t.name), null, t.name);
  assert.deepEqual(areasOfTool("chat_clear"), ["chat"]);
  assert.deepEqual(areasOfTool("time_set"), ["table"]);
});

test("adventure text is new to the world: its macro links (also to its own macros) are listed in the dialog; active markup is refused", async () => {
  const adventure = await packs.get("mod.adv").getDocument("adv1");
  adventure.actors[0].system = { biography: "<p>@UUID[Macro.mc1]{▶ Alarm}</p>" }; // the same objects the import reads
  game.macros.contents = [];
  // the macros area off: the macros are left out, so the link is refused for the area, before any dialog
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /needs the "macros" area/);
  assert.equal(world.Actor.size, 0);
  settings.areas = { macros: true };
  const dry = await call("adventure_import", { pack: "mod.adv", adventure: "adv1", dryRun: true });
  assert.deepEqual(dry.macroLinks?.map((l) => [l.label, l.macro, l.uuid, l.in]), [["▶ Alarm", "Alarm", "Macro.mc1", 'Actor "Thug"']]);
  const done = await call("adventure_import", { pack: "mod.adv", adventure: "adv1" });
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.macroLinks[0].macro, "Alarm");
  assert.equal(dialog.shown.length, 1, "one dialog: the section is part of the import's own");
  assert.match(dialog.shown[0], /Links that RUN a macro when clicked.*▶ Alarm/s);
  assert.equal(world.Actor.get("aa1").system.biography, "<p>@UUID[Macro.mc1]{▶ Alarm}</p>");

  await call("undo", { id: done.undoId });
  adventure.actors[1].system = { biography: '<a href="#" onclick="steal()">x</a>' };
  dialog.shown.length = 0;
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1", dryRun: true })).error, /Actor "Boss": the data holds an event handler attribute/);
  assert.match((await call("adventure_import", { pack: "mod.adv", adventure: "adv1" })).error, /Actor "Boss": the data holds an event handler attribute/);
  assert.equal(dialog.shown.length, 0);
  assert.equal(world.Actor.size, 0);
});
