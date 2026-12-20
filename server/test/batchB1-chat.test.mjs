import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { CHAT_TOOLS } from "../src/chat-tools.mjs";
import { CHAT_MORE_TOOLS } from "../src/chat-more-tools.mjs";
import * as chat from "../../scripts/chat.mjs";
import * as edit from "../../scripts/chat-edit.mjs";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };

async function make() {
  const h = await setup();
  const state = { dialogs: [], answer: true, deleteAll: 0, created: [] };
  const user = (id, name, role) => ({ id, name, role, active: true, isGM: role >= 3 });
  h.world.users.set("mcp", user("mcp", "MCP", 3));
  h.world.users.set("p1", user("p1", "Ola", 1));
  h.world.users.set("gm", user("gm", "Game Master", 4));
  h.world.info.userId = "mcp";
  h.world.config.filesDir = mkdtempSync(join(tmpdir(), "mm-files-"));

  const store = new Map();
  const wrap = (data) => {
    const m = {
      ...data, id: data._id, _source: { author: data.author },
      get author() { return game.users.get(data.author); },
      toObject: () => structuredClone(data),
      async update(changes) { Object.assign(data, changes); Object.assign(m, changes); },
    };
    return m;
  };
  const add = (id, more = {}) => {
    const data = { _id: id, author: "p1", timestamp: 1000, style: 1, content: `<p>${id}</p>`, flavor: "", whisper: [], rolls: [], speaker: {}, ...more };
    store.set(id, wrap(data));
    h.world.docs.get("ChatMessage").set(id, structuredClone(data));
    return store.get(id);
  };
  class Roll { static validate(f) { return !/zz/.test(f); } }
  class ChatMessage {
    static getSpeaker({ actor }) { return { actor: actor.id, alias: actor.name }; }
    static async create(data) { const m = add(`n${++state.created.length}`, data); return m; }
    static async deleteDocuments(ids, { deleteAll } = {}) {
      if (deleteAll) { state.deleteAll++; store.clear(); return; }
      for (const id of ids) store.delete(id);
    }
    static async createDocuments(list, options) { state.keepId = options?.keepId; for (const d of list) { store.set(d._id, wrap(d)); } }
  }
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s).replace(/[&<>"']/g, (c) => entities[c]) }, dice: { Roll } };
  globalThis.CONST = { CHAT_MESSAGE_STYLES: { OTHER: 0, OOC: 1, IC: 2, EMOTE: 3 } };
  globalThis.CONFIG = { sounds: { dice: "dice.wav" } };
  globalThis.getDocumentClass = () => ChatMessage;
  globalThis.fromUuidSync = (uuid) => (uuid === "Actor.abc123" ? { name: "Guard" } : null);
  const messages = { get: (id) => store.get(id), get size() { return store.size; }, values: () => store.values() };
  globalThis.game = { i18n: { lang: "en", has: () => false }, settings: { get: () => true }, users: new Map(h.world.users), actors: new Map([["a2", { id: "a2", name: "Guard" }]]), messages };
  game.users.get = (id) => h.world.users.get(id);

  h.socket().gmTab = true;
  const handlers = { ...chat.writes, ...edit.writes };
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: h.world.users.get("mcp"), inTime() {}, confirm: async (title, rows, _ms, meta) => { state.dialogs.push({ title, rows: rows.join(""), meta }); return state.answer; } };
    try {
      return structuredClone(await handlers[data.kind](structuredClone(data), ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = [...CHAT_TOOLS, ...CHAT_MORE_TOOLS].find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { h, state, call, add, store };
}

test("chat_send html: links, inline rolls and images are shown to the Gamemaster, scripts refused", async () => {
  const { call, state, store } = await make();
  const html = '<p>Look: @UUID[Actor.abc123]{the guard} and [[/r 2d6+1]] <img src="worlds/x/a.webp"></p>';
  const dry = await call("chat_send", { html, dryRun: true });
  assert.equal(dry.nothingWritten, true);
  assert.deepEqual(dry.rich.rolls, ["2d6+1"]);
  assert.equal(dry.rich.links[0].name, "Guard");
  assert.equal(state.dialogs.length, 0);
  const done = await call("chat_send", { html });
  assert.equal(done.ok, true);
  assert.match(state.dialogs[0].rows, /Guard/);
  assert.match(state.dialogs[0].rows, /Inline roll/);
  assert.equal(store.size, 1);
  assert.match((await call("chat_send", { html: "<script>1</script>" })).error, /not allowed/);
  assert.match((await call("chat_send", { html: '<img src="https://x.y/a.png">' })).error, /not a file of this server/);
  assert.match((await call("chat_send", { html: "[[/r 1000d6]]" })).error, /not a usable dice formula|1000d6/);
  assert.match((await call("chat_send", { html: "<p>a</p>", text: "b" })).error, /text or html/);
  assert.match((await call("chat_send", {})).error, /text or html/);
});

test("chat_edit shows old and new text, applies, and undo restores", async () => {
  const { call, state, add } = await make();
  const m = add("m1", { content: "<p>Old words</p>", flavor: "old" });
  const dry = await call("chat_edit", { id: "m1", text: "New <b>words</b>", dryRun: true });
  assert.equal(dry.content.before, "Old words");
  assert.equal(dry.content.after, "New <b>words</b>");
  assert.equal(m.content, "<p>Old words</p>");
  state.answer = false;
  assert.match((await call("chat_edit", { id: "m1", text: "x" })).error, /not confirmed/);
  assert.equal(m.content, "<p>Old words</p>");
  state.answer = true;
  const done = await call("chat_edit", { id: "m1", html: "<p>Better <em>words</em></p>", flavor: "" });
  assert.equal(m.content, "<p>Better <em>words</em></p>");
  assert.equal(m.flavor, "");
  assert.match(state.dialogs.at(-1).rows, /Old words[\s\S]*Better words/);
  assert.equal(state.dialogs.at(-1).meta.undo, true);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(m.content, "<p>Old words</p>");
  assert.equal(m.flavor, "old");
});

test("chat_edit refuses what it cannot see, empty requests and a changed message on undo", async () => {
  const { call, add, store } = await make();
  add("secret", { whisper: ["gm"], author: "gm" });
  add("m1");
  assert.match((await call("chat_edit", { id: "secret", text: "x" })).error, /no visible/);
  assert.match((await call("chat_edit", { id: "m1" })).error, /give text, html or flavor/);
  assert.match((await call("chat_edit", { id: "m1", text: "x", html: "<p>y</p>" })).error, /not both/);
  assert.match((await call("chat_edit", { id: "m1", html: "<script>x</script>" })).error, /not allowed/);
  const done = await call("chat_edit", { id: "m1", text: "changed" });
  await store.get("m1").update({ content: "<p>someone else</p>" });
  assert.match((await call("undo", { id: done.undoId })).error, /somebody changed/);
  assert.equal((await call("undo", { id: done.undoId, force: true })).ok, true);
});

test("chat_delete lists every message, deletes, and undo brings them back", async () => {
  const { call, state, add, store } = await make();
  add("a", { content: "<p>first</p>" });
  add("b", { content: "<p>second</p>", whisper: ["gm"], author: "gm" });
  add("c");
  const dry = await call("chat_delete", { ids: ["a", "c"], dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(store.size, 3);
  const done = await call("chat_delete", { ids: ["a", "c"] });
  assert.deepEqual([...store.keys()], ["b"]);
  assert.match(state.dialogs.at(-1).rows, /first/);
  assert.equal(state.dialogs.at(-1).meta.players, true);
  const back = await call("undo", { id: done.undoId });
  assert.equal(back.ok, true);
  assert.deepEqual([...store.keys()].sort(), ["a", "b", "c"]);
  assert.equal(state.keepId, true);
  assert.match((await call("chat_delete", { ids: ["nope"] })).error, /no visible/);
});

test("chat_clear says how many, is refused without a click, and cannot be undone", async () => {
  const { call, state, add, store } = await make();
  for (const id of ["a", "b", "c"]) add(id, { timestamp: id === "c" ? 9000 : 1000 });
  const dry = await call("chat_clear", { dryRun: true });
  assert.equal(dry.messages, 3);
  assert.equal(dry.cannotBeUndone, true);
  state.answer = false;
  assert.match((await call("chat_clear", {})).error, /not confirmed/);
  assert.equal(store.size, 3);
  state.answer = true;
  const old = await call("chat_clear", { before: new Date(5000).toISOString() });
  assert.equal(old.deleted, 2);
  assert.deepEqual([...store.keys()], ["c"]);
  assert.equal(old.undoId, undefined);
  assert.match(old.note, /cannot be undone/);
  const all = await call("chat_clear");
  assert.equal(all.deleted, 1);
  assert.equal(state.deleteAll, 1);
  assert.match(state.dialogs.at(-1).rows, /for good/);
  assert.equal(state.dialogs.at(-1).meta.undo, false);
  assert.equal(state.dialogs.at(-1).meta.danger, true);
  assert.equal((await call("chat_clear", {})).note, "there is nothing to clear");
  assert.match((await call("chat_clear", { before: "yesterday" })).error, /not a date/);
});

test("a message that appears while the dialog is open stops chat_clear", async () => {
  const { call, state, add, store } = await make();
  add("a");
  state.answer = true;
  const original = state.dialogs;
  let once = true;
  state.dialogs = new Proxy(original, { get(t, k) { if (k === "push" && once) { once = false; return (...a) => { add("late"); return t.push(...a); }; } return t[k]; } });
  assert.match((await call("chat_clear")).error, /changed while the dialog was open/);
  assert.equal(store.size, 2);
});

test("chat_export writes the visible log to the files folder and filters secrets", async () => {
  const { call, h, add } = await make();
  add("a", { style: 2, timestamp: Date.parse("2026-12-18T19:00:00Z"), content: "<p>Hello <b>there</b></p>", speaker: { alias: "Hero" } });
  add("b", { timestamp: Date.parse("2026-12-18T19:05:00Z"), content: "<p>psst</p>", whisper: ["p1", "mcp"] });
  add("hidden", { timestamp: Date.parse("2026-12-18T19:06:00Z"), content: "<p>treason</p>", whisper: ["gm"], author: "gm" });
  add("roll", { timestamp: Date.parse("2026-12-18T19:07:00Z"), content: "9", rolls: [JSON.stringify({ formula: "2d6+3", total: 9 })], flavor: "attack" });
  const dir = h.world.config.filesDir;
  const dry = await call("chat_export", { to: "logs/session1", dryRun: true });
  assert.equal(dry.messages, 3);
  assert.ok(dry.file.endsWith("session1.txt"));
  assert.equal(existsSync(dry.file), false);
  const done = await call("chat_export", { to: "logs/session1" });
  const text = readFileSync(join(dir, "logs", "session1.txt"), "utf8");
  assert.match(text, /Hero.*: Hello there/);
  assert.match(text, /-> p1, mcp|psst/);
  assert.match(text, /roll 2d6\+3 = 9/);
  assert.ok(!text.includes("treason"));
  assert.equal(done.ok, true);
  assert.match((await call("chat_export", { to: "logs/session1" })).error, /already exists/);
  assert.match((await call("chat_export", { to: "logs/session1", overwrite: true })).error, /allowOverwrite/);
  h.world.config.allowOverwrite = true;
  assert.equal((await call("chat_export", { to: "logs/session1", overwrite: true })).ok, true);
  assert.match((await call("chat_export", { to: "../out.txt" })).error, /outside the files folder/);
  assert.match((await call("chat_export", { to: "x.exe" })).error, /\.txt/);
  assert.equal((await call("chat_export", { to: "s.txt", text: "hello" })).messages, 1);
});
