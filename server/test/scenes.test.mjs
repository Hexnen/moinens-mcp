// The scene tools against the bridge's scene handlers, on Foundry's own Scene data model
// (skipped where Foundry is not installed; set FOUNDRY_APP to its resources/app folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { SCENE_TOOLS } from "../src/scenes-tools.mjs";

const app = process.env.FOUNDRY_APP ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app";
const installed = existsSync(join(app, "common/server.mjs"));
const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);

const SCENE = "sceneAAAAAAAAAAA";
const OTHER = "sceneBBBBBBBBBBB";
const LEVEL = "defaultLevel0000";

let handlers, BaseScene, updates, missing;

if (installed) {
  await import(pathToFileURL(join(app, "common/server.mjs")).href);
  const base = globalThis.foundry;
  // the Gamemaster's file browser: every asked file is there, except the missing ones
  const browse = async (_source, dir) => ({ files: ["a.webp", "b.webp", "a.exe", "nope.webp"].map((f) => `${dir}/${f}`).filter((f) => !missing.has(f)) });
  globalThis.foundry = { ...base, applications: { apps: { FilePicker: { implementation: { browse } } } } };
  globalThis.logger ??= console;
  globalThis.CONFIG = Object.fromEntries(Object.entries(base.documents).filter(([k]) => k.startsWith("Base"))
    .map(([k, v]) => [k.slice(4), { documentClass: v }]));
  CONFIG.weatherEffects = { rain: { label: "Rain" } };
  CONFIG.Canvas = { gridStyles: { solidLines: {} }, sceneTransitions: { fade: {} } };
  BaseScene = base.documents.BaseScene;
  globalThis.getDocumentClass = (name) => CONFIG[name].documentClass;
  handlers = await import("../../scripts/scenes.mjs");
}

/** A Scene document that stores its own updates, as the server would. */
function fakeScene(data) {
  class FakeScene extends BaseScene {
    async update(changes, options = {}) {
      updates.push({ id: this.id, changes, options });
      this.updateSource(changes);
      return this;
    }
    async activate() {
      for (const s of game.scenes.values()) if (s !== this && s.active) s.updateSource({ active: false });
      return this.update({ active: true });
    }
  }
  return new FakeScene(data);
}

const collection = (docs) => new Map(docs.map((d) => [d.id, d]));

async function make({ lang = "en" } = {}) {
  const h = await setup();
  updates = [];
  missing = new Set(["maps/nope.webp"]);
  const state = { answer: true, dialogs: [], whileOpen: null };
  globalThis.game = {
    release: { version: "14.363" }, system: { id: "sys", version: "1.0", grid: { type: 1, distance: 5, units: "ft" } },
    i18n: { lang, localize: (s) => s },
    settings: { get: () => true },
    modules: new Map([["on", { active: true }], ["off", { active: false }]]),
    users: new Map([["p1", { id: "p1", active: true, isGM: false, viewedScene: null }]]),
    folders: collection([{ id: "folderSCENE00000", type: "Scene", name: "Maps" }]),
    journal: collection([{ id: "journalAAAAAAAAA", name: "Notes", pages: new Map([["pageAAAAAAAAAAAA", {}]]) }, { id: "journalBBBBBBBBB", name: "Else", pages: new Map() }]),
    playlists: collection([]),
  };
  const level = { _id: LEVEL, name: "Ground", background: { src: "maps/a.webp" } };
  const scenes = collection([
    fakeScene({ _id: SCENE, name: "Docks", levels: [level], flags: { on: { mode: "calm" } } }),
    fakeScene({
      _id: OTHER, name: "Cellar", active: true, levels: [level],
      walls: [{ _id: "wallAAAAAAAAAAAA", c: [0, 0, 100, 100] }],
    }),
  ]);
  Object.defineProperty(scenes, "active", { get: () => [...scenes.values()].find((s) => s.active) });
  game.scenes = scenes;
  for (const s of scenes.values()) h.world.docs.get("Scene").set(s.id, s.toObject());

  h.world.docs.get("Folder").set("folderSCENE00000", { _id: "folderSCENE00000", type: "Scene", name: "Maps", folder: null });
  h.world.docs.get("JournalEntry").set("journalAAAAAAAAA", { _id: "journalAAAAAAAAA", name: "Notes", pages: [{ _id: "pageAAAAAAAAAAAA", name: "P" }] });
  h.world.docs.get("JournalEntry").set("journalBBBBBBBBB", { _id: "journalBBBBBBBBB", name: "Else", pages: [] });

  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = {
      user: { name: "MCP" }, inTime: () => {},
      confirm: async (title, rows) => { state.dialogs.push({ title, rows }); state.whileOpen?.(); return state.answer; },
    };
    try {
      return structuredClone(await (handlers.reads[data.kind] ?? handlers.writes[data.kind])(data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = SCENE_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const set = (changes, more = {}) => call("scene_set", { scene: "Docks", changes, ...more });
  return { h, state, call, set, docks: scenes.get(SCENE), cellar: scenes.get(OTHER) };
}

run("scenes are read from the cache without a Gamemaster tab", async () => {
  const { h, call } = await make();
  h.world.query = async () => { throw new Error("no tab"); };
  assert.deepEqual((await call("scene_list", { active: true })).items.map((s) => s.name), ["Cellar"]);
  const got = await call("scene_get", { scene: "docks" });
  assert.equal(got.settings.grid.size, 100);
  assert.equal(got.levels[0].background.src, "maps/a.webp");
  assert.equal(got.flags.on.mode, "calm");
  assert.equal(got.placed.walls, 0);
});

run("a preview writes nothing and asks nobody", async () => {
  const { set, state, docks } = await make();
  const out = await set({ environment: { darknessLevel: 0.5 }, "level.background.src": "maps/b.webp" }, { dryRun: true });
  assert.equal(out.nothingWritten, true);
  assert.deepEqual(out.changes.map((c) => [c.path, c.before, c.after]), [["environment.darknessLevel", 0, 0.5], ["level.background.src", "maps/a.webp", "maps/b.webp"]]);
  assert.equal(updates.length + state.dialogs.length, 0);
  assert.equal(docks.environment.darknessLevel, 0);
});

run("a scene nobody sees changes without a dialog, and undo puts it back", async () => {
  const { set, call, state, docks } = await make();
  const done = await set({
    weather: "rain", "grid.distance": 2, "initial.x": 10, journal: "Notes", journalEntryPage: "pageAAAAAAAAAAAA",
    "level.background.src": "maps/b.webp", folder: "folderSCENE00000",
  });
  assert.equal(done.ok, true, done.error);
  assert.equal(state.dialogs.length, 0);
  assert.equal(docks.weather, "rain");
  assert.equal(docks.levels.get(LEVEL)._source.background.src, "maps/b.webp");
  assert.equal(docks._source.journalEntryPage, "pageAAAAAAAAAAAA");
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(docks.weather, "");
  assert.equal(docks.initial.x, null);
  assert.equal(docks._source.journal, null);
  assert.equal(docks._source.journalEntryPage, null);
  assert.equal(docks.levels.get(LEVEL)._source.background.src, "maps/a.webp");
});

run("another journal drops the old page", async () => {
  const { set, docks } = await make();
  await set({ journal: "journalAAAAAAAAA", journalEntryPage: "pageAAAAAAAAAAAA" });
  docks.updateSource({ journal: "journalAAAAAAAAA" });
  const out = await set({ journal: "journalBBBBBBBBB" });
  assert.equal(docks._source.journalEntryPage, null, JSON.stringify(out));
});

run("bad values are refused before anything happens", async () => {
  const { set, docks } = await make();
  for (const [changes, why] of [
    [{ padding: 0.13 }, /would be stored as 0\.15/],
    [{ padding: 2 }, /at most/],
    [{ "grid.size": 5 }, /at least/],
    [{ "grid.size": "100" }, /number/],
    [{ "fog.mode": 7 }, /choice/],
    [{ "grid.color": "#fff" }, /color/],
    [{ weather: "frogs" }, /one of: rain/],
    [{ journal: "journalCCCCCCCCC" }, /journal/],
    [{ "level.background.src": "maps/nope.webp" }, /no file/],
    [{ "level.background.src": "maps/a.exe" }, /extension/],
    [{ active: true }, /not a scene setting/],
    ...["//x.y/a.webp", "\\\\x\\a.webp", "/ //x.y/a.webp", "https://x.y/a.webp", "maps/%2e%2e/a.webp"]
      .map((src) => [{ "level.background.src": src }, /only a file path/]),
    [{ "tokens": [] }, /not a scene setting/],
    [{ "flags.off.x": 1 }, /active module/],
    [{ "flags.on.apiKey": "x" }, /cannot be written/],
    [{ "flags.on.mode": 5 }, /is a string now/],
    [{ "flags.moinens-mcp.x": 1 }, /active module/],
  ]) {
    const out = await set(changes);
    assert.match(out.error ?? JSON.stringify(out), why, JSON.stringify(changes));
  }
  docks.updateSource({ environment: { darknessLock: true } });
  assert.match((await set({ "environment.darknessLevel": 0.4 })).error, /locked/);
  assert.equal(updates.length, 0);
});

run("players seeing the change means the Gamemaster decides", async () => {
  const { call, state, cellar } = await make({ lang: "pl" });
  const args = { scene: "Cellar", changes: { "environment.darknessLevel": 1, name: "<img>" } };
  state.answer = false;
  assert.match((await call("scene_set", args)).error, /not confirmed/);
  assert.equal(updates.length, 0);
  assert.equal((await call("history")).changes.length, 0);
  assert.match(state.dialogs[0].rows.join(), /aktywna scena/);
  assert.match(state.dialogs[0].rows.join(), /&lt;img&gt;/);
  state.answer = true;
  await call("scene_set", args);
  assert.equal(cellar.environment.darknessLevel, 1);
});

run("nothing is applied if the scene changed while the dialog was open", async () => {
  const { call, state, cellar } = await make();
  state.whileOpen = () => cellar.updateSource({ weather: "rain" });
  assert.match((await call("scene_set", { scene: "Cellar", changes: { weather: "rain" } })).error, /changed while/);
  assert.equal(updates.length, 0);
});

run("resizing under placed things warns; padding moves them like the configuration window", async () => {
  const { call } = await make();
  const resize = await call("scene_set", { scene: "Cellar", changes: { "grid.size": 50 }, dryRun: true });
  assert.match(resize.gamemasterConfirms.join(), /do NOT move/);
  assert.equal(resize.movesPlacedObjects, undefined);
  const done = await call("scene_set", { scene: "Cellar", changes: { padding: 0.5 } });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(updates[0].options, { autoReposition: true });
  await call("undo", { id: done.undoId });
  assert.deepEqual(updates[1].options, { autoReposition: true });
});

run("module flags: added ones are removed by undo, existing ones restored", async () => {
  const { set, call, docks } = await make();
  const done = await set({ "flags.on.mode": "storm", "flags.on.deep.level": 3, "flags.sys.tags": ["a"] });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(docks.flags, { on: { mode: "storm", deep: { level: 3 } }, sys: { tags: ["a"] } });
  const back = await call("undo", { id: done.undoId });
  assert.equal(back.ok, true, back.error);
  assert.deepEqual(docks.flags, { on: { mode: "calm" } });
});

run("undo of an added flag keeps what the module stored next to it since", async () => {
  const { set, call, docks } = await make();
  const done = await set({ "flags.sys.tags": ["a"], "flags.on.deep.er.level": 3, "flags.on.deep.er.other": 4 });
  assert.equal(done.ok, true, done.error);
  docks.updateSource({ flags: { sys: { later: 1 }, on: { deep: { later: 2 } } } });
  const back = await call("undo", { id: done.undoId });
  assert.equal(back.ok, true, back.error);
  assert.deepEqual(docks.flags, { on: { mode: "calm", deep: { later: 2 } }, sys: { later: 1 } });
});

run("the dialog shows long values in full", async () => {
  const { call, state } = await make();
  const long = `${"<x>".repeat(200)}END`;
  await call("scene_set", { scene: "Cellar", changes: { "flags.on.note": long } });
  assert.match(state.dialogs[0].rows.join(), /(&lt;x&gt;){200}END/);
});

run("undo does not overwrite a later change unless forced", async () => {
  const { set, call, docks } = await make();
  const done = await set({ navName: "Port" });
  docks.updateSource({ navName: "Harbour" });
  assert.match((await call("undo", { id: done.undoId })).error, /changed it since/);
  assert.equal(docks.navName, "Harbour");
  assert.equal((await call("undo", { id: done.undoId, force: true })).ok, true);
  assert.equal(docks.navName ?? "", "");
});

run("activating asks, and undo returns to the scene that was active", async () => {
  const { call, state, docks, cellar } = await make();
  assert.equal((await call("scene_activate", { scene: "Docks", dryRun: true })).activeAfter.name, "Docks");
  assert.equal(cellar.active, true);
  state.answer = false;
  assert.match((await call("scene_activate", { scene: "Docks" })).error, /not confirmed/);
  assert.equal(docks.active, false);
  state.answer = true;
  const done = await call("scene_activate", { scene: "Docks" });
  assert.equal(docks.active && !cellar.active, true);
  const back = await call("undo", { id: done.undoId });
  assert.equal(back.ok, true, back.error);
  assert.equal(cellar.active && !docks.active, true);
});

run("the accepted values of this world can be listed", async () => {
  const { call } = await make();
  const { options } = await call("scene_get", { scene: "Docks", options: true });
  assert.equal(options.weather.rain, "Rain");
  assert.equal(options["grid.type"][1], "SQUARE");
});

run("a level's name and elevation and the thumbnail are settable and undone", async () => {
  const { set, call, docks } = await make();
  const done = await set({ "level.name": "Cellar floor", "level.elevation.bottom": -10, "level.elevation.top": 0, thumb: "maps/b.webp" });
  assert.equal(done.ok, true, done.error);
  assert.equal(docks.levels.get(LEVEL)._source.name, "Cellar floor");
  assert.deepEqual(docks.levels.get(LEVEL)._source.elevation, { bottom: -10, top: 0 });
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual(docks.levels.get(LEVEL)._source.elevation, { bottom: 0, top: 20 });
  assert.match((await set({ "level.visibility.levels": ["nope"] })).error, /level/);
  assert.match((await set({ colour: 1 })).error, /known: name, navigation/);
});

run("several scenes change with one dialog that lists each, and undo together", async () => {
  const { call, state, docks, cellar } = await make();
  const args = { scenes: ["Docks", "Cellar"], changes: { "environment.darknessLevel": 0.5 } };
  const preview = await call("scene_set", { ...args, dryRun: true });
  assert.equal(preview.gamemasterAsked, true, preview.error);
  const done = await call("scene_set", args);
  assert.equal(done.ok, true, done.error);
  assert.equal(state.dialogs.length, 1);
  const rows = state.dialogs[0].rows.join("");
  assert.equal(rows.match(/environment\.darknessLevel/g).length, 2);
  assert.match(rows, /Docks[\s\S]*Cellar/);
  assert.deepEqual([docks.environment.darknessLevel, cellar.environment.darknessLevel], [0.5, 0.5]);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual([docks.environment.darknessLevel, cellar.environment.darknessLevel], [0, 0]);
  state.answer = false;
  assert.match((await call("scene_set", args)).error, /not confirmed/);
  assert.equal(docks.environment.darknessLevel, 0);
  assert.match((await call("scene_set", { scene: "Docks", ...args })).error, /either scene or scenes/);
});
