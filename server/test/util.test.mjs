import { test } from "node:test";
import assert from "node:assert/strict";
import { say, t, sorted, json, equal, equalColor, list, strip, named, choose, number, confirmUnchanged, confirmPlanned, viewers } from "../../scripts/util.mjs";
import { capped, CODE } from "../../scripts/guard.mjs";

test("say and t follow the language of the game", () => {
  delete globalThis.game;
  assert.equal(say("pl", "en"), "en");
  globalThis.game = { i18n: { lang: "pl" } };
  assert.equal(say("pl", "en"), "pl");
  assert.equal(t("en", "pl"), "pl");
  delete globalThis.game;
});

test("equal data gives equal text, sets and key order included", () => {
  assert.equal(json({ b: 1, a: new Set(["y", "x"]) }), json({ a: ["x", "y"], b: 1 }));
  assert.ok(equal({ a: [1, { c: 1, d: 2 }] }, { a: [1, { d: 2, c: 1 }] }));
  assert.ok(!equal({ a: 1 }, { a: 2 }));
  assert.ok(equalColor("#AABBCC", "#aabbcc"));
  assert.ok(!equal("#AABBCC", "#aabbcc"));
  assert.deepEqual(sorted({ b: 1, a: 2 }), { a: 2, b: 1 });
});

test("small data helpers", () => {
  assert.deepEqual(list(new Map([[1, "a"]])), ["a"]);
  assert.deepEqual(list({ contents: [1, 2] }), [1, 2]);
  assert.deepEqual(list(undefined), []);
  assert.deepEqual(strip({ _stats: 1, a: 2 }), { a: 2 });
  assert.equal(named({ a: 1 }, 1), "a");
  assert.equal(choose({ a: 1 }, "a", "x"), 1);
  assert.throws(() => choose({ a: 1 }, "b", "x"), /x is one of: a/);
  assert.throws(() => number(5, "n", 0, 3), /n must be a number from 0 to 3/);
});

test("capped refuses empty and long lists, naming the unit", () => {
  assert.deepEqual(capped([1], "things"), [1]);
  assert.throws(() => capped([], "things"), /give things/);
  assert.throws(() => capped(new Array(101).fill(0), "x"), /at most 100 objects in one request/);
  assert.throws(() => capped(new Array(101).fill(0), "x", "items"), /at most 100 items in one request/);
  assert.ok(CODE.test("executeScript") && !CODE.test("teleport"));
});

test("confirmUnchanged: refusal, change during the dialog, and the happy path", async () => {
  const ctx = (answer, mutate) => ({ confirm: async () => { mutate?.(); return answer; }, inTime: () => {} });
  let state = 1;
  const opts = { snap: () => String(state), stale: "changed" };
  await confirmUnchanged(ctx(true), "t", [], {}, opts);
  await assert.rejects(confirmUnchanged(ctx(false), "t", [], {}, opts), /not confirmed by the Gamemaster/);
  await assert.rejects(confirmUnchanged(ctx(true, () => { state = 2; }), "t", [], {}, opts), /changed/);
  state = 1;
  await assert.rejects(confirmPlanned(ctx(true, () => { state = 3; }), "t", [], async () => state, {}), /something changed while the dialog was open, nothing was done/);
  await assert.rejects(confirmPlanned(ctx(false), "t", [], () => state, {}), /not confirmed by the Gamemaster, nothing was done/);
});

test("viewers: active non-GM users on the scene", () => {
  globalThis.game = { users: new Map([["a", { active: true, isGM: false, viewedScene: "s" }], ["b", { active: true, isGM: true, viewedScene: "s" }], ["c", { active: false, isGM: false, viewedScene: "s" }]]) };
  assert.equal(viewers({ id: "s" }).length, 1);
  delete globalThis.game;
});
