// Bughunt wave 3: what the earlier waves left open. Bridge handlers with Foundry's globals faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFormula } from "../../scripts/chat.mjs";
import { fileExists } from "../../scripts/files.mjs";
import { applyConfiguration } from "../../scripts/settings.mjs";
import { writes as placeables } from "../../scripts/placeables.mjs";
import { writes as packs } from "../../scripts/packs.mjs";
import { holdsCredential } from "../src/transfer/push.mjs";

const ctx = (dialogs = []) => ({ user: { name: "MCP" }, inTime() {}, confirm: async (_t, rows) => (dialogs.push(rows.join("\n")), true) });

test("a polygon region refuses a position or size instead of ignoring it", async () => {
  const scene = { id: "s1", name: "S", grid: { isSquare: true }, dimensions: { size: 100, distancePixels: 20 }, regions: new Map(), levels: new Map(), tokens: new Map() };
  globalThis.game = { i18n: { lang: "en" }, scenes: new Map([["s1", scene]]), users: new Map(), combats: new Map(), settings: { get: () => ({}) } };
  globalThis.CONST = { REGION_VISIBILITY: { LAYER_UNLOCKED: 0 } };
  for (const extra of [{ square: [1, 1] }, { x: 300, y: 300 }, { rotation: 90 }]) {
    await assert.rejects(placeables.scene_place_create(
      { scene: "s1", type: "region", objects: [{ shape: "polygon", name: "P", points: [[0, 0], [1, 0], [1, 1]], ...extra }] }, ctx(),
    ), /placed and moved by its points/);
  }
});

test("a computed number of dice does not get past the limit", () => {
  globalThis.foundry = { dice: { Roll: { validate: () => true } } };
  for (const ok of ["2d6+3", "100d6", "4d6cs=6", "{4d6,3d8}kh", "(2d6+1)*2"]) assert.equal(checkFormula(ok), ok);
  for (const bad of ["(999)d6", "( 999 ) d 6", "max(999,1)d6", "999.0d6", "(500)dc", "101d6", "(10*99)d(6)"]) {
    assert.throws(() => checkFormula(bad), /at most 100 dice/, bad);
  }
});

test("a missing browse permission is not reported as a missing file", async () => {
  globalThis.foundry = { applications: { apps: { FilePicker: { implementation: { browse: async () => { throw new Error("You do not have permission"); } } } } } };
  globalThis.game = { user: { hasPermission: () => false } };
  await assert.rejects(fileExists("a/b.webp"), /permission to browse files/);
  globalThis.game = { user: { hasPermission: () => true } };
  assert.equal(await fileExists("a/b.webp"), false);
});

test("the emergency stop ends a settings change between two settings", async () => {
  const set = [];
  let stopped = false;
  globalThis.foundry = { utils: { deepClone: structuredClone } };
  globalThis.game = { settings: { set: async (module, key) => { set.push(`${module}.${key}`); stopped = true; }, get: () => ({}) } };
  const plan = { changes: [{ module: "m", key: "a", after: 1 }, { module: "m", key: "b", after: 2 }], enabled: ["x"], disabled: [] };
  await assert.rejects(applyConfiguration(plan, () => { if (stopped) throw new Error("switched off"); }), /switched off.*applied before the failure: m\.a\)/);
  assert.deepEqual(set, ["m.a"]);
});

/** A compendium store just big enough for pack_create and pack_add. */
function packWorld({ failSettle = false, failDelete = false, type = "Scene", visible = false } = {}) {
  const made = [];
  const store = new Map();
  String.prototype.slugify ??= function () { return this.toLowerCase().replace(/[^a-z0-9]+/g, "-"); };
  const pack = (collection) => ({
    collection, documentName: type, locked: false, folders: [],
    metadata: { packageType: "world", label: "L" },
    ownership: { PLAYER: visible ? "OBSERVER" : "NONE" },
    configure: async () => { if (failSettle) throw new Error("settings refused"); },
    deleteCompendium: async () => { if (failDelete) throw new Error("no"); store.delete(collection); },
    getIndex: async () => [],
    getDocuments: async () => made.map((d) => ({ id: d._id, name: d.name, toObject: () => d })),
  });
  let n = 0;
  globalThis.foundry = {
    utils: { escapeHTML: (s) => s.replaceAll("<", "&lt;"), deepClone: structuredClone, randomID: () => `id${++n}` },
    documents: { collections: { CompendiumCollection: { createCompendium: async ({ name }) => {
      const p = pack(`world.${name}`);
      store.set(p.collection, p);
      return p;
    } } } },
  };
  globalThis.game = { i18n: { lang: "en" }, packs: store, settings: { get: () => true } };
  globalThis.getDocumentClass = () => ({ createDocuments: async (docs) => (made.push(...docs), docs.map((d) => ({ id: d._id }))) });
  return { store, made, add: () => store.set("world.p", pack("world.p")) };
}

test("pack_create that fails after creating leaves no compendium, or an undoable report", async () => {
  const gone = packWorld({ failSettle: true });
  await assert.rejects(packs.pack_create({ label: "Loot", type: "Item" }, ctx()), /removed again/);
  assert.equal(gone.store.size, 0);

  const kept = packWorld({ failSettle: true, failDelete: true });
  const out = await packs.pack_create({ label: "Loot", type: "Item" }, ctx());
  assert.equal(kept.store.size, 1);
  assert.equal(out.result.ok, false);
  assert.equal(out.undo.kind, "pack_delete");
});

test("a scene added to a compendium is never left for Foundry to activate", async () => {
  const h = packWorld();
  h.add();
  globalThis.fromUuid = async () => ({ documentName: "Scene", toCompendium: () => ({ name: "Dock" }) });
  await packs.pack_add({ pack: "world.p", sources: ["Scene.a"] }, ctx());
  assert.equal(h.made[0].active, false);
});

test("adding to a player-visible compendium shows the contents, bounded and says what is left out", async () => {
  const h = packWorld({ type: "JournalEntry", visible: true });
  h.add();
  const text = `<b>the butler did it</b>${"x".repeat(10_000)}`;
  globalThis.fromUuid = async () => ({ documentName: "JournalEntry", toCompendium: () => ({ name: "Notes", pages: [{ name: "P", text: { content: text } }] }) });
  const dialogs = [];
  await packs.pack_add({ pack: "world.p", sources: ["JournalEntry.a"] }, ctx(dialogs));
  assert.match(dialogs[0], /&lt;b>the butler did it/);
  assert.match(dialogs[0], /\d+ more characters are not shown/);
  assert.ok(dialogs[0].length < 6000);
});

test("world settings that look like credentials stay at home", () => {
  const setting = (key, value) => ({ key, value: JSON.stringify(value) });
  for (const [key, value] of [
    ["mod.apiKey", "abc"], ["mod.password", "hunter"], ["mod.authToken", "a1b2c3d4e5f6"],
    ["mod.config", { openai: { apiKey: "zzz" } }], ["mod.note", "sk-proj-abcdefghijklmnopqrstuv"],
  ]) assert.equal(holdsCredential(setting(key, value)), true, key);
  for (const [key, value] of [
    ["monks-tokenbar.position", "bottom-left-1"], ["mod.tokenShape", "circle"], ["mod.useApiKey", true],
    ["core.moduleConfiguration", { "token-magic": true }], ["mod.size", 4],
  ]) assert.equal(holdsCredential(setting(key, value)), false, key);
});
