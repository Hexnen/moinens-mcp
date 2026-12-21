// Token settings, statuses and prototype tokens on Foundry's own data models
// (skipped where Foundry is not installed; set FOUNDRY_APP to its resources/app folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { TOKEN_TOOLS } from "../src/token-tools.mjs";
import { PLACEABLE_TOOLS } from "../src/placeables-tools.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const app = process.env.FOUNDRY_APP ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app";
const installed = existsSync(join(app, "common/server.mjs"));
const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);

const SCENE = "sceneAAAAAAAAAAA";
const ACTOR = "actorAAAAAAAAAAA";
const TOKEN = "tokenAAAAAAAAAAA";

let base, handlers;
if (installed) {
  await import(pathToFileURL(join(app, "common/server.mjs")).href);
  base = globalThis.foundry;
  const browse = async (_source, dir) => ({ files: [`${dir}/a.webp`] });
  globalThis.foundry = { ...base, applications: { apps: { FilePicker: { implementation: { browse } } } } };
  globalThis.logger ??= console;
  globalThis.CONFIG = Object.fromEntries(Object.entries(base.documents).filter(([k]) => k.startsWith("Base"))
    .map(([k, v]) => [k.slice(4), { documentClass: v }]));
  CONFIG.Canvas = {
    lightAnimations: { torch: {} }, visionModes: { basic: {}, darkvision: {} }, detectionModes: { seeInvisibility: {}, feelTremor: {} },
  };
  CONFIG.Token.movement = { actions: { walk: {}, fly: {} } };
  CONFIG.Combat.settings = { turnMarkerAnimations: [{ value: "spin" }] };
  CONFIG.statusEffects = [
    { id: "sleep", name: "EFFECT.StatusAsleep", img: "icons/svg/sleep.svg" },
    { id: "prone", name: "EFFECT.StatusProne", img: "icons/svg/falling.svg" },
  ];
  globalThis.getDocumentClass = (name) => CONFIG[name].documentClass;
  handlers = { ...await import("../../scripts/placeables.mjs") };
  const tokens = await import("../../scripts/tokens.mjs");
  handlers = { reads: { ...handlers.reads, ...tokens.reads }, writes: { ...handlers.writes, ...tokens.writes } };
}

/** An actor as far as statuses and the prototype token go. */
function fakeActor(data) {
  const make = (source, effects) => {
    const actor = {
      id: data._id, uuid: `Actor.${data._id}`, name: data.name, ownership: { default: 0 },
      _source: source, effects,
      get statuses() { return new Set([...effects.values()].flatMap((e) => e.statuses)); },
      get prototypeToken() { return { toObject: () => structuredClone(source.prototypeToken) }; },
      clone() {
        const proto = new base.data.PrototypeToken(structuredClone(source.prototypeToken));
        const copy = { prototypeToken: proto.toObject() };
        return {
          _source: copy,
          updateSource: (changes, options) => { proto.updateSource(changes.prototypeToken, options); copy.prototypeToken = proto.toObject(); },
        };
      },
      async update(changes) {
        const clone = actor.clone();
        clone.updateSource(changes, {});
        source.prototypeToken = clone._source.prototypeToken;
      },
      async toggleStatusEffect(id, { active, overlay }) {
        // as Foundry does it: a status with a fixed _id is that effect, the others any effect of this status alone
        const fixed = CONFIG.statusEffects.find((s) => s.id === id)?._id;
        const old = fixed ? effects.get(fixed) : [...effects.values()].find((e) => e.statuses.length === 1 && e.statuses[0] === id);
        if (old) {
          if (!active) effects.delete(old.id);
          return active;
        }
        if (active) add({ _id: `effect${id}`.padEnd(16, "0"), name: id, statuses: [id], flags: overlay ? { core: { overlay: true } } : {} });
        return active;
      },
      async createEmbeddedDocuments(_type, list) { list.forEach(add); },
      async deleteEmbeddedDocuments(_type, ids) { ids.forEach((id) => effects.delete(id)); },
      async updateEmbeddedDocuments(_type, list) {
        for (const { _id, ...changes } of list) {
          const next = foundry.utils.mergeObject(effects.get(_id).toObject(), foundry.utils.expandObject(changes));
          add(next);
        }
      },
    };
    const add = (d) => effects.set(d._id, { ...structuredClone(d), id: d._id, toObject: () => structuredClone(d) });
    actor.add = add;
    return actor;
  };
  const proto = new base.data.PrototypeToken({ name: data.name }).toObject();
  return make({ prototypeToken: proto }, new Map());
}

async function make({ active = false } = {}) {
  const h = await setup();
  const state = { answer: true, dialogs: [] };
  globalThis.game = {
    release: { version: "14.363" }, system: { id: "sys", grid: { type: 1, distance: 5, units: "ft" } },
    i18n: { lang: "pl", localize: (s) => ({ "EFFECT.StatusAsleep": "Uśpiony", "EFFECT.StatusProne": "Powalony" })[s] ?? s },
    settings: { get: () => ({}) }, modules: new Map(), journal: new Map(), combats: new Map(), folders: new Map(), playlists: new Map(),
    users: new Map([["p1", { id: "p1", active: true, isGM: false, viewedScene: null }]]),
  };
  const actor = fakeActor({ _id: ACTOR, name: "Test" });
  const scene = new base.documents.BaseScene({
    _id: SCENE, name: "Docks", active, levels: [{ _id: "defaultLevel0000", name: "Ground" }],
    tokens: [{ _id: TOKEN, name: "Test", actorId: ACTOR, actorLink: true, detectionModes: { feelTremor: { range: 10 } } }],
  });
  Object.defineProperty(scene, "dimensions", { value: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000, width: 1000, height: 1000 } });
  Object.defineProperty(scene, "grid", { value: { isSquare: true, distance: 5, units: "ft", getOffset: ({ x, y }) => ({ i: Math.floor(y / 100), j: Math.floor(x / 100) }) } });
  const token = scene.tokens.get(TOKEN);
  Object.defineProperty(token, "actor", { value: actor, configurable: true });
  scene.updateEmbeddedDocuments = async (_name, updates) => {
    for (const { _id, ...changes } of updates) scene.tokens.get(_id).updateSource(changes);
  };
  scene.moveTokens = async (moves) => {
    for (const [id, { destination: { action: _action, ...changes } }] of Object.entries(moves)) scene.tokens.get(id).updateSource(changes);
  };
  game.scenes = new Map([[SCENE, scene]]);
  game.actors = new Map([[ACTOR, actor]]);
  h.world.docs.get("Scene").set(SCENE, scene.toObject());
  h.world.docs.get("Actor").set(ACTOR, { _id: ACTOR, name: "Test", items: [], effects: [] });
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { name: "MCP" }, inTime: () => {}, confirm: async (title, rows) => { state.dialogs.push(rows.join("\n")); state.during?.(); return state.answer; } };
    try {
      return structuredClone(await (handlers.reads[data.kind] ?? handlers.writes[data.kind])(data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = [...TOKEN_TOOLS, ...PLACEABLE_TOOLS].find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const change = (set, more = {}) => call("scene_change", { scene: "Docks", type: "token", updates: [{ ref: TOKEN, ...set }], ...more });
  const status = (args) => call("token_status", { scene: "Docks", tokens: ["Test"], ...args });
  return { h, state, call, change, status, actor, token };
}

run("actor kinds belong to the actors area", () => {
  for (const kind of ["actor_status", "actor_prototype_update", "actor_statuses"]) assert.deepEqual(areasOf({ kind }), ["actors"], kind);
  assert.deepEqual(areasOf({ kind: "scene_status" }), ["scenes"]);
});

const EVERYTHING = {
  name: "Boss", displayName: "hover", displayBars: "always", bar1: "attributes.hp", bar2: null, disposition: "friendly",
  lockRotation: true, rotation: 90, alpha: 0.5, width: 2, height: 2, depth: 2, movementAction: "fly",
  src: "tiles/a.webp", scale: 1.5, tint: "#ff0000", fit: "cover", anchorX: 0.4, anchorY: 0.6, alphaThreshold: 0.5,
  lightBright: 10, lightDim: 20, lightColor: "#ff0000", lightAlpha: 0.4, lightAngle: 180, lightNegative: false,
  lightPriority: 1, lightColoration: 1, lightAttenuation: 0.3, lightLuminosity: 0.6, lightSaturation: 0.1,
  lightContrast: 0.1, lightShadows: 0.1, lightAnimation: { type: "torch", speed: 3 }, lightDarkness: { max: 0.8 },
  sightEnabled: true, sightRange: null, sightAngle: 120, visionMode: "darkvision", sightColor: "#00ff00",
  sightAttenuation: 0.2, sightBrightness: 0.1, sightSaturation: -0.5, sightContrast: 0.1,
  detectionModes: { seeInvisibility: { range: 30 }, feelTremor: null }, occlusionRadius: 2,
  ringEnabled: true, ringColor: "#112233", ringBackground: "#445566", ringEffects: ["RING_PULSE", "BKG_WAVE"],
  ringScale: 1.2, ringSubject: "tiles/a.webp", turnMarkerMode: "custom", turnMarkerAnimation: "spin",
  turnMarkerSrc: "tiles/a.webp", turnMarkerDisposition: true,
};

run("every token setting is written, read back and undone", async () => {
  const { change, call, token } = await make();
  const before = token.toObject();
  const done = await change(EVERYTHING);
  assert.equal(done.ok, true, done.error);
  assert.equal(done.storedDifferently, undefined);
  const listed = await call("scene_contents", { scene: "Docks", type: "token", details: true });
  assert.equal(listed.error, undefined);
  const [row] = listed.items;
  const { scale, detectionModes, lightAnimation, lightDarkness, ...plain } = EVERYTHING;
  for (const [key, value] of Object.entries(plain)) assert.deepEqual(row[key], value, key);
  assert.deepEqual([row.scaleX, row.scaleY], [scale, scale]);
  assert.deepEqual(row.detectionModes, { seeInvisibility: { enabled: true, range: 30 } });
  assert.equal(row.lightAnimation.type, "torch");
  assert.deepEqual(row.lightDarkness, { min: 0, max: 0.8 });

  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  const { _stats: _a, ...now } = token.toObject();
  const { _stats: _b, ...was } = before;
  assert.deepEqual(now, was);
});

run("unknown keys, outside addresses and bad values are refused", async () => {
  const { change, call } = await make();
  assert.match((await change({ colour: "red" })).error, /cannot be set on a token \(known: .*lightColor/);
  assert.match((await change({ colour: "red" })).error, /Full keys, values and ranges: field_help \{topic: "token"\}\.$/);
  assert.match((await change({ src: "https://x.y/a.webp" })).error, /only a file path/);
  assert.match((await change({ ringSubject: "//x.y/a.webp" })).error, /only a file path/);
  assert.match((await change({ visionMode: "xray" })).error, /basic, darkvision/);
  assert.match((await change({ lightAnimation: { type: "x" } })).error, /torch/);
  assert.match((await call("prototype_token_change", { actors: ["Test"], set: { square: [1, 1] } })).error, /known: /);
});

run("relinking a token is confirmed", async () => {
  const { change, state } = await make();
  state.answer = false;
  assert.match((await change({ actorLink: false })).error, /not confirmed/);
});

run("statuses by id or label, overlay, removal and undo", async () => {
  const { status, call, state, actor } = await make();
  const known = await call("status_list", { scene: "Docks", token: "Test" });
  assert.equal(known.error, undefined);
  assert.deepEqual(known.statuses.map((s) => [s.id, s.label, s.english]), [["sleep", "Uśpiony", "Asleep"], ["prone", "Powalony", "Prone"]]);
  assert.deepEqual(known.active, []);
  assert.match((await status({ set: ["sleepy"] })).error, /available: sleep/);

  const preview = await status({ set: ["asleep"], dryRun: true });
  assert.deepEqual(preview.targets[0].after, ["sleep"]);
  assert.equal(actor.effects.size, 0);

  const on = await status({ set: ["asleep", "Powalony"], overlay: true });
  assert.equal(on.ok, true, on.error);
  assert.deepEqual([...actor.statuses].sort(), ["prone", "sleep"]);
  assert.equal(state.dialogs.length, 0);
  const listed = await call("scene_contents", { scene: "Docks", type: "token" });
  assert.equal(listed.error, undefined);
  const [row] = listed.items;
  assert.deepEqual(row.statuses.sort(), ["prone", "sleep"]);

  const off = await status({ unset: ["sleep"] });
  assert.deepEqual([...actor.statuses], ["prone"]);
  await call("undo", { id: off.undoId });
  assert.deepEqual([...actor.statuses].sort(), ["prone", "sleep"]);
  assert.equal([...actor.effects.values()].find((e) => e.name === "sleep").flags.core.overlay, true);
  await call("undo", { id: on.undoId });
  assert.equal(actor.effects.size, 0);
});

run("a status players see, or modifiers lost, needs the Gamemaster", async () => {
  const seen = await make({ active: true });
  seen.state.answer = false;
  assert.match((await seen.status({ set: ["sleep"] })).error, /not confirmed/);
  assert.equal(seen.actor.effects.size, 0);

  const { call, state, actor } = await make();
  actor.add({ _id: "effectXXXXXXXXXX", name: "Drugged", statuses: ["sleep"], changes: [{ key: "x" }] });
  const out = await call("actor_status", { actors: ["Test"], unset: ["sleep"] });
  assert.equal(out.ok, true, out.error);
  assert.match(state.dialogs[0], /Drugged/);
  await call("undo", { id: out.undoId });
  assert.deepEqual(actor.effects.get("effectXXXXXXXXXX").changes, [{ key: "x" }]);
});

run("status changes need the actors area as well", async () => {
  const { status, actor } = await make();
  game.settings.get = (_id, key) => (key === "areas" ? { actors: false } : {});
  assert.match((await status({ set: ["sleep"] })).error, /actors/);
  assert.equal(actor.effects.size, 0);
});

run("the prototype token is read, changed and put back", async () => {
  const { call, actor } = await make();
  const before = structuredClone(actor._source.prototypeToken);
  const done = await call("prototype_token_change", { actors: ["Test"], set: { lightDim: 5, lightColor: "#ff0000", appendNumber: true, detectionModes: { feelTremor: { range: 5 } } } });
  assert.equal(done.ok, true, done.error);
  const got = (await call("prototype_token_get", { actor: "Test" })).token;
  assert.deepEqual([got.lightDim, got.lightColor, got.appendNumber, got.detectionModes.feelTremor.range], [5, "#ff0000", true, 5]);
  await call("undo", { id: done.undoId });
  assert.deepEqual(actor._source.prototypeToken, before);
});

run("unlinked tokens on stage show their actor's statuses, so the Gamemaster is asked", async () => {
  const { call, state, actor, token } = await make({ active: true });
  token.updateSource({ actorLink: false });
  state.answer = false;
  assert.match((await call("actor_status", { actors: ["Test"], set: ["sleep"] })).error, /not confirmed/);
  assert.equal(actor.effects.size, 0);
});

run("the bridge itself keeps the read limits of both areas for token statuses", async () => {
  const { status, call } = await make();
  const off = (area) => { game.settings.get = (_id, key) => (key === "areas" || key === "reads" ? { [area]: false } : {}); };
  off("actors");
  assert.match((await status({ set: ["sleep"], dryRun: true })).error, /actors/);
  off("scenes");
  assert.match((await call("status_list", { scene: "Docks", token: "Test" })).error, /scenes/);
});

run("a status with a fixed id and implied statuses can be turned off", async () => {
  const { call, actor } = await make();
  const known = CONFIG.statusEffects;
  CONFIG.statusEffects = [...known, { id: "unconscious", _id: "dnd5eunconscious", name: "Unconscious", statuses: ["prone"] }];
  try {
    actor.add({ _id: "dnd5eunconscious", name: "Unconscious", statuses: ["unconscious", "prone"] });
    const out = await call("actor_status", { actors: ["Test"], unset: ["unconscious"] });
    assert.equal(out.error, undefined);
    assert.equal(actor.effects.size, 0);
  } finally {
    CONFIG.statusEffects = known;
  }
});

run("effects that appear while the dialog is open are not removed unseen", async () => {
  const { call, state, actor } = await make({ active: true });
  await call("actor_status", { actors: ["Test"], set: ["sleep"] });
  state.during = () => actor.add({ _id: "effectXXXXXXXXXX", name: "Drugged", statuses: ["sleep"], changes: [{ key: "x" }] });
  assert.match((await call("actor_status", { actors: ["Test"], unset: ["sleep"] })).error, /changed while/);
  assert.equal(actor.effects.size, 2);
});

run("undoing a status that is already back is not somebody else's change", async () => {
  const { status, call, actor } = await make();
  const on = await status({ set: ["sleep"] });
  actor.effects.clear();
  assert.equal((await call("undo", { id: on.undoId })).error, undefined);
});

run("a new token shape places the token by that shape", async () => {
  const { change, token } = await make();
  const scene = token.parent;
  Object.defineProperty(scene, "grid", { value: { isSquare: false, distance: 5, units: "ft", getOffset: () => ({ i: 0, j: 0 }), getCenterPoint: () => ({ x: 150, y: 150 }) }, configurable: true });
  const shapes = [];
  token.getCenterPoint = (d) => { shapes.push(d.shape); return { x: 50, y: 50 }; };
  const kind = Object.entries(CONST.TOKEN_SHAPES).find(([, v]) => v !== token._source.shape);
  await change({ square: [2, 2], shape: kind[0].toLowerCase() }, { dryRun: true });
  assert.deepEqual(shapes, [kind[1]]);
});

run("a wildcard image needs randomImg, an existing folder and a matching image", async () => {
  const { wildcardFiles, tokenValues } = await import("../../scripts/token-fields.mjs");
  const picker = foundry.applications.apps.FilePicker.implementation;
  const original = picker.browse;
  const asked = [];
  globalThis.CONST ??= base.CONST;
  globalThis.game = { user: { hasPermission: () => true } };
  picker.browse = async (source, target, options = {}) => {
    asked.push([source, target, !!options.wildcard]);
    if (!target.startsWith("orcs") && !target.startsWith("icons/")) throw new Error("Directory does not exist");
    return { files: target.includes("goblin") ? [] : target.includes("txt") ? ["orcs/a.txt"] : ["orcs/orc-1.webp"] };
  };
  try {
    const current = { randomImg: false, texture: { src: "orcs/a.webp" } };
    const set = (input, now = current) => tokenValues(input, now, { prototype: true });
    assert.deepEqual(await set({ src: "orcs/orc-*.webp", randomImg: true }), { "texture.src": "orcs/orc-*.webp", randomImg: true });
    assert.deepEqual(asked.at(-1), ["data", "orcs/orc-*.webp", true]);
    await set({ src: "icons/svg/*", randomImg: true });
    assert.equal(asked.at(-1)[0], "public");
    await assert.rejects(set({ src: "orcs/orc-*.webp" }), /needs randomImg/);
    await assert.rejects(set({ randomImg: false }, { randomImg: true, texture: { src: "orcs/*" } }), /needs randomImg/);
    await assert.rejects(set({ src: "nowhere/*.webp", randomImg: true }), /no such folder/);
    await assert.rejects(set({ src: "orcs/goblin-*", randomImg: true }), /no image matches/);
    await assert.rejects(set({ src: "orcs/txt-*", randomImg: true }), /no image matches/);
    await assert.rejects(set({ src: "orcs*/a.webp", randomImg: true }), /file name/);
    await assert.rejects(set({ src: "https://x.y/*.webp", randomImg: true }), /only a file path/);
    // a placed token never takes a pattern
    await assert.rejects(tokenValues({ src: "orcs/*.webp" }, current), /no file/);
    await assert.rejects(wildcardFiles("//x.y/*", "src"), /only a file path/);
  } finally {
    picker.browse = original;
  }
});

run("statuses of tokens and actors go in one call with one dialog", async () => {
  const { status, state, h, actor } = await make({ active: true });
  const other = fakeActor({ _id: "actorBBBBBBBBBBB", name: "Other" });
  game.actors.set(other.id, other);
  h.world.docs.get("Actor").set(other.id, { _id: other.id, name: "Other", items: [], effects: [] });
  const done = await status({ actors: ["Other"], set: ["prone"] });
  assert.equal(done.ok, true, done.error);
  assert.equal(state.dialogs.length, 1);
  assert.deepEqual([[...actor.statuses], [...other.statuses]], [["prone"], ["prone"]]);
});

run("the token picture changes on the actor and on placed tokens in one dialog, and back", async () => {
  const { call, state, actor, token } = await make();
  actor._source = { prototypeToken: { texture: { src: "old.webp" } } };
  actor.update = async (changes) => {
    const src = changes.prototypeToken?.texture?.src;
    if (src !== undefined) actor._source.prototypeToken = { texture: { src } };
  };
  token.update = async (changes) => token.updateSource(changes);
  const was = token.texture.src;
  const preview = await call("actor_update", { actor: "Test", tokenImg: "tiles/a.webp", updatePlaced: true, dryRun: true });
  assert.equal(preview.placedTokens.length, 1, preview.error);
  const done = await call("actor_update", { actor: "Test", tokenImg: "tiles/a.webp", updatePlaced: true });
  assert.equal(done.ok, true, done.error);
  assert.equal(state.dialogs.length, 1);
  assert.deepEqual([actor._source.prototypeToken.texture.src, token.texture.src], ["tiles/a.webp", "tiles/a.webp"]);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual([actor._source.prototypeToken.texture.src, token.texture.src], ["old.webp", was]);
});
