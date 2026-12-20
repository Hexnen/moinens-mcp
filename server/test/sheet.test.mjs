import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { SHEET_TOOLS } from "../src/sheet-tools.mjs";
import { reads, writes, system } from "../../scripts/sheet.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const list = (items) => Object.assign(items, { get: (id) => items.find((d) => d.id === id) });

/** The real tools and bridge handlers; the system's sheet and roll dialog are imitated. */
async function make() {
  const h = await setup();
  const state = { dialogs: [], answer: true, posted: [], areas: {} };
  const hooks = {};
  globalThis.Hooks = {
    on: (name, fn) => { (hooks[name] ??= []).push(fn); return fn; },
    off: (name, fn) => { hooks[name] = hooks[name].filter((x) => x !== fn); },
  };
  class DialogV2 {
    static async wait() { throw new Error("a window opened"); }
    static async input() { throw new Error("a window opened"); }
  }
  class RollDialog {
    constructor(rollName, options) { Object.assign(this, { rollName, bonus: 0 }, options); }
    getBreakdown() {
      const breakdown = Object.entries({ ...this.breakdown, ...(this.bonus ? { Bonus: this.bonus } : {}) }).map(([name, value]) => ({ name, value }));
      return { breakdown, dice: Math.max(1, breakdown.reduce((s, b) => s + b.value, 0)) };
    }
    async wait() { throw new Error("a window opened"); }
    async _roll(event) {
      const roll = { successCount: 2, pushable: true, options: {}, dice: [] };
      const message = { id: `m${state.posted.length + 1}`, author: "gm", flags: {}, whisper: [], rolls: [roll], mode: event.submitter.dataset.action };
      const set = (data) => { for (const [k, v] of Object.entries(data)) { if (k === "flags.moinens-mcp.sent") message.flags["moinens-mcp"] = { sent: v }; else message[k] = v; } };
      for (const fn of hooks.preCreateChatMessage) fn({ author: "gm", updateSource: set });
      state.posted.push(message);
      for (const fn of hooks.createChatMessage) fn(message, {}, "gm");
      this.result = message;
      await this.close();
    }
  }
  const sheetRoll = (self, name, attribute) => new RollDialog(name, { actor: self.actor, breakdown: { [attribute]: self.actor.system.attributes[attribute].value } }).wait();
  class Sheet {
    static _onRoll(_event, target) { return sheetRoll(this, target.dataset.attribute, target.dataset.attribute); }
    _block() { return sheetRoll(this, "Block", "fighting"); }
    _dodge() { return sheetRoll(this, "Dodge", "fighting"); }
    async _slugfest() {
      const button = await DialogV2.wait({ classes: ["choices-dialog"], buttons: ["slugfest", "slugfestWreckZone", "charge", "chargeWreckZone", "grapple"].map((action) => ({ action, callback: () => action })) });
      return sheetRoll(this, button, "fighting");
    }
  }
  globalThis.invincible = { utils: { InvincibleRollDialog: RollDialog }, applications: { InvincibleActorSheet: Sheet } };
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s) }, applications: { api: { DialogV2 } } };
  const actor = { id: "a1", name: "Hero", type: "superhero", items: list([]), system: { attributes: { fighting: { value: 3 } }, derived: { health: { value: 4, max: 4 }, resolve: { value: 3, max: 3 } } } };
  const gm = { id: "gm", name: "MG", isGM: true };
  globalThis.game = {
    system: { id: "invincible" }, i18n: { lang: "pl" }, user: gm, users: list([gm, { id: "p1", name: "Ola" }]),
    actors: list([actor]), scenes: list([]), settings: { get: (_m, key) => (key === "areas" ? state.areas : key === "reads" ? {} : true) },
  };

  system.load = async () => ({ STUNTS: {} });
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async (title, rows) => { state.dialogs.push(rows.join("")); return state.answer; } };
    try {
      return structuredClone(await (reads[data.kind] ?? writes[data.kind])(structuredClone(data), ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const out = await callTool(h.world, SHEET_TOOLS.find((t) => t.name === name), args);
    const text = out.content[0].text;
    return out.isError ? { error: text } : JSON.parse(text);
  };
  return { state, call, actor, DialogV2, RollDialog };
}

test("sheet requests belong to the chat area, listing and damage to actors", () => {
  assert.deepEqual(Object.keys(writes).map((kind) => areasOf({ kind })), [["chat"], ["chat"], ["actors"]]);
  assert.deepEqual(areasOf({ kind: Object.keys(reads)[0] }), ["actors"]);
});

test("list shows the pools; the windows of the system are answered and put back", async () => {
  const { call, DialogV2, RollDialog } = await make();
  const wait = RollDialog.prototype.wait;
  const out = await call("sheet_rolls", { actor: "hero" });
  assert.deepEqual(out.rolls.map((r) => r.roll), ["attribute:fighting", "block", "dodge", "slugfest", "slugfest-wreck", "charge", "charge-wreck", "grapple"]);
  assert.ok(out.rolls.every((r) => r.pool === 3));
  assert.equal(RollDialog.prototype.wait, wait);
  await assert.rejects(DialogV2.wait(), /window opened/);
});

test("a public roll waits for the Gamemaster, a GM roll does not and stays with them", async () => {
  const { call, state } = await make();
  const dry = await call("sheet_roll", { actor: "Hero", roll: "grapple", bonus: 2, dryRun: true });
  assert.equal(dry.pool, 5);
  assert.equal(state.posted.length, 0);
  state.answer = false;
  assert.match((await call("sheet_roll", { actor: "Hero", roll: "block" })).error, /not confirmed/);
  assert.equal(state.posted.length, 0);
  const done = await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm", bonus: 1 });
  assert.equal(done.successes, 2);
  assert.equal(done.pool, 4);
  assert.ok(done.pushable);
  assert.ok(done.undoId);
  assert.equal(state.dialogs.length, 1);
  assert.deepEqual(state.posted[0].whisper, ["gm"]);
  assert.equal(state.posted[0].flags["moinens-mcp"].sent, true);
});

test("refusals: other systems, a broken character, damage with the chat switched off", async () => {
  const { call, state, actor } = await make();
  actor.system.derived.health.value = 0;
  assert.match((await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm" })).error, /broken/);
  state.areas = { chat: false };
  assert.match((await call("sheet_damage", { message: "m1", targets: ["Actor.a1"] })).error, /chat/);
  globalThis.game.system.id = "dnd5e";
  assert.match((await call("sheet_rolls", { actor: "Hero" })).error, /only work in worlds/);
  assert.equal(state.posted.length, 0);
});

test("while the system is answered, another window (a confirmation) opens as usual", async () => {
  const { call, DialogV2 } = await make();
  DialogV2.wait = async () => "asked";
  let other;
  globalThis.invincible.applications.InvincibleActorSheet.prototype._block = async function () {
    other = await DialogV2.wait({ buttons: [{ action: "yes", callback: () => true }] });
    return new globalThis.invincible.utils.InvincibleRollDialog("Block", { actor: this.actor, breakdown: { fighting: 3 } }).wait();
  };
  assert.equal((await call("sheet_rolls", { actor: "Hero" })).rolls.find((r) => r.roll === "block").pool, 3);
  assert.equal(other, "asked");
});

test("an older bridge is told to update instead of dropping what it does not know", async () => {
  const h = await setup();
  const asked = [];
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { version: "0.8.0", allowEdits: true };
    asked.push(data);
    return {};
  };
  for (const data of [{ kind: "combat_create", start: true }, { kind: "macro_update", id: "x", folder: null }, { kind: "table_show_journal", grant: "observer" }, { kind: "scene_place_update", animate: true }]) {
    await assert.rejects(h.world.writer.ask(data), /version 0\.9\.0/);
  }
  assert.equal(asked.length, 0);
  await h.world.writer.ask({ kind: "combat_create" });
  assert.equal(asked.length, 1);
});

test("list shows everything else on the sheet, and says what the system does not apply", async () => {
  const { call, actor } = await make();
  const item = (id, name, type, system = {}, effects = []) => ({ id, name, type, system: { description: "", automations: {}, ...system }, effects: list(effects) });
  const armor = { name: "Skin", changes: [{ key: "bonus.armorProtection", value: "2" }], disabled: false };
  actor.items = list([
    item("p1", "Size Alteration", "power", { level: "massive", description: `<p>Grow &amp; hit. @UUID[x.y]{Massive}: +3.</p>${"<p>rule </p>".repeat(100)}<p>END</p>`, automations: { t: { type: "toggleActiveEffect", showAsSelection: true, name: "Toggle" } } }),
    item("b1", "Fast", "boost", { power: "p1", description: "<p>quick</p>" }),
    item("p2", "Armor", "power", { powerLevel: "Basic " }, [armor]),
    item("g1", "Knife", "gear", { automations: { a: { type: "rollAttack", showAsSelection: false, name: "Stab", baseDamage: 2, minRange: 0, maxRange: 1 } } }),
    item("c1", "Broken Arm", "criticalInjury", { lethal: false, healingTime: "1 week", description: "-2 dice" }),
  ]);
  actor.effects = list([{ name: "Prone", statuses: new Set(["prone"]), changes: [], disabled: false }]);
  actor.system.bonuses = { armorProtection: { Skin: 2 } };
  actor.system.derived.health = { value: 2, max: 7 };
  actor.system.derived.resolve.value = 0;

  const out = await call("sheet_rolls", { actor: "Hero" });
  assert.deepEqual(out.health, { value: 2, max: 7 });
  assert.equal(out.warnings.length, 2);
  assert.match(out.warnings.join(" "), /health is below maximum: 2 of 7.*resolve is 0/);
  const [size, skin] = out.powers;
  assert.equal(size.level, "massive");
  assert.match(size.note, /NOTHING.*no active effect/);
  assert.match(size.description, /^Grow & hit\. Massive: \+3\..*END$/);
  assert.deepEqual(size.boosts, [{ name: "Fast", description: "quick", systemAppliesNothing: true }]);
  assert.equal(skin.level, "Basic");
  assert.match(skin.note, /only its active effects/);
  assert.deepEqual(out.gear[0].stats, [{ name: "Stab", damage: 2, range: "0-1" }]);
  assert.match(out.criticalInjuries[0].note, /yourself/);
  assert.equal(out.armor, 2);
  assert.deepEqual(out.effects.map((e) => e.name), ["Prone", "Skin"]);
});

/** invincible-plus-ultra as the bridge sees it: a running fight with the Hero in it. */
function plusUltra({ fighting = true, facts = null, inline = false } = {}) {
  const opened = [];
  const combat = { combatants: list([{ id: "c1", actorId: "a1", tokenId: "t1" }]) };
  const plus = { id: "invincible-plus-ultra", active: true, api: {
    tactics: { active: () => fighting, adapter: { actorFacts: () => facts } },
    openApplyWindow: (id) => { opened.push({ id, tokens: globalThis.game.canvas.tokens.controlled.map((x) => x.actor.name) }); return {}; },
  } };
  globalThis.game.modules = new Map([[plus.id, plus]]);
  globalThis.game.combats = list([combat]);
  const get = globalThis.game.settings.get;
  globalThis.game.settings.get = (mod, key) => (key === "inlineStunts" ? inline : get(mod, key));
  return { opened, plus };
}

function withCard(state) {
  const message = { id: "m9", flags: {}, rolls: [{ successCount: 2, canApplyDamage: true, attackDamage: 2, options: { actualDamage: true } }],
    async update(changes) { this.flags["moinens-mcp"] = { damaged: changes["flags.moinens-mcp.damaged"] }; } };
  globalThis.game.messages = list([message]);
  globalThis.game.canvas = { tokens: { controlled: [] } };
  system.load = async () => ({ applyTargetDamage: async () => { state.applied = (state.applied ?? 0) + 1; }, STUNTS: {} });
}

test("an actor in a running tactical fight: sheet rolls and damage are refused without force", async () => {
  const { call, state } = await make();
  const { opened } = plusUltra();
  withCard(state);
  assert.match((await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm" })).error, /tactical fight.*tactics\.state/);
  assert.match((await call("sheet_damage", { message: "m9", targets: ["Actor.a1"] })).error, /tactical fight/);
  assert.equal(state.posted.length, 0);
  assert.equal(state.applied, undefined);
  assert.match((await call("sheet_rolls", { actor: "Hero" })).tacticalFight, /tactics/);
  assert.equal((await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm", force: true })).successes, 2);
  const done = await call("sheet_damage", { message: "m9", targets: ["Actor.a1"], force: true });
  assert.match(done.undo, /Undo button/);
  assert.deepEqual(opened, [{ id: "m9", tokens: ["Hero"] }]);
  assert.match(state.dialogs.at(-1), /przyciskiem/);
});

test("outside a fight, or without plus-ultra, nothing is refused and the facts it has are noted", async () => {
  const { call, state, actor } = await make();
  assert.equal((await call("sheet_rolls", { actor: "Hero" })).notes, undefined);
  plusUltra({ fighting: false, facts: { attrs: { strength: 6, agility: 1 }, slugfest: { damage: 3 }, pass: { alwaysSize: { size: "grow", n: 3 }, strike: 2, windup: 1 } } });
  const out = await call("sheet_rolls", { actor: "Hero" });
  assert.equal(out.notes.length, 2);
  assert.match(out.notes[0], /always grown.*STRENGTH 6, AGILITY 1, slugfest damage 3/);
  assert.match(out.notes[1], /Windup Strike/);
  assert.equal(out.tacticalFight, undefined);
  assert.equal((await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm" })).successes, 2);
  assert.equal(actor.name, "Hero");
  assert.equal(state.posted.length, 1);
});

test("with stunts on the card the hint does not promise the system's window", async () => {
  for (const [inline, want] of [[true, /picked on the chat card/], [false, /stunt window/]]) {
    const { call, RollDialog } = await make();
    plusUltra({ fighting: false, inline });
    const roll = RollDialog.prototype._roll;
    RollDialog.prototype._roll = async function (event) {
      await roll.call(this, event);
      Object.assign(this.result.rolls[0], { pushable: false, stunts: 1 });
    };
    // the result is read after the card was made
    const done = await call("sheet_roll", { actor: "Hero", roll: "block", mode: "gm" });
    assert.match(done.next, want);
    assert.match(done.next, /sheet_followup stunts/);
  }
});

test("the fight guard follows a linked actor's other token and leaves a namesake token id of another scene", async () => {
  for (const [actorLink, refused] of [[true, true], [false, false]]) {
    const { call, state, actor } = await make();
    plusUltra();
    withCard(state);
    const token = { id: "t1", name: "Hero", actor, actorLink, parent: { id: "s2" } };
    globalThis.game.combats[0].combatants[0].sceneId = "s1";
    globalThis.game.scenes = list([{ id: "s2", name: "Other", active: true, tokens: list([token]) }]);
    const out = await call("sheet_damage", { message: "m9", targets: ["t1"], scene: "s2" });
    if (refused) assert.match(out.error, /tactical fight/);
    else assert.equal(out.error, undefined);
    assert.equal(state.applied, refused ? undefined : 1);
  }
});

test("stunts of a tactical roll are left to the fight's own prompt", async () => {
  const { call, state } = await make();
  plusUltra();
  withCard(state);
  globalThis.game.messages[0].rolls[0].options.tactics = { inst: "i1", key: "attack", rid: "r1" };
  assert.match((await call("sheet_followup", { message: "m9", action: "stunts", stunts: { DoubleDamage: 1 } })).error, /tactics\.answer/);
});
