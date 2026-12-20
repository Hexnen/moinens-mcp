import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { ACTION_TOOLS } from "../src/actions-tools.mjs";
import { collect, validate, LIMITS } from "../../scripts/actions.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import * as admin from "../../scripts/admin.mjs";

const GM = { id: "u1", name: "MCP", role: 3 };
let settings, modules, hooks, dialog, table;

/** The example registration: what a module author writes (docs/actions.md). Used only here. */
const example = () => ({
  id: "example",
  apiVersion: 1,
  actions: [
    {
      id: "banner.set",
      title: "Table banner",
      description: "Show a text to everybody.",
      input: { type: "object", properties: { text: { type: "string", maxLength: 40 } }, required: ["text"] },
      effects: { visible: true, destructive: false },
      plan: ({ text }) => ({ summary: `"${table.banner}" -> "${text}"` }),
      run: ({ text }) => {
        const before = table.banner;
        table.banner = text;
        return { data: { shown: text }, undo: { before } };
      },
      undo: ({ before }) => { table.banner = before; },
    },
    { id: "notes.count", title: "Count notes", effects: { visible: false, destructive: false }, run: () => ({ data: 3 }) },
    { id: "bare", run: () => { table.bare++; } },
  ],
});

beforeEach(() => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: {} };
  table = { banner: "", bare: 0 };
  dialog = { answer: true, shown: [] };
  modules = new Map([
    ["moinens-mcp", { id: "moinens-mcp", active: true, version: "0.5.0" }],
    ["example", { id: "example", title: "Example", active: true, version: "1.2.0" }],
    ["sleeping", { id: "sleeping", active: false, version: "1.0.0" }],
  ]);
  hooks = [(mcp) => mcp.register(example())];
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.Hooks = { callAll: (name, arg) => { if (name === "moinensMcp.register") for (const fn of hooks) fn(arg); } };
  globalThis.game = {
    user: { isGM: true, name: "GM" }, world: { id: "w1" }, i18n: { lang: "en", localize: (k) => k },
    modules,
    settings: { get: (_m, k) => settings[k] },
  };
  globalThis.foundry = {
    utils: {
      escapeHTML: (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
      isNewerVersion: (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0,
    },
    applications: {
      instances: new Map(),
      api: { DialogV2: { wait: async (options) => { dialog.shown.push(options); await dialog.meanwhile?.(); return dialog.answer ? "yes" : "no"; } } },
    },
  };
});

async function make() {
  const h = await setup();
  h.socket().gmTab = true;
  const bridge = admin.guardCalls(createBridge({ silentUnlessActing: async () => {}, confirm: async () => true }));
  h.world.query = async (_user, _name, data, timeout) => {
    if (data.kind === "ping") return { allowEdits: settings.allowEdits };
    try {
      return structuredClone(await bridge(structuredClone(data), { user: GM, timeout: h.bridgeTimeout ?? timeout + 5000 }));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = ACTION_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { ...h, call };
}

test("search and describe list what modules registered, by hook or api", async () => {
  modules.get("example").api = { mcp: { apiVersion: 1, actions: [{ id: "pulled", title: "Zażółć", run() {} }] } };
  const h = await make();
  const all = await h.call("actions_search");
  assert.deepEqual(all.items.map((a) => a.name), ["example.banner.set", "example.notes.count", "example.bare", "example.pulled"]);
  assert.equal((await h.call("actions_search", { query: "zazolc" })).total, 1);
  assert.equal((await h.call("actions_search", { module: "other" })).total, 0);
  const one = await h.call("actions_describe", { action: "example.banner.set" });
  assert.equal(one.input.properties.text.maxLength, 40);
  assert.equal(one.canUndo, true);
  assert.equal(one.confirmedByGamemaster, true);
});

test("undeclared effects count as visible and destructive", async () => {
  hooks = [(mcp) => mcp.register({ id: "example", apiVersion: 1, actions: [{ id: "half", effects: { visible: false }, run() {} }, { id: "odd", effects: { visible: "no", destructive: 0 }, run() {} }] })];
  for (const a of collect().actions.values()) assert.ok(a.effects.visible || a.effects.destructive);
  assert.deepEqual(collect().actions.get("example.half").effects, { visible: false, destructive: true });
  assert.deepEqual(collect().actions.get("example.odd").effects, { visible: true, destructive: true });
});

test("parameters are checked against the declared schema", async () => {
  const h = await make();
  for (const [args, message] of [
    [{}, /text: required/],
    [{ text: 5 }, /expected string/],
    [{ text: "x".repeat(41) }, /at most 40/],
    [{ text: "a", extra: 1 }, /unknown parameter/],
    [JSON.parse('{"text":"a","__proto__":{"x":1}}'), /must not have keys/],
  ]) {
    assert.match((await h.call("actions_run", { action: "example.banner.set", args })).error, message);
  }
  assert.equal(table.banner, "");
  assert.equal(dialog.shown.length, 0);
  const schema = { type: "object", properties: { n: { type: ["integer", "null"], minimum: 1 }, list: { type: "array", items: { enum: ["a", "b"] }, maxItems: 2 } } };
  assert.deepEqual(validate(schema, { n: null, list: ["a"] }), []);
  assert.equal(validate(schema, { n: 0.5, list: ["c"] }).length, 2);
});

test("plan writes nothing; run asks the Gamemaster and undo puts it back", async () => {
  const h = await make();
  const plan = await h.call("actions_plan", { action: "example.banner.set", args: { text: "<b>Hi</b>" } });
  assert.match(plan.fromModule.plan.summary, /Hi/);
  assert.equal(table.banner, "");
  const done = await h.call("actions_run", { action: "example.banner.set", args: { text: "<b>Hi</b>" } });
  assert.equal(done.ok, true);
  assert.equal(done.fromModule.data.shown, "<b>Hi</b>");
  assert.equal(table.banner, "<b>Hi</b>");
  assert.equal(dialog.shown.length, 1);
  assert.ok(!dialog.shown[0].content.includes("<b>Hi"));
  assert.ok(dialog.shown[0].content.includes("&lt;b&gt;Hi"));
  const preview = await h.call("undo", { id: done.undoId, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(table.banner, "<b>Hi</b>");
  assert.equal((await h.call("undo")).ok, true);
  assert.equal(table.banner, "");
  assert.equal(dialog.shown.length, 2);
  const log = admin.readLog().map((e) => [e.kind, e.title]);
  assert.ok(log.some(([k, t]) => k === "actions_run" && t === "example.banner.set"));
  assert.ok(!JSON.stringify(log).includes("Hi"));
});

test("harmless actions run without a dialog, undeclared ones do not", async () => {
  const h = await make();
  const count = await h.call("actions_run", { action: "example.notes.count" });
  assert.equal(count.fromModule.data, 3);
  assert.equal(count.undoId, undefined);
  assert.equal(dialog.shown.length, 0);
  dialog.answer = false;
  assert.match((await h.call("actions_run", { action: "example.bare" })).error, /not confirmed/);
  assert.equal(table.bare, 0);
  assert.equal(admin.readLog()[0].status, "refused");
});

test("missing, disabled and outdated modules are refused clearly", async () => {
  hooks.push((mcp) => mcp.register({
    id: "example", apiVersion: 1,
    actions: [{ id: "new", run() {}, requires: { minVersion: "2.0.0" } }, { id: "needs", run() {}, requires: { id: "sleeping" } }],
  }));
  hooks.push((mcp) => mcp.register({ id: "example", apiVersion: 2, actions: [] }));
  const h = await make();
  const run = async (action) => (await h.call("actions_run", { action })).error;
  assert.match(await run("ghost.thing"), /"ghost" is not installed/);
  assert.match(await run("sleeping.thing"), /not enabled/);
  assert.match(await run("example.thing"), /no action/);
  assert.match(await run("example.new"), /is version 1\.2\.0, this needs 2\.0\.0 or newer/);
  assert.match(await run("example.needs"), /"sleeping" is installed but not enabled/);
  assert.match((await h.call("actions_describe", { action: "example.new" })).unavailable, /2\.0\.0/);
  assert.match((await h.call("actions_search")).rejectedRegistrations.join(), /apiVersion 2/);
});

test("the emergency stop and the area switch refuse actions, not reads", async () => {
  const h = await make();
  settings.areas = { actions: false };
  assert.match((await h.call("actions_run", { action: "example.notes.count" })).error, /area: actions/);
  assert.equal((await h.call("actions_search")).total, 3);
  settings.areas = {};
  settings.allowEdits = false;
  assert.match((await h.call("actions_run", { action: "example.notes.count" })).error, /switched off/);
  assert.equal(admin.areaStates().actions, true);
  assert.deepEqual(admin.areasOf({ kind: "actions_undo" }), ["actions"]);
});

test("a stop or a change while the dialog is open means nothing runs", async () => {
  const h = await make();
  dialog.meanwhile = () => { settings.areas = { actions: false }; };
  assert.match((await h.call("actions_run", { action: "example.bare" })).error, /area: actions/);
  settings.areas = {};
  dialog.meanwhile = () => { modules.get("example").active = false; };
  assert.match((await h.call("actions_run", { action: "example.bare" })).error, /not enabled/);
  assert.equal(table.bare, 0);
});

test("what modules say is bounded, and failures are reported", async () => {
  const long = "x".repeat(100_000);
  hooks = [(mcp) => mcp.register({
    id: "example", apiVersion: 1,
    actions: [
      { id: "big", title: long, description: long, effects: { visible: false, destructive: false }, run: () => ({ message: long, data: long, undo: long }), undo() {} },
      { id: "boom", effects: { visible: false, destructive: false }, run: () => { throw new Error(long); } },
      { id: "hang", effects: { visible: false, destructive: false }, run: () => new Promise(() => {}) },
      { id: "regex", input: { type: "object", properties: { a: { type: "string", pattern: "a" } } }, run() {} },
      { id: "huge", input: { type: "object", description: long }, run() {} },
    ],
  }), () => { throw new Error("unused"); }].slice(0, 1);
  modules.set("rude", { id: "rude", active: true, version: "1", api: { get mcp() { throw new Error("nope"); } } });
  const h = await make();
  const { actions, problems } = collect();
  assert.deepEqual([...actions.keys()], ["example.big", "example.boom", "example.hang"]);
  assert.equal(problems.length, 3);
  const big = actions.get("example.big");
  assert.ok(big.title.length <= LIMITS.title && big.description.length <= LIMITS.description);
  const done = await h.call("actions_run", { action: "example.big" });
  assert.ok(JSON.stringify(done).length < 5000);
  assert.equal(done.fromModule.data.truncated, true);
  assert.match(done.warning, /cannot be undone/);
  assert.equal(done.undoId, undefined);
  const boom = await h.call("actions_run", { action: "example.boom" });
  assert.equal(boom.ok, false);
  assert.ok(boom.error.length < 700);
  assert.equal(admin.readLog()[0].status, "error");
  h.bridgeTimeout = 1600;
  assert.match((await h.call("actions_run", { action: "example.hang" })).error, /did not finish in time/);
});
