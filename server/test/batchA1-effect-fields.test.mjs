// Pure checks of effect input and its description (no Foundry needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { effectInput, changeInput, describeChange, describeEffect, describeDuration, leaves } from "../../scripts/effect-fields.mjs";
import { areasOf } from "../../scripts/admin.mjs";
import { areasOfTool } from "../src/permissions.mjs";

test("effect input becomes update data, changes go to system.changes", () => {
  const out = effectInput({
    name: "Bless", transfer: false, tint: "#00ff00", statuses: ["sleep", "sleep"], showIcon: 2,
    duration: { value: 3, units: "rounds", expiry: "turnStart" },
    changes: [{ key: "system.hp.max", value: 5 }, { key: "system.hp.value", mode: 5, value: "1d4" }],
  }, { creating: true });
  assert.deepEqual(out.statuses, ["sleep"]);
  assert.deepEqual(out.system.changes[0], { key: "system.hp.max", type: "add", value: "5", phase: "initial" });
  assert.equal(out.system.changes[1].type, "override");
  assert.deepEqual(out.duration, { value: 3, units: "rounds", expiry: "turnStart" });
});

test("bad effect input is refused with a reason", () => {
  assert.throws(() => effectInput({}, { creating: true }), /needs a name/);
  assert.throws(() => effectInput({ name: "x", flags: {} }), /"flags" cannot be set/);
  assert.throws(() => effectInput({ name: "x", description: '<img src="https://evil.example/a.png">' }), /addresses of other servers/);
  assert.throws(() => effectInput({ duration: { units: "eons" } }), /duration.units/);
  assert.throws(() => effectInput({ tint: "red" }), /tint/);
  assert.throws(() => effectInput({ showIcon: 5 }), /showIcon/);
  assert.throws(() => effectInput({ changes: [{ key: "__proto__.x", value: 1 }] }), /not allowed/);
  assert.throws(() => effectInput({ changes: [{ key: "a b", value: 1 }] }), /key is a path/);
  assert.throws(() => changeInput({ key: "a.b", value: {} }), /value is a number or text/);
  assert.throws(() => changeInput({ key: "a.b", mode: 9 }), /mode is a number/);
  assert.throws(() => changeInput({ key: "a.b", type: "!!" }), /type is/);
  assert.throws(() => changeInput({ key: "a.b", extra: 1 }), /not a field of a change/);
});

test("what an effect does reads as plain lines", () => {
  assert.equal(describeChange({ key: "system.hp.max", type: "add", value: "5", phase: "initial" }), "system.hp.max: +5");
  assert.equal(describeChange({ key: "x.y", type: "multiply", value: "2" }), "x.y: ×2");
  assert.equal(describeChange({ key: "x.y", type: "override", value: "7", phase: "final" }), "x.y: = 7 (final)");
  assert.equal(describeChange({ key: "x.y", type: "upgrade", value: "4" }, true), "x.y: co najmniej 4");
  assert.equal(describeDuration({ value: 2, units: "turns", expiry: "turnEnd" }), "2 turns (turnEnd)");
  assert.equal(describeDuration({ value: null }, true), "bez limitu");
  const d = describeEffect({ name: "A", system: { changes: [{ key: "a.b", type: "add", value: "1" }] }, duration: { value: 1, units: "rounds" }, disabled: true });
  assert.deepEqual(d.does, ["a.b: +1"]);
  assert.equal(d.disabled, true);
});

test("leaves keep arrays whole", () => {
  assert.deepEqual(leaves({ a: { b: 1, c: [1, 2] }, d: "x", e: {} }), { "a.b": 1, "a.c": [1, 2], d: "x", e: {} });
});

test("the new tools and kinds belong to the right areas", () => {
  assert.deepEqual(areasOf({ kind: "actor_effect_change" }), ["actors"]);
  assert.deepEqual(areasOf({ kind: "scene_effect_change" }), ["scenes"]);
  assert.deepEqual(areasOf({ kind: "scene_unlinked_update" }), ["scenes"]);
  assert.deepEqual(areasOf({ kind: "scene_unlinked_items_revert" }), ["scenes"]);
  const needs = (name, a) => { const s = areasOfTool(name); return typeof s === "function" ? s({}, a) : s; };
  assert.deepEqual(needs("effect_create", { actor: "x" }), ["actors"]);
  assert.deepEqual(needs("effect_delete", { scene: "s", token: "t" }), ["actors", "scenes"]);
  for (const name of ["token_actor_get", "token_actor_update", "token_items"]) assert.deepEqual(needs(name, {}), ["scenes", "actors"]);
});
