// Scene levels, fog reset and a token's actor against the bridge's handlers, on Foundry's own Scene data
// model (skipped where Foundry is not installed; set FOUNDRY_APP to its resources/app folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { LEVEL_TOOLS } from "../src/levels-tools.mjs";
import { areasOfTool } from "../src/permissions.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const app = process.env.FOUNDRY_APP ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app";
const installed = existsSync(join(app, "common/server.mjs"));
const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);

const SCENE = "sceneAAAAAAAAAAA";
const GROUND = "defaultLevel0000";
const ROOF = "levelRoofAAAAAAA";
const A1 = "actorAAAAAAAAAAA";
const A2 = "actorBBBBBBBBBBB";
const TOKEN = "tokenAAAAAAAAAAA";
const LOW = "tokenBBBBBBBBBBB";
const ONLY = "wallAAAAAAAAAAAA";
const BOTH = "wallBBBBBBBBBBBB";
const ALL = "wallCCCCCCCCCCCC";

const COLLECTIONS = { Level: "levels", Token: "tokens", Wall: "walls", Region: "regions", AmbientLight: "lights" };

let base, handlers;
if (installed) {
  await import(pathToFileURL(join(app, "common/server.mjs")).href);
  base = globalThis.foundry;
  const browse = async (_source, dir) => ({ files: [`${dir}/a.webp`] });
  globalThis.foundry = { ...base, applications: { apps: { FilePicker: { implementation: { browse } } } } };
  globalThis.logger ??= console;
  globalThis.CONFIG = Object.fromEntries(Object.entries(base.documents).filter(([k]) => k.startsWith("Base"))
    .map(([k, v]) => [k.slice(4), { documentClass: v }]));
  globalThis.getDocumentClass = (name) => CONFIG[name].documentClass;
  // the client's "reset to the base actor"
  base.documents.BaseActorDelta.prototype.restore = async function () {
    Object.assign(this._source, { name: null, type: null, img: null, system: {}, items: [], effects: [], ownership: null, flags: {} });
  };
  handlers = await import("../../scripts/levels.mjs");
}

/** A Scene that stores embedded writes as the server does, including what goes with a deleted level. */
function fakeScene(data, writes) {
  class FakeScene extends base.documents.BaseScene {
    async createEmbeddedDocuments(name, list, options = {}) {
      writes.push(["create", name, list.length]);
      const coll = COLLECTIONS[name];
      return list.map((d) => {
        const _id = options.keepId ? d._id : `made${name}`.padEnd(16, "0");
        this.updateSource({ [coll]: [{ ...structuredClone(d), _id }] });
        return this[coll].get(_id);
      });
    }
    async updateEmbeddedDocuments(name, list) {
      writes.push(["update", name, list]);
      for (const u of list) this[COLLECTIONS[name]].get(u._id).updateSource({ ...u });
      return list;
    }
    async deleteEmbeddedDocuments(name, ids) {
      writes.push(["delete", name, ids]);
      for (const id of ids) this[COLLECTIONS[name]].delete(id);
      if (name !== "Level") return;
      for (const token of [...this.tokens]) if (ids.includes(token._source.level)) this.tokens.delete(token.id);
      for (const coll of ["walls", "regions", "lights"]) {
        for (const doc of [...this[coll]]) {
          const on = [...doc._source.levels];
          const rest = on.filter((l) => !ids.includes(l));
          if (rest.length === on.length) continue;
          if (rest.length) doc.updateSource({ levels: rest });
          else this[coll].delete(doc.id);
        }
      }
    }
  }
  return new FakeScene(data);
}

const collection = (docs) => new Map(docs.map((d) => [d.id, d]));

async function make({ active = false } = {}) {
  const h = await setup();
  const writes = [];
  const state = { answer: true, dialogs: [], whileOpen: null, fog: [], emitted: [], areas: {} };
  globalThis.CONST ??= base.CONST;
  globalThis.game = {
    i18n: { lang: "en", localize: (s) => s }, release: { version: "14.363" }, system: { id: "sys", version: "1.0", grid: { type: 1, distance: 5, units: "ft" } },
    settings: { get: (_id, key) => (key === "areas" ? state.areas : key === "reads" ? {} : true) },
    users: new Map([["p1", { id: "p1", name: "Ola", active: true, isGM: false, viewedScene: null }]]),
    actors: collection([{ id: A1, name: "Thug" }, { id: A2, name: "Boss" }]),
    combats: new Map(),
    socket: { emit: (...args) => { state.emitted.push(args); state.fog = []; } },
  };
  const scene = fakeScene({
    _id: SCENE, name: "Docks", active, initialLevel: GROUND,
    levels: [{ _id: GROUND, name: "Ground", sort: 0, elevation: { bottom: 0, top: 10 } },
      { _id: ROOF, name: "Roof", sort: 100000, elevation: { bottom: 10, top: 20 } }],
    tokens: [
      { _id: TOKEN, name: "Thug", actorId: A1, actorLink: false, level: ROOF, x: 100, y: 100, delta: { _id: TOKEN, name: "Thug", system: { health: 3 }, flags: { mod: { a: 1 } } } },
      { _id: LOW, name: "Low", actorId: A1, actorLink: false, level: GROUND },
    ],
    walls: [
      { _id: ONLY, c: [0, 0, 100, 0], levels: [ROOF] },
      { _id: BOTH, c: [0, 0, 0, 100], levels: [GROUND, ROOF] },
      { _id: ALL, c: [100, 0, 100, 100], levels: [] },
    ],
  }, writes);
  game.scenes = collection([scene]);
  const database = { get: async (_cls, { query }) => state.fog.filter((f) => f.scene === query.scene && (!query.level || f.level === query.level)) };
  CONFIG.FogExploration.documentClass = class extends base.documents.BaseFogExploration { static database = database; };
  h.world.docs.get("Scene").set(SCENE, scene.toObject());
  for (const [id, name] of [[A1, "Thug"], [A2, "Boss"]]) h.world.docs.get("Actor").set(id, { _id: id, name });

  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = {
      user: { name: "MCP" }, inTime: () => {},
      confirm: async (title, rows) => { state.dialogs.push({ title, rows }); state.whileOpen?.(); return state.answer; },
    };
    try {
      return structuredClone(await handlers.writes[data.kind](data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = LEVEL_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, { scene: "Docks", ...args });
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const snapshot = () => {
    const out = scene.toObject();
    const sorted = (list) => list.map(({ _stats, ...d }) => d).sort((a, b) => a._id.localeCompare(b._id));
    return { levels: sorted(out.levels), tokens: sorted(out.tokens), walls: sorted(out.walls) };
  };
  return { h, state, call, scene, writes, snapshot };
}

run("every level tool has an area", async () => {
  for (const tool of LEVEL_TOOLS) assert.ok(areasOfTool(tool.name)?.includes("scenes"), tool.name);
  assert.deepEqual(areasOfTool("token_actor"), ["scenes", "actors"]);
  for (const kind of Object.keys(handlers.writes)) assert.deepEqual(areasOf({ kind }), ["scenes"], kind);
});

run("a level is added and undone while empty", async () => {
  const { call, scene, state } = await make();
  const preview = await call("scene_level_add", { name: "Cellar", values: { elevation: { bottom: -10, top: 0 } }, dryRun: true });
  assert.equal(preview.nothingWritten, true, preview.error);
  assert.equal(scene.levels.size, 2);
  assert.match((await call("scene_level_add", { name: "X", values: { "background.src": "https://x.y/a.webp" } })).error, /only a file path/);
  assert.match((await call("scene_level_add", { name: "X", values: { "elevation.bottom": "1" } })).error, /number/);
  assert.match((await call("scene_level_add", { name: "X", values: { flags: 1 } })).error, /not a level setting/);
  const done = await call("scene_level_add", { name: "Cellar", values: { "elevation.bottom": -10, "elevation.top": 0, "background.src": "maps/a.webp", "visibility.levels": ["Ground"] } });
  assert.equal(done.ok, true, done.error);
  assert.equal(state.dialogs.length, 0);
  const made = scene.levels.get(done.level.id);
  assert.equal(made.elevation.bottom, -10);
  assert.deepEqual([...made._source.visibility.levels], [GROUND]);
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true, undone.error);
  assert.equal(scene.levels.size, 2);
});

run("deleting a level lists what goes, asks, and undo brings all of it back", async () => {
  const { call, scene, state, snapshot } = await make();
  const before = snapshot();
  const preview = await call("scene_level_delete", { level: "Roof", dryRun: true });
  assert.deepEqual(preview.deletedWithIt, { token: [{ id: TOKEN, name: "Thug" }], wall: [{ id: ONLY }] }, preview.error);
  assert.deepEqual(preview.removedFromLevel, { wall: [{ id: BOTH }] });
  state.answer = false;
  assert.match((await call("scene_level_delete", { level: "Roof" })).error, /not confirmed/);
  assert.equal(scene.levels.size, 2);
  state.answer = true;
  const done = await call("scene_level_delete", { level: "Roof" });
  assert.equal(done.ok, true, done.error);
  assert.match(state.dialogs.at(-1).rows.join(), new RegExp(TOKEN));
  assert.equal(scene.levels.size, 1);
  assert.equal(scene.tokens.size, 1);
  assert.deepEqual([...scene.walls.get(BOTH)._source.levels], [GROUND]);
  assert.equal(scene.walls.get(ONLY), undefined);
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true, undone.error);
  assert.equal(undone.restoredDifferently, undefined);
  assert.deepEqual(snapshot(), before);
});

run("undo of a deletion writes nothing when something changed since", async () => {
  const { call, scene, writes } = await make();
  const done = await call("scene_level_delete", { level: "Roof" });
  scene.walls.delete(BOTH);
  const count = writes.length;
  assert.match((await call("undo", { id: done.undoId })).error, /was deleted since/);
  assert.equal(writes.length, count);
  assert.equal((await call("undo", { id: done.undoId, force: true })).ok, true);
  assert.equal(scene.levels.size, 2);
});

run("a level that could not be restored whole is not deleted", async () => {
  const { call, scene, state, writes } = await make();
  const refused = async (why, level = "Roof") => assert.match((await call("scene_level_delete", { level })).error ?? "", why);
  await refused(/initial level/, "Ground");
  state.fog = [{ scene: SCENE, level: ROOF, user: "p1" }];
  await refused(/explored fog/);
  state.fog = [];
  game.combats.set("c", { combatants: [{ tokenId: TOKEN, sceneId: SCENE }] });
  await refused(/in combat/);
  game.combats.clear();
  scene.updateSource({ regions: [{ _id: "regionAAAAAAAAAA", name: "Trap", levels: [ROOF] }] });
  Object.defineProperty(scene.regions.get("regionAAAAAAAAAA").behaviors, "contents", { get: () => [{ type: "pauseGame" }] });
  await refused(/has behaviors/);
  scene.regions.delete("regionAAAAAAAAAA");
  state.whileOpen = () => { state.fog = [{ scene: SCENE, level: ROOF, user: "p1" }]; };
  await refused(/explored fog/);
  assert.equal(writes.length, 0);
});

run("levels are reordered and put back", async () => {
  const { call, scene, state } = await make({ active: true });
  assert.match((await call("scene_level_reorder", { order: ["Roof"] })).error, /every level/);
  const done = await call("scene_level_reorder", { order: ["Roof", "Ground"] });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(done.after, ["Roof", "Ground"]);
  assert.equal(state.dialogs.length, 1);
  assert.ok(scene.levels.get(ROOF).sort < scene.levels.get(GROUND).sort);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual([scene.levels.get(GROUND).sort, scene.levels.get(ROOF).sort], [0, 100000]);
});

run("the fog reset is confirmed and cannot be undone", async () => {
  const { call, state } = await make();
  state.fog = [{ scene: SCENE, level: ROOF, user: "p1" }, { scene: SCENE, level: GROUND, user: "p1" }];
  const preview = await call("scene_fog_reset", { dryRun: true });
  assert.equal(preview.explorations, 2, preview.error);
  assert.deepEqual(preview.users, ["Ola"]);
  state.answer = false;
  assert.match((await call("scene_fog_reset")).error, /not confirmed/);
  assert.equal(state.emitted.length, 0);
  state.answer = true;
  const done = await call("scene_fog_reset");
  assert.equal(done.reset, true, done.error);
  assert.equal(done.undoId, undefined);
  assert.match(done.note, /cannot be undone/);
  assert.match(state.dialogs.at(-1).rows.join(), /CANNOT be undone/);
  assert.deepEqual(state.emitted, [["resetFog", SCENE]]);
});

run("a token changes its actor, its own data is reset and undo returns both", async () => {
  const { call, scene, state, snapshot } = await make();
  const before = snapshot();
  const preview = await call("token_actor", { token: "Thug", actor: "Boss", dryRun: true });
  assert.ok(preview.resetsTokenData.includes("system"), preview.error);
  state.areas = { actors: false };
  assert.match((await call("token_actor", { token: "Thug", actor: "Boss" })).error, /actors/);
  state.areas = {};
  state.answer = false;
  assert.match((await call("token_actor", { token: "Thug", actor: "Boss" })).error, /not confirmed/);
  state.answer = true;
  const done = await call("token_actor", { token: "Thug", actor: "Boss" });
  assert.equal(done.ok, true, done.error);
  const token = () => scene.tokens.get(TOKEN)._source;
  assert.equal(token().actorId, A2);
  assert.equal(token().name, "Thug");
  assert.equal(token().delta.system?.health, undefined);
  assert.equal(token().delta.name, null);
  assert.deepEqual(token().delta.flags, {});
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true, undone.error);
  assert.deepEqual(snapshot(), before);
});

run("a token changed since, or in combat, keeps its actor", async () => {
  const { call, scene } = await make();
  game.combats.set("c", { combatants: [{ tokenId: TOKEN, sceneId: SCENE }] });
  assert.match((await call("token_actor", { token: TOKEN, actor: A2 })).error, /in combat/);
  game.combats.clear();
  const done = await call("token_actor", { token: TOKEN, actor: A2 });
  scene.tokens.get(TOKEN).updateSource({ delta: { system: { health: 1 } } });
  assert.match((await call("undo", { id: done.undoId })).error, /changed since/);
  assert.equal((await call("undo", { id: done.undoId, force: true })).ok, true);
  assert.equal(scene.tokens.get(TOKEN)._source.actorId, A1);
  assert.equal(scene.tokens.get(TOKEN)._source.delta.system.health, 3);
});

run("undo of an actor change obeys an area switched off while the dialog was open", async () => {
  const { call, scene, state, writes } = await make();
  const done = await call("token_actor", { token: TOKEN, actor: A2 });
  const count = writes.length;
  state.whileOpen = () => { state.areas = { actors: false }; };
  assert.match((await call("undo", { id: done.undoId })).error ?? "", /actors/);
  assert.equal(writes.length, count);
  assert.equal(scene.tokens.get(TOKEN)._source.actorId, A2);
});

run("undo gives the token its own data back even when the actor was already switched back", async () => {
  const { call, scene, snapshot } = await make();
  const before = snapshot();
  const done = await call("token_actor", { token: TOKEN, actor: A2 });
  scene.tokens.get(TOKEN).updateSource({ actorId: A1 });
  const undone = await call("undo", { id: done.undoId });
  assert.equal(undone.ok, true, undone.error);
  assert.deepEqual(snapshot(), before);
});

run("undo of a deletion writes nothing when an object changes while the dialog is open", async () => {
  const { call, scene, state, writes } = await make({ active: true });
  const done = await call("scene_level_delete", { level: "Roof" });
  const count = writes.length;
  state.whileOpen = () => { scene.walls.get(BOTH).updateSource({ levels: [] }); };
  assert.match((await call("undo", { id: done.undoId })).error ?? "", /while the dialog was open/);
  assert.equal(writes.length, count);
});
