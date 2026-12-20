// The emergency stop, area switches and dialog races of the bridge, on a minimal stand-in Foundry.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createBridge } from "../../scripts/bridge.mjs";
import * as admin from "../../scripts/admin.mjs";
import * as packs from "../../scripts/packs.mjs";

const GM = { id: "u1", name: "MCP", role: 3 };
let settings, folders, afterCreate;

beforeEach(() => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: {} };
  folders = new Map();
  afterCreate = null;
  class Folder {
    constructor(data) { Object.assign(this, data); }
    static async create(data) {
      folders.set(data._id, data);
      await afterCreate?.();
      return data;
    }
  }
  globalThis.getDocumentClass = () => Folder;
  globalThis.foundry = { utils: { deepClone: structuredClone, escapeHTML: String }, applications: { instances: new Map() } };
  globalThis.game = {
    user: { isGM: true }, users: [], folders, i18n: { lang: "en", localize: (k) => k },
    settings: { get: (_m, k) => settings[k], set: async (_m, k, v) => { await null; settings[k] = v; } },
  };
});

const bridge = () => createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
const create = (requestId, ...names) => ({
  kind: "write", requestId,
  ops: names.map((name) => ({ action: "create", type: "Folder", id: name, data: { name, type: "Actor" } })),
});

test("the emergency stop ends a write that is already running", async () => {
  const call = bridge();
  afterCreate = () => { settings.allowEdits = false; };
  await assert.rejects(call(create("r1", "a", "b", "c"), { user: GM }), /switched off.*1 of 3 operations were applied/);
  assert.deepEqual([...folders.keys()], ["a"]);
});

test("a request that waited in the queue asks nothing once its area is off", async () => {
  const call = bridge();
  let release;
  afterCreate = () => new Promise((r) => { release = r; });
  const first = call(create("r1", "a"), { user: GM });
  const second = call({ ...create("r2", "b"), kind: "confirm" }, { user: GM });
  while (!release) await new Promise((r) => setImmediate(r));
  settings.areas = { actors: false };
  release();
  await first;
  // without the check the dialog would open here (there is no DialogV2 in this stand-in)
  await assert.rejects(second, /switched off changes in this area: actors/);
});

test("two quick area clicks both stay", async () => {
  await Promise.all([admin.setArea("actors", false), admin.setArea("journals", false)]);
  assert.equal(settings.areas.actors, false);
  assert.equal(settings.areas.journals, false);
});

test("a macro compendium that gained an entry while the dialog was open is not deleted", async () => {
  const entries = [{ _id: "one", name: "One" }];
  let deleted = false;
  const pack = {
    collection: "world.m", documentName: "Macro", locked: false, metadata: { packageType: "world", label: "M" },
    getIndex: async () => [...entries],
    deleteCompendium: async () => { deleted = true; },
  };
  game.packs = new Map([["world.m", pack]]);
  const ctx = {
    user: GM, inTime: () => {},
    confirm: async () => { entries.push({ _id: "two", name: "Two" }); return true; },
  };
  await assert.rejects(packs.writes.pack_delete({ pack: "world.m" }, ctx), /changed while the dialog was open/);
  assert.equal(deleted, false);
});
