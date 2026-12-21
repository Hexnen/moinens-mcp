import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { ADMIN_TOOLS } from "../src/admin-tools.mjs";
import * as admin from "../../scripts/admin.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import { assertChangeable } from "../../scripts/settings.mjs";

const GM = { id: "u1", name: "MCP", role: 3 };
let settings, menus;

beforeEach(() => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: {} };
  menus = {};
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.game = {
    user: { isGM: true, name: "GM" },
    world: { id: "w1" },
    folders: new Map([["fa", { type: "Actor" }], ["ft", { type: "RollTable" }]]),
    collections: new Map([["Actor", new Map([["a1", { name: "Mark" }]])]]),
    modules: { get: () => ({ version: "9.9.9" }) },
    i18n: { lang: "en", localize: (k) => k },
    settings: {
      get: (_m, k) => settings[k],
      set: async (_m, k, v) => { settings[k] = v; },
      register() {},
      registerMenu: (_m, k, data) => { menus[k] = data; },
    },
  };
  globalThis.foundry = {
    utils: { escapeHTML: (s) => String(s).replaceAll("<", "&lt;") },
    applications: { api: { ApplicationV2: class {} }, instances: new Map() },
  };
});

const guarded = (handler = async () => ({ done: 1 })) => {
  const call = admin.guardCalls(handler);
  return (data, user = GM) => call(data, { user, timeout: 5000 });
};
const write = (...ops) => ({ kind: "write", requestId: "r", ops });
const op = (type, extra = {}) => ({ type, action: "create", id: "x", ...extra });

test("areas are taken from the operations and the kind", () => {
  assert.deepEqual(admin.areasOf(write(op("Actor"), op("Item", { parent: { type: "Actor", id: "a1" } }))), ["actors"]);
  assert.deepEqual(admin.areasOf(write(op("JournalEntryPage", { parent: { type: "JournalEntry" } }))), ["journals"]);
  assert.deepEqual(admin.areasOf(write(op("Folder", { id: "fa", action: "delete" }))), ["actors"]);
  assert.deepEqual(admin.areasOf(write(op("Folder", { id: "ft", action: "delete" }))), ["documents"]);
  assert.deepEqual(admin.areasOf(write(op("Folder", { data: { type: "JournalEntry" } }), op("Folder", { action: "update", data: {} }))), ["journals"]);
  assert.deepEqual(admin.areasOf(write(op("RollTable", { pack: "world.x" }))), ["documents", "compendiums"]);
  for (const [kind, area] of [["configure", "settings"], ["scene.update", "scenes"], ["chatSend", "chat"], ["chatDelete", "chat"], ["combat_turn", "combat"], ["pack_import", "compendiums"]]) {
    assert.deepEqual(admin.areasOf({ kind }), [area], kind);
  }
  assert.equal(admin.areasOf({ kind: "teleport" }), null);
});

test("a switched off area refuses changes and confirmations, not reads or dry runs", async () => {
  let ran = 0;
  const call = guarded(async () => ++ran);
  settings.areas = { actors: false };
  await assert.rejects(call(write(op("Actor"))), /switched off changes in this area: actors/);
  await assert.rejects(call({ ...write(op("Actor")), kind: "confirm", dryRun: true }), /actors/);
  await assert.rejects(call(write(op("JournalEntry"), op("Actor"))), /actors/);
  assert.equal(ran, 0);
  await call({ ...write(op("Actor")), dryRun: true });
  await call({ kind: "combat_list" });
  await call(write(op("JournalEntry")));
  assert.equal(ran, 3);
});

test("unknown changes fail closed", async () => {
  const call = guarded();
  const later = { kind: "teleport", requestId: "r" };
  await call(later);
  settings.areas = { chat: false };
  await assert.rejects(call(later), /unknown kind of change/);
  settings.areas = {};
  settings.allowEdits = false;
  await assert.rejects(call(later), /edits are switched off/);
  await call({ kind: "admin_status" });
});

test("the log has no bodies or values, merges pings and is capped", async () => {
  const call = guarded(async (data) => {
    if (data.kind === "schema") throw new Error("boom: hunter2");
    return {};
  });
  await call({ kind: "chatSend", requestId: "r", content: "hunter2" });
  await call({ kind: "configure", requestId: "r", changes: [{ module: "m", key: "apiKey", value: "hunter2" }] });
  await call(write(op("Actor", { action: "delete", id: "a1" }), op("Item", { parent: { type: "Actor" }, data: { name: "Gun", system: { x: "hunter2" } } })));
  await assert.rejects(call({ kind: "schema", type: "Actor" }));
  for (let i = 0; i < 5; i++) { await call({ kind: "ping" }); await call({ kind: "combat_list" }); }
  const log = admin.readLog();
  assert.ok(!JSON.stringify(log).includes("hunter2"));
  assert.equal(log.filter((e) => e.kind === "ping").length, 1);
  assert.equal(log.find((e) => e.kind === "ping").count, 5);
  assert.equal(log.find((e) => e.kind === "configure").title, "m.apiKey");
  assert.equal(log.find((e) => e.kind === "write").title, 'delete Actor "Mark", create Item "Gun"');
  assert.equal(log.find((e) => e.kind === "schema").status, "error");
  for (let i = 0; i < admin.LOG_LIMIT + 5; i++) await call({ kind: "combat_list" });
  assert.equal(admin.readLog().length, admin.LOG_LIMIT);
  admin.clearLog();
  assert.deepEqual(admin.readLog(), []);
});

test("refusals are logged; strangers are left to the bridge", async () => {
  const call = guarded(createBridge({ silentUnlessActing: async () => {}, confirm: async () => true }));
  settings.areas = { actors: false };
  await assert.rejects(call(write(op("Actor")), { id: "u9", name: "Eve", role: 1 }), /may not use/);
  await assert.rejects(call(write(op("Actor"))), /actors/);
  assert.deepEqual(admin.readLog().map((e) => [e.account, e.status]), [["MCP", "refused"], ["Eve", "refused"]]);
});

test("the window: menu, emergency stop, areas, escaped log", async () => {
  admin.registerAdmin();
  assert.equal(menus.control.restricted, true);
  const { actions } = menus.control.type.DEFAULT_OPTIONS;
  await actions.stop();
  assert.equal(settings.allowEdits, false);
  assert.match(admin.windowHTML(), /data-action="resume"/);
  await actions.resume();
  assert.equal(settings.allowEdits, true);
  await admin.setArea("chat", false);
  await admin.setArea("nonsense", false);
  assert.equal(admin.areaStates().chat, false);
  assert.ok(!("nonsense" in settings.areas));
  admin.record({ account: "<img>", kind: "write", title: "<script>", status: "ok" });
  const html = admin.windowHTML();
  assert.ok(!html.includes("<script>") && !html.includes("<img>"));
  assert.throws(() => assertChangeable("moinens-mcp", "areas"), /Gamemaster only/);
});

test("bridge_status asks the Gamemaster's tab", async () => {
  settings.areas = { scenes: false };
  const h = await setup();
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => (data.kind === "ping" ? { allowEdits: true } : admin.reads[data.kind](data));
  const result = await callTool(h.world, ADMIN_TOOLS[0], {});
  const value = JSON.parse(result.content[0].text);
  assert.equal(value.bridgeVersion, "9.9.9");
  assert.equal(value.editsAllowed, true);
  assert.equal(value.areas.scenes, false);
  assert.equal(value.areas.chat, true);
});

test("reads: default on, enforced for bridge requests and dry runs", async () => {
  const call = guarded();
  assert.ok(admin.AREAS.every((a) => admin.readAllowed(a)));
  assert.equal(admin.readAllowed("nonsense"), false);
  await admin.setRead("settings", false);
  assert.equal(settings.areas.settings, false);
  assert.equal(admin.readAllowed("settings"), false);
  await assert.rejects(call({ kind: "settings" }), /switched off reading in this area: settings/);
  await assert.rejects(call({ kind: "configure", requestId: "r", dryRun: true }), /reading/);
  await assert.rejects(call({ kind: "teleport" }), /reading is limited/);
  await call({ kind: "ping" });
  await call({ kind: "admin_status" });
  await call({ kind: "combat_list" });
  await admin.setArea("settings", true);
  assert.equal(admin.readAllowed("settings"), true);
  await admin.setRead("console", false);
  await assert.rejects(call({ kind: "console_read" }), /console/);
});

test("module options: the bridge refuses what the table switches off", async () => {
  let ran = 0;
  const call = guarded(async () => ++ran);
  settings.moduleAccess = { dice: { read: true, edit: false }, secret: { read: false, edit: false } };
  const configure = (extra) => ({ kind: "configure", requestId: "r", changes: [], modules: {}, ...extra });
  await assert.rejects(call(configure({ changes: [{ module: "dice", key: "k", value: 1 }] })), /switched off changing the options of module: dice/);
  await assert.rejects(call(configure({ modules: { disable: ["dice"] } })), /changing the options of module: dice/);
  await assert.rejects(call(configure({ modules: { enable: ["secret"] }, dryRun: true })), /reading the options of module: secret/);
  await assert.rejects(call({ kind: "settings", module: "secret" }), /reading the options of module: secret/);
  assert.equal(ran, 0);
  await call(configure({ changes: [{ module: "dice", key: "k", value: 1 }], dryRun: true }));
  await call(configure({ changes: [{ module: "other", key: "k", value: 1 }] }));
  await call({ kind: "settings", module: "dice" });
  await call({ kind: "settings" });
  assert.equal(ran, 4);
  assert.equal(admin.readLog().filter((e) => e.status === "refused").length, 4);
  // the area comes first: its own boxes cannot open a module the area closes
  settings.areas = { settings: false };
  settings.moduleAccess = { other: { read: true, edit: true } };
  await assert.rejects(call(configure({ changes: [{ module: "other", key: "k", value: 1 }] })), /area: settings/);
  // nothing stored: as before the table existed
  settings.areas = {};
  delete settings.moduleAccess;
  assert.equal(admin.moduleAllowed("anything", "edit"), true);
});

test("module options: settings lists leave out what may not be read", async () => {
  const { listSettings } = await import("../../scripts/settings.mjs");
  game.settings.settings = new Map([["a.x", { namespace: "a", key: "x" }], ["b.y", { namespace: "b", key: "y" }], ["b.z", { namespace: "b", key: "z" }]]);
  game.keybindings = { actions: new Map([["a.go", { name: "Go" }], ["b.stop", { name: "Stop" }]]) };
  const readable = (m) => m !== "b";
  assert.deepEqual(listSettings({}, readable), { modules: { a: 1 } });
  assert.deepEqual(listSettings({}), { modules: { a: 1, b: 2 } });
  assert.deepEqual(listSettings({ keybindings: true }, readable).keybindings.map((k) => k.id), ["a.go"]);
});

test("module options: the table in the window, its boxes and presets", async () => {
  admin.registerAdmin();
  game.system = { id: "sys", title: "System" };
  const mods = [{ id: "dice", title: "Dice", active: true }, { id: "moinens-mcp", title: "Bridge", active: true }, { id: "old", title: "Old", active: false }];
  game.modules = { get: () => ({ version: "9.9.9" }), values: () => mods.values() };
  const html = () => admin.windowHTML();
  const preset = () => /<select data-mpreset>.*?<option value="(\w+)" selected/s.exec(html())[1];
  assert.deepEqual(admin.moduleRows().map((r) => r.id), ["core", "sys", "moinens-mcp", "dice", "old"]);
  assert.match(html(), /data-mread="dice"/);
  assert.doesNotMatch(html(), /data-medit="moinens-mcp"/, "the bridge's own settings are never editable");
  assert.match(html(), /Old<\/strong> <span class="hint">old \(MOINENSMCP\.Admin\.ModuleInactive\)/);
  assert.equal(preset(), "all");
  await admin.setModule("dice", "edit", false);
  assert.deepEqual(settings.moduleAccess, { dice: { read: true, edit: false } });
  assert.equal(preset(), "custom");
  await admin.setModule("nonsense", "edit", false);
  await admin.setModule("moinens-mcp", "edit", false);
  await admin.setModule("dice", "teleport", true);
  assert.deepEqual(Object.keys(settings.moduleAccess), ["dice"]);
  await admin.applyModulePreset("readonly");
  assert.deepEqual(settings.moduleAccess, { "*": { read: true, edit: false } });
  assert.equal(preset(), "readonly");
  await admin.applyModulePreset("nonsense");
  assert.equal(preset(), "readonly");
  // the area switched off: the module boxes cannot be used
  settings.areas = { settings: false };
  assert.match(html(), /data-medit="dice"[^>]*disabled/);
  assert.equal(admin.reads.admin_status().moduleAccess["*"].edit, false);
});

test("presets: applied, recognised, custom otherwise; the stop stays", async () => {
  admin.registerAdmin();
  const selected = () => /<option value="(\w+)" selected/.exec(admin.windowHTML())[1];
  assert.equal(selected(), "standard");
  settings.allowEdits = false;
  for (const id of ["off", "readonly", "game", "prep", "full"]) {
    await admin.applyPreset(id);
    assert.equal(selected(), id);
  }
  assert.equal(settings.allowEdits, false);
  assert.equal(admin.areaStates().macros, true);
  await admin.applyPreset("off");
  assert.equal(admin.readAllowed("actors"), false);
  await admin.setRead("actors", true);
  assert.equal(selected(), "custom");
  assert.doesNotMatch(admin.windowHTML(), /data-area="console"/);
});
