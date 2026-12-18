// Regressions from the adversarial review of stages 1-2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { undoOps } from "../src/write/diff.mjs";
import { expand as bridgeExpand } from "../../scripts/guard.mjs";
import { setup, SECRET } from "./harness.mjs";

const at = (doc) => new Map([["Actor.a", doc]]);
const target = (before, after) => [{ type: "Actor", id: "a", before, after }];

test("undo puts back only the touched values, others changed since stay (also with force)", () => {
  const before = { _id: "a", system: { might: 1, hp: 10 }, items: [{ _id: "i", name: "Old", system: { rank: 1, note: "n" } }] };
  const after = { _id: "a", system: { might: 3, hp: 10 }, items: [{ _id: "i", name: "New", system: { rank: 1, note: "n" } }] };
  const now = { _id: "a", system: { might: 3, hp: 4 }, items: [{ _id: "i", name: "New", system: { rank: 1, note: "player" } }] };
  const { ops, conflicts } = undoOps(target(before, after), at(now));
  assert.deepEqual(conflicts, []);
  assert.deepEqual(ops.find((o) => o.type === "Actor").data, { system: { might: 1, hp: 4 } });
  assert.deepEqual(ops.find((o) => o.type === "Item").data, { name: "Old" });
});

test("undo removes a key the change added and reports a touched value changed again", () => {
  const before = { _id: "a", ownership: { default: 0 }, system: { might: 1 } };
  const after = { _id: "a", ownership: { default: 0, u: 3 }, system: { might: 3 } };
  const now = { _id: "a", ownership: { default: 0, u: 3, w: 2 }, system: { might: 5 } };
  const { ops, conflicts } = undoOps(target(before, after), at(now));
  assert.deepEqual(ops[0].data, { ownership: { default: 0, w: 2 }, system: { might: 1 } });
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0], /system\.might/);
});

test("undo of a change that never reported back does not revert somebody else's later edit", async () => {
  const { call, state, socket, world } = await setup();
  socket().gmTab = true;
  socket().dropWrite = true; // the request is lost: never applied, never answered
  const out = await call("actor_update", { actor: "a2", system: { health: 5 } });
  assert.match(out.error, /may still happen/);
  state.actors.find((a) => a._id === "a2").system = { health: 1 }; // a player takes damage
  const undone = await call("undo");
  assert.match(undone.error ?? "", /changed it since/);
  assert.equal(state.actors.find((a) => a._id === "a2").system.health, 1);
  world.close();
});

test("a lost change that left everything as before does not block the next undo", async () => {
  const { call, socket, world, state } = await setup();
  await call("journal_update", { journal: "j1", name: "First change" });
  socket().gmTab = true;
  socket().dropWrite = true;
  await call("actor_update", { actor: "a2", system: { health: 5 } });
  assert.match((await call("undo")).note, /nothing to undo/);
  assert.ok((await call("undo")).ok);
  assert.equal(state.journal[0].name, "Session notes");
  world.close();
});

test("what others change while the delete dialog is open is not part of the change", async () => {
  const { call, state, socket, world } = await setup();
  socket().gmTab = true;
  const actor = state.actors[0];
  socket().onConfirm = () => { actor.system.health = 2; };
  const out = await call("actor_items", { actor: "a1", remove: ["i1"] });
  assert.ok(out.ok, JSON.stringify(out));
  assert.ok(!out.changes[0].fields.some((f) => f.path.startsWith("system")));
  assert.ok((await call("undo")).ok);
  assert.equal(actor.system.health, 2);
  assert.equal(actor.items.length, 1);
  world.close();
});

test("an unconfirmed deletion writes nothing and leaves no history", async () => {
  const { call, socket, world } = await setup();
  socket().gmTab = true;
  socket().confirm = false;
  assert.match((await call("actor_delete", { actor: "a2" })).error, /nothing was deleted/);
  assert.equal((await call("history")).changes.length, 0);
  world.close();
});

test("parallel edits of one page both survive", async () => {
  const { call, journal, world } = await setup();
  const edit = (append) => call("journal_update", { journal: "j1", editPages: [{ page: "Later", append }] });
  const results = await Promise.all([edit("alpha"), edit("beta")]);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  const html = journal().pages.find((p) => p._id === "p2").text.content;
  assert.ok(html.includes("alpha") && html.includes("beta"));
  world.close();
});

test("find/replace cannot be used to probe a hidden credential", async () => {
  const { call, journal, world } = await setup();
  journal().pages.find((p) => p._id === "p2").text.content = `<p>door ${SECRET}</p>`;
  const probe = (find) => call("journal_update", { journal: "j1", editPages: [{ page: "Later", find, replace: "x" }], dryRun: true });
  const right = await probe(SECRET.slice(0, 12));
  const wrong = await probe("sk-test-zzzz");
  assert.equal(right.error, wrong.error);
  assert.match(right.error, /credential/);
  world.close();
});

test("shortened text is not written back, an empty reference matches nothing", async () => {
  const { call, world } = await setup();
  assert.match((await call("journal_update", { journal: "j1", editPages: [{ page: "Later", content: "abc… [9000 chars total]" }] })).error, /shortened/);
  assert.match((await call("journal_delete", { journal: " " })).error, /no journal given/);
  world.close();
});

test("a key saved in settings after connecting is filtered too", async () => {
  const { world, socket } = await setup();
  socket().receive("modifyDocument", { type: "Setting", action: "create", operation: {}, result: [{ key: "mod.apiKey", value: JSON.stringify("later-secret-4242") }] });
  assert.ok(!world.redactor.text("x later-secret-4242").includes("later-secret"));
  world.close();
});

test("the bridge refuses prototype keys", () => {
  assert.throws(() => bridgeExpand({ "__proto__.polluted": 1 }), /not allowed/);
  assert.equal({}.polluted, undefined);
});
