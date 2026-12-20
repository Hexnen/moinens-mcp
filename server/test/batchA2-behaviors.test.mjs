// Region behaviors and region shapes against stand-ins for Foundry's documents (the real type data models
// live in the client and are checked live).
import { test } from "node:test";
import assert from "node:assert/strict";
import { reads, writes, BEHAVIOR_TYPES } from "../../scripts/behaviors.mjs";
import { BEHAVIOR_TOOLS } from "../src/behaviors-tools.mjs";
import { areasOf } from "../../scripts/admin.mjs";
import { areasOfTool } from "../src/permissions.mjs";

const merge = (a, b) => {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === "object" && !Array.isArray(v) && a[k] && typeof a[k] === "object" && !Array.isArray(a[k])) merge(a[k], v);
    else a[k] = structuredClone(v);
  }
  return a;
};
const nested = (flat) => {
  const out = {};
  for (const [path, v] of Object.entries(flat)) path.split(".").reduce((n, k, i, all) => (n[k] = i === all.length - 1 ? v : (n[k] ?? {})), out);
  return out;
};

function behavior(data) {
  return { _source: structuredClone(data), get id() { return this._source._id; }, get _id() { return this._source._id; }, get name() { return this._source.name; },
    get type() { return this._source.type; }, get disabled() { return this._source.disabled; }, get system() { return this._source.system; },
    toObject() { return structuredClone(this._source); } };
}

function world({ active = false } = {}) {
  let next = 0;
  const calls = [];
  const dialog = { answer: true, shown: [], during: null, meta: [] };
  const makeRegion = (id, name, extra = {}) => {
    const region = {
      id, _id: id, name, hidden: false, attachment: { token: null }, shapes: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 100 }], behaviors: new Map(), ...extra,
      async createEmbeddedDocuments(kind, data, options = {}) {
        calls.push(["create", kind, data.length]);
        return data.map((d) => { const b = behavior({ ...d, _id: options.keepId ? d._id : `bhv${++next}`.padEnd(8, "0") }); this.behaviors.set(b.id, b); return b; });
      },
      async updateEmbeddedDocuments(kind, updates) {
        calls.push(["update", kind, structuredClone(updates)]);
        for (const { _id, ...u } of updates) merge(this.behaviors.get(_id)._source, u);
      },
      async deleteEmbeddedDocuments(kind, ids) { calls.push(["delete", kind, ids]); for (const id of ids) this.behaviors.delete(id); },
      toObject() { return { _id: id, name, shapes: this.shapes }; },
    };
    region._source = { get shapes() { return region.shapes; }, get attachment() { return region.attachment; } };
    return region;
  };
  const scene = {
    id: "s1", name: "Dock", active, regions: new Map(), tokens: new Map([["t1", { id: "t1", _id: "t1", name: "Thug" }]]), levels: new Map(),
    grid: {
      isSquare: true, isGridless: false, distance: 5, units: "ft",
      getOffset: ({ x, y }) => ({ i: Math.floor(y / 100), j: Math.floor(x / 100) }),
      getTopLeftPoint: ({ i, j }) => ({ x: j * 100, y: i * 100 }),
      getCenterPoint: ({ i, j }) => ({ x: j * 100 + 50, y: i * 100 + 50 }),
    },
    dimensions: { size: 100, distancePixels: 20, sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 800, width: 1000, height: 800 },
    async updateEmbeddedDocuments(kind, updates) {
      calls.push(["scene-update", kind, structuredClone(updates)]);
      for (const { _id, ...u } of updates) Object.assign(this.regions.get(_id), structuredClone(u));
    },
  };
  const other = { id: "s2", name: "Cellar", regions: new Map(), tokens: new Map(), levels: new Map() };
  const trap = makeRegion("regTrap", "Trap");
  const stairs = makeRegion("regStairs", "Stairs");
  scene.regions.set(trap.id, trap);
  scene.regions.set(stairs.id, stairs);
  const down = makeRegion("regDown", "Below");
  other.regions.set(down.id, down);
  const users = new Map([["p", { id: "p", isGM: false, active: true, viewedScene: null }]]);
  globalThis.game = { i18n: { lang: "en" }, users, settings: { get: () => ({}) }, scenes: new Map([["s1", scene], ["s2", other]]), combats: new Map(), journal: new Map(), actors: new Map() };
  globalThis.getDocumentClass = () => function (data) { if (!data.type) throw new Error("type required"); Object.assign(this, data); };
  globalThis.CONST = {};
  globalThis.CONFIG = { Token: { movement: { actions: { walk: {}, fly: {}, displace: {}, crawl: { terrainAction: "walk" } } } }, Canvas: { sceneTransitions: { fade: {} } } };
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s).replaceAll("<", "&lt;") } };
  const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async (title, rows, _ms, meta) => { dialog.shown.push({ title, text: rows.join("\n") }); dialog.meta.push(meta); dialog.during?.(); return dialog.answer; } };
  const run = (kind, data) => (reads[kind] ?? writes[kind])({ scene: "s1", region: "Trap", ...data }, ctx);
  const add = (...behaviors) => run("scene_behavior_add", { behaviors });
  const undo = (answer) => run(answer.undo.kind, answer.undo);
  return { scene, other, trap, stairs, down, calls, dialog, run, add, undo };
}

test("every request kind belongs to the scenes area, every tool too", () => {
  for (const kind of Object.keys(writes).concat(Object.keys(reads))) assert.deepEqual(areasOf({ kind }), ["scenes"], kind);
  for (const t of BEHAVIOR_TOOLS) assert.ok(areasOfTool(t.name)?.includes("scenes"), t.name);
  assert.ok(!BEHAVIOR_TYPES.some((t) => /^execute/.test(t)));
});

test("a teleporter is shown in words, validated and undone", async () => {
  const h = world();
  const out = await h.add({ type: "teleportToken", name: "Cellar door", destinations: [{ scene: "s2", region: "Below" }], placement: "center" });
  const text = h.dialog.shown[0].text;
  assert.match(h.dialog.shown[0].title, /Trap \(Dock\)/);
  assert.match(text, /a token is moved into the region/);
  assert.match(text, /Teleports the token to: Below \(Cellar\)/);
  assert.match(text, /in the centre/);
  const made = [...h.trap.behaviors.values()][0];
  assert.deepEqual(made.system.destinations, ["Scene.s2.Region.regDown"]);
  assert.equal(out.undo.kind, "scene_behavior_remove");
  const gone = await h.undo(out);
  assert.equal(h.trap.behaviors.size, 0);
  assert.equal(gone.undo, null);
  assert.match(h.dialog.shown.at(-1).text, /Deletion|Usunięcie/i);
});

test("a destination has to exist and not be the region itself", async () => {
  const h = world();
  await assert.rejects(h.add({ type: "teleportToken", destinations: ["Nowhere"] }), /no region "Nowhere"/);
  await assert.rejects(h.add({ type: "teleportToken", destinations: ["Scene.s2.Region.zzz"] }), /no region "zzz"/);
  await assert.rejects(h.add({ type: "teleportToken", destinations: ["Scene.nope.Region.zzz"] }), /no scene/);
  await assert.rejects(h.add({ type: "teleportToken", destinations: ["Trap"] }), /itself/);
  await assert.rejects(h.add({ type: "teleportToken" }), /needs destinations/);
  await assert.rejects(h.add({ type: "teleportToken", destinations: ["Stairs"], placement: "up" }), /placement is one of/);
  assert.equal(h.trap.behaviors.size, 0);
  assert.equal(h.dialog.shown.length, 0);
});

test("code behaviors are refused everywhere, and nothing toggles them", async () => {
  const h = world();
  for (const type of ["executeScript", "executeMacro"]) {
    await assert.rejects(h.add({ type }), /runs code/);
  }
  const script = behavior({ _id: "script000", type: "executeScript", name: "Boom", system: { source: "x" }, disabled: true });
  h.trap.behaviors.set(script.id, script);
  await assert.rejects(h.add({ type: "toggleBehavior", events: ["tokenEnter"], enable: ["script000"] }), /runs a script or macro/);
  await assert.rejects(h.run("scene_behavior_enable", { behaviors: ["Boom"], enabled: true }), /runs a script or macro/);
  await assert.rejects(h.run("scene_behavior_enable", { all: true, enabled: true }), /runs a script or macro/);
  await assert.rejects(h.run("scene_behavior_update", { updates: [{ ref: "Boom", disabled: false }] }), /runs a script or macro/);
  await assert.rejects(h.run("scene_behavior_delete", { behaviors: ["Boom"] }), /runs a script or macro/);
  await assert.rejects(h.run("scene_region_shapes", { shapes: [{ shape: "circle", radius: 5, square: [2, 2] }] }), /runs a script or macro/);
  assert.equal(h.dialog.shown.length, 0);
  assert.equal(script.disabled, true);
  const listed = await h.run("scene_behavior_list", {});
  assert.equal(listed.regions[0].behaviors[0].runsCode, true);
  assert.equal(listed.regions[0].behaviors[0].settings, undefined);
});

test("toggleBehavior needs events and targets, which have to exist", async () => {
  const h = world();
  const first = await h.add({ type: "suppressWeather", name: "Dry" });
  await assert.rejects(h.add({ type: "toggleBehavior", enable: ["Dry"] }), /events/);
  await assert.rejects(h.add({ type: "toggleBehavior", events: ["tokenEnter"] }), /enable and\/or disable/);
  await assert.rejects(h.add({ type: "toggleBehavior", events: ["tokenEnter"], enable: ["Missing"] }), /no behavior/);
  await assert.rejects(h.add({ type: "toggleBehavior", events: ["tokenAnimateIn"], enable: ["Dry"] }), /does not fit/);
  const made = await h.add({ type: "toggleBehavior", events: ["tokenEnter", "tokenExit"], disable: ["Dry"] });
  const toggle = [...h.trap.behaviors.values()].find((b) => b.type === "toggleBehavior");
  assert.match(toggle.system.disable[0], /^Scene\.s1\.Region\.regTrap\.RegionBehavior\./);
  assert.match(h.dialog.shown.at(-1).text, /Switches off: Dry \/ Trap \(Dock\)/);
  assert.match(h.dialog.shown.at(-1).text, /a token enters the region; a token leaves the region/);
  assert.ok(first.undo && made.undo);
});

test("types: darkness, text, cost, level, effects; unknown keys and values refused", async () => {
  const h = world();
  await assert.rejects(h.add({ type: "adjustDarknessLevel", modifier: 2 }), /from 0 to 1/);
  await assert.rejects(h.add({ type: "adjustDarknessLevel", modifier: 0.5, mode: "dim" }), /mode is one of/);
  await assert.rejects(h.add({ type: "adjustDarknessLevel", modifier: 0.5, colour: "red" }), /cannot be set/);
  await assert.rejects(h.add({ type: "displayScrollingText", text: "Boo" }), /events/);
  await assert.rejects(h.add({ type: "displayScrollingText", events: ["tokenAnimateIn"] }), /text/);
  await assert.rejects(h.add({ type: "modifyMovementCost", difficulties: { crawl: 2 } }), /no own cost/);
  await assert.rejects(h.add({ type: "modifyMovementCost", difficulties: { walk: 0.3 } }), /steps of 0.25/);
  await assert.rejects(h.add({ type: "modifyMovementCost", difficulties: { walk: 9 } }), /to 5/);
  await assert.rejects(h.add({ type: "changeLevel", movementActions: ["displace"] }), /not available/);
  await assert.rejects(h.add({ type: "applyActiveEffect", effects: ["Actor.a.ActiveEffect.b"] }), /no active effect/);
  await assert.rejects(h.add({ type: "nonsense" }), /type is one of/);
  assert.equal(h.trap.behaviors.size, 0);
  await h.add(
    { type: "adjustDarknessLevel", mode: "darken", modifier: 0.4 },
    { type: "displayScrollingText", events: ["tokenAnimateIn"], text: "Cold!", visibility: "observer", once: true },
    { type: "modifyMovementCost", difficulties: { walk: 2 } },
    { type: "changeLevel", movementActions: ["walk"] },
    { type: "pauseGame", once: true }, { type: "defineSurface", placement: "top", sight: false },
  );
  const text = h.dialog.shown[0].text;
  assert.match(text, /Darkens the region by 40%/);
  assert.match(text, /Shows the text &quot;Cold!&quot;|Shows the text "Cold!"/);
  assert.match(text, /walk ×2/);
  assert.match(text, /Pauses the game when a player moves a token into the region \(only once\)/);
  assert.match(text, /continuously, while a token is in the region/);
  assert.equal(h.trap.behaviors.size, 6);
});

test("changing: only given keys, never the type; enable/disable; undo restores", async () => {
  const h = world();
  await h.add({ type: "adjustDarknessLevel", name: "Gloom", mode: "darken", modifier: 0.4 });
  await assert.rejects(h.run("scene_behavior_update", { updates: [{ ref: "Gloom", type: "pauseGame" }] }), /type of a behavior cannot change/);
  await assert.rejects(h.run("scene_behavior_update", { updates: [{ ref: "Gloom", modifier: 3 }] }), /from 0 to 1/);
  const dry = await h.run("scene_behavior_update", { updates: [{ ref: "Gloom", modifier: 0.8 }], dryRun: true });
  assert.equal(dry.gamemasterAsked, true);
  assert.equal([...h.trap.behaviors.values()][0].system.modifier, 0.4);
  const out = await h.run("scene_behavior_update", { updates: [{ ref: "Gloom", modifier: 0.8, name: "Deep gloom" }] });
  const b = [...h.trap.behaviors.values()][0];
  assert.equal(b.system.modifier, 0.8);
  assert.equal(b.name, "Deep gloom");
  assert.equal(b.system.mode, 2);
  assert.match(h.dialog.shown.at(-1).text, /Darkens the region by 80%/);
  const off = await h.run("scene_behavior_enable", { behaviors: ["adjustDarknessLevel"], enabled: false });
  assert.equal(b.disabled, true);
  assert.match(h.dialog.shown.at(-1).text, /disabled|Enabled/);
  await h.undo(off);
  assert.equal(b.disabled, false);
  await h.undo(out);
  assert.equal(b.system.modifier, 0.4);
  assert.equal(b.name, "Gloom");
  const noop = await h.run("scene_behavior_update", { updates: [{ ref: "Gloom", modifier: 0.4 }] });
  assert.equal(noop.result.note, "nothing needed to change");
});

test("undo writes nothing when the behavior changed since; force overrides", async () => {
  const h = world();
  const added = await h.add({ type: "pauseGame" });
  const b = [...h.trap.behaviors.values()][0];
  b._source.system.once = true;
  const count = h.calls.length;
  await assert.rejects(h.undo(added), /changed since/);
  assert.equal(h.calls.length, count);
  await h.undo({ undo: { ...added.undo, force: true } });
  assert.equal(h.trap.behaviors.size, 0);
});

test("deleting is confirmed, shown in words and restored by undo", async () => {
  const h = world();
  await h.add({ type: "suppressWeather", name: "Dry" });
  h.dialog.answer = false;
  await assert.rejects(h.run("scene_behavior_delete", { behaviors: ["Dry"] }), /not confirmed/);
  assert.equal(h.trap.behaviors.size, 1);
  h.dialog.answer = true;
  const gone = await h.run("scene_behavior_delete", { behaviors: ["Dry"] });
  assert.equal(h.trap.behaviors.size, 0);
  assert.equal(h.dialog.meta.at(-1).danger, true);
  assert.match(h.dialog.shown.at(-1).text, /Switches off weather effects/);
  await h.undo(gone);
  assert.equal(h.trap.behaviors.size, 1);
});

test("nothing is written when the region changes while the dialog is open; a refusal writes nothing", async () => {
  const h = world();
  h.dialog.during = () => { h.trap.hidden = true; };
  await assert.rejects(h.add({ type: "pauseGame" }), /changed while the dialog was open/);
  assert.equal(h.calls.length, 0);
  h.dialog.during = null;
  h.dialog.answer = false;
  await assert.rejects(h.add({ type: "pauseGame" }), /not confirmed/);
  assert.equal(h.calls.length, 0);
});

test("players on the scene and a hidden region are said so; dry run asks nobody", async () => {
  const h = world({ active: true });
  const dry = await h.add.call(null, { type: "pauseGame" }).catch((e) => e);
  assert.ok(!(dry instanceof Error), dry?.message);
  assert.equal(h.dialog.meta.at(-1).players, true);
  assert.match(h.dialog.shown.at(-1).text, /active scene/);
  h.trap.hidden = true;
  const preview = await h.run("scene_behavior_add", { behaviors: [{ type: "suppressWeather" }], dryRun: true });
  assert.ok(preview.gamemasterConfirms.some((r) => /hidden/.test(r)));
  assert.equal(h.dialog.shown.length, 1);
});

test("shapes: several, holes, attach to a token, undo", async () => {
  const h = world();
  await assert.rejects(h.run("scene_region_shapes", { shapes: [{ shape: "circle", radius: 5, square: [2, 2], hole: true }] }), /holes only/);
  await assert.rejects(h.run("scene_region_shapes", { shapes: [{ shape: "circle", radius: 5, square: [2, 2], colour: 1 }] }), /cannot be set/);
  await assert.rejects(h.run("scene_region_shapes", { attach: "Nobody" }), /no token/);
  const out = await h.run("scene_region_shapes", {
    shapes: [{ shape: "rectangle", square: [1, 1], size: [4, 4] }, { shape: "circle", square: [2, 2], radius: 5, hole: true }], attach: "Thug",
  });
  assert.equal(h.trap.shapes.length, 2);
  assert.equal(h.trap.shapes[1].hole, true);
  assert.equal(h.trap.attachment.token, "t1");
  assert.match(h.dialog.shown.at(-1).text, /follow the token "Thug"/);
  const more = await h.run("scene_region_shapes", { mode: "add", shapes: [{ shape: "polygon", points: [[1, 1], [3, 1], [3, 3]] }] });
  assert.equal(h.trap.shapes.length, 3);
  await h.undo(more);
  assert.equal(h.trap.shapes.length, 2);
  await h.undo(out);
  assert.equal(h.trap.shapes.length, 1);
  assert.equal(h.trap.attachment.token, null);
  const detach = await h.run("scene_region_shapes", { attach: null });
  assert.equal(detach.result.note, "nothing needed to change");
});

test("reading lists behaviors with words, and regions without when asked", async () => {
  const h = world();
  await h.add({ type: "teleportToken", destinations: ["Stairs"], choice: true });
  const out = await h.run("scene_behavior_list", { region: undefined });
  assert.equal(out.regions.length, 1);
  const row = out.regions[0].behaviors[0];
  assert.equal(row.type, "teleportToken");
  assert.deepEqual(row.when, ["a token is moved into the region", "a token leaves the region"]);
  assert.match(row.effect.join(" "), /Stairs \(Dock\)/);
  const all = await h.run("scene_behavior_list", { all: true, region: undefined });
  assert.equal(all.regions.length, 2);
});
