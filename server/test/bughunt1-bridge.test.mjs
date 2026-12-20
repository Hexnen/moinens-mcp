// Read areas, the edit areas of side effects, and what a dialog may load, on a minimal stand-in Foundry.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as packs from "../../scripts/packs.mjs";
import * as combat from "../../scripts/combat.mjs";
import * as view from "../../scripts/dialog-view.mjs";
import { assertChangeable } from "../../scripts/settings.mjs";

let stored;
beforeEach(() => {
  stored = { allowEdits: true, areas: {}, reads: {} };
  globalThis.foundry = { utils: { deepClone: structuredClone, escapeHTML: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;") } };
  globalThis.game = { i18n: { lang: "en" }, settings: { get: (_m, k) => stored[k] }, modules: { get: () => undefined } };
});

test("pack_add does not copy what may not be read", async () => {
  stored.areas = { journals: false };
  stored.reads = { journals: false };
  const pack = { metadata: { packageType: "world" }, documentName: "JournalEntry", collection: "world.p" };
  game.packs = { get: () => pack };
  globalThis.fromUuid = async () => assert.fail("the journal was read");
  await assert.rejects(packs.writes.pack_add({ pack: "world.p", sources: ["JournalEntry.a"], dryRun: true }, {}),
    /switched off reading in this area: journals/);
});

test("a dialog loads no picture from another server, however the address is written", () => {
  for (const src of [" https://example.org/a.png", "\t//example.org/a.png", "/\\example.org/a.png", "\\/example.org/a.png", "ht\ntps://example.org/a.png"]) {
    assert.ok(!view.value(src).includes("<img"), JSON.stringify(src));
    assert.ok(!view.picture("Actor", src).includes("<img"), JSON.stringify(src));
  }
  assert.ok(view.value("worlds/w/a.png").includes("<img"));
});

test("a setting is named by text, so the bridge's own cannot be slipped through as a list", () => {
  assert.throws(() => assertChangeable(["moinens-mcp"], "allowEdits"), /are text/);
  assert.throws(() => assertChangeable("core", ["permissions"]), /are text/);
});

function fight(statusAllowed) {
  stored.areas = { actors: statusAllowed };
  const statuses = new Set();
  const actor = { statuses, toggleStatusEffect: async (id) => statuses.add(id) };
  const doc = { id: "c1", name: "Thug", hidden: false, defeated: false, actor, token: null, async update(d) { Object.assign(this, d); } };
  const one = { id: "k1", round: 0, turn: null, flags: {}, combatants: [doc] };
  game.combats = Object.assign([one], { get: () => one, viewed: one });
  globalThis.CONFIG = { specialStatusEffects: { DEFEATED: "dead" } };
  return { doc, statuses };
}
const ctx = { inTime() {}, confirm: async () => true };

test("defeated marks the actor only while actors may be changed", async () => {
  const off = fight(false);
  await assert.rejects(combat.writes.combat_flags({ combatants: ["c1"], defeated: true }, ctx), /changes in this area: actors/);
  assert.equal(off.doc.defeated, false);
  assert.equal(off.statuses.size, 0);
  // hiding alone does not touch the actor
  await combat.writes.combat_flags({ combatants: ["c1"], hidden: true }, ctx);
  assert.equal(off.doc.hidden, true);
  const on = fight(true);
  await combat.writes.combat_flags({ combatants: ["c1"], defeated: true }, ctx);
  assert.ok(on.statuses.has("dead"));
});
