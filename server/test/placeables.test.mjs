import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { PLACEABLE_TOOLS } from "../src/placeables-tools.mjs";
import { reads, writes, TYPES } from "../../scripts/placeables.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const merge = (a, b) => {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") merge(a[k], v);
    else a[k] = structuredClone(v);
  }
  return a;
};

/** A document: stored data in _source, readable as properties. */
function document(data) {
  const doc = {
    _source: structuredClone(data),
    get id() { return this._source._id; },
    toObject() { return structuredClone(this._source); },
    clone() { return document(this._source); },
    updateSource(changes) { merge(this._source, changes); },
    getCenterPoint: () => ({ x: 50, y: 50 }),
    testInsideRegion(region, data) {
      const x = data.x ?? this._source.x;
      const y = data.y ?? this._source.y;
      return region.area(x, y);
    },
    segmentizeRegionMovementPath: () => [],
    attachment: null,
    behaviors: [],
  };
  return new Proxy(doc, { get: (t, k, r) => (k in t ? Reflect.get(t, k, r) : t._source[k]) });
}

/** A small stand-in for the parts of Foundry the handlers touch: a 100 px grid, map at 200, 100. */
function foundryWorld({ active = false } = {}) {
  let next = 0;
  const calls = [];
  const browsed = [];
  const settings = { areas: {} };
  const collection = () => new Map();
  const scene = {
    id: "s1", name: "Dock", active,
    grid: {
      isSquare: true, distance: 5, units: "ft",
      getOffset: ({ x, y }) => ({ i: Math.floor(y / 100), j: Math.floor(x / 100) }),
      getTopLeftPoint: ({ i, j }) => ({ x: j * 100, y: i * 100 }),
      getCenterPoint: ({ i, j }) => ({ x: j * 100 + 50, y: i * 100 + 50 }),
    },
    dimensions: { size: 100, distancePixels: 20, sceneX: 200, sceneY: 100, sceneWidth: 1000, sceneHeight: 800, width: 1400, height: 1000 },
    levels: collection(),
    async createEmbeddedDocuments(name, data, options = {}) {
      calls.push(["create", name, data.length]);
      const key = Object.values(TYPES).find((t) => t.doc === name).coll;
      return data.map((d) => {
        const made = document({ ...d, _id: options.keepId ? d._id : `${name}${++next}` });
        this[key].set(made.id, made);
        return made;
      });
    },
    async updateEmbeddedDocuments(name, updates) {
      calls.push(["update", name, structuredClone(updates)]);
      const key = Object.values(TYPES).find((t) => t.doc === name).coll;
      for (const { _id, ...changes } of updates) this[key].get(_id).updateSource(changes);
    },
    async moveTokens(instructions) {
      calls.push(["move", structuredClone(instructions)]);
      for (const [id, { destination: { action: _action, ...d } }] of Object.entries(instructions)) this.tokens.get(id).updateSource(d);
    },
    async deleteEmbeddedDocuments(name, ids) {
      calls.push(["delete", name, ids]);
      const key = Object.values(TYPES).find((t) => t.doc === name).coll;
      for (const id of ids) this[key].delete(id);
    },
  };
  for (const { coll } of Object.values(TYPES)) scene[coll] = collection();
  const proto = { name: "Thug", width: 1, height: 1, hidden: false, actorLink: false };
  const actor = {
    id: "a1", name: "Thug", prototypeToken: { toObject: () => ({ ...proto }) },
    async getTokenDocument(data) { return document({ ...proto, actorId: "a1", rotation: 0, elevation: 0, ...data }); },
  };
  const users = new Map([["p", { id: "p", isGM: false, active: true, viewedScene: null }]]);
  globalThis.game = {
    i18n: { lang: "pl" }, users, settings: { get: () => settings.areas },
    scenes: new Map([["s1", scene]]), actors: new Map([["a1", actor]]), journal: new Map(), combats: new Map(),
  };
  globalThis.getDocumentClass = () => function (data) { return document({ rotation: 0, elevation: 0, ...data }); };
  globalThis.CONST = { DRAWING_FILL_TYPES: { NONE: 0, SOLID: 1 }, REGION_VISIBILITY: { LAYER_UNLOCKED: 0 } };
  globalThis.CONFIG = { Canvas: { lightAnimations: { torch: {} } }, Wall: { doorSounds: { woodBasic: {} } } };
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s).replaceAll("<", "&lt;"), }, applications: { apps: { FilePicker: { implementation: { async browse(source, dir) {
    browsed.push([source, dir]);
    return { files: ["tiles/rug.webp"] };
  } } } } } };
  return { scene, calls, users, browsed, settings };
}

function direct(options) {
  const fake = foundryWorld(options);
  const dialog = { answer: true, shown: [], during: null };
  const ctx = {
    user: { name: "MCP" }, inTime() {},
    confirm: async (title, rows) => { dialog.shown.push(rows.join("\n")); dialog.during?.(); return dialog.answer; },
  };
  const run = (kind, data) => (reads[kind] ?? writes[kind])({ scene: "s1", ...data }, ctx);
  const add = (type, ...objects) => run("scene_place_create", { type, objects });
  const undo = (answer) => run(answer.undo.kind, answer.undo);
  return { ...fake, dialog, run, add, undo };
}

const region = (id, types, area) => ({ id, name: id, behaviors: types.map((type) => ({ type, disabled: false })), area, attachment: null });
const nowhere = () => false;

test("every request kind belongs to the scenes area", () => {
  for (const kind of Object.keys(writes)) assert.deepEqual(areasOf({ kind }), ["scenes"], kind);
});

test("tokens are placed by grid square; no dialog on a scene nobody watches", async () => {
  const h = direct();
  const out = await h.add("token", { actor: "a1", square: [1, 1] }, { actor: "a1", square: [3, 2], hidden: true, name: "Boss" });
  assert.equal(h.dialog.shown.length, 0);
  assert.deepEqual(out.result.added.map((t) => [t.x, t.y, t.square]), [[200, 100, [1, 1]], [400, 200, [3, 2]]]);
  assert.equal(out.result.added[1].hidden, true);

  const gone = await h.undo(out);
  assert.equal(h.scene.tokens.size, 0);
  assert.equal(h.dialog.shown.length, 1); // a deletion is always confirmed
  assert.equal(gone.undo, null);
});

test("the active or watched scene is confirmed, but not for hidden things", async () => {
  const h = direct({ active: true });
  await h.add("token", { actor: "a1", square: [1, 1], hidden: true });
  assert.equal(h.dialog.shown.length, 0);
  h.dialog.answer = false;
  await assert.rejects(h.add("token", { actor: "a1", square: [2, 1] }), /not confirmed/);
  assert.equal(h.scene.tokens.size, 1);

  const watched = direct();
  watched.users.get("p").viewedScene = "s1";
  await watched.add("wall", { from: [1, 1], to: [3, 1] });
  assert.equal(watched.dialog.shown.length, 1);
});

test("a dry run writes nothing", async () => {
  const h = direct({ active: true });
  const out = await h.run("scene_place_create", { type: "light", objects: [{ square: [1, 1], bright: 10, animation: { type: "torch" } }], dryRun: true });
  assert.deepEqual(out.add[0], { config: { bright: 10, animation: { type: "torch" } }, x: 250, y: 150 });
  assert.equal(h.calls.length, 0);
  assert.equal(h.dialog.shown.length, 0);
});

test("moving a token goes past walls, and undo puts it back", async () => {
  const h = direct();
  const [{ id }] = (await h.add("token", { actor: "a1", square: [1, 1] })).result.added;
  const moved = await h.run("scene_place_update", { type: "token", updates: [{ ref: "Thug", by: [2, 1], rotation: 450 }] });
  const move = h.calls.findLast((c) => c[0] === "move")[1][id];
  assert.equal(move.constrainOptions.ignoreWalls, true);
  assert.equal(move.destination.action, "displace");
  assert.deepEqual([h.scene.tokens.get(id).x, h.scene.tokens.get(id).y, h.scene.tokens.get(id).rotation], [400, 200, 90]);

  await h.undo(moved);
  assert.deepEqual([h.scene.tokens.get(id).x, h.scene.tokens.get(id).y, h.scene.tokens.get(id).rotation], [200, 100, 0]);
});

test("animate: true walks, checked against regions on the way; the default and undo jump", async () => {
  const h = direct();
  const [{ id }] = (await h.add("token", { actor: "a1", square: [1, 1] })).result.added;
  const last = () => h.calls.findLast((c) => c[0] === "move")[1][id].destination.action;
  h.scene.regions.set("trap", region("trap", ["executeScript"], () => false));
  // only a walked segment crosses it, neither end is inside
  h.scene.tokens.get(id).segmentizeRegionMovementPath = (_region, [, to]) => (to.action === "displace" ? [] : [{}]);
  const update = (square, more) => h.run("scene_place_update", { type: "token", updates: [{ ref: id, square }], ...more });
  await assert.rejects(update([5, 1], { animate: true }), /runs a script.*without animate/);
  assert.equal(h.calls.filter((c) => c[0] === "move").length, 0);
  await update([5, 1]);
  assert.equal(last(), "displace");
  h.scene.regions.clear();
  const walked = await update([2, 1], { animate: true });
  assert.equal(last(), "walk");
  await h.undo(walked);
  assert.equal(last(), "displace");
});

test("undo refuses to overwrite a later change", async () => {
  const h = direct();
  const made = await h.add("token", { actor: "a1", square: [1, 1] });
  const [{ id }] = made.result.added;
  const moved = await h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [2, 2] }] });
  h.scene.tokens.get(id).updateSource({ x: 900 });
  await assert.rejects(h.undo(moved), /changed it since/);
  await assert.rejects(h.undo(made), /changed since/);
});

test("a token never sets off a region that runs code; other behaviors are confirmed", async () => {
  const h = direct();
  h.scene.regions.set("trap", region("trap", ["executeScript"], (x) => x === 500));
  await assert.rejects(h.add("token", { actor: "a1", square: [4, 1] }), /runs a script/);
  const [{ id }] = (await h.add("token", { actor: "a1", square: [1, 1] })).result.added;
  await assert.rejects(h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [4, 1] }] }), /runs a script/);
  // and it is not taken out of one either
  h.scene.tokens.get(id).updateSource({ x: 500 });
  await assert.rejects(h.run("scene_place_delete", { type: "token", objects: [id] }), /runs a script/);
  await assert.rejects(h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [1, 1] }] }), /runs a script/);
  assert.equal(h.calls.filter((c) => c[0] !== "create").length, 0);

  h.scene.regions.set("trap", region("gate", ["teleportToken"], (x) => x === 600));
  await h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [5, 1] }] });
  assert.match(h.dialog.shown.at(-1), /gate.*teleportToken/);
});

test("walls and doors", async () => {
  const h = direct();
  const made = await h.add("wall", { from: [1, 1], to: [3, 1] }, { c: [200, 100, 200, 300], preset: "secret", state: "locked" });
  const [wall, door] = made.result.added;
  assert.deepEqual(wall.c, [200, 100, 400, 100]);
  assert.deepEqual([wall.from, wall.to], [[1, 1], [3, 1]]);
  assert.deepEqual([door.door, door.state], ["secret", "locked"]);

  await assert.rejects(h.run("scene_place_doors", { walls: [wall.id], state: "open" }), /not a door/);
  const opened = await h.run("scene_place_doors", { all: true, state: "open" });
  assert.equal(h.scene.walls.get(door.id).ds, 1);
  await h.undo(opened);
  assert.equal(h.scene.walls.get(door.id).ds, 2);
  assert.equal((await h.run("scene_place_list", { type: "wall", doors: true })).total, 1);
});

test("deleting is confirmed and undo restores the same documents", async () => {
  const h = direct();
  await h.add("note", { square: [2, 2], text: "Cellar" });
  h.dialog.answer = false;
  await assert.rejects(h.run("scene_place_delete", { type: "note", objects: ["cellar"] }), /not confirmed/);
  h.dialog.answer = true;
  const before = [...h.scene.notes.values()][0].toObject();
  const removed = await h.run("scene_place_delete", { type: "note", objects: ["cellar"] });
  assert.equal(h.scene.notes.size, 0);
  await h.undo(removed);
  assert.deepEqual(h.scene.notes.get(before._id).toObject(), before);
});

test("a scene that changed while the dialog was open is left alone", async () => {
  const h = direct();
  const [{ id }] = (await h.add("tile", { square: [1, 1], size: [2, 1], src: "tiles/rug.webp" })).result.added;
  assert.deepEqual([h.scene.tiles.get(id).x, h.scene.tiles.get(id).y], [300, 150]); // anchored at its centre
  h.dialog.during = () => h.scene.tiles.get(id).updateSource({ x: 700 });
  await assert.rejects(h.run("scene_place_delete", { type: "tile", objects: [id] }), /changed while the dialog/);
  assert.equal(h.scene.tiles.size, 1);
});

test("changing several objects at once is confirmed", async () => {
  const h = direct();
  await h.add("light", { square: [1, 1], name: "A" }, { square: [2, 1], name: "B" });
  assert.equal(h.dialog.shown.length, 0);
  await h.run("scene_place_update", { type: "light", updates: [{ ref: "A", hidden: true }, { ref: "B", hidden: true }] });
  assert.equal(h.dialog.shown.length, 1);
});

test("only known keys, local files, no regions with behaviors, a cap", async () => {
  const h = direct();
  await assert.rejects(h.add("tile", { square: [1, 1], size: [1, 1], src: "https://evil.example/x.png" }), /not an address/);
  await assert.rejects(h.add("sound", { square: [1, 1], path: "missing.ogg" }), /no file/);
  await assert.rejects(h.add("light", { square: [1, 1], flags: { a: 1 } }), /cannot be set/);
  await assert.rejects(h.add("drawing", { square: [1, 1], text: "[REDACTED]" }), /filtered/);
  await assert.rejects(h.add("note", { square: [90, 1], text: "far" }), /outside the canvas/);
  await assert.rejects(h.add("light", ...Array.from({ length: 101 }, () => ({ square: [1, 1] }))), /at most 100/);
  h.scene.regions.set("trap", { ...region("trap", ["executeMacro"], nowhere), toObject: () => ({ _id: "trap" }) });
  await assert.rejects(h.run("scene_place_delete", { type: "region", objects: ["trap"] }), /has behaviors/);
  await assert.rejects(h.run("scene_place_update", { type: "region", updates: [{ ref: "trap", hidden: true }] }), /has behaviors/);
  assert.equal(h.calls.length, 0);
});

test("a region without behaviors: made, reshaped, and listed", async () => {
  const h = direct();
  const made = await h.add("region", { name: "Fog", shape: "circle", square: [2, 2], radius: 10 });
  assert.deepEqual(made.result.added[0].shapes, [{ type: "circle", rotation: 0, x: 350, y: 250, radius: 200 }]);
  await h.run("scene_place_update", { type: "region", updates: [{ ref: "Fog", radius: 5 }] });
  assert.equal([...h.scene.regions.values()][0].shapes[0].radius, 100);
  const listed = await h.run("scene_place_list", { type: "region", name: "fo" });
  assert.deepEqual([listed.total, listed.items[0].behaviors], [1, []]);
});

test("through the tools: names are resolved, the change is recorded and undone", async () => {
  const fake = foundryWorld();
  const h = await setup();
  h.socket().gmTab = true;
  h.world.docs.get("Scene").set("s1", { _id: "s1", name: "Dock" });
  h.world.docs.get("Actor").set("a1", { _id: "a1", name: "Thug" });
  const asked = [];
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    asked.push(data);
    const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async () => true };
    try {
      return structuredClone(await (reads[data.kind] ?? writes[data.kind])(data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args) => {
    const tool = PLACEABLE_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };

  const preview = await call("scene_add", { scene: "dock", type: "wall", objects: [{ points: [[1, 1], [3, 1], [3, 3]] }], dryRun: true });
  assert.equal(preview.nothingWritten, true);
  assert.equal(preview.add.length, 2);
  const placed = await call("token_place", { scene: "Dock", tokens: [{ actor: "thug", square: [1, 1] }] });
  assert.ok(placed.undoId, JSON.stringify(placed));
  assert.equal((await call("scene_contents", { scene: "Dock", type: "token" })).total, 1);
  const moved = await call("scene_change", { scene: "Dock", type: "token", objects: ["Thug"], set: { square: [2, 1] } });
  assert.equal(moved.changed.length, 1);
  await call("undo", { id: moved.undoId });
  assert.equal([...fake.scene.tokens.values()][0].x, 200);
  await call("undo", { id: placed.undoId });
  assert.equal(fake.scene.tokens.size, 0);
  assert.match((await call("scene_change", { scene: "Dock", type: "token" })).error, /updates, or objects/);
});

test("an outside address in any spelling is refused before anything is looked up", async () => {
  const h = direct();
  const bad = ["\\\\evil\\a.png", "/\\evil/a.png", "/\t/evil/a.png", "ht\ttps://evil/a.png", "\u0001https://evil/a.png", "/ //evil/a.png",
    "%2F%2Fevil/a.png", "%68ttps://evil/a.png", "%5C%5Cevil/a.png", "tiles/%2e%2e/a.png", "tiles/%2e%2e/%zz.png", "data:image/png;base64,AA"];
  for (const src of bad) {
    await assert.rejects(h.run("scene_place_create", { type: "tile", objects: [{ square: [1, 1], size: [1, 1], src }], dryRun: true }), /not an address/, JSON.stringify(src));
  }
  assert.equal(h.browsed.length, 0);
});

test("a region that toggles behaviors is refused, also when it appears while the dialog is open", async () => {
  const h = direct();
  const [{ id }] = (await h.add("token", { actor: "a1", square: [1, 1] })).result.added;
  const toggle = region("lever", ["toggleBehavior"], (x) => x === 500);
  toggle.behaviors.push({ type: "executeScript", disabled: true });
  h.scene.regions.set("lever", toggle);
  await assert.rejects(h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [4, 1] }] }), /switches behaviors/);
  toggle.behaviors[0].disabled = true;
  await assert.rejects(h.add("token", { actor: "a1", square: [4, 1] }), /switches behaviors/);

  h.scene.regions.clear();
  h.scene.active = true;
  for (const attempt of [
    () => h.run("scene_place_update", { type: "token", updates: [{ ref: id, square: [4, 1] }] }),
    () => h.add("token", { actor: "a1", square: [4, 1] }),
  ]) {
    h.dialog.during = () => h.scene.regions.set("late", region("late", ["executeScript"], (x) => x === 500));
    await assert.rejects(attempt(), /runs a script/);
    h.scene.regions.clear();
  }
  h.dialog.during = () => h.scene.regions.set("late", region("late", ["executeScript"], (x) => x === 200));
  await assert.rejects(h.run("scene_place_delete", { type: "token", objects: [id] }), /runs a script/);
  assert.equal(h.calls.filter((c) => c[0] !== "create").length, 0);
  assert.equal(h.scene.tokens.size, 1);
});

test("the dialog shows in full what players will read", async () => {
  const h = direct({ active: true });
  const long = `${"a".repeat(400)} <secret end>`;
  await h.add("drawing", { square: [1, 1], name: "Sign", text: long });
  assert.ok(h.dialog.shown[0].includes("&lt;secret end>"));
  await h.run("scene_place_update", { type: "drawing", updates: [{ ref: "Sign", text: `${long} changed tail` }] });
  assert.ok(h.dialog.shown[1].includes("changed tail"));
});

test("deleting a token in combat needs the combat area", async () => {
  const h = direct();
  const [{ id }] = (await h.add("token", { actor: "a1", square: [1, 1] })).result.added;
  game.combats.set("c", { combatants: [{ tokenId: id, sceneId: "s1" }] });
  h.settings.areas = { combat: false };
  await assert.rejects(h.run("scene_place_delete", { type: "token", objects: [id] }), /area: combat/);
  assert.equal(h.scene.tokens.size, 1);
  h.settings.areas = {};
  await h.run("scene_place_delete", { type: "token", objects: [id] });
  assert.equal(h.scene.tokens.size, 0);
});

test("journal and actor names are left out when those areas are switched off", async () => {
  const h = direct();
  game.journal = Object.assign([], { get: (id) => (id === "j1" ? { id, name: "Secret entry", pages: [] } : undefined) });
  await h.add("note", { journal: "j1", square: [1, 1] });
  await h.add("token", { actor: "a1", square: [2, 2], name: "Shade" });
  h.settings.areas = { journals: false, actors: false };
  const notes = await h.run("scene_place_list", { type: "note" });
  assert.deepEqual(notes.items[0].journal, { id: "j1" });
  const tokens = await h.run("scene_place_list", { type: "token" });
  assert.deepEqual(Object.keys(tokens.items[0].actor), ["id"]);
  assert.ok(!JSON.stringify(notes).includes("Secret entry"));
});
