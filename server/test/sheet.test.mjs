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
