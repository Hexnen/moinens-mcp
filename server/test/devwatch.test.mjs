import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { DEVWATCH_TOOLS, compatibility } from "../src/devwatch-tools.mjs";
import { listSettings } from "../../scripts/settings.mjs";

const HIDDEN = "plain-credential-4711";

/** The browser side of the settings read, with the real listSettings over a fake `game`. */
function browser() {
  class DataField {}
  globalThis.foundry = { data: { fields: { DataField } } };
  globalThis.game = {
    i18n: { localize: (s) => s },
    settings: { settings: new Map(), values: new Map(), get(m, k) { return this.values.get(`${m}.${k}`); } },
    keybindings: { actions: new Map() },
  };
  const add = (namespace, key, value, more = {}) => {
    game.settings.settings.set(`${namespace}.${key}`, { namespace, key, name: key, scope: "world", type: String, default: "", config: true, ...more });
    game.settings.values.set(`${namespace}.${key}`, value);
  };
  return { add };
}

async function make({ gm = true } = {}) {
  const h = await setup();
  h.socket().gmTab = gm;
  const { add } = browser();
  add("on", "size", 1, { type: Number, default: 1, range: { min: 0, max: 5 } });
  add("on", "apiKey", HIDDEN);
  add("on", "big", "x".repeat(5000));
  game.keybindings.actions.set("on.open", { name: "Open", editable: [{ key: "KeyO", modifiers: [] }] });
  h.world.query = async (_user, _name, data) => {
    if (!h.socket().gmTab) throw Object.assign(new Error("no reply"), { code: "no-answer" });
    return data.kind === "ping" ? { allowEdits: true } : structuredClone(listSettings(data));
  };
  const call = async (name, args = {}) => {
    const result = await callTool(h.world, DEVWATCH_TOOLS.find((t) => t.name === name), args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const files = () => {
    const dir = join(h.dir, "_devwatch", "test--w");
    return readdirSync(dir).map((f) => readFileSync(join(dir, f), "utf8"));
  };
  return { h, add, call, files };
}

test("a snapshot stores definitions, never secrets, and compares with now", async () => {
  const { h, add, call, files } = await make();
  assert.equal((await call("devwatch_snapshot", { name: "before" })).saved.settings, 3);
  assert.doesNotMatch(files().join(), new RegExp(HIDDEN));
  const stored = JSON.parse(files()[0]).settings["on.apiKey"];
  assert.deepEqual([stored.value, stored.scope, stored.type], ["[REDACTED]", "world", "String"]);
  assert.match(files().join(), /"largeValue":true/);
  assert.match((await call("devwatch_snapshot", { name: "Before" })).error, /exists/);
  assert.match((await call("devwatch_snapshot", { name: "../x" })).error, /bad name/);

  const on = h.state.modules.find((m) => m.id === "on");
  on.version = "2";
  h.state.modules.push({ id: "new", version: "1", active: true });
  add("on", "size", 3, { type: Number, default: 2, range: { min: 0, max: 10 } });
  add("on", "fresh", "a");
  add("on", "big", "y".repeat(5000));
  add("new", "thing", "a");
  game.keybindings.actions.set("on.open", { name: "Open", editable: [{ key: "KeyP", modifiers: [] }] });

  const out = await call("devwatch_compare");
  assert.equal(out.from.name, "before");
  assert.equal(out.autoSnapshot.reason, "versions changed");
  const got = out.items.map((c) => `${c.area}:${c.id}:${c.change}`);
  for (const want of ["module:on:updated", "module:new:added", "setting:on.size:definition", "setting:on.size:default", "setting:on.size:value", "setting:on.fresh:added", "setting:on.big:value", "keybinding:on.open:definition"]) {
    assert.ok(got.includes(want), `${want} in ${got}`);
  }
  assert.ok(!got.some((c) => c.startsWith("setting:new.")), "settings of an added module are not listed one by one");
  // the automatic snapshot does not become the default baseline
  assert.equal((await call("devwatch_compare", { limit: 2 })).from.name, "before");
  assert.equal((await call("devwatch_compare", { limit: 2 })).nextOffset, 2);
  assert.equal((await call("devwatch_list")).total, 2);
});

test("a switched-off module's vanished settings are not reported as removed", async () => {
  const { h, call } = await make();
  await call("devwatch_snapshot", { name: "a" });
  h.state.modules.find((m) => m.id === "on").active = false;
  game.settings.settings.clear();
  game.keybindings.actions.clear();
  await call("devwatch_snapshot", { name: "b" });
  const out = await call("devwatch_compare", { from: "a", to: "b" });
  assert.deepEqual(out.items, [{ area: "module", id: "on", change: "deactivated" }]);
  assert.match(out.notes.join(), /not listed: on/);
  // without from, a saved snapshot is compared with an older one, not with itself
  assert.equal((await call("devwatch_compare", { to: "b" })).from.name, "a");
  assert.match((await call("devwatch_compare", { to: "a" })).note, /no earlier snapshot/);
});

test("without a Gamemaster tab it says settings are missing; auto snapshot is filled in later", async () => {
  const { h, call } = await make({ gm: false });
  const first = await call("devwatch_list");
  assert.equal(first.autoSnapshot.reason, "first snapshot of this world");
  assert.equal(first.items[0].settings, "not captured");
  assert.equal((await call("devwatch_list")).total, 1);
  const out = await call("devwatch_compare");
  assert.match(out.notes.join(), /not compared/);
  h.socket().gmTab = true;
  assert.equal((await call("devwatch_list")).autoSnapshot.reason, "settings can be read now");
});

test("an older bridge without `all` and keybindings is read module by module", async () => {
  const { h, call } = await make();
  h.world.query = async (_u, _n, { kind, all, keybindings, ...query }) => (kind === "ping" ? { allowEdits: true } : structuredClone(listSettings(query)));
  assert.equal((await call("devwatch_snapshot", { name: "old" })).saved.settings, 3);
});

test("the compatibility report", () => {
  const mod = (more = {}) => ({ version: "1.0.0", active: true, compatibility: { verified: "14" }, requires: [], conflicts: [], systems: [], ...more });
  const issues = compatibility({
    core: "14.363", system: { id: "sys", version: "2.0", compatibility: { verified: "14.363", maximum: "14" } },
    modules: {
      fine: mod({ compatibility: { minimum: "13", verified: "14", maximum: "14" } }),
      old: mod({ compatibility: { verified: "13", maximum: "13" } }),
      needs: mod({ requires: [{ id: "gone", type: "module" }, { id: "fine", type: "module", compatibility: { minimum: "1.2.0" } }] }),
      other: mod({ systems: ["dnd5e"] }),
      clash: mod({ conflicts: [{ id: "fine", type: "module" }] }),
      off: mod({ active: false, compatibility: {} }),
    },
  });
  assert.deepEqual(issues.map((i) => `${i.id}:${i.problem}`).sort(), [
    "clash:conflict", "needs:required-missing", "needs:required-version", "old:maximum-exceeded", "old:not-verified", "other:wrong-system",
  ]);
});

test("identical environments compare empty and choice values are not taken for secrets", async () => {
  const { h, add, call } = await make();
  const field = (choices) => { const f = new foundry.data.fields.DataField(); f.choices = choices; return f; };
  const choices = { grid: "Grid", subject: "Subject", medium: "Medium" };
  // "token" in the name makes these look like credential settings
  add("on", "tokenFitMode", "medium", { choices, default: "subject" });
  add("on", "tokenRing", "coreSteel", { type: field(() => ({ coreSteel: "Steel", bronzeRing: "Bronze" })), default: "coreSteel" });
  add("on", "size2", "subject", { choices: ["subject", "medium"], hint: "medium subject, see later-learned" });
  await call("devwatch_snapshot", { name: "same" });
  h.world.redactor.addSecret("later-learned");
  const out = await call("devwatch_compare", { from: "same" });
  assert.deepEqual(out.items, []);
  const shown = await h.world.writer.settings({ module: "on" });
  const of = (key) => shown.settings.find((s) => s.key === key);
  assert.deepEqual([of("tokenFitMode").value, of("tokenFitMode").default, of("tokenRing").value], ["medium", "subject", "coreSteel"]);
  assert.equal(h.world.redactor.text("a medium subject"), "a medium subject");
  // a real credential stays hidden, also one under a "token" name without choices
  add("on", "botToken", "plain-bot-credential");
  const again = await h.world.writer.settings({ module: "on" });
  assert.equal(again.settings.find((s) => s.key === "botToken").value, "[REDACTED]");
  assert.equal(again.settings.find((s) => s.key === "apiKey").value, "[REDACTED]");
  assert.equal(h.world.redactor.text(`${HIDDEN} plain-bot-credential`), "[REDACTED] [REDACTED]");
});
