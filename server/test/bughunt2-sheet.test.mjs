import { test } from "node:test";
import assert from "node:assert/strict";
import { writes } from "../../scripts/sheet.mjs";

const list = (items) => Object.assign(items, { get: (id) => items.find((d) => d.id === id) });

test("a vehicle weapon is refused when its operator is in a tactical fight", async () => {
  const attrs = { agility: { value: 2 } };
  const automation = { name: "Fire", type: "rollAttackWithActor", showAsSelection: true, toObject: () => ({}) };
  const item = { id: "i1", name: "Cannon", type: "vehicleWeapon", system: { automations: { k: automation } } };
  const tank = { id: "v1", name: "Tank", type: "vehicle", items: list([item]), system: {} };
  const hero = { id: "a1", name: "Hero", type: "superhero", items: list([]), system: { attributes: attrs } };
  const combat = { combatants: list([{ id: "c1", actorId: "a1" }]) };
  globalThis.invincible = { utils: { InvincibleRollDialog: class {} }, applications: {} };
  const tactics = { active: () => true };
  globalThis.game = {
    system: { id: "invincible" }, i18n: { lang: "en" }, user: {}, actors: list([tank, hero]), combats: list([combat]),
    modules: new Map([["invincible-plus-ultra", { active: true, api: { tactics } }]]), settings: { get: () => ({}) },
  };
  await assert.rejects(writes.chatSheetRoll({ actor: "v1", roll: "item:i1:k", by: "Hero" }, {}), /"Hero" is in a running tactical fight/);
});
