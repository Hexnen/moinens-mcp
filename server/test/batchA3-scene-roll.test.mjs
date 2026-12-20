import { test } from "node:test";
import assert from "node:assert/strict";
import { make } from "./batchA3-fake.mjs";
import { areasOf } from "../../scripts/admin.mjs";

test("roll requests and the chat kind belong to the chat area", () => {
  assert.deepEqual(areasOf({ kind: "chat_roll_request" }), ["chat"]);
});

test("scene_pull moves players who are elsewhere, without activating, and undo sends them back", async () => {
  const { call, state, scenes, users } = await make();
  const dry = await call("scene_pull", { scene: "Cellar", dryRun: true });
  assert.deepEqual(dry.moved.map((m) => m.user), ["Ola"]);
  assert.match(dry.note, /not activated/);
  assert.equal(state.pulls.length, 0);
  state.answer = false;
  assert.match((await call("scene_pull", { scene: "Cellar" })).error, /not confirmed/);
  assert.equal(state.pulls.length, 0);
  state.answer = true;
  const done = await call("scene_pull", { scene: "Cellar" });
  assert.deepEqual(state.pulls, [{ scene: "s2", ids: ["p1"] }]);
  assert.equal(scenes[1].active, false);
  assert.match(state.dialogs.at(-1).rows, /not the active one/);
  assert.equal(state.dialogs.at(-1).meta.players, true);
  // Ola is now on the Cellar; undo pulls her back to the Dock
  users.get("p1").viewedScene = "s2";
  await call("undo", { id: done.undoId });
  assert.deepEqual(state.pulls.at(-1), { scene: "s1", ids: ["p1"] });
});

test("scene_pull: nobody to move, unknown users and scenes", async () => {
  const { call } = await make();
  assert.match((await call("scene_pull", { scene: "Dock", to: ["Ola"] })).error, /already view it/);
  assert.match((await call("scene_pull", { scene: "Dock", to: ["Nobody"] })).error, /no user/);
  assert.match((await call("scene_pull", { scene: "Void" })).error, /no scene/);
});

test("scene_preload asks every client without confirmation", async () => {
  const { call, state } = await make();
  const done = await call("scene_preload", { scene: "Cellar" });
  assert.deepEqual(state.preloads, [{ id: "s2", push: true }]);
  assert.equal(state.dialogs.length, 0);
  assert.equal(done.preloaded, true);
});

test("target_tokens asks the player's browser, warns about hidden tokens, needs confirmation", async () => {
  const { call, state, users } = await make();
  users.get("p1").viewedScene = "s1";
  const dry = await call("target_tokens", { user: "Ola", tokens: ["Guard"], dryRun: true });
  assert.deepEqual(dry.hidden, ["Guard"]);
  assert.equal(state.queries.length, 0);
  state.answer = false;
  assert.match((await call("target_tokens", { user: "Ola", tokens: ["Guard"] })).error, /not confirmed/);
  assert.equal(state.queries.length, 0);
  state.answer = true;
  await call("target_tokens", { user: "Ola", tokens: ["Guard", "tk2"] });
  assert.deepEqual(state.queries[0], { name: "moinens-mcp.targets", data: { action: "set", tokens: ["tk1", "tk2"], scene: "s1" } });
  assert.match(state.dialogs.at(-1).rows, /HIDDEN/);
  await call("target_tokens", { user: "Ola", action: "clear" });
  assert.deepEqual(state.queries[1].data.tokens, []);
  assert.match((await call("target_tokens", { user: "Ela", tokens: ["x"] })).error, /offline/);
  assert.match((await call("target_tokens", { user: "Ola", tokens: ["Nope"] })).error, /no token/);
});

test("roll_request: confirmed card for one player, whispered with Gamemasters, undo deletes it", async () => {
  const { call, state } = await make();
  const dry = await call("roll_request", { actor: "Bohater", formula: "2d6+3", label: "Sneak <past> the guard", dryRun: true });
  assert.equal(dry.askedPlayer, "Ola");
  assert.equal(state.messages.length, 0);
  state.answer = false;
  assert.match((await call("roll_request", { to: "Ola", formula: "2d6", label: "x" })).error, /not confirmed/);
  assert.equal(state.messages.length, 0);
  state.answer = true;
  const done = await call("roll_request", { actor: "Bohater", formula: "2d6+3", label: "Sneak <past> the guard" });
  const m = state.messages[0];
  assert.deepEqual(m.whisper, ["p1", "gm"]);
  assert.match(m.content, /data-mm-roll/);
  assert.doesNotMatch(m.content, /<past>/);
  assert.equal(m.flags["moinens-mcp"].rollRequest.user, "p1");
  assert.equal(m.flags["moinens-mcp"].rollRequest.formula, "2d6+3");
  assert.match(state.dialogs.at(-1).rows, /Ola/);
  await call("undo", { id: done.undoId });
  assert.equal(state.messages.length, 0);
});

test("roll_request: public card, sheet button, and refusals", async () => {
  const { call, state } = await make();
  await call("roll_request", { to: "Ola", formula: "1d20", label: "Perception", visibility: "everyone" });
  assert.deepEqual(state.messages[0].whisper, []);
  await call("roll_request", { actor: "Bohater", button: "sheet", label: "Attack" });
  assert.equal(state.messages[1].flags["moinens-mcp"].rollRequest.button, "sheet");
  assert.match((await call("roll_request", { actor: "Cień", formula: "1d6", label: "x" })).error, /no player owns/);
  assert.match((await call("roll_request", { to: "Jan", actor: "Bohater", formula: "1d6", label: "x" })).error, /does not own/);
  assert.match((await call("roll_request", { to: "MG", formula: "1d6", label: "x" })).error, /no player/);
  assert.match((await call("roll_request", { to: "Ola", button: "sheet", label: "x" })).error, /needs the actor/);
  assert.match((await call("roll_request", { to: "Ola" })).error, /formula/);
});
