import { test } from "node:test";
import assert from "node:assert/strict";
import { reads, writes, TYPES } from "../../scripts/placeables.mjs";

const merge = (a, b) => {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object") merge(a[k], v);
    else a[k] = structuredClone(v);
  }
  return a;
};
function document(data) {
  const doc = {
    _source: structuredClone(data),
    get id() { return this._source._id; },
    toObject() { return structuredClone(this._source); },
    clone() { return document(this._source); },
    updateSource(changes) { merge(this._source, changes); },
  };
  return new Proxy(doc, { get: (t, k, r) => (k in t ? Reflect.get(t, k, r) : t._source[k]) });
}

function world() {
  let next = 0;
  const scene = {
    id: "s1", name: "Dock", active: false,
    grid: { isSquare: true, distance: 5, units: "ft", getOffset: ({ x, y }) => ({ i: Math.floor(y / 100), j: Math.floor(x / 100) }), getTopLeftPoint: ({ i, j }) => ({ x: j * 100, y: i * 100 }), getCenterPoint: ({ i, j }) => ({ x: j * 100 + 50, y: i * 100 + 50 }) },
    dimensions: { size: 100, distancePixels: 20, sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 800, width: 1000, height: 800 },
    levels: new Map(),
    async createEmbeddedDocuments(name, data) {
      const key = Object.values(TYPES).find((t) => t.doc === name).coll;
      return data.map((d) => { const made = document({ ...d, _id: `${name}${++next}` }); this[key].set(made.id, made); return made; });
    },
    async updateEmbeddedDocuments(name, updates) {
      const key = Object.values(TYPES).find((t) => t.doc === name).coll;
      for (const { _id, ...changes } of updates) this[key].get(_id).updateSource(changes);
    },
  };
  for (const { coll } of Object.values(TYPES)) scene[coll] = new Map();
  globalThis.game = { i18n: { lang: "en" }, users: new Map(), settings: { get: () => ({}) }, scenes: new Map([["s1", scene]]), actors: new Map(), journal: new Map(), combats: new Map() };
  globalThis.getDocumentClass = () => function (data) { return document({ rotation: 0, elevation: 0, ...data }); };
  globalThis.CONST = { DRAWING_FILL_TYPES: { NONE: 0, SOLID: 1 }, REGION_VISIBILITY: { LAYER_UNLOCKED: 0 } };
  globalThis.CONFIG = { Canvas: { lightAnimations: {} }, Wall: { doorSounds: {}, animationTypes: { swing: {}, slide: {} } } };
  globalThis.foundry = { utils: { escapeHTML: String }, applications: { apps: { FilePicker: { implementation: { async browse() { return { files: ["tiles/rug.webp"] }; } } } } } };
  const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async () => true };
  const run = (kind, data) => (reads[kind] ?? writes[kind])({ scene: "s1", ...data }, ctx);
  return { scene, run };
}

test("walls take a threshold and a door animation, and undo puts them back", async () => {
  const h = world();
  const made = await h.run("scene_place_create", { type: "wall", objects: [{ c: [0, 0, 200, 0], preset: "door", sight: "proximity", threshold: { sight: 10, attenuation: true }, doorAnimation: { type: "slide", duration: 900, double: true, strength: 1.5 } }] });
  const wall = h.scene.walls.get(made.result.added[0].id);
  assert.equal(wall.threshold.sight, 10);
  assert.equal(wall.threshold.attenuation, true);
  assert.deepEqual([wall.animation.type, wall.animation.duration, wall.animation.double], ["slide", 900, true]);
  const listed = (await h.run("scene_place_list", { type: "wall" })).items[0];
  assert.equal(listed.threshold.sight, 10);
  assert.equal(listed.doorAnimation.type, "slide");
  const changed = await h.run("scene_place_update", { type: "wall", updates: [{ ref: wall.id, threshold: { sight: null }, doorAnimation: { direction: -1 } }] });
  assert.equal(wall.threshold.sight, null);
  assert.equal(wall.animation.direction, -1);
  await h.run(changed.undo.kind, changed.undo);
  assert.equal(wall.threshold.sight, 10);
  assert.notEqual(wall.animation.direction, -1);
});

test("wall fields are checked", async () => {
  const h = world();
  const bad = (o, why) => assert.rejects(h.run("scene_place_create", { type: "wall", objects: [{ c: [0, 0, 100, 0], ...o }] }), why);
  await bad({ doorAnimation: { type: "teleport" } }, /doorAnimation.type is one of/);
  await bad({ doorAnimation: { direction: 0 } }, /-1 or 1/);
  await bad({ doorAnimation: { duration: 1.5 } }, /milliseconds/);
  await bad({ doorAnimation: { strength: 3 } }, /doorAnimation.strength/);
  await bad({ doorAnimation: { speed: 3 } }, /doorAnimation is/);
  await bad({ threshold: { sight: -1 } }, /threshold.sight/);
  await bad({ threshold: { range: 1 } }, /threshold is/);
});

test("lights take priority and the shading numbers", async () => {
  const h = world();
  const made = await h.run("scene_place_create", { type: "light", objects: [{ square: [1, 1], bright: 5, priority: 3, attenuation: 0.2, luminosity: 0.9, saturation: -0.5, contrast: 0.1, shadows: 0.4 }] });
  const light = h.scene.lights.get(made.result.added[0].id);
  assert.deepEqual([light.config.priority, light.config.attenuation, light.config.luminosity, light.config.saturation, light.config.contrast, light.config.shadows], [3, 0.2, 0.9, -0.5, 0.1, 0.4]);
  assert.equal((await h.run("scene_place_list", { type: "light" })).items[0].priority, 3);
  await assert.rejects(h.run("scene_place_create", { type: "light", objects: [{ square: [1, 1], priority: 1.5 }] }), /whole number/);
  await assert.rejects(h.run("scene_place_create", { type: "light", objects: [{ square: [1, 1], saturation: 2 }] }), /saturation/);
  await assert.rejects(h.run("scene_place_create", { type: "light", objects: [{ square: [1, 1], coloration: 1.5 }] }), /whole number/);
});

test("tiles take restrictions, occlusion and video settings", async () => {
  const h = world();
  const made = await h.run("scene_place_create", { type: "tile", objects: [{ square: [1, 1], size: [2, 2], src: "tiles/rug.webp", restrictions: { light: true }, occlusion: { modes: ["radial", "fade"], alpha: 0.3 }, video: { volume: 0.5, loop: false } }] });
  const tile = h.scene.tiles.get(made.result.added[0].id);
  assert.equal(tile.restrictions.light, true);
  assert.deepEqual(tile.occlusion.modes, [1, 4]);
  assert.equal(tile.occlusion.alpha, 0.3);
  assert.deepEqual([tile.video.volume, tile.video.loop], [0.5, false]);
  const detail = (await h.run("scene_place_list", { type: "tile", details: true })).items[0];
  assert.deepEqual(detail.occlusion.modes, ["fade", "radial"]);
  await assert.rejects(h.run("scene_place_update", { type: "tile", updates: [{ ref: tile.id, occlusion: { modes: ["x"] } }] }), /occlusion.modes is a list/);
  await assert.rejects(h.run("scene_place_update", { type: "tile", updates: [{ ref: tile.id, restrictions: { sound: true } }] }), /restrictions is/);
  await assert.rejects(h.run("scene_place_update", { type: "tile", updates: [{ ref: tile.id, video: { volume: 2 } }] }), /video.volume/);
});
