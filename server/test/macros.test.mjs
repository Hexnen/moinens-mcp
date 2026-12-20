import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { MACRO_TOOLS } from "../src/macro-tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import * as admin from "../../scripts/admin.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import { codeProblem, MAX_CODE } from "../../scripts/guard.mjs";

let settings, dialog, macros, h;

/** The real bridge (guardCalls and all) on a stand-in Foundry, behind the real engine and tools. */
beforeEach(async () => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: { macros: true } };
  h = await setup();
  dialog = { answer: "yes", shown: [], during: null };
  const stored = h.state.macros;
  const wrap = (d) => d && {
    ...structuredClone(d), id: d._id,
    toObject: () => structuredClone(d),
    async update(data) { Object.assign(d, data); },
    async delete() { stored.splice(stored.indexOf(d), 1); },
  };
  class Macro {
    static async create(data) { stored.push({ ...structuredClone(data), ownership: { ...data.ownership, gm: 3 } }); return data; }
  }
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.game = {
    user: { isGM: true }, world: { id: "w" }, folders: new Map(),
    users: [{ id: "p1", name: "Ola", isGM: false }],
    macros: { get: (id) => wrap(stored.find((d) => d._id === id)) },
    modules: { get: () => ({ version: "1" }) },
    i18n: { lang: "pl", localize: (k) => k },
    settings: { get: (_m, k) => settings[k], set: async (_m, k, v) => { settings[k] = v; } },
  };
  globalThis.getDocumentClass = () => Macro;
  globalThis.foundry = {
    utils: { escapeHTML: (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;") },
    applications: {
      instances: new Map(),
      api: { DialogV2: { wait: async (o) => { dialog.shown.push(o.content); dialog.during?.(); return dialog.answer; } } },
    },
  };
  const bridge = admin.guardCalls(createBridge({ silentUnlessActing: async () => {}, confirm: async () => true }));
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    try {
      return structuredClone(await bridge(structuredClone(data), { user: { id: "u", name: "MCP", role: 3 }, timeout: 10_000 }));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  macros = stored;
});

async function call(name, args = {}) {
  const tool = [...MACRO_TOOLS, ...WRITE_TOOLS].find((t) => t.name === name);
  const result = await callTool(h.world, tool, args);
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}
/** the fake socket has no broadcasts: reload the cache as a real change would */
const resync = () => h.world.docs.set("Macro", new Map(macros.map((m) => [m._id, structuredClone(m)])));
const CODE = 'const a = "<img src=x onerror=1>";\r\nui.notifications.info(a);';

test("off by default: nothing is shown and nothing is written", async () => {
  settings.areas = {};
  assert.equal(admin.areaStates().macros, false);
  assert.equal(admin.areaStates().chat, true);
  for (const type of ["script", "chat"]) {
    assert.match((await call("macro_create", { name: "X", type, command: "1" })).error, /switched off.*macros/);
  }
  assert.match((await call("macro_delete", { macro: "m1" })).error, /switched off.*macros/);
  assert.equal(macros.length, 1);
  assert.equal(dialog.shown.length, 0);
});

test("create: whole escaped code is confirmed, no player owns it", async () => {
  const out = await call("macro_create", { name: "<b>Hi</b>", command: CODE });
  assert.ok(out.ok && out.undoId, JSON.stringify(out));
  const made = macros.at(-1);
  assert.equal(made.command, CODE.replace("\r\n", "\n"));
  assert.equal(made.ownership.default, 0);
  assert.equal(made.ownership.p1, undefined);
  const [html] = dialog.shown;
  assert.ok(html.includes("&lt;img src=x onerror=1&gt;") && html.includes("ui.notifications.info(a);"));
  assert.ok(!html.includes("<img") && !html.includes("<b>Hi"));
  assert.match(html, /<pre style="max-height:40vh;[^"]*overflow:auto/);
  assert.equal(h.socket().writes.length, 0);
});

test("refused in the dialog, or stopped while it is open: nothing is written", async () => {
  dialog.answer = "no";
  assert.match((await call("macro_create", { name: "X", type: "chat", command: "/r 1d6" })).error, /not confirmed/);
  dialog.answer = null; // closed or timed out
  assert.match((await call("macro_delete", { macro: "m1" })).error, /not confirmed/);
  dialog.answer = "yes";
  dialog.during = () => { settings.allowEdits = false; };
  assert.match((await call("macro_create", { name: "X", command: "1" })).error, /switched off/);
  settings.allowEdits = true;
  dialog.during = () => { settings.areas = {}; };
  assert.match((await call("macro_create", { name: "X", command: "1" })).error, /macros/);
  assert.equal(macros.length, 1);
});

test("code that cannot be shown faithfully is refused before any dialog", async () => {
  assert.match((await call("macro_create", { name: "X", command: "x".repeat(MAX_CODE + 1) })).error, /too long/);
  assert.match((await call("macro_create", { name: "X", command: "\n".repeat(700) })).error, /too long/);
  for (const bad of ["a\u202Eb", "a\u200Bb", "a\u2028b", "a\u0000", "a\u3164", "a\uFE0F"]) assert.match(String(codeProblem(bad)), /invisible/, JSON.stringify(bad));
  assert.equal(codeProblem("\tzażółć \u26A0\uFE0F\n"), null);
  assert.match((await call("macro_create", { name: "a\u202Eb", command: "1" })).error, /invisible/);
  assert.equal(dialog.shown.length, 0);
});

test("update and undo show the code; undo needs the dialog again and respects later edits", async () => {
  const made = await call("macro_create", { name: "M", command: "one()" });
  resync();
  const done = await call("macro_update", { macro: "M", command: "two()" });
  assert.ok(done.undoId, JSON.stringify(done));
  assert.ok(dialog.shown.at(-1).includes("two()") && dialog.shown.at(-1).includes("one()"));
  const mine = () => macros.find((m) => m._id === made.id);
  dialog.answer = "no";
  assert.match((await call("undo", { id: done.undoId })).error, /not confirmed/);
  assert.equal(mine().command, "two()");
  dialog.answer = "yes";
  mine().command = "by hand";
  assert.match((await call("undo", { id: done.undoId })).error, /changed/);
  mine().command = "two()";
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(mine().command, "one()");
  assert.ok(dialog.shown.at(-1).includes("one()"));
});

test("delete and its undo; undo of a creation", async () => {
  Object.assign(macros[0], { command: "old()", type: "script", ownership: { default: 1 } });
  resync();
  const gone = await call("macro_delete", { macro: "m1" });
  assert.equal(macros.length, 0, JSON.stringify(gone));
  assert.equal((await call("undo", { id: gone.undoId })).ok, true);
  assert.equal(macros[0].command, "old()");
  assert.match(dialog.shown.at(-1), /wszyscy/);
  resync();
  const made = await call("macro_create", { name: "N", command: "n()" });
  assert.equal((await call("undo", { id: made.undoId })).ok, true);
  assert.equal(macros.length, 1);
  assert.equal(dialog.shown.length, 4);
});

test("a change made while the dialog is open wins", async () => {
  Object.assign(macros[0], { command: "old()", type: "script" });
  resync();
  dialog.during = () => { macros[0].command = "someone else"; };
  assert.match((await call("macro_update", { macro: "m1", command: "new()" })).error, /changed while/);
  assert.equal(macros[0].command, "someone else");
});

test("hidden secrets, dry runs and the other write paths", async () => {
  assert.match((await call("macro_update", { macro: "m1", command: "new()" })).error, /credential/);
  assert.doesNotMatch(JSON.stringify(await call("macro_get", { macro: "m1" })), /very-private/);
  const dry = await call("macro_create", { name: "D", command: "d()", dryRun: true });
  assert.equal(dry.nothingWritten, true, JSON.stringify(dry));
  assert.equal(dialog.shown.length, 0);
  h.socket().gmTab = false;
  h.world.query = async () => { throw Object.assign(new Error("no answer"), { code: "no-answer" }); };
  assert.match((await call("macro_create", { name: "X", command: "1" })).error, /browser/);
  for (const op of [{ type: "Macro", action: "create", id: "z", data: { name: "z" } }, { type: "Macro", action: "delete", id: "m1" }]) {
    await assert.rejects(h.world.writer.run({ tool: "t", ops: [op] }), /macro_create/);
  }
  assert.equal(h.socket().writes.length, 0);
  assert.equal(macros.length, 1);
});
