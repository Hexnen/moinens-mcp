// Places where the code assumed something real Foundry 14 does not do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writes } from "../../scripts/placeables.mjs";

test("a new token goes on the scene's only level, whatever its id is", async () => {
  const doc = (data) => ({ _source: data, id: data._id, ...data, toObject: () => structuredClone(data), testInsideRegion: () => false, segmentizeRegionMovementPath: () => [] });
  const level = { id: "cellar0000000000", name: "Cellar", elevation: { bottom: -10, top: 0 } };
  const scene = {
    id: "s1", name: "Dock", active: false,
    grid: { isSquare: true, getOffset: ({ x, y }) => ({ i: Math.floor(y / 100), j: Math.floor(x / 100) }), getTopLeftPoint: ({ i, j }) => ({ x: j * 100, y: i * 100 }) },
    dimensions: { size: 100, sceneX: 0, sceneY: 0, width: 1000, height: 1000 },
    levels: new Map([[level.id, level]]), initialLevel: level, tokens: new Map(), regions: new Map(),
  };
  const actor = { id: "a1", name: "Thug", prototypeToken: { toObject: () => ({ name: "Thug", width: 1, height: 1 }) } };
  globalThis.game = { i18n: { lang: "en" }, users: new Map(), scenes: new Map([["s1", scene]]), actors: new Map([["a1", actor]]) };
  globalThis.getDocumentClass = () => function (data) { return doc(data); };

  const out = await writes.scene_place_create({ scene: "s1", type: "token", objects: [{ actor: "a1", square: [2, 2] }], dryRun: true }, {});

  assert.equal(out.add[0].level, level.id);
  assert.equal(out.add[0].elevation, -10);
});
