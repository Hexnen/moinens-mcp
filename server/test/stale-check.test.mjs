// The read-before-write check: baselines per session, the comparison, the refusal, and which tools take part.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_TOOLS } from "../src/server.mjs";
import { force as FORCE } from "../src/schema.mjs";
import { StaleCheck, READS, WRITES, EXEMPT, VOLATILE, related, parseKey, pick, describeStale } from "../src/stale-check.mjs";
import { setup } from "./harness.mjs";

/** A world that answers raw reads from `store` (what Foundry holds now) and resolves names from the same. */
function fakeWorld(store) {
  const world = {
    redactor: { data: (v) => v },
    users: new Map([["u2", { name: "Anna" }]]),
    raw: async (type, ids) => structuredClone((store[type] ?? []).filter((d) => ids.includes(d._id))),
    packDocument: async () => null,
    writer: { settings: async ({ module }) => ({ settings: (store.settings ?? []).filter((s) => s.module === module) }), history: { list: () => [] }, scope: "s" },
  };
  Object.defineProperty(world, "docs", { get: () => new Map(Object.entries(store).filter(([k]) => k !== "settings").map(([t, list]) => [t, new Map(list.map((d) => [d._id, d]))])) });
  return world;
}

const actors = () => ({
  Actor: [
    { _id: "a1", name: "Bob", system: { hp: 5 }, items: [{ _id: "i1", name: "Sword", system: { dmg: 2 } }], effects: [], sort: 1, _stats: { modifiedTime: 1 } },
    { _id: "a2", name: "Eve", system: { hp: 7 }, items: [], effects: [] },
  ],
  Scene: [{ _id: "s1", name: "Docks", darkness: 0, tokens: [{ _id: "t1", name: "Bob", x: 0, actorId: "a1", actorLink: false, delta: { system: {} } }] }],
});

/** A write tool that records what it was given. */
const writer = (name, calls = []) => ({ name, write: true, input: { properties: {} }, run: async (world, a) => { calls.push(a); return { ok: true, undoId: `u-${calls.length}` }; } });

test("keys: what contains what", () => {
  assert.ok(related("Actor.a", "Actor.a"));
  assert.ok(related("Actor.a", "Actor.a.Item.i"));
  assert.ok(related("Actor.a.Item.i", "Actor.a"));
  assert.ok(!related("Actor.a", "Actor.ab"));
  assert.ok(!related("Actor.a.Item.i", "Actor.a.Item.j"));
  assert.ok(!related("Scene.s", "Scene.s.Token.t"), "a scene does not contain its tokens");
  assert.ok(related("Scene.s.Token.t", "Scene.s.Token.t#actor"));
  assert.ok(!related("Setting.m.a", "Setting.m.a.b"));
  assert.ok(!related("Compendium.w.p.Scene.s", "Compendium.w.p.Scene.s.Token.t"));
  assert.deepEqual(parseKey("Compendium.w.p.Item.c"), { kind: "pack", pack: "w.p", type: "Item", id: "c", root: "Compendium.w.p.Item.c", chain: [], facet: undefined });
  assert.deepEqual(parseKey("Setting.core.time.x"), { kind: "setting", module: "core", key: "time.x", root: "Setting.core.time.x", chain: [], facet: undefined });
});

test("the compared part: placed objects are not the scene, volatile fields are left out, facets", () => {
  const scene = actors().Scene[0];
  assert.equal(pick(scene, "Scene.s1").value.tokens, undefined);
  assert.equal(pick(scene, "Scene.s1.Token.t1").value.x, 0);
  assert.deepEqual(pick(scene, "Scene.s1.Token.t1#actor").value, { actorId: "a1", actorLink: false, delta: { system: {} } });
  const actor = actors().Actor[0];
  assert.equal(pick(actor, "Actor.a1").value.sort, undefined);
  assert.equal(pick(actor, "Actor.a1").value._stats, undefined);
  assert.equal(pick(actor, "Actor.a1").stats.modifiedTime, 1, "kept to say who/when");
  assert.equal(pick(actor, "Actor.a1.Item.i1").value.name, "Sword");
  assert.equal(pick(actor, "Actor.a1.Item.nope").value, undefined);
  assert.deepEqual(VOLATILE, ["_stats", "sort", "_movementHistory", "_regions", "pausedTime"]);
});

test("a foreign change is found, a volatile one is not; re-reading sets the baseline", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const s = new StaleCheck();
  await s.read(world, ["Actor.a1"]);
  store.Actor[0].sort = 99;
  store.Actor[0]._stats = { modifiedTime: 5 };
  assert.deepEqual(await s.check(world, ["Actor.a1"]), []);
  store.Actor[0].system.hp = 3;
  store.Actor[0].items[0].system.dmg = 4;
  const [stale, ...rest] = await s.check(world, ["Actor.a1.Item.i1"]); // the item's actor was read whole
  assert.equal(rest.length, 0);
  assert.deepEqual(stale.changes.map((c) => [c.path, c.before, c.after]), [["system.hp", 5, 3], ["items.i1.system.dmg", 2, 4]]);
  await s.read(world, ["Actor.a1"]);
  assert.deepEqual(await s.check(world, ["Actor.a1"]), []);
});

test("unread documents and unrelated keys pass; a deleted one is reported", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const s = new StaleCheck();
  await s.read(world, ["Actor.a1", "Scene.s1"]);
  store.Actor[1].name = "Changed";
  store.Scene[0].tokens[0].x = 500; // a token moved: not part of "the scene"
  assert.deepEqual(await s.check(world, ["Actor.a2", "Scene.s1", "Scene.s1.Token.t1"]), []);
  store.Actor.shift();
  const [gone] = await s.check(world, ["Actor.a1"]);
  assert.ok(gone.gone);
  assert.match(describeStale(world, [gone]), /Actor\.a1 "Bob".*\n\s+deleted since/);
});

test("baselines are bounded: least recently used go first, huge documents keep a hash", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const s = new StaleCheck({ maxEntries: 2, maxKept: 100 });
  await s.read(world, ["Actor.a2", "Scene.s1"]);
  await s.check(world, ["Actor.a2"]); // used again
  await s.read(world, ["Actor.a1"]);
  assert.deepEqual(s.keys().sort(), ["Actor.a1", "Actor.a2"]);
  // Actor.a1 is longer than 100 characters: only its hash is kept
  store.Actor[0].system.hp = 1;
  const [stale] = await s.check(world, ["Actor.a1"]);
  assert.equal(stale.changes, undefined);
  assert.match(describeStale(world, [stale]), /too large to list/);
  const small = new StaleCheck({ maxChars: 80 });
  await small.read(world, ["Actor.a2", "Scene.s1"]);
  assert.ok(small.keys().length < 2, "the total size is bounded too");
});

test("the refusal: at most 15 changes, the rest counted, who and when", () => {
  const changes = Array.from({ length: 20 }, (_, i) => ({ path: `system.v${i}`, before: i, after: "x".repeat(200) }));
  const text = describeStale({ users: new Map([["u2", { name: "Anna" }]]) }, [{ key: "Actor.a1", at: 1000, before: { name: "Bob" }, now: { name: "Bob" }, changes, stats: { modifiedTime: 61_000, lastModifiedBy: "u2" } }], { now: 121_000, tool: "actor_update" });
  assert.match(text, /^Refused \(actor_update\): the document has changed since you read it/);
  assert.match(text, /Actor\.a1 "Bob" \(read 2 min ago, last changed by Anna at 00:01:01 UTC\)/);
  assert.equal((text.match(/system\.v\d+:/g) ?? []).length, 15);
  assert.match(text, /and 5 more change/);
  assert.match(text, /x{10,}\.\.\.(\n|$)/m, "long values are shortened");
  assert.match(text, /force: true/);
});

test("guard: refused, dry run says so, force writes and is not passed on, own writes move the baseline", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const s = new StaleCheck();
  const calls = [];
  const update = s.guard({ ...writer("actor_update", calls) });
  const read = s.guard({ name: "actor_get", input: {}, run: async () => ({ name: "Bob" }) });
  await read.run(world, { actor: "Bob" });
  assert.deepEqual(s.keys(), ["Actor.a1"]);
  store.Actor[0].name = "Robert";
  await assert.rejects(update.run(world, { actor: "a1" }), /Refused \(actor_update\)[\s\S]*name: "Bob" -> "Robert"/);
  assert.equal(calls.length, 0, "nothing was written");
  const preview = await update.run(world, { actor: "a1", dryRun: true });
  assert.match(preview.wouldBeRefused, /name: "Bob" -> "Robert"/);
  await update.run(world, { actor: "a1", force: true });
  assert.ok(!("force" in calls.at(-1)), "force is this check's own argument");
  // the forced write moved the baseline: what is there now counts as known
  store.Actor[0].system.hp = 1; // as if the write had done this
  await s.refresh(world, ["Actor.a1"]);
  await update.run(world, { actor: "a1" });
  // own consecutive changes: the guard re-reads after each write
  const own = s.guard({ ...writer("actor_update"), run: async () => { store.Actor[0].system.hp++; return { ok: true }; } });
  await own.run(world, { actor: "a1" });
  await own.run(world, { actor: "a1" });
  // an actor never read passes whatever happened to it
  store.Actor[1].name = "Changed";
  await update.run(world, { actor: "Eve" });
});

test("guard: several documents are checked together and every changed one is listed", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const s = new StaleCheck();
  await s.read(world, ["Actor.a1", "Actor.a2"]);
  store.Actor[0].name = "B2";
  store.Actor[1].name = "E2";
  const calls = [];
  const bulk = s.guard(writer("prototype_token_change", calls));
  const error = await bulk.run(world, { actors: ["a1", "a2"] }).catch((e) => e);
  assert.match(error.message, /2 documents have changed/);
  assert.match(error.message, /Actor\.a1[\s\S]*Actor\.a2/);
  assert.equal(calls.length, 0);
});

test("guard: undo is not checked here and brings the baselines up to date", async () => {
  const store = actors();
  const world = fakeWorld(store);
  const entry = { id: "u1", tool: "actor_update", targets: [{ type: "Actor", id: "a1" }] };
  world.writer.history = { list: () => [entry] };
  const s = new StaleCheck();
  await s.read(world, ["Actor.a1"]);
  const undo = s.guard({ name: "undo", write: true, input: { properties: {} }, run: async () => { store.Actor[0].name = "Old"; return { ok: true, undoId: "u2" }; } });
  await undo.run(world, {});
  assert.deepEqual(await s.check(world, ["Actor.a1"]), []);
});

test("settings: the values shown by settings_list are the baseline", async () => {
  const store = { settings: [{ module: "m", key: "k", value: 1 }] };
  const world = fakeWorld(store);
  const s = new StaleCheck();
  const list = s.guard({ name: "settings_list", input: {}, run: async () => ({ settings: [{ module: "m", key: "k", value: 1 }] }) });
  await list.run(world, { module: "m" });
  store.settings[0].value = 2;
  const set = s.guard(writer("settings_set"));
  await assert.rejects(set.run(world, { module: "m", key: "k", value: 3 }), /Setting\.m\.k[\s\S]*: 1 -> 2/);
});

/* ---------- contract: which tools take part ---------- */

test("contract: every change tool takes part or is listed as exempt with a reason", () => {
  const byName = new Map(ALL_TOOLS.map((t) => [t.name, t]));
  for (const t of ALL_TOOLS.filter((x) => x.write)) {
    assert.ok(!!WRITES[t.name] !== !!EXEMPT[t.name], `${t.name}: in exactly one of WRITES and EXEMPT`);
    if (EXEMPT[t.name]) assert.ok(EXEMPT[t.name].length > 20, `${t.name}: a reason`);
  }
  for (const name of [...Object.keys(WRITES), ...Object.keys(EXEMPT)]) assert.ok(byName.get(name)?.write, `${name} is a change tool`);
  for (const name of Object.keys(READS)) assert.ok(byName.has(name) && !byName.get(name).write, `${name} is a read tool`);
  // force: the same parameter on every tool that takes part, and on no other
  for (const t of ALL_TOOLS) {
    const own = t.input?.properties?.force;
    if (WRITES[t.name]) assert.equal(own, FORCE, `${t.name} takes force`);
    else assert.notEqual(own, FORCE, `${t.name} does not take part, so no force of this check`);
  }
});

test("contract: tools that take part are the ones that change existing documents", () => {
  for (const name of ["actor_update", "actor_items", "journal_update", "doc_update", "bulk_update", "scene_set", "scene_change", "effect_update", "token_actor_update", "combat_turn", "chat_edit", "settings_set", "macro_update", "pack_update"]) {
    assert.ok(WRITES[name], name);
  }
  for (const name of ["actor_create", "journal_create", "doc_create", "chat_send", "undo", "files_upload"]) assert.ok(EXEMPT[name], name);
});

/* ---------- end to end through callTool ---------- */

test("end to end: read, foreign change refused with the diff, dry run, re-read, force, own edits, unread, undo", async () => {
  const h = await setup({ stale: true });
  await h.call("journal_get", { journal: "j1" });
  h.journal().name = "Renamed by the GM"; // somebody else, not through this session
  let r = await h.call("journal_update", { journal: "j1", addPages: [{ name: "New", content: "x" }] });
  assert.match(r.error, /^Refused \(journal_update\)/);
  assert.match(r.error, /JournalEntry\.j1 "Renamed by the GM"/);
  assert.match(r.error, /name: "Session notes" -> "Renamed by the GM"/);
  assert.match(r.error, /force: true/);
  assert.ok(!h.journal().pages.some((p) => p.name === "New"), "nothing written");

  r = await h.call("journal_update", { journal: "j1", name: "Preview", dryRun: true });
  assert.match(r.wouldBeRefused, /name: "Session notes" -> "Renamed by the GM"/);

  await h.call("journal_get", { journal: "j1" }); // read again: the new state is the baseline
  r = await h.call("journal_update", { journal: "j1", name: "Mine 1" });
  assert.ok(r.ok, JSON.stringify(r));
  r = await h.call("journal_update", { journal: "j1", name: "Mine 2" }); // own consecutive edits
  assert.ok(r.ok, JSON.stringify(r));

  h.journal().pages[0].text.content = "<p>edited by a player</p>";
  r = await h.call("journal_update", { journal: "j1", name: "Mine 3" });
  assert.match(r.error, /pages\.p2\.text\.content/);
  r = await h.call("journal_update", { journal: "j1", name: "Mine 3", force: true });
  assert.ok(r.ok, JSON.stringify(r));

  // undo of an own change is not refused, and the next own change passes too
  r = await h.call("undo", {});
  assert.ok(r.ok, JSON.stringify(r));
  r = await h.call("journal_update", { journal: "j1", name: "Mine 4" });
  assert.ok(r.ok, JSON.stringify(r));

  // a journal this session never read: no baseline, no check
  r = await h.call("journal_create", { name: "Other" });
  const other = r.uuid.split(".")[1];
  h.state.journal.find((j) => j._id === other).name = "Other (renamed by GM)";
  r = await h.call("journal_update", { journal: other, name: "Other 2" });
  assert.ok(r.ok, JSON.stringify(r));
});

test("end to end: without a session (old callers) nothing is checked", async () => {
  const h = await setup();
  await h.call("journal_get", { journal: "j1" });
  h.journal().name = "Renamed";
  const r = await h.call("journal_update", { journal: "j1", name: "Mine" });
  assert.ok(r.ok);
});
