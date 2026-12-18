import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, SECRET } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { CHAT_TOOLS } from "../src/chat-tools.mjs";
import { writes } from "../../scripts/chat.mjs";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };

/** The real chat tools and the real bridge handlers, with Foundry's globals faked. */
async function make() {
  const h = await setup();
  const state = { posted: new Map(), dialogs: [], answer: true, allowEdits: true };
  const user = (id, name, role) => ({ id, name, role, active: true, isGM: role >= 3 });
  h.world.users.set("mcp", user("mcp", "MCP", 3));
  h.world.users.set("p1", user("p1", "Ola", 1));
  h.world.users.set("p2", user("p2", "Jan", 1));
  h.world.users.set("gm", user("gm", "Game Master", 4));
  h.world.info.userId = "mcp";

  class Roll {
    static validate(f) { return !/zz/.test(f); }
    constructor(formula) { this.formula = formula; }
    async evaluate() { this.total = 7; this.dice = [{ faces: 6, results: [{ result: 6, active: true }] }]; return this; }
  }
  class ChatMessage {
    static getSpeaker({ actor }) { return { actor: actor.id, alias: actor.name }; }
    static async create(data) {
      const message = { ...data, id: `m${state.posted.size + 1}`, delete: async () => state.posted.delete(message.id) };
      state.posted.set(message.id, message);
      return message;
    }
  }
  globalThis.foundry = { utils: { escapeHTML: (s) => s.replace(/[&<>"']/g, (c) => entities[c]) }, dice: { Roll } };
  globalThis.CONST = { CHAT_MESSAGE_STYLES: { OTHER: 0, OOC: 1, IC: 2, EMOTE: 3 } };
  globalThis.CONFIG = { sounds: { dice: "dice.wav" } };
  globalThis.getDocumentClass = () => ChatMessage;
  globalThis.game = {
    i18n: { lang: "pl" },
    settings: { get: () => state.allowEdits },
    users: h.world.users,
    actors: new Map([["a2", { id: "a2", name: "Guard" }]]),
    messages: state.posted,
  };

  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = {
      user: h.world.users.get("mcp"),
      inTime() {},
      confirm: async (title, rows) => { state.dialogs.push({ title, rows: rows.join("") }); return state.answer; },
    };
    return writes[data.kind](data, ctx);
  };
  const call = async (name, args = {}) => {
    const tool = CHAT_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const add = (id, more) => h.world.docs.get("ChatMessage").set(id, { _id: id, author: "p1", timestamp: 1000, style: 1, content: `<p>${id}</p>`, whisper: [], rolls: [], ...more });
  return { h, state, call, add };
}

const roll = JSON.stringify({ class: "YearZeroRoll", formula: "2ds", total: 9, terms: [{ faces: 6, results: [{ result: 6 }, { result: 3 }] }] });

test("reading hides what the account may not see, also from the filters", async () => {
  const { call, add } = await make();
  add("open", { timestamp: 1000 });
  add("secretwhisper", { timestamp: 2000, whisper: ["p2"], content: "<p>treason plan</p>" });
  add("tome", { timestamp: 3000, whisper: ["mcp"] });
  add("private", { timestamp: 4000, whisper: ["p2"], rolls: [roll], flavor: "lockpick", content: "9" });
  add("pub", { timestamp: 5000, rolls: [roll], content: "9", style: 0, speaker: { alias: "Hero" } });
  add("key", { timestamp: 6000, content: `<p>${SECRET}</p>` });
  const out = await call("chat_read");
  assert.deepEqual(out.messages.map((m) => m.id), ["open", "tome", "private", "pub", "key"]);
  const hidden = out.messages[2];
  assert.ok(hidden.hidden && !hidden.rolls && !hidden.flavor && !hidden.text);
  assert.deepEqual(out.messages[3].rolls, [{ formula: "2ds", total: 9, successes: 1 }]);
  assert.equal(out.messages[3].text, undefined);
  assert.ok(!JSON.stringify(out).includes(SECRET));
  assert.equal((await call("chat_read", { text: "treason" })).total, 0);
  assert.equal((await call("chat_read", { text: "lockpick" })).total, 0);
  assert.match((await call("chat_read", { id: "secretwhisper" })).error, /no visible/);
  assert.deepEqual((await call("chat_read", { speaker: "hero" })).messages.map((m) => m.id), ["pub"]);
  const paged = await call("chat_read", { limit: 2, offset: 1 });
  assert.deepEqual([paged.messages.map((m) => m.id), paged.nextOffset], [["private", "pub"], 3]);
  assert.equal((await call("chat_read", { since: new Date(4500).toISOString() })).total, 2);
});

test("a public message is confirmed, sent as inert plain text, and undone", async () => {
  const { call, state } = await make();
  const text = "<script>x</script> [[/r 1d6]] @UUID[Actor.a2] [[1d20]]\nhttps://x.y";
  const dry = await call("chat_send", { text, dryRun: true });
  assert.equal(dry.nothingWritten, true);
  assert.equal(state.posted.size + state.dialogs.length, 0);
  const done = await call("chat_send", { text });
  assert.equal(state.dialogs.length, 1);
  assert.match(state.dialogs[0].rows, /wszyscy[\s\S]*&lt;script&gt;/);
  const { content, author, whisper } = state.posted.get("m1");
  assert.ok(!/<script|\[\[|@UUID\[|https:\/\//.test(content));
  assert.match(content, /<br>/);
  assert.deepEqual([author, whisper], ["mcp", []]);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(state.posted.size, 0);
});

test("who needs a confirmation", async () => {
  const { call, state } = await make();
  assert.equal((await call("chat_send", { text: "psst", to: ["gm"] })).ok, true);
  assert.equal(state.dialogs.length, 0);
  await call("chat_send", { text: "psst", to: ["Ola", "gm"] });
  await call("chat_send", { text: "waves", mode: "emote", actor: "a2" });
  assert.equal(state.dialogs.length, 2);
  assert.match(state.posted.get("m3").content, /Guard waves/);
  assert.match((await call("chat_send", { text: "x", to: ["Nobody"] })).error, /no user/);
});

test("a refused message is not sent and leaves no history", async () => {
  const { call, state } = await make();
  state.answer = false;
  assert.match((await call("chat_send", { text: "no" })).error, /not confirmed/);
  assert.match((await call("chat_roll", { formula: "2d6" })).error, /not confirmed/);
  assert.equal(state.posted.size, 0);
  assert.equal((await call("history")).changes.length, 0);
});

test("rolls", async () => {
  const { call, state } = await make();
  for (const formula of ["1d6[<b>]", "@abilities.str", "1000d6", "zz"]) {
    assert.match((await call("chat_roll", { formula, to: ["gm"] })).error, /not a usable/);
  }
  const blind = await call("chat_roll", { formula: "4d6cs=6", blind: true });
  assert.equal(blind.total, 7);
  assert.equal(state.dialogs.length, 0);
  const { whisper, sound } = state.posted.get("m1");
  assert.deepEqual([[...whisper].sort(), state.posted.get("m1").blind, sound], [["gm", "mcp"], true, null]);
  assert.match((await call("chat_roll", { formula: "1d6", blind: true, to: ["Ola"] })).error, /Gamemasters only/);
  await call("chat_roll", { formula: "1d6", flavor: "Init" });
  assert.equal(state.dialogs.length, 1);
  assert.equal(state.posted.get("m2").sound, "dice.wav");
});

test("the bridge confirms by itself and deletes only its own messages", async () => {
  const { state } = await make();
  state.posted.set("human", { id: "human", flags: {} });
  await assert.rejects(writes.chatDelete({ id: "human" }, { inTime() {} }), /only messages posted/);
  assert.equal(state.posted.size, 1);
});
