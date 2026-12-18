import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { SETTINGS_TOOLS } from "../src/settings-tools.mjs";

/** A harness world whose fake Gamemaster tab also answers the settings requests. */
async function make({ before = 1, secret = false } = {}) {
  const h = await setup();
  const state = { value: before, applied: [], refuse: false };
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    if (data.kind === "settings") return { total: 2, settings: [{ module: "mod", key: "size", value: state.value }, { module: "mod", key: "apiKey", value: "abc123secretvalue", default: "" }] };
    const change = data.changes[0];
    const plan = {
      changes: change && change.value !== state.value ? [{ module: change.module, key: change.key, before: secret ? "abc123secretvalue" : state.value, after: change.value }] : [],
      enabled: data.modules.enable ?? [], disabled: data.modules.disable ?? [],
    };
    if (data.dryRun) return plan;
    if (state.refuse) throw Object.assign(new Error("the change was not confirmed by the Gamemaster"), { code: "rejected" });
    if (change) state.value = change.value;
    state.applied.push(data);
    return plan;
  };
  const call = async (name, args = {}) => {
    const tool = SETTINGS_TOOLS.find((t) => t.name === name);
    const result = tool ? await callTool(h.world, tool, args) : null;
    if (!result) return h.call(name, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { h, state, call };
}

test("modules_list includes disabled modules", async () => {
  const { call } = await make();
  const out = await call("modules_list");
  assert.deepEqual(out.modules.filter((m) => !m.active).map((m) => m.id), ["off"]);
});

test("secret settings are hidden when read and cannot be written", async () => {
  const { call } = await make();
  assert.equal((await call("settings_list", { module: "mod" })).settings[1].value, "[REDACTED]");
  const { call: other, state } = await make({ secret: true });
  assert.match((await other("settings_set", { module: "mod", key: "apiKey", value: "x" })).error, /credential/);
  assert.equal(state.applied.length, 0);
});

test("a change is applied, recorded and undone", async () => {
  const { call, state } = await make();
  assert.equal((await call("settings_set", { module: "mod", key: "size", value: 5, dryRun: true })).nothingWritten, true);
  assert.equal(state.value, 1);
  const done = await call("settings_set", { module: "mod", key: "size", value: 5 });
  assert.equal(state.value, 5);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(state.value, 1);
});

test("undo refuses to overwrite a later change", async () => {
  const { call, state } = await make();
  const done = await call("settings_set", { module: "mod", key: "size", value: 5 });
  state.value = 9;
  assert.match((await call("undo", { id: done.undoId })).error, /changed it since/);
  assert.equal(state.value, 9);
});

test("a refused change leaves no history", async () => {
  const { call, state } = await make();
  state.refuse = true;
  assert.match((await call("settings_set", { module: "mod", key: "size", value: 5 })).error, /not confirmed/);
  assert.equal((await call("history")).changes.length, 0);
});

test("secret settings holding a list or object are hidden and cannot be written", async () => {
  const { h, call } = await make();
  const query = h.world.query;
  h.world.query = async (u, n, data) => {
    if (data.kind === "settings") return { total: 1, settings: [{ module: "ai", key: "apiKeys", value: { openai: "plainkey123456" } }] };
    if (data.kind === "configure") return { changes: [{ module: "ai", key: "apiKeys", before: { openai: "plainkey123456" }, after: {} }], enabled: [], disabled: [] };
    return query(u, n, data);
  };
  assert.doesNotMatch(JSON.stringify(await call("settings_list", { module: "ai" })), /plainkey123456/);
  const refused = await call("settings_set", { module: "ai", key: "apiKeys", value: {} });
  assert.match(refused.error, /credential/);
  assert.doesNotMatch(refused.error, /plainkey123456/);
});
