import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { permitted, areasOfTool } from "../src/permissions.mjs";
import { AREAS, EDIT_AREAS, PRESETS, presetStates } from "../../scripts/areas.mjs";
import { assertAllowed } from "../../scripts/admin.mjs";
import { TOOLS } from "../src/tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import { TRANSFER_TOOLS } from "../src/transfer-tools.mjs";
import { SETTINGS_TOOLS } from "../src/settings-tools.mjs";
import { SCENE_TOOLS } from "../src/scenes-tools.mjs";
import { CHAT_TOOLS } from "../src/chat-tools.mjs";
import { COMBAT_TOOLS } from "../src/combat-tools.mjs";
import { DOCUMENT_TOOLS } from "../src/documents-tools.mjs";
import { PACK_TOOLS } from "../src/packs-tools.mjs";
import { ADMIN_TOOLS } from "../src/admin-tools.mjs";
import { ACTION_TOOLS } from "../src/actions-tools.mjs";
import { MACRO_TOOLS } from "../src/macro-tools.mjs";
import { PLACEABLE_TOOLS } from "../src/placeables-tools.mjs";
import { TABLE_TOOLS } from "../src/table-tools.mjs";
import { SHEET_TOOLS } from "../src/sheet-tools.mjs";
import { CONSOLE_TOOLS } from "../src/console-tools.mjs";
import { DEVWATCH_TOOLS } from "../src/devwatch-tools.mjs";
import { EFFECT_TOOLS } from "../src/effects-tools.mjs";

const EVERY = [TOOLS, WRITE_TOOLS, TRANSFER_TOOLS, SETTINGS_TOOLS, SCENE_TOOLS, CHAT_TOOLS, COMBAT_TOOLS, DOCUMENT_TOOLS, PACK_TOOLS,
  ADMIN_TOOLS, ACTION_TOOLS, MACRO_TOOLS, PLACEABLE_TOOLS, TABLE_TOOLS, SHEET_TOOLS, CONSOLE_TOOLS, DEVWATCH_TOOLS, EFFECT_TOOLS].flat();
const tool = (name) => EVERY.find((t) => t.name === name);

/** A world with these areas unreadable (and so not editable either). */
async function limited(...hidden) {
  const h = await setup();
  const off = Object.fromEntries(hidden.map((a) => [a, false]));
  h.state.settings.push({ key: "moinens-mcp.reads", value: JSON.stringify(off) }, { key: "moinens-mcp.areas", value: JSON.stringify(off) });
  h.run = async (name, args = {}) => {
    const result = await callTool(h.world, tool(name), args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return h;
}

test("every tool has an area", () => {
  assert.deepEqual(EVERY.filter((t) => areasOfTool(t.name) === null).map((t) => t.name), []);
});

test("direct tools refuse an unreadable area", async () => {
  const h = await limited("actors", "journals", "settings", "macros", "files");
  for (const [name, args] of [
    ["actor_search", {}], ["actor_get", { actor: "a2" }], ["journal_search", {}], ["journal_get", { journal: "j1" }],
    ["macro_get", { macro: "m1" }], ["macro_list", {}], ["modules_list", {}], ["files_list", {}], ["world_pull", {}],
    ["get", { uuid: "Actor.a1" }], ["get", { uuid: "Actor.a1.Item.i1" }], ["get", { type: "JournalEntry", id: "j1" }],
    ["search", { types: ["Actor"] }], ["list_folder", { type: "Actor" }], ["describe", { type: "Item" }], ["schema", { type: "Actor" }],
    ["journal_update", { journal: "j1", name: "x", dryRun: true }],
  ]) {
    assert.match((await h.run(name, args)).error ?? "", /switched off reading/, `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(h.socket().writes.length, 0);
});

test("generic reads leave switched off documents out", async () => {
  const h = await limited("actors", "macros", "settings");
  const found = await h.run("search", {});
  assert.deepEqual([...new Set(found.items.map((r) => r.document))], ["JournalEntry"]);
  const status = await h.run("status");
  assert.equal(status.counts.Actor, 0);
  assert.equal(status.counts.Folder, 0);
  assert.equal(status.modules, undefined);
  assert.deepEqual(status.readingSwitchedOff, ["actors", "settings", "macros"]);
  assert.ok((await h.run("journal_get", { journal: "j1" })).content);
  assert.match((await h.run("list_folder", { type: "Actor" })).error, /actors/);
});

test("compendiums need their own area and the one of their type", async () => {
  let h = await limited("compendiums");
  assert.match((await h.run("get", { uuid: "Compendium.on.things.Item.c1" })).error, /compendiums/);
  assert.match((await h.run("list_packs")).error, /compendiums/);
  h = await limited("actors");
  assert.match((await h.run("get", { pack: "on.things", id: "c1" })).error, /actors/);
  assert.ok(!JSON.stringify(await h.run("search", { includePacks: true })).includes("Rope"));
});

test("editing implies reading", async () => {
  const h = await setup();
  h.state.settings.push({ key: "moinens-mcp.reads", value: JSON.stringify({ actors: false }) });
  // the edit box of actors was never saved, so it is on
  assert.ok((await h.call("actor_search")).items);
});

test("files: edits and tools nobody mapped fail closed", async () => {
  const h = await setup();
  h.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({ files: false }) });
  const run = async (name, args) => (await callTool(h.world, tool(name), args)).content[0].text;
  assert.match(await run("files_mkdir", { path: "x" }), /switched off changes in this area: files/);
  assert.match(await run("files_upload", { from: "a", to: "b" }), /switched off changes in this area: files/);
  let ran = 0;
  await assert.rejects(permitted(h.world, { name: "teleport", write: true, run: () => ran++ }, {}), /no area/);
  await permitted(h.world, { name: "peek", run: () => ran++ }, {});
  h.state.settings.push({ key: "moinens-mcp.reads", value: JSON.stringify({ console: false }) });
  await assert.rejects(permitted(h.world, { name: "peek", run: () => ran++ }, {}), /reading is limited/);
  assert.equal(ran, 1);
});

test("history hides changes of unreadable documents", async () => {
  const h = await setup();
  assert.ok((await h.call("journal_create", { name: "Secret plan" })).ok);
  assert.equal((await h.call("history")).changes.length, 1);
  h.state.settings.push({ key: "moinens-mcp.reads", value: '{"journals":false}' }, { key: "moinens-mcp.areas", value: '{"journals":false}' });
  assert.deepEqual((await h.call("history")).changes, []);
  assert.match((await h.call("undo", {})).error, /switched off reading/);
});

test("presets are consistent, only full switches macro edits on", () => {
  for (const [id, p] of Object.entries(PRESETS)) {
    assert.ok(p.edit.every((a) => EDIT_AREAS.includes(a) && p.read.includes(a)), id);
    assert.equal(presetStates(id).areas.macros, id === "full", id);
    assert.deepEqual(Object.keys(presetStates(id).reads), AREAS);
  }
});

test("undo checks the areas of the change it really takes back", async () => {
  const h = await limited("actors");
  const entry = (id, tool, more) => h.world.writer.history.save(h.world.writer.scope, { id, time: id, tool, title: tool, status: "done", targets: [], ...more });
  // the older change can be undone and belongs to the switched off area; the newer ones cannot be undone
  entry("20260101-0001", "actor_update", { custom: { undo: { kind: "combat_flags" } } });
  entry("20260101-0002", "table_ping", { custom: { undo: null } });
  entry("20260101-0003", "table_ping", { status: "unknown" });
  for (const args of [{}, { dryRun: true }]) assert.match((await h.run("undo", args)).error ?? "", /switched off reading in this area: actors/);
});

test("copying from a compendium needs the compendiums and the type of the source", async () => {
  const from = "Compendium.on.things.Item.c1";
  const calls = [["actor_import", { from: "Compendium.on.things.Actor.c1" }], ["actor_items", { actor: "a2", add: [{ from }] }], ["actor_create", { name: "N", type: "npc", items: [{ from }] }]];
  const h = await limited("compendiums");
  for (const [name, args] of calls) assert.match((await h.run(name, { ...args, dryRun: true })).error ?? "", /switched off reading in this area: compendiums/, name);
  assert.equal(h.socket().writes.length, 0);

  let off = { compendiums: false };
  const before = globalThis.game;
  globalThis.game = { settings: { get: (_m, key) => (key === "allowEdits" ? true : key === "reads" ? off : {}) } };
  // editing implies reading, so compendium edits are off too: importing must not need them
  globalThis.game.settings.get = (_m, key) => (key === "allowEdits" ? true : key === "reads" ? off : { compendiums: false });
  try {
    const request = { requestId: "r", ops: [{ action: "create", type: "Actor", from: "Compendium.on.things.Actor.c1", data: {} }] };
    for (const data of [request, { ...request, dryRun: true }]) assert.throws(() => assertAllowed(data), /reading in this area: compendiums/);
    off = {};
    assertAllowed(request);
  } finally {
    globalThis.game = before;
  }
});
