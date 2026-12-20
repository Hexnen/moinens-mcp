// Bughunt 3, wave 1: effects (code keys, description shown, duplicates), token items, goto undo without time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { changeInput } from "../../scripts/effect-fields.mjs";
import { installed, make } from "./batchA1-fake.mjs";

const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);
const read = (f) => readFileSync(new URL(`../../scripts/${f}`, import.meta.url), "utf8");

test("an effect change cannot name a key that runs a macro or script", () => {
  for (const key of ["macro.execute", "flags.dae.onUpdateTarget.macro", "flags.midi-qol.onUseMacroName", "system.script.run", "flags.x.execute"]) {
    assert.throws(() => changeInput({ key, value: "x" }), /macro or script|not allowed/, key);
  }
  for (const key of ["system.description.value", "system.attributes.hp.max", "system.details.level", "system.retrieval"]) {
    assert.equal(changeInput({ key, value: "1" }).key, key);
  }
});

test("the dialog of a new effect shows its description, goto undo keeps the world time, an overwritten active scene stays active", () => {
  assert.match(read("effects.mjs"), /p\.after\.description\) rows\.push\(view\.field/);
  assert.match(read("combat-more.mjs"), /keepTime: true \} : \{\}\), confirm: true/);
  assert.match(read("combat.mjs"), /data\.keepTime \? \{\} : \{ worldTime/);
  assert.match(read("adventure.mjs"), /group === "toUpdate" \? !!game\.scenes\.get\(doc\._id\)\?\.active/);
});

run("an effect named twice in one request is refused before anything is written", async () => {
  const { call, actor } = await make();
  await call("effect_create", { actor: "Warden", effects: [{ name: "Haste" }] });
  const before = actor.effects.size;
  const del = await call("effect_delete", { actor: "Warden", effects: ["Haste", "Haste"] });
  assert.match(del.error ?? "", /given twice/);
  assert.equal(actor.effects.size, before);
});

run("an effect description is shown to the Gamemaster", async () => {
  const { call, state } = await make();
  const done = await call("effect_create", { actor: "Warden", effects: [{ name: "Odd", description: "<p>secret text</p>", changes: [{ key: "system.hp.max", value: 1 }] }] });
  assert.equal(done.ok, true, done.error);
  assert.match(state.dialogs.join("\n"), /secret text/);
});
