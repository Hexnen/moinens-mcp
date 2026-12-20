import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { COMBAT_TOOLS } from "../src/combat-tools.mjs";
import { reads, writes } from "../../scripts/combat.mjs";

/** A small stand-in for the parts of Foundry the handlers touch. */
function foundryWorld({ yze = false, tactics = false } = {}) {
  let next = 0;
  const calls = [];
  const actor = (name) => ({
    id: `a-${name}`, name, type: "npc", statuses: new Set(), system: { derived: { health: { value: 3, max: 5 }, resolve: { value: 2, max: 2 } } },
    async toggleStatusEffect(id, { active }) { if (active) this.statuses.add(id); else this.statuses.delete(id); },
  });
  const scene = { id: "s1", name: "Dock", active: true };
  const tokens = ["Mark", "<b>Thug</b>"].map((name, i) => ({ id: `t${i}`, name, actorId: `a-${name}`, actor: actor(name), parent: scene, hidden: false }));
  scene.tokens = tokens;
  const combats = [];

  const combatant = (combat, data) => {
    const token = tokens.find((t) => t.id === data.tokenId);
    return {
      initiative: null, defeated: false, ...data, id: data._id ?? `c${++next}`, name: token.name, token, actor: token.actor,
      async update(d) { Object.assign(this, d); },
      toObject() { return { _id: this.id, tokenId: this.tokenId, sceneId: this.sceneId, actorId: this.actorId, hidden: this.hidden, defeated: this.defeated, initiative: this.initiative }; },
    };
  };
  class Combat {
    static async create(data) {
      const c = Object.assign(new Combat(), { id: `k${++next}`, round: 0, turn: null, active: data.active, scene, flags: {}, combatants: [] });
      combats.push(c);
      return c;
    }
    get turns() { return this.combatants; }
    get combatant() { return this.combatants[this.turn]; }
    async createEmbeddedDocuments(_n, data) { const made = data.map((d) => combatant(this, d)); this.combatants.push(...made); return made; }
    async deleteEmbeddedDocuments(_n, ids) { this.combatants = this.combatants.filter((c) => !ids.includes(c.id)); }
    async startCombat() { calls.push("start"); this.round = 1; this.turn = 0; }
    async nextTurn() { if (this.turn + 1 >= this.combatants.length) return this.nextRound(); this.turn++; }
    async previousTurn() { calls.push("previousTurn"); if (this.turn === 0) return this.previousRound(); this.turn--; }
    async nextRound() { this.round++; this.turn = 0; }
    async previousRound() { calls.push("previousRound"); this.round--; this.turn = this.combatants.length - 1; }
    getTimeDelta() { return 0; }
    async update(d) { Object.assign(this, d); }
    async setInitiative(id, v) { this.combatants.find((c) => c.id === id).initiative = v; }
    async rollInitiative(ids) { for (const id of ids) await this.setInitiative(id, 7); }
    async delete() { combats.splice(combats.indexOf(this), 1); }
    async activate() { this.active = true; }
  }

  const active = new Set([...(yze ? ["yze-combat"] : []), ...(tactics ? ["invincible-plus-ultra"] : [])]);
  const areas = {};
  globalThis.game = {
    settings: { get: () => areas },
    i18n: { lang: "pl" },
    modules: { get: (id) => ({ active: active.has(id) }) },
    scenes: [scene],
    combats: Object.assign(combats, { get: (id) => combats.find((c) => c.id === id) }),
  };
  globalThis.getDocumentClass = () => Combat;
  globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" }, statusEffects: [{ id: "fastAction" }] };
  globalThis.foundry = {
    utils: { escapeHTML: (s) => s.replaceAll("<", "&lt;").replaceAll(">", "&gt;") },
    dice: { Roll: { validate: () => true } },
  };
  return { combats, tokens, calls, areas };
}

async function make(options) {
  const fake = foundryWorld(options);
  const h = await setup();
  const dialog = { answer: true, shown: [] };
  h.socket().gmTab = true;
  h.world.query = async (user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async (title, rows) => { dialog.shown.push({ title, rows }); return dialog.answer; } };
    try {
      return structuredClone(await (reads[data.kind] ?? writes[data.kind])(data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = COMBAT_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const started = async () => {
    await call("combat_create", { all: true });
    await call("combat_turn", { action: "start" });
    return fake.combats[0];
  };
  return { ...fake, dialog, call, started };
}

test("create from tokens, read, and dry runs write nothing", async () => {
  const { call, combats } = await make();
  assert.equal((await call("combat_create", { all: true, dryRun: true })).nothingWritten, true);
  assert.equal(combats.length, 0);
  const made = await call("combat_create", { tokens: ["mark"] });
  assert.equal(made.added.length, 1);
  const added = await call("combat_add", { all: true });
  assert.deepEqual(added.alreadyInCombat, ["Mark"]);
  assert.equal(added.added.length, 1);
  const out = await call("combat_get");
  assert.deepEqual(out.combatants[0].actor.health, { value: 3, max: 5 });
  assert.equal(out.system, "initiative");
  assert.equal((await call("combat_list")).combats[0].combatants, 2);
  await call("undo", { id: added.undoId });
  assert.equal(combats[0].combatants.length, 1);
});

test("removed combatants come back with undo", async () => {
  const { call, started } = await make();
  const combat = await started();
  const id = combat.combatants[0].id;
  const out = await call("combat_remove", { combatants: ["Mark"] });
  assert.equal(combat.combatants.length, 1);
  await call("undo", { id: out.undoId });
  assert.ok(combat.combatants.some((c) => c.id === id));
});

test("initiative is rolled, set and undone, unless changed since", async () => {
  const { call, started } = await make();
  const combat = await started();
  const rolled = await call("combat_initiative", { roll: "missing" });
  assert.equal(combat.combatants[0].initiative, 7);
  await call("undo", { id: rolled.undoId });
  assert.equal(combat.combatants[0].initiative, null);
  const set = await call("combat_initiative", { set: [{ combatant: "Mark", value: 12 }] });
  combat.combatants[0].initiative = 3;
  assert.match((await call("undo", { id: set.undoId })).error, /changed since/);
});

test("turns move and go back exactly, also over a round", async () => {
  const { call, started } = await make();
  const combat = await started();
  assert.match((await call("combat_turn", { action: "start" })).error, /already started/);
  combat.turn = 1;
  const next = await call("combat_turn", { action: "next_turn" });
  assert.deepEqual([combat.round, combat.turn], [2, 0]);
  await call("undo", { id: next.undoId });
  assert.deepEqual([combat.round, combat.turn], [1, 1]);
});

test("card initiative goes back a round with its own method", async () => {
  const { call, started, calls } = await make({ yze: true });
  const combat = await started();
  const next = await call("combat_turn", { action: "next_round" });
  await call("undo", { id: next.undoId });
  assert.ok(calls.includes("previousRound"));
  assert.deepEqual([combat.round, combat.turn], [1, 0]);
});

test("a tactical combat keeps its cards and goes back through its engine", async () => {
  const { call, started, calls } = await make({ tactics: true });
  const combat = await started();
  combat.flags = { "invincible-plus-ultra": { tactics: { state: "{}" } } };
  assert.match((await call("combat_initiative", { roll: "missing" })).error, /cards/);
  assert.match((await call("combat_turn", { action: "previous_round" })).error, /cannot go back/);
  const next = await call("combat_turn", { action: "next_turn" });
  await call("undo", { id: next.undoId });
  assert.ok(calls.includes("previousTurn"));
  assert.equal(combat.turn, 0);
});

test("a turn the rules refuse is reported and leaves nothing to undo", async () => {
  const { call, started } = await make();
  const combat = await started();
  combat.nextTurn = async () => {};
  const out = await call("combat_turn", { action: "next_turn" });
  assert.equal(out.changed, false);
  assert.equal(out.undoId, undefined);
});

test("hidden and defeated are set on combatant and actor, and undone", async () => {
  const { call, started } = await make();
  const combat = await started();
  const c = combat.combatants[0];
  const out = await call("combat_combatant", { combatants: ["Mark"], hidden: true, defeated: true });
  assert.deepEqual([c.hidden, c.defeated, c.actor.statuses.has("dead")], [true, true, true]);
  await call("undo", { id: out.undoId });
  assert.deepEqual([c.hidden, c.defeated, c.actor.statuses.has("dead")], [false, false, false]);
});

test("ending needs the Gamemaster, and names are escaped in the dialog", async () => {
  const { call, started, combats, dialog } = await make({ yze: true });
  const combat = await started();
  combat.combatants[0].actor.statuses.add("fastAction");
  const actor = combat.combatants[0].actor;
  dialog.answer = false;
  assert.match((await call("combat_end", { combat: combat.id })).error, /not confirmed/);
  assert.equal(combats.length, 1);
  assert.ok(!dialog.shown.at(-1).rows.join("").includes("<b>"));
  assert.match(dialog.shown.at(-1).title, /zakończyć/);
  dialog.answer = true;
  assert.equal((await call("combat_end", { combat: combat.id })).ok, true);
  assert.equal(combats.length, 0);
  assert.equal(actor.statuses.has("fastAction"), false);
});

test("undoing a new combat asks, and refuses once it has started", async () => {
  const { call, combats, dialog } = await make();
  const made = await call("combat_create", { all: true });
  await call("combat_turn", { action: "start" });
  assert.match((await call("undo", { id: made.undoId })).error, /started since/);
  combats[0].round = 0;
  assert.equal((await call("undo", { id: made.undoId })).ok, true);
  assert.equal(combats.length, 0);
  assert.match(dialog.shown.at(-1).title, /zakończyć/);
});

test("what players would see is asked for, and refusing changes nothing", async () => {
  const { call, started, combats, dialog } = await make();
  dialog.answer = false;
  assert.match((await call("combat_create", { all: true })).error, /not confirmed/);
  assert.equal(combats.length, 0);
  dialog.answer = true;
  const combat = await started();
  dialog.answer = false;
  for (const [name, args] of [
    ["combat_turn", { action: "next_turn" }],
    ["combat_remove", { combatants: ["Mark"] }],
    ["combat_initiative", { roll: "missing" }],
    ["combat_combatant", { combatants: ["Mark"], defeated: true }],
  ]) assert.match((await call(name, args)).error, /not confirmed/, name);
  assert.deepEqual([combat.turn, combat.combatants.length, combat.combatants[0].initiative, combat.combatants[0].defeated], [0, 2, null, false]);
  assert.equal((await call("history")).changes.length, 2);
});

test("hidden combatants of an unstarted combat change without a dialog, revealing them asks", async () => {
  const { call, combats, dialog } = await make();
  await call("combat_create", {});
  const asked = dialog.shown.length;
  await call("combat_add", { all: true, hidden: true });
  await call("combat_initiative", { set: [{ combatant: "Mark", value: 4 }] });
  assert.equal(dialog.shown.length, asked);
  combats[0].combatants[0].token.hidden = true;
  await call("combat_combatant", { combatants: ["Mark"], defeated: true });
  assert.equal(dialog.shown.length, asked);
  await call("combat_combatant", { combatants: ["Mark"], hidden: false });
  assert.equal(dialog.shown.length, asked + 1);
});

test("a roll formula is checked and shown", async () => {
  const { call, started, dialog, combats } = await make();
  await started();
  const asked = dialog.shown.length;
  assert.match((await call("combat_initiative", { roll: "missing", formula: "1d6[Look here]" })).error, /formula/);
  assert.match((await call("combat_initiative", { roll: "missing", formula: "@name" })).error, /formula/);
  assert.equal(dialog.shown.length, asked);
  assert.equal(combats[0].combatants[0].initiative, null);
  await call("combat_initiative", { roll: "missing", formula: "1d6+2" });
  assert.ok(dialog.shown.at(-1).rows.some((r) => r.includes("1d6+2")));
});

test("a change that fails halfway is rolled back or can be undone", async () => {
  const { call, started, combats } = await make();
  const Combat = getDocumentClass();
  const create = Combat.prototype.createEmbeddedDocuments;
  Combat.prototype.createEmbeddedDocuments = async () => { throw new Error("boom"); };
  assert.match((await call("combat_create", { all: true })).error, /nothing was created/);
  assert.equal(combats.length, 0);
  Combat.prototype.createEmbeddedDocuments = create;
  const combat = await started();
  combat.combatants[1].update = async () => { throw new Error("boom"); };
  const out = await call("combat_combatant", { combatants: ["Mark", "Thug"], hidden: true });
  assert.equal(out.ok, false);
  assert.ok(out.undoId);
  await call("undo", { id: out.undoId });
  assert.equal(combat.combatants[0].hidden, false);
});

test("answers leave out what is switched off for reading", async () => {
  const { call, areas } = await make();
  await call("combat_create", { all: true });
  Object.assign(areas, { actors: false, scenes: false });
  const got = await call("combat_get");
  assert.equal(got.combatants.length, 2);
  assert.ok(got.combatants.every((c) => !("actor" in c)));
  assert.deepEqual(got.scene, { id: "s1" });
  const listed = await call("combat_list");
  assert.ok(!JSON.stringify([got, listed]).includes("Dock"));
  await assert.rejects(async () => reads.combat_get({ combat: "nope" }), /no combat/);
  const made = await writes.combat_create({ dryRun: true, all: true }, {});
  assert.ok(!JSON.stringify(made).includes("Dock"));
  await assert.rejects(writes.combat_create({ dryRun: true, scene: "Dock" }, {}), /by id/);
});

test("create with initiative and start is one dialog; undo works until the combat moves", async () => {
  const { call, combats, dialog, calls } = await make();
  const preview = await call("combat_create", { all: true, initiative: "missing", start: true, dryRun: true });
  assert.equal(preview.gamemasterAsked, true, preview.error);
  assert.equal(preview.preview.rollInitiative.length, 2);
  const made = await call("combat_create", { all: true, initiative: "npc", start: true });
  assert.equal(dialog.shown.length, 1);
  assert.match(dialog.shown[0].rows.join(""), /inicjatywę.*Mark.*Rozpocznij walkę/);
  assert.deepEqual(made.added.map((c) => c.initiative), [7, 7]);
  assert.deepEqual([made.round, calls.includes("start")], [1, true]);
  combats[0].turn = 1;
  assert.match((await call("undo", { id: made.undoId })).error, /moved on/);
  combats[0].turn = 0;
  await call("undo", { id: made.undoId });
  assert.equal(combats.length, 0);
});
