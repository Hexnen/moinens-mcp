// Batch B2 combat: jump, switch, groups, combatants without a token, rename. The real tools and bridge
// handlers, with the parts of Foundry they touch faked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { COMBAT_TOOLS } from "../src/combat-tools.mjs";
import { reads, writes } from "../../scripts/combat.mjs";
import { writes as more } from "../../scripts/combat-more.mjs";
import { areasOfTool } from "../src/permissions.mjs";
import { areasOf } from "../../scripts/admin.mjs";

function foundryWorld() {
  let next = 0;
  const scene = { id: "s1", name: "Dock" };
  const actors = ["Goblin", "Ogre"].map((name) => ({ id: `a-${name}`, _id: `a-${name}`, name }));

  const combatantOf = (combat, data) => {
    const c = {
      id: data._id ?? `c${++next}`, actorId: data.actorId ?? null, tokenId: data.tokenId ?? null, sceneId: null,
      hidden: !!data.hidden, defeated: false, initiative: data.initiative ?? null,
      _source: { name: data.name ?? "", img: data.img ?? null, group: data.group ?? null },
      get name() { return this._source.name || actors.find((a) => a.id === this.actorId)?.name || "?"; },
      get img() { return this._source.img; },
      toObject() { return { _id: this.id, actorId: this.actorId, tokenId: this.tokenId, hidden: this.hidden, ...this._source }; },
      get group() { return combat.groups.find((g) => g.id === this._source.group) ?? null; },
      async update(d) { const { name, img, group, ...rest } = d; Object.assign(this, rest); for (const [k, v] of Object.entries({ name, img, group })) if (v !== undefined) this._source[k] = v; },
    };
    return c;
  };
  const groupOf = (combat, data) => ({
    id: data._id ?? `g${++next}`, name: data.name, initiative: data.initiative ?? null,
    get members() { return new Set(combat.combatants.filter((c) => c._source.group === this.id)); },
    get hidden() { return [...this.members].every((m) => m.hidden); }, get defeated() { return [...this.members].every((m) => m.defeated); },
  });
  const combats = [];
  const calls = [];
  class Combat {
    constructor(data) { Object.assign(this, { id: `k${++next}`, round: 0, turn: null, active: false, scene, flags: {}, combatants: [], groups: [] }, data); }
    get turns() { return this.combatants; }
    get combatant() { return this.combatants[this.turn]; }
    get collection() { return game.combats; }
    async createEmbeddedDocuments(type, data) {
      calls.push(["create", type, data.length]);
      if (type === "CombatantGroup") { const made = data.map((d) => groupOf(this, d)); this.groups.push(...made); return made; }
      const made = data.map((d) => combatantOf(this, d)); this.combatants.push(...made); return made;
    }
    async updateEmbeddedDocuments(type, updates) {
      calls.push(["update", type, updates.length]);
      const list = type === "CombatantGroup" ? this.groups : this.combatants;
      for (const { _id, ...rest } of updates) {
        const doc = list.find((d) => d.id === _id);
        if (type === "Combatant") await doc.update(rest); else Object.assign(doc, rest);
      }
    }
    async deleteEmbeddedDocuments(type, ids) {
      calls.push(["delete", type, ids.length]);
      if (type === "CombatantGroup") this.groups = this.groups.filter((g) => !ids.includes(g.id));
      else this.combatants = this.combatants.filter((c) => !ids.includes(c.id));
    }
    getTimeDelta(fromRound, fromTurn, toRound, toTurn) { return (toRound - fromRound) * 100 + (toTurn - fromTurn); }
    async update(d, options) {
      calls.push(["combat-update", structuredClone(d), options]);
      if ("active" in d) { if (d.active) for (const c of combats) if (c !== this) c.active = false; this.active = d.active; }
      Object.assign(this, Object.fromEntries(Object.entries(d).filter(([k]) => k !== "active")));
    }
    async activate() { return this.update({ active: true }); }
  }
  const startedCombat = (names) => {
    const combat = new Combat({ active: true, round: 1, turn: 0 });
    combat.combatants = names.map((n, i) => combatantOf(combat, { _id: `c-${n}`, name: n, actorId: n === "Goblin" ? "a-Goblin" : null, initiative: 10 - i }));
    combats.push(combat);
    return combat;
  };

  const ui = { combat: { viewed: null, async render(o) { calls.push(["render", o.combat?.id]); } } };
  globalThis.ui = ui;
  globalThis.game = {
    settings: { get: () => ({}) }, i18n: { lang: "en" }, modules: { get: () => ({ active: false }) },
    scenes: [scene], actors: Object.assign(actors, { get: (id) => actors.find((a) => a.id === id) }),
    combats: Object.defineProperties(combats, { get: { value: (id) => combats.find((c) => c.id === id) }, viewed: { get: () => ui.combat.viewed } }),
  };
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s).replaceAll("<", "&lt;"), randomID: () => `rnd${++next}` }, dice: { Roll: { validate: () => true } } };
  globalThis.getDocumentClass = () => Combat;
  globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" }, statusEffects: [] };
  return { combats, calls, startedCombat, Combat, ui };
}

async function make() {
  const fake = foundryWorld();
  const h = await setup();
  const dialog = { answer: true, shown: [] };
  h.socket().gmTab = true;
  h.world.query = async (user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async (title, rows) => { dialog.shown.push({ title, rows }); return dialog.answer; } };
    try {
      return structuredClone(await (reads[data.kind] ?? writes[data.kind] ?? more[data.kind])(data, ctx));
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
  return { ...fake, dialog, call };
}

test("the new tools are in areas and their bridge kinds belong to combat", () => {
  for (const name of ["combat_goto", "combat_switch", "combat_group", "combat_edit_combatant"]) assert.deepEqual(areasOfTool(name), ["combat"], name);
  assert.deepEqual(areasOfTool("combat_add_actor"), ["combat", "actors"]);
  for (const kind of ["combat_goto", "combat_switch", "combat_group", "combat_group_restore", "combat_add_actor", "combat_edit_combatant", "combat_edit_restore"]) {
    assert.deepEqual(areasOf({ kind }), ["combat"], kind);
  }
});

test("jump to a combatant's turn and another round, then undo", async () => {
  const { call, startedCombat, calls, dialog } = await make();
  const combat = startedCombat(["Mark", "Goblin", "Ogre"]);
  const out = await call("combat_goto", { combatant: "Ogre" });
  assert.equal(combat.turn, 2);
  assert.equal(out.current.name, "Ogre");
  assert.match(dialog.shown.at(-1).title, /jump/);
  const jumped = await call("combat_goto", { round: 4, turn: 1 });
  assert.deepEqual([combat.round, combat.turn], [4, 1]);
  assert.deepEqual(calls.at(-1)[1], { round: 4, turn: 1 });
  assert.equal(calls.at(-1)[2].direction, 1);
  assert.equal(typeof calls.at(-1)[2].worldTime.delta, "number");
  await call("undo", { id: jumped.undoId });
  assert.deepEqual([combat.round, combat.turn], [1, 2]);
  const kept = await call("combat_goto", { round: 2, keepTime: true });
  assert.equal(calls.at(-1)[2].worldTime, undefined);
  assert.equal(combat.turn, 2);
  assert.ok(kept.undoId);
});

test("jump refuses what makes no sense, and does nothing without the Gamemaster's yes", async () => {
  const { call, startedCombat, dialog } = await make();
  const combat = startedCombat(["Mark", "Goblin"]);
  assert.match((await call("combat_goto", {})).error, /give round, turn or combatant/);
  assert.match((await call("combat_goto", { turn: 1, combatant: "Mark" })).error, /either turn or combatant/);
  assert.match((await call("combat_goto", { turn: 5 })).error, /0 to 1/);
  assert.match((await call("combat_goto", { round: 0 })).error, /from 1|minimum|>= 1/);
  assert.equal((await call("combat_goto", { turn: 0 })).changed, false);
  dialog.answer = false;
  assert.match((await call("combat_goto", { turn: 1 })).error, /not confirmed/);
  assert.equal(combat.turn, 0);
  const dry = await call("combat_goto", { turn: 1, dryRun: true });
  assert.equal(dry.nothingWritten, true);
  combat.round = 0;
  assert.match((await call("combat_goto", { turn: 1 })).error, /not started/);
});

test("switching the active and the viewed combat, and back", async () => {
  const { call, startedCombat, combats, ui } = await make();
  const one = startedCombat(["Mark"]);
  const two = startedCombat(["Goblin"]);
  two.active = false;
  ui.combat.viewed = one;
  assert.match((await call("combat_switch", { combat: two.id })).error, /activate and\/or view/);
  const out = await call("combat_switch", { combat: two.id, activate: true, view: true });
  assert.equal(two.active, true);
  assert.equal(one.active, false);
  assert.equal(ui.combat.viewed, two);
  assert.equal(out.viewed, true);
  assert.equal((await call("combat_switch", { combat: two.id, activate: true })).changed, false);
  await call("undo", { id: out.undoId });
  assert.equal(one.active, true);
  assert.equal(two.active, false);
  assert.equal(ui.combat.viewed, one);
  const off = await call("combat_switch", { combat: one.id, activate: false });
  assert.equal(one.active, false);
  await call("undo", { id: off.undoId });
  assert.equal(one.active, true);
  assert.equal(combats.length, 2);
});

test("groups: create with members, edit, move, delete, and undo each", async () => {
  const { call, startedCombat, dialog } = await make();
  const combat = startedCombat(["Mark", "Goblin", "Ogre"]);
  assert.match((await call("combat_group", { action: "create" })).error, /name/);
  const made = await call("combat_group", { action: "create", name: "Raiders", initiative: 12, combatants: ["Goblin", "Ogre"] });
  assert.equal(combat.groups.length, 1);
  const id = combat.groups[0].id;
  assert.equal(combat.combatants.find((c) => c.id === "c-Ogre")._source.group, id);
  assert.equal(made.groups[0].initiative, 12);
  assert.match(dialog.shown.at(-1).title, /groups/);

  const shown = await call("combat_get");
  assert.equal(shown.groups[0].name, "Raiders");
  assert.equal(shown.combatants.find((c) => c.name === "Ogre").group, id);

  await call("combat_group", { action: "edit", group: "raid", name: "Wolves", initiative: null });
  assert.deepEqual([combat.groups[0].name, combat.groups[0].initiative], ["Wolves", null]);
  await call("combat_group", { action: "unassign", combatants: ["Ogre"] });
  assert.equal(combat.combatants.find((c) => c.id === "c-Ogre")._source.group, null);
  await call("combat_group", { action: "assign", group: "Wolves", combatants: ["Mark"] });
  assert.equal(combat.combatants.find((c) => c.id === "c-Mark")._source.group, id);

  const gone = await call("combat_group", { action: "delete", group: id });
  assert.equal(combat.groups.length, 0);
  assert.ok(combat.combatants.every((c) => c._source.group === null));
  await call("undo", { id: gone.undoId });
  assert.equal(combat.groups[0].id, id);
  assert.deepEqual(combat.combatants.filter((c) => c._source.group === id).map((c) => c.id).sort(), ["c-Goblin", "c-Mark"]);
  assert.match((await call("combat_group", { action: "assign", group: "nope", combatants: ["Mark"] })).error, /no group/);
});

test("an undo of groups is refused when they changed since", async () => {
  const { call, startedCombat } = await make();
  const combat = startedCombat(["Mark", "Goblin"]);
  const made = await call("combat_group", { action: "create", name: "A", combatants: ["Mark"] });
  combat.groups[0].name = "Renamed by somebody";
  assert.match((await call("undo", { id: made.undoId })).error, /changed since/);
  assert.equal(combat.groups.length, 1);
});

test("actors without a token join the combat, with copies, and leave with undo", async () => {
  const { call, startedCombat } = await make();
  const combat = startedCombat(["Mark"]);
  const out = await call("combat_add_actor", { actors: ["goblin"], copies: 3, hidden: true });
  assert.deepEqual(out.added.map((a) => a.name), ["Goblin 1", "Goblin 2", "Goblin 3"]);
  assert.ok(combat.combatants.filter((c) => c.actorId === "a-Goblin").every((c) => c.tokenId === null && c.hidden));
  const get = await call("combat_get");
  assert.equal(get.combatants.filter((c) => c.withoutToken).length, 3);
  const undone = await call("undo", { id: out.undoId });
  assert.equal(combat.combatants.length, 1, JSON.stringify(undone));
  const one = await call("combat_add_actor", { actors: ["Ogre"], name: "Boss", img: "icons/ogre.webp" });
  assert.equal(one.added[0].name, "Boss");
  assert.match((await call("combat_add_actor", { actors: ["Ogre", "Goblin"], name: "X" })).error, /single combatant/);
  assert.match((await call("combat_add_actor", { actors: ["Nobody"] })).error, /no actor/);
  assert.match((await call("combat_add_actor", { actors: ["Ogre"], copies: 99 })).error, /copies/);
});

test("a combatant is renamed and gets another picture, and it comes back", async () => {
  const { call, startedCombat } = await make();
  const combat = startedCombat(["Mark", "Goblin"]);
  const out = await call("combat_edit_combatant", { combatant: "Mark", name: "Captain Mark", img: "icons/m.webp" });
  const c = combat.combatants[0];
  assert.deepEqual([c.name, c.img], ["Captain Mark", "icons/m.webp"]);
  assert.equal((await call("combat_edit_combatant", { combatant: "Captain", name: "Captain Mark" })).changed, false);
  await call("undo", { id: out.undoId });
  assert.deepEqual([c.name, c.img], ["Mark", null]);
  assert.equal((await call("combat_edit_combatant", { combatant: "Goblin", name: "Goblin" })).changed, false);
  assert.match((await call("combat_edit_combatant", { combatant: "Mark" })).error, /name and\/or img/);
  const again = await call("combat_edit_combatant", { combatant: "Mark", name: "Z" });
  c._source.name = "Changed meanwhile";
  assert.match((await call("undo", { id: again.undoId })).error, /changed since/);
});

test("hidden combatants before the start are changed without asking", async () => {
  const { call, startedCombat, dialog } = await make();
  const combat = startedCombat(["Mark", "Goblin"]);
  combat.round = 0; combat.turn = null;
  combat.combatants[1].hidden = true;
  await call("combat_edit_combatant", { combatant: "Goblin", name: "Sneak" });
  assert.equal(dialog.shown.length, 0);
  assert.equal(combat.combatants[1].name, "Sneak");
});
