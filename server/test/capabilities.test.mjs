// What the agent is told it can do, which tools are listed, and that listing never replaces the checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { setup } from "./harness.mjs";
import { ALL_TOOLS, callTool, createServer, LIST_TTL_MS } from "../src/server.mjs";
import { listedNames, ALWAYS, rememberBridge } from "../src/capabilities.mjs";
import { World } from "../src/foundry/world.mjs";
import { ANY_MODULE, MODULE_PRESETS, moduleBoxes, moduleState, modulePresetOf, withModuleBox, readStates, editStates } from "../../scripts/areas.mjs";

const tool = (name) => ALL_TOOLS.find((t) => t.name === name);
const names = (h) => listedNames(h.world, ALL_TOOLS);

/** Store a bridge setting and broadcast it, as Foundry does when the Gamemaster clicks in the window. */
function set(h, key, value) {
  const full = `moinens-mcp.${key}`;
  const json = JSON.stringify(value);
  const at = h.state.settings.findIndex((s) => s.key === full);
  if (at >= 0) h.state.settings[at] = { ...h.state.settings[at], value: json };
  else h.state.settings.push({ _id: `s-${key}`, key: full, value: json });
  h.socket().receive("modifyDocument", { type: "Setting", action: at >= 0 ? "update" : "create", result: [{ _id: `s-${key}`, key: full, value: json }] });
}

const run = async (h, name, args = {}) => {
  const result = await callTool(h.world, tool(name), args);
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
};

/* ---------- the rules (shared with the bridge window) ---------- */

test("module options: nothing stored follows the area, as before the table existed", () => {
  const on = { reads: readStates({}, {}), edits: editStates({}) };
  assert.deepEqual(moduleState(undefined, "dice-so-nice", on.reads, on.edits), { read: true, edit: true });
  assert.deepEqual(moduleState({}, "core", on.reads, on.edits), { read: true, edit: true });
  const readOnlyArea = { reads: readStates({}, { settings: false }), edits: editStates({ settings: false }) };
  assert.deepEqual(moduleState({}, "x", readOnlyArea.reads, readOnlyArea.edits), { read: true, edit: false });
  const offArea = { reads: readStates({ settings: false }, { settings: false }), edits: editStates({ settings: false }) };
  // the area comes first: a module's own boxes cannot open what the area closes
  assert.deepEqual(moduleState({ x: { read: true, edit: true } }, "x", offArea.reads, offArea.edits), { read: false, edit: false });
  // garbage stored is read as nothing stored
  for (const bad of ["x", 5, [], { x: "no" }, { x: null }]) assert.deepEqual(moduleState(bad, "x", on.reads, on.edits), { read: true, edit: true });
});

test("module options: boxes, presets and the tidy stored value", () => {
  assert.deepEqual(moduleBoxes({ x: { read: false, edit: true } }, "x"), { read: true, edit: true }, "editing implies reading");
  assert.equal(modulePresetOf(undefined), "all");
  for (const id of Object.keys(MODULE_PRESETS)) assert.equal(modulePresetOf(MODULE_PRESETS[id]), id);
  let stored = withModuleBox(MODULE_PRESETS.readonly, "dice", "edit", true);
  assert.deepEqual(stored.dice, { read: true, edit: true });
  assert.equal(modulePresetOf(stored), "custom");
  stored = withModuleBox(stored, "dice", "edit", false);
  assert.equal(Object.hasOwn(stored, "dice"), false, "back to the default: the entry goes");
  assert.equal(modulePresetOf(stored), "readonly");
  stored = withModuleBox({}, "dice", "read", false);
  assert.deepEqual(stored.dice, { read: false, edit: false }, "unticking read unticks edit");
  for (const id of [ANY_MODULE, "__proto__", "constructor", 5]) assert.equal(withModuleBox(stored, id, "read", false), stored);
});

/* ---------- the tool list ---------- */

test("before the first world dump everything is listed (the list fails open, the checks do not)", () => {
  const world = new World({ name: "x" }, { connect: async () => { throw new Error("offline"); } });
  assert.equal(listedNames(world, ALL_TOOLS), null);
});

test("the list follows the window: off areas and read-only edits go, the basics stay", async () => {
  const h = await setup();
  const all = names(h);
  assert.ok(all.has("actor_update") && all.has("journal_get") && all.has("settings_set"));
  assert.ok(![...all].some((n) => n.startsWith("sheet_")), "sheet_* only in Invincible worlds");
  set(h, "reads", { actors: false });
  set(h, "areas", { actors: false, journals: false });
  const now = names(h);
  for (const n of ["actor_get", "actor_search", "actor_update", "prototype_token_get", "effect_list", "status_list"]) assert.ok(!now.has(n), `${n} is listed`);
  assert.ok(now.has("journal_get") && now.has("journal_search"), "journals stay readable");
  assert.ok(!now.has("journal_update") && !now.has("journal_create"), "but not editable");
  for (const n of ALWAYS) assert.ok(now.has(n), `${n} must always be listed`);
  assert.ok(now.has("doc_update"), "a tool whose area comes from its arguments stays while some area may be changed");
});

test("the emergency stop and read-only connections take every change off the list", async () => {
  const h = await setup();
  set(h, "allowEdits", false);
  const now = names(h);
  const writes = ALL_TOOLS.filter((t) => t.write && !t.offline && !t.local).map((t) => t.name);
  assert.deepEqual(writes.filter((n) => now.has(n)), ["undo"]);
  // copies, exports and snapshots on this PC change nothing in the world: the emergency stop leaves them
  const local = ALL_TOOLS.filter((t) => t.local).map((t) => t.name).sort();
  assert.deepEqual(local, ["chat_export", "devwatch_snapshot", "files_download", "world_pull"]);
  assert.ok(local.every((n) => now.has(n)));
  assert.ok(now.has("actor_get") && now.has("world_push"), "reads stay; world_push never passes the area check");
  const ro = await setup({ readOnly: true });
  assert.ok(!names(ro).has("journal_update"));
});

test("module options and module-specific tools", async () => {
  const h = await setup();
  set(h, "moduleAccess", MODULE_PRESETS.readonly);
  let now = names(h);
  assert.ok(now.has("settings_list") && !now.has("settings_set") && !now.has("modules_set"));
  set(h, "moduleAccess", { ...MODULE_PRESETS.readonly, on: { read: true, edit: true } });
  assert.ok(names(h).has("settings_set"), "one editable module is enough to list it");
  set(h, "moduleAccess", MODULE_PRESETS.off);
  now = names(h);
  assert.ok(!now.has("settings_list") && now.has("modules_list"));
  assert.ok(now.has("actions_search"), "unknown which modules offer actions: listed");
  rememberBridge(h.world, { actionModules: [] });
  assert.ok(!names(h).has("actions_search") && !names(h).has("actions_run"));
  rememberBridge(h.world, { actionModules: ["invincible-plus-ultra"] });
  assert.ok(names(h).has("actions_run"));
  h.state.system = { id: "invincible", title: "Invincible", version: "1" };
  h.world.info.system = { id: "invincible" };
  assert.ok(names(h).has("sheet_roll"));
});

/* ---------- a hidden tool is refused when called anyway, and the refusal says what is allowed ---------- */

test("hidden tools are still checked when called directly", async () => {
  const h = await setup();
  set(h, "reads", { actors: false });
  set(h, "areas", { actors: false, journals: false });
  assert.ok(!names(h).has("actor_get") && !names(h).has("journal_update"));
  const read = await run(h, "actor_get", { actor: "a2" });
  assert.match(read.error, /switched off reading in this area: actors/);
  assert.match(read.error, /Allowed now .*edit: .*read only: .*journals.*off: actors/);
  const write = await run(h, "journal_update", { journal: "j1", name: "x" });
  assert.match(write.error, /switched off changes in this area: journals/);
  assert.match(write.error, /Allowed now/);
  assert.equal(h.socket().writes.length, 0);
  // an ordinary error is not a refusal
  assert.doesNotMatch((await run(h, "journal_get", { journal: "nope" })).error, /Allowed now/);
});

test("the server checks the options of single modules itself", async () => {
  const h = await setup();
  h.socket().gmTab = true;
  const sent = [];
  h.world.query = async (_u, _n, data) => {
    sent.push(data.kind);
    if (data.kind === "ping") return { allowEdits: true };
    if (data.kind === "settings") return { modules: { on: 2, mod: 1 }, total: 2, settings: [{ module: "on", key: "a", value: 1 }, { module: "mod", key: "b", value: 2 }] };
    return { changes: [], enabled: [], disabled: [] };
  };
  set(h, "moduleAccess", { mod: { read: false, edit: false }, on: { read: true, edit: false } });
  assert.match((await run(h, "settings_list", { module: "mod" })).error, /switched off reading the options of module: mod/);
  const listed = await run(h, "settings_list", { search: "a" });
  assert.deepEqual(listed.settings.map((s) => s.module), ["on"], "left out even if a bridge sent it");
  assert.deepEqual(Object.keys((await run(h, "settings_list", {})).modules), ["on"]);
  assert.match((await run(h, "settings_set", { module: "on", key: "a", value: 2 })).error, /switched off changing the options of module: on/);
  assert.ok(!(await run(h, "settings_set", { module: "on", key: "a", value: 2, dryRun: true })).error, "a preview only reads");
  assert.match((await run(h, "settings_set", { module: "mod", key: "b", value: 2, dryRun: true })).error, /reading the options of module: mod/);
  assert.match((await run(h, "modules_set", { disable: ["on"] })).error, /changing the options of module: on/);
  assert.doesNotMatch((await run(h, "modules_set", { enable: ["off"] })).error ?? "", /options of module/, "a module never limited follows the area");
  assert.ok(sent.includes("configure"));
});

test("undo of a settings change needs the module to be editable", async () => {
  const h = await setup();
  h.world.writer.history.save(h.world.writer.scope, { id: "20260101-0001", time: "t", tool: "settings_set", title: "x", status: "done", targets: [], config: { changes: [{ module: "mod", key: "b", before: 1, after: 2 }], enabled: [], disabled: [] } });
  set(h, "moduleAccess", { mod: { read: true, edit: false } });
  assert.match((await run(h, "undo", {})).error, /changing the options of module: mod/);
});

/* ---------- status ---------- */

test("status starts with the capabilities", async () => {
  const h = await setup();
  set(h, "areas", { files: false, macros: false });
  set(h, "reads", { console: false });
  set(h, "moduleAccess", { ...MODULE_PRESETS.readonly, on: { read: true, edit: true }, off: { read: false, edit: false } });
  const status = await run(h, "status");
  assert.equal(Object.keys(status)[0], "capabilities");
  const c = status.capabilities;
  assert.match(c.note, /Gamemaster.*change/);
  assert.equal(c.changes.allowed, true);
  assert.match(c.changes.check, /checked against what you read.*force: true/);
  assert.equal(c.areas.actors, "edit");
  assert.equal(c.areas.files, "read");
  assert.equal(c.areas.macros, "read");
  assert.equal(c.areas.console, "off");
  assert.equal(c.moduleOptions.default, "read");
  assert.deepEqual(c.moduleOptions.exceptions, { on: "edit", off: "off" });
  assert.equal(c.moduleOptions.counts.edit, 1);
  assert.equal(c.account.role, "GAMEMASTER");
  assert.ok(c.unavailable["sheet_*"]);
  assert.equal(c.tools.listed + c.tools.hidden, ALL_TOOLS.length);
  assert.equal(c.tools.listed, names(h).size);
  set(h, "allowEdits", false);
  const off = (await run(h, "status")).capabilities;
  assert.equal(off.changes.allowed, false);
  assert.equal(off.areas.actors, "read", "with changes off nothing reads as editable");
});

/* ---------- over MCP: the list, the notification, the call ---------- */

/** A bare JSON-RPC client: what goes over the wire, without a client library's own checks. */
async function wire(world) {
  const server = createServer(world);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const got = [];
  a.onmessage = (m) => got.push(m);
  await a.start();
  let id = 0;
  const ask = async (method, params = {}) => {
    const n = ++id;
    await a.send({ jsonrpc: "2.0", id: n, method, params });
    for (let i = 0; i < 200 && !got.some((m) => m.id === n); i++) await new Promise((r) => setTimeout(r, 5));
    const answer = got.find((m) => m.id === n);
    assert.ok(answer?.result, JSON.stringify(answer?.error));
    return answer.result;
  };
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  await a.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  return { ask, changes: () => got.filter((m) => m.method === "notifications/tools/list_changed").length, close: () => a.close() };
}

test("over MCP: list_changed when the window changes, hidden tools still answer with the refusal", async () => {
  const h = await setup();
  const mcp = await wire(h.world);
  const first = (await mcp.ask("tools/list")).tools.map((t) => t.name);
  assert.ok(first.includes("actor_get") && !first.includes("sheet_roll"));
  set(h, "reads", { actors: false });
  set(h, "areas", { actors: false });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(mcp.changes() >= 1, "the client was told");
  const second = (await mcp.ask("tools/list")).tools.map((t) => t.name);
  assert.ok(!second.includes("actor_get") && second.includes("status"));
  const before = mcp.changes();
  set(h, "reads", { actors: false }); // the same again: nothing to tell
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mcp.changes(), before);
  // not listed, called anyway: the SDK does not stand in the way, the permission check answers
  const refused = await mcp.ask("tools/call", { name: "actor_get", arguments: { actor: "a2" } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /switched off reading.*actors[\s\S]*Allowed now/);
  assert.ok(LIST_TTL_MS <= 60_000);
  await mcp.close();
});
