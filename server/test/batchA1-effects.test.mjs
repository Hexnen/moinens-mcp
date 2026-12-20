// Active effects of actors, items and tokens, and the own data of unlinked tokens, on Foundry's own data models
// (skipped where Foundry is not installed; set FOUNDRY_APP to its resources/app folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { installed, make, ACTOR, LINKED, FREE, ITEM } from "./batchA1-fake.mjs";

const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);
const BLESS = { name: "Bless", changes: [{ key: "system.hp.max", type: "add", value: "5" }], duration: { value: 3, units: "rounds" } };

run("an effect is created on an actor: preview, dialog, stored, undone", async () => {
  const { call, actor, state } = await make();
  const dry = await call("effect_create", { actor: "Warden", effects: [BLESS], dryRun: true });
  assert.equal(dry.error, undefined, dry.error);
  assert.equal(dry.effects[0].does.does[0], "system.hp.max: +5");
  assert.equal(dry.gamemasterAsked, true); // it changes values
  assert.equal(actor.effects.size, 0);

  const done = await call("effect_create", { actor: "Warden", effects: [BLESS] });
  assert.equal(done.ok, true, done.error);
  assert.equal(actor.effects.size, 1);
  const [effect] = [...actor.effects.values()];
  assert.equal(effect.name, "Bless");
  assert.equal(effect.system.changes[0].value, "5");
  assert.match(state.dialogs[0], /system\.hp\.max: \+5/);

  const listed = await call("effect_list", { actor: "Warden" });
  assert.equal(listed.effects[0].name, "Bless");
  assert.deepEqual(listed.effects[0].does, ["system.hp.max: +5"]);

  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(actor.effects.size, 0);
});

run("an effect is edited, switched off and on, and deleted (each undone)", async () => {
  const { call, actor } = await make();
  await call("effect_create", { actor: "Warden", effects: [{ name: "Haste" }] });
  const id = [...actor.effects.keys()][0];

  const up = await call("effect_update", { actor: "Warden", effects: [{ effect: "Haste", set: { name: "Haste II", tint: "#112233", changes: [{ key: "system.hp.value", type: "override", value: 9 }] } }] });
  assert.equal(up.ok, true, up.error);
  assert.equal(actor.effects.get(id).name, "Haste II");
  assert.equal(actor.effects.get(id).system.changes[0].type, "override");
  assert.equal((await call("undo", { id: up.undoId })).ok, true);
  assert.equal(actor.effects.get(id).name, "Haste");
  assert.deepEqual(actor.effects.get(id).system.changes, []);

  const off = await call("effect_toggle", { actor: "Warden", effects: ["Haste"] });
  assert.equal(off.ok, true, off.error);
  assert.equal(actor.effects.get(id).disabled, true);
  const on = await call("effect_toggle", { actor: "Warden", effects: ["Haste"], enabled: true });
  assert.equal(actor.effects.get(id).disabled, false);
  assert.equal(on.ok, true);
  const same = await call("effect_toggle", { actor: "Warden", effects: ["Haste"], enabled: true });
  assert.equal(same.note, "nothing needed to change");

  const del = await call("effect_delete", { actor: "Warden", effects: ["Haste"] });
  assert.equal(del.ok, true, del.error);
  assert.equal(actor.effects.size, 0);
  assert.equal((await call("undo", { id: del.undoId })).ok, true);
  assert.equal(actor.effects.get(id)?.name, "Haste");
});

run("a refused dialog changes nothing; bad input is refused", async () => {
  const { call, actor, state } = await make();
  state.answer = false;
  assert.match((await call("effect_create", { actor: "Warden", effects: [BLESS] })).error, /not confirmed/);
  assert.equal(actor.effects.size, 0);
  state.answer = true;
  assert.match((await call("effect_create", { actor: "Warden", effects: [{ name: "x", statuses: ["nope"] }] })).error, /unknown status/);
  assert.match((await call("effect_create", { actor: "Warden", effects: [{ name: "x", duration: { units: "eons" } }] })).error, /duration.units/);
  assert.match((await call("effect_create", { actor: "Warden", effects: [{ name: "x", img: "https://x.y/a.webp" }] })).error, /only a file path/);
  assert.match((await call("effect_update", { actor: "Warden", effects: [{ effect: "Nothing", set: { name: "y" } }] })).error, /no effect "Nothing"/);
  assert.match((await call("effect_create", { effects: [BLESS] })).error, /give actor, or scene and token/);
  assert.match((await call("effect_create", { scene: "Docks", effects: [BLESS] })).error, /scene and token together/);
});

run("the effects of an item", async () => {
  const { call, actor } = await make();
  const made = await call("effect_create", { actor: "Warden", item: "Sword", effects: [{ name: "Keen", transfer: true, changes: [{ key: "system.hp.max", value: 1 }] }] });
  assert.equal(made.ok, true, made.error);
  assert.equal(actor.items.get(ITEM).effects.size, 1);
  assert.equal(actor.effects.size, 0);
  const listed = await call("effect_list", { actor: "Warden" });
  assert.equal(listed.itemEffects[0].item.name, "Sword");
  assert.equal((await call("undo", { id: made.undoId })).ok, true);
  assert.equal(actor.items.get(ITEM).effects.size, 0);
  assert.match((await call("effect_list", { actor: "Warden", item: "Shield" })).error, /no item "Shield"/);
});

run("an unlinked token has effects of its own; a linked one is the world actor, with a note", async () => {
  const { call, actor, own } = await make();
  const free = await call("effect_create", { scene: "Docks", token: "Guard B", effects: [BLESS] });
  assert.equal(free.ok, true, free.error);
  assert.equal(own.effects.size, 1);
  assert.equal(actor.effects.size, 0);
  assert.match(free.note, /unlinked token has effects of its own/);
  const linked = await call("effect_create", { scene: "Docks", token: "Guard A", effects: [{ name: "Linked" }] });
  assert.equal(linked.linked, true);
  assert.match(linked.note, /linked to actor "Warden"/);
  assert.equal(actor.effects.size, 1);
  const listed = await call("effect_list", { scene: "Docks", token: "Guard B" });
  assert.equal(listed.linked, false);
  assert.equal(listed.effects.length, 1);
  assert.equal((await call("undo", { id: free.undoId })).ok, true);
  assert.equal(own.effects.size, 0);
});

run("undo refuses when somebody changed the effect since, unless forced", async () => {
  const { call, actor } = await make();
  await call("effect_create", { actor: "Warden", effects: [{ name: "Haste" }] });
  const id = [...actor.effects.keys()][0];
  const up = await call("effect_update", { actor: "Warden", effects: [{ effect: "Haste", set: { name: "Haste II" } }] });
  actor.effects.get(id).updateSource({ name: "Other" });
  assert.match((await call("undo", { id: up.undoId })).error, /changed since/);
  assert.equal((await call("undo", { id: up.undoId, force: true })).ok, true);
  assert.equal(actor.effects.get(id).name, "Haste");
});

run("token_actor_get shows the token's own actor and what differs", async () => {
  const { call } = await make();
  const free = await call("token_actor_get", { scene: "Docks", token: "Guard B", paths: ["system.hp"] });
  assert.equal(free.error, undefined, free.error);
  assert.equal(free.linked, false);
  assert.deepEqual(free.actor.values["system.hp"], { value: 8, max: 10 });
  assert.deepEqual(free.ownData.system, { hp: { value: 8 } });
  assert.equal(free.actor.items[0].name, "Sword");
  const linked = await call("token_actor_get", { scene: "Docks", token: "Guard A" });
  assert.equal(linked.linked, true);
  assert.match(linked.note, /world actor/);
  assert.equal(linked.ownData, undefined);
});

run("token_actor_update changes the unlinked token only, checks values, undoes", async () => {
  const { call, actor, own, state } = await make();
  const dry = await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { "system.hp.value": 3 }, dryRun: true });
  assert.deepEqual(dry.changes[0].values, [{ path: "system.hp.value", before: 8, after: 3 }]);
  assert.equal(own.system.hp.value, 8);

  const done = await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { "system.hp.value": 3, name: "Guard B (hurt)" } });
  assert.equal(done.ok, true, done.error);
  assert.equal(own.system.hp.value, 3);
  assert.equal(own.name, "Guard B (hurt)");
  assert.equal(actor.system.hp.value, 8);
  assert.equal(state.dialogs.length, 0); // nothing players see

  assert.match((await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { "system.hp.value": -4 } })).error, /at least 0/);
  assert.match((await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { "system.mana": 1 } })).error, /no such field/);
  assert.match((await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { ownership: {} } })).error, /cannot be set here/);

  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(own.system.hp.value, 8);
  assert.equal(own.name, "Warden");
});

run("token_actor_update on a linked token redirects to the world actor and says so", async () => {
  const { call, actor } = await make();
  const done = await call("token_actor_update", { scene: "Docks", tokens: ["Guard A"], set: { "system.hp.value": 1 } });
  assert.equal(done.ok, true, done.error);
  assert.equal(actor.system.hp.value, 1);
  assert.equal(done.changed[0].linked, true);
  assert.match(done.changed[0].note, /world actor/);
});

run("a token on the active scene asks the Gamemaster", async () => {
  const { call, own, state } = await make({ active: true });
  state.answer = false;
  assert.match((await call("token_actor_update", { scene: "Docks", tokens: ["Guard B"], set: { "system.hp.value": 2 } })).error, /not confirmed/);
  assert.equal(own.system.hp.value, 8);
  assert.equal(state.dialogs.length, 1);
});

run("token_items adds, changes and removes items of the token's own actor", async () => {
  const { call, actor, own } = await make();
  const done = await call("token_items", {
    scene: "Docks", token: "Guard B",
    add: [{ name: "Potion", type: "base", system: { quantity: 2 } }],
    update: [{ item: "Sword", set: { name: "Rusty Sword", "system.quantity": 3 } }],
  });
  assert.equal(done.ok, true, done.error);
  assert.equal(own.items.size, 2);
  assert.equal(own.items.get(ITEM).name, "Rusty Sword");
  assert.equal(own.items.get(ITEM).system.quantity, 3);
  assert.equal(actor.items.get(ITEM).name, "Sword");
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(own.items.size, 1);
  assert.equal(own.items.get(ITEM).name, "Sword");

  const del = await call("token_items", { scene: "Docks", token: "Guard B", remove: ["Sword"] });
  assert.equal(del.ok, true, del.error);
  assert.equal(own.items.size, 0);
  assert.equal((await call("undo", { id: del.undoId })).ok, true);
  assert.equal(own.items.size, 1);

  assert.match((await call("token_items", { scene: "Docks", token: "Guard B", add: [{ name: "X", type: "weapon" }] })).error, /no Item type "weapon"/);
  assert.match((await call("token_items", { scene: "Docks", token: "Guard B", add: [{ name: "X", type: "base", system: { size: 1 } }] })).error, /no such field/);
  assert.match((await call("token_items", { scene: "Docks", token: "Guard B" })).error, /give add, update or remove/);
});
