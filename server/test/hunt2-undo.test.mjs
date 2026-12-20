// Bughunt wave 2: undo, history and dry runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { setup } from "./harness.mjs";
import { writes as table } from "../../scripts/table.mjs";
import { writes as combat } from "../../scripts/combat.mjs";
import { writes as placeables } from "../../scripts/placeables.mjs";
import { writes as packs } from "../../scripts/packs.mjs";

async function start(t) {
  const made = await setup();
  t.after(() => { made.world.close(); rmSync(made.dir, { recursive: true, force: true }); });
  return made;
}

const list = (items) => Object.assign(items, { get: (id) => items.find((d) => d.id === id) });
const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async () => true };
const i18n = { lang: "en" };

test("after an undo was undone, a plain undo takes that change back again, not an older one", async (t) => {
  const { call, journal } = await start(t);
  const original = journal().name;
  await call("journal_update", { journal: "j1", name: "First" });
  await call("journal_update", { journal: "j1", name: "Second" });
  const undone = await call("undo");
  assert.equal(journal().name, "First");
  await call("undo", { id: undone.undoId });
  assert.equal(journal().name, "Second");
  await call("undo");
  assert.equal(journal().name, "First");
  await call("undo");
  assert.equal(journal().name, original);
});

test("a change without an answer and without undo data does not block a plain undo", async (t) => {
  const { world, call, journal, socket } = await start(t);
  const original = journal().name;
  await call("journal_update", { journal: "j1", name: "Renamed" });
  socket().gmTab = true;
  const query = world.query.bind(world);
  world.query = async (...args) => {
    if (args[2].kind === "ping") return { allowEdits: true };
    throw Object.assign(new Error("no reply"), { code: "no-answer" });
  };
  await assert.rejects(world.writer.act({ tool: "chat_send", title: "chat", data: { kind: "chatSend" } }), /may still happen/);
  world.query = query;
  socket().gmTab = false;
  const result = await call("undo");
  assert.equal(result.error, undefined);
  assert.equal(journal().name, original);
});

test("a forced undo does not claim that a document with other content looks as before", async (t) => {
  const { world, call, journal } = await start(t);
  const now = structuredClone(journal());
  world.writer.history.save(world.writer.scope, {
    id: "zz-0000", time: new Date().toISOString(), tool: "journal_delete", title: "t", status: "done",
    targets: [{ type: "JournalEntry", id: "j1", before: { ...now, name: "Old" }, after: null }],
  });
  const result = await call("undo", { id: "zz-0000", force: true });
  assert.doesNotMatch(result.note, /already look as before/);
  assert.match(result.note, /left as/);
});

test("stopping everything that fails halfway keeps its undo data", async () => {
  const playlist = (id, stops) => {
    const sounds = list([{ id: `${id}s`, name: id, playing: true, volume: 0.5, pausedTime: null }]);
    return { id, name: id, sounds, async stopAll() { if (!stops) throw new Error("boom"); sounds[0].playing = false; } };
  };
  globalThis.foundry = { audio: { AudioHelper: { volumeToInput: (v) => v } } };
  globalThis.game = { i18n, playlists: list([playlist("a", true), playlist("b", false)]) };
  const out = await table.table_sound({ action: "stop" }, ctx);
  assert.equal(out.result.ok, false);
  assert.deepEqual(out.undo.sounds.map((s) => s.id), ["as"]);
});

test("an audio undo can be repeated after it stopped halfway", async () => {
  const playlist = (id, playing) => {
    const sounds = list([{ id: `${id}s`, name: id, playing, volume: 0.5, pausedTime: null }]);
    return { id, name: id, mode: 0, sounds, async update({ sounds: u }) { for (const { _id, ...rest } of u) Object.assign(sounds.get(_id), rest); } };
  };
  // "a" was already put back by the first attempt, "b" was not
  globalThis.CONST = { PLAYLIST_MODES: { SEQUENTIAL: 0, SHUFFLE: 1 } };
  globalThis.foundry = { audio: { AudioHelper: { volumeToInput: (v) => v } } };
  const b = playlist("b", true);
  globalThis.game = { i18n, playlists: list([playlist("a", false), b]) };
  const state = (playing) => ({ playing, volume: 0.5, pausedTime: null });
  const sounds = ["a", "b"].map((p) => ({ playlist: p, id: `${p}s`, before: state(false), after: state(true) }));
  await table.table_audio({ sounds }, ctx);
  assert.equal(b.sounds[0].playing, false);
});

test("an initiative undo can be repeated after it stopped halfway", async () => {
  const combatants = list([{ id: "c1", name: "A", initiative: 3, hidden: true }, { id: "c2", name: "B", initiative: 20, hidden: true }]);
  const c = { id: "k", round: 0, combatants, async setInitiative(id, v) { combatants.get(id).initiative = v; } };
  globalThis.game = { i18n, combats: list([c]), modules: new Map() };
  await combat.combat_initiative_restore({
    combat: "k", values: [{ id: "c1", initiative: 3 }, { id: "c2", initiative: 5 }],
    expect: [{ id: "c1", initiative: 10 }, { id: "c2", initiative: 20 }],
  }, ctx);
  assert.equal(combatants.get("c2").initiative, 5);
});

test("combatants that Foundry does not put back are not reported as restored", async () => {
  const c = { id: "k", round: 0, combatants: list([]), async createEmbeddedDocuments() { return []; } };
  globalThis.game = { i18n, combats: list([c]), modules: new Map() };
  await assert.rejects(combat.combat_restore_combatants({ combat: "k", combatants: [{ _id: "c1", hidden: true }] }, ctx), /nothing was restored/);
});

function sceneWorld(create) {
  const walls = list([]);
  const scene = { id: "s1", name: "Dock", active: false, walls, createEmbeddedDocuments: async (_n, docs) => create(walls, docs) };
  globalThis.game = { i18n, scenes: list([scene]), users: new Map(), combats: list([]) };
  return walls;
}

test("a scene restore that brings back only part is not a success", async () => {
  sceneWorld((walls, docs) => walls.push({ id: docs[0]._id }));
  const data = { scene: "s1", type: "wall", documents: [{ _id: "w1" }, { _id: "w2" }] };
  const out = await placeables.scene_place_restore(data, ctx);
  assert.equal(out.result.ok, false);
  sceneWorld(() => []);
  await assert.rejects(placeables.scene_place_restore(data, ctx), /nothing was restored/);
});

test("a move undo can be repeated after it stopped halfway", async () => {
  const wall = (id, ds) => ({
    id, _source: { ds, door: 1 }, toObject: () => ({ ...wall(id, ds)._source }),
    clone() { const copy = { _source: { ...this._source }, updateSource(d) { Object.assign(this._source, d); } }; return copy; },
  });
  const walls = sceneWorld(() => []);
  walls.push(wall("w1", 0), wall("w2", 1));
  const scene = game.scenes.get("s1");
  scene.updateEmbeddedDocuments = async (_n, updates) => { for (const { _id, ...rest } of updates) Object.assign(walls.get(_id)._source, rest); };
  // w1 is already back, w2 is not
  await placeables.scene_place_revert({
    scene: "s1", type: "wall",
    changes: [{ id: "w1", data: { ds: 0 }, expect: { ds: 1 } }, { id: "w2", data: { ds: 0 }, expect: { ds: 1 } }],
  }, ctx);
  assert.equal(walls.get("w2")._source.ds, 0);
});

test("an import undo that Foundry refuses is not reported as done", async () => {
  const doc = { id: "i1", name: "Sword", toObject: () => ({ _id: "i1", name: "Sword" }) };
  globalThis.game = {
    i18n, collections: new Map([["Item", list([doc])]]), folders: list([]),
    settings: { get: (_m, key) => (key === "allowEdits" ? true : {}) },
  };
  globalThis.getDocumentClass = () => ({ deleteDocuments: async () => [] });
  globalThis.foundry = { utils: { escapeHTML: String } };
  await assert.rejects(packs.pack_unimport({ type: "Item", ids: ["i1"], force: true }, ctx), /nothing was deleted/);
});
