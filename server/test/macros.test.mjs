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
  const shelves = h.state.folders;
  const shelf = (f) => f && { ...structuredClone(f), id: f._id, async delete() { shelves.splice(shelves.indexOf(f), 1); } };
  class Folder {
    static async create(data) { shelves.push(structuredClone(data)); return data; }
  }
  class Macro {
    static async create(data) { stored.push({ ...structuredClone(data), ownership: { ...data.ownership, gm: 3 } }); return data; }
  }
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const user = {
    id: "gm1", isGM: true, hotbar: {},
    hasPermission: () => true,
    async assignHotbarMacro(macro, slot) {
      if (macro) this.hotbar = { ...this.hotbar, [slot]: macro.id };
      else delete this.hotbar[slot];
      return this;
    },
  };
  globalThis.game = {
    user, world: { id: "w" }, folders: { get: (id) => shelf(shelves.find((f) => f._id === id)), [Symbol.iterator]: () => shelves.map(shelf)[Symbol.iterator]() },
    users: [{ id: "p1", name: "Ola", isGM: false }],
    macros: { get: (id) => wrap(stored.find((d) => d._id === id)), [Symbol.iterator]: () => stored.map(wrap)[Symbol.iterator]() },
    modules: { get: () => ({ version: "1" }) },
    i18n: { lang: "pl", localize: (k) => k },
    settings: { get: (_m, k) => settings[k], set: async (_m, k, v) => { settings[k] = v; } },
  };
  globalThis.getDocumentClass = (name) => (name === "Folder" ? Folder : Macro);
  const files = { data: ["icons-mine/a.webp", "icons-mine/notes.txt"], public: ["icons/svg/d20.svg"] };
  globalThis.foundry = {
    utils: { escapeHTML: (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;") },
    applications: {
      apps: { FilePicker: { implementation: { browse: async (source, dir) => ({ files: files[source].filter((f) => f.startsWith(`${dir}/`)) }) } } },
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
const resync = () => {
  h.world.docs.set("Macro", new Map(macros.map((m) => [m._id, structuredClone(m)])));
  h.world.docs.set("Folder", new Map(h.state.folders.map((f) => [f._id, structuredClone(f)])));
};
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

const slots = () => globalThis.game.user.hotbar;

test("img: existing local and core icons only, shown in the dialog, restored by undo", async () => {
  for (const img of ["https://evil.example/a.png", "//evil.example/a.png", "data:image/png;base64,AA", "icons-mine/missing.webp", "icons-mine/notes.txt", "../a.png"]) {
    assert.match((await call("macro_create", { name: "X", command: "1", img })).error, /img/, img);
  }
  assert.equal(dialog.shown.length, 0);
  const made = await call("macro_create", { name: "I", command: "i()", img: "/icons/svg/d20.svg" });
  assert.ok(made.ok, JSON.stringify(made));
  assert.equal(macros.at(-1).img, "icons/svg/d20.svg");
  assert.match(dialog.shown.at(-1), /Ikona: icons\/svg\/d20\.svg/);
  resync();
  const done = await call("macro_update", { macro: "I", img: "icons-mine/a.webp" });
  assert.ok(done.undoId, JSON.stringify(done));
  assert.equal(macros.at(-1).img, "icons-mine/a.webp");
  assert.match((await call("undo", { id: made.undoId })).error, /changed/);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(macros.at(-1).img, "icons/svg/d20.svg");
});

test("hotbar: first free slot, no silent overwrite, remove, undo, dry run", async () => {
  Object.assign(macros[0], { command: "old()", type: "script" });
  resync();
  const made = await call("macro_create", { name: "N", command: "n()" });
  resync();
  const asked = dialog.shown.length;
  const dry = await call("macro_hotbar", { macro: "N", dryRun: true });
  assert.equal(dry.slot, 1, JSON.stringify(dry));
  assert.deepEqual(slots(), {});
  assert.equal(dialog.shown.length, asked);
  slots()[1] = "m1";
  assert.match((await call("macro_hotbar", { macro: "N", slot: 1 })).error, /slot 1 holds .*m1.*replace/);
  assert.match((await call("macro_hotbar", { macro: "N", slot: 51 })).error, /./);
  const added = await call("macro_hotbar", { macro: "N" });
  assert.equal(added.slot, 2, JSON.stringify(added));
  assert.equal(slots()[2], made.id);
  assert.match((await call("macro_hotbar", { macro: "N" })).note, /already/);
  const over = await call("macro_hotbar", { macro: "N", slot: 1, replace: true });
  assert.equal(over.replaced.id, "m1", JSON.stringify(over));
  assert.equal((await call("undo", { id: over.undoId })).ok, true);
  assert.deepEqual(slots(), { 1: "m1", 2: made.id });
  const gone = await call("macro_hotbar", { action: "remove", macro: "N" });
  assert.deepEqual(slots(), { 1: "m1" }, JSON.stringify(gone));
  slots()[2] = "m1";
  assert.match((await call("undo", { id: gone.undoId })).error, /changed since/);
  delete slots()[2];
  globalThis.game.user.id = "gm2";
  assert.match((await call("undo", { id: gone.undoId })).error, /another Gamemaster/);
  globalThis.game.user.id = "gm1";
  assert.equal((await call("undo", { id: gone.undoId })).ok, true);
  assert.equal(slots()[2], made.id);
  dialog.answer = "no";
  assert.match((await call("macro_hotbar", { action: "remove", slot: 1 })).error, /not confirmed/);
  dialog.answer = "yes";
  dialog.during = () => { slots()[3] = "m1"; };
  assert.match((await call("macro_hotbar", { macro: "N", slot: 3 })).error, /changed while/);
  assert.equal(slots()[3], "m1");
});

test("create with hotbar: one dialog, undo frees the slot and gives the replaced one back", async () => {
  slots()[4] = "m1";
  assert.match((await call("macro_create", { name: "H", command: "h()", slot: 4 })).error, /slot 4 holds/);
  assert.equal(macros.length, 1);
  const made = await call("macro_create", { name: "H", command: "h()", slot: 4, replace: true });
  assert.equal(made.slot, 4, JSON.stringify(made));
  assert.equal(dialog.shown.length, 1);
  assert.match(dialog.shown[0], /slot <strong>4<\/strong> \(zast/);
  assert.equal(slots()[4], made.id);
  slots()[7] = made.id;
  Object.assign(macros[0], { command: "old()", type: "script" });
  resync();
  assert.equal((await call("undo", { id: made.undoId })).ok, true);
  assert.deepEqual(slots(), { 4: "m1" });
  assert.equal(macros.length, 1);
});

test("hotbar needs the macros area", async () => {
  settings.areas = {};
  assert.match((await call("macro_hotbar", { action: "remove", slot: 1 })).error, /switched off.*macros/);
});

test("update of an existing macro: icon and hotbar in one dialog, undo restores both", async () => {
  Object.assign(macros[0], { command: "old()", type: "script", img: "icons/svg/d20.svg" });
  resync();
  slots()[1] = "other";
  assert.match((await call("macro_update", { macro: "m1", img: "icons-mine/a.webp", slot: 1 })).error, /slot 1 holds/);
  assert.match((await call("macro_update", { macro: "m1", hotbar: false, slot: 2 })).error, /hotbar: false/);
  const dry = await call("macro_update", { macro: "m1", img: "icons-mine/a.webp", hotbar: true, dryRun: true });
  assert.deepEqual(dry.img, { current: "icons/svg/d20.svg", new: "icons-mine/a.webp" }, JSON.stringify(dry));
  assert.equal(dry.slot, 2);
  assert.equal(dialog.shown.length, 0);
  const done = await call("macro_update", { macro: "m1", img: "icons-mine/a.webp", slot: 1, replace: true });
  assert.ok(done.undoId, JSON.stringify(done));
  assert.equal(done.slot, 1);
  assert.equal(done.replaced.id, "other");
  assert.equal(dialog.shown.length, 1);
  assert.ok(dialog.shown[0].includes("icons-mine/a.webp") && /slot <strong>1<\/strong>/.test(dialog.shown[0]));
  assert.equal(macros[0].img, "icons-mine/a.webp");
  assert.equal(slots()[1], "m1");
  // moved since, or another Gamemaster: neither half is undone
  slots()[1] = "third";
  assert.match((await call("undo", { id: done.undoId })).error, /changed since/);
  slots()[1] = "m1";
  globalThis.game.user.id = "gm2";
  assert.match((await call("undo", { id: done.undoId })).error, /another Gamemaster/);
  globalThis.game.user.id = "gm1";
  assert.equal(macros[0].img, "icons-mine/a.webp");
  macros.push({ _id: "other", name: "O", type: "script", command: "o()" });
  resync();
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(dialog.shown.length, 2);
  assert.equal(macros[0].img, "icons/svg/d20.svg");
  assert.deepEqual(slots(), { 1: "other" });
});

test("update with only the hotbar: one dialog, undo frees the slot; already there does nothing", async () => {
  Object.assign(macros[0], { command: "old()", type: "script" });
  resync();
  const done = await call("macro_update", { macro: "m1", hotbar: true });
  assert.equal(done.slot, 1, JSON.stringify(done));
  assert.equal(dialog.shown.length, 1);
  assert.match((await call("macro_update", { macro: "m1", hotbar: true })).note, /already in hotbar slot 1/);
  assert.equal(dialog.shown.length, 1);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual(slots(), {});
});

test("list: icon and the hotbar slots of Gamemaster accounts, kept current", async () => {
  macros[0].img = "icons/svg/d20.svg";
  resync();
  h.world.apply({ type: "User", action: "update", operation: { recursive: false }, result: [{ _id: "gm", hotbar: { 7: "m1", 3: "m1", 4: "x" } }] });
  h.world.apply({ type: "User", action: "create", operation: {}, result: [{ _id: "pl", name: "Ola", role: 1, hotbar: { 1: "m1" } }] });
  const [row] = (await call("macro_list")).macros;
  assert.equal(row.img, "icons/svg/d20.svg");
  assert.deepEqual(row.hotbar, [{ user: "GM", slot: 3 }, { user: "GM", slot: 7 }]);
  h.world.apply({ type: "User", action: "update", operation: { recursive: false }, result: [{ _id: "gm", hotbar: {} }] });
  assert.deepEqual((await call("macro_list")).macros[0].hotbar, []);
});

const macroFolders = () => h.state.folders.filter((f) => f.type === "Macro");
const QUAKE = "efekty mapy/trzęsienie ziemi";

test("folder on create: missing parents are made after the dialog; undo removes them; lists show the path", async () => {
  const dry = await call("macro_create", { name: "Q", command: "q()", folder: QUAKE, dryRun: true });
  assert.deepEqual(dry.createFolders, ["efekty mapy", QUAKE], JSON.stringify(dry));
  dialog.answer = "no";
  assert.match((await call("macro_create", { name: "Q", command: "q()", folder: QUAKE })).error, /not confirmed/);
  assert.equal(macroFolders().length, 0);
  dialog.answer = "yes";
  const made = await call("macro_create", { name: "Q", command: "q()", folder: `${QUAKE}/` });
  assert.equal(made.folder, QUAKE, JSON.stringify(made));
  assert.match(dialog.shown.at(-1), /trzęsienie ziemi/);
  const [top, sub] = macroFolders();
  assert.equal(sub.folder, top._id);
  assert.equal(macros.at(-1).folder, sub._id);
  resync();
  assert.equal((await call("macro_get", { macro: "Q" })).folder, QUAKE);
  assert.equal((await call("macro_list", { search: "Q" })).macros[0].folder, QUAKE);
  const again = await call("macro_create", { name: "R", command: "r()", folder: "trzęsienie ziemi" });
  assert.equal(again.folder, QUAKE, JSON.stringify(again));
  assert.equal(macroFolders().length, 2);
  assert.equal((await call("undo", { id: made.undoId })).ok, true);
  assert.equal(macroFolders().length, 2, "still holds R");
  assert.equal((await call("undo", { id: again.undoId })).ok, true);
  assert.equal(macros.length, 1);
});

test("folder on update: move, move to root, undo drops the folders made", async () => {
  Object.assign(macros[0], { command: "old()", type: "script" });
  resync();
  const moved = await call("macro_update", { macro: "m1", folder: QUAKE });
  assert.equal(moved.folder, QUAKE, JSON.stringify(moved));
  assert.equal(macros[0].folder, macroFolders()[1]._id);
  resync();
  assert.match((await call("macro_update", { macro: "m1", folder: QUAKE })).note, /nothing/);
  const out = await call("macro_update", { macro: "m1", folder: "" });
  assert.equal(macros[0].folder, null, JSON.stringify(out));
  assert.equal((await call("undo", { id: out.undoId })).ok, true);
  assert.equal(macros[0].folder, macroFolders()[1]._id);
  assert.equal((await call("undo", { id: moved.undoId })).ok, true);
  assert.equal(macros[0].folder, null);
  assert.equal(macroFolders().length, 0);
});

test("several macros move with one dialog and back", async () => {
  await call("macro_create", { name: "B", command: "b()" });
  resync();
  dialog.shown.length = 0;
  const args = { macros: ["m1", "B"], folder: QUAKE };
  assert.equal((await call("macro_update", { ...args, dryRun: true })).createFolders.length, 2);
  assert.match((await call("macro_update", { ...args, command: "x" })).error, /only moves/);
  assert.equal(dialog.shown.length, 0);
  const done = await call("macro_update", args);
  assert.deepEqual(done.moved, ["Macro", "B"], JSON.stringify(done));
  assert.equal(dialog.shown.length, 1);
  assert.ok(macros.every((m) => m.folder === macroFolders()[1]._id));
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.ok(macros.every((m) => !m.folder));
  assert.equal(macroFolders().length, 0);
});

test("folders need the macros permission", async () => {
  settings.areas = {};
  assert.match((await call("macro_update", { macros: ["m1"], folder: "X" })).error, /switched off.*macros/);
  assert.equal(macroFolders().length, 0);
});
