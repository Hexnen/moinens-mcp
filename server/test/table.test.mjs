import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { TABLE_TOOLS } from "../src/table-tools.mjs";
import { reads, writes } from "../../scripts/table.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const list = (items) => Object.assign(items, {
  get: (id) => items.find((d) => d.id === id),
  get size() { return items.length; },
});

/** The real tools and bridge handlers, with the parts of Foundry they touch faked. */
async function make() {
  const h = await setup();
  const state = { dialogs: [], answer: true, onDialog: null, shown: [], images: [], pings: [], posted: new Map(), areas: {} };
  const user = (id, name, role, more = {}) => ({ id, name, role, active: true, isGM: role >= 3, viewedScene: "s1", ...more });
  const users = list([user("gm", "MG", 4), user("p1", "Ola", 1), user("p2", "Jan", 1, { viewedScene: "other" }), user("p3", "Ela", 1, { active: false })]);

  const sees = (allowed) => (u) => u.isGM || allowed.includes(u.id);
  const document = (data, allowed = []) => ({ ...data, testUserPermission: (u) => sees(allowed)(u) });

  // roll table: always rolls 1
  const table = document({ id: "t1", name: "Loot", formula: "1d2", replacement: false }, []);
  const result = (id, range) => ({ id, range, name: `<${id}>`, description: "<p>gold</p>", drawn: false, parent: table });
  table.results = list([result("r1", [1, 1]), result("r2", [2, 2])]);
  Object.assign(table, {
    getResultsForRoll: (v) => table.results.filter((r) => !r.drawn && v >= r.range[0] && v <= r.range[1]),
    async roll() { return { roll: { total: table.results[0].drawn ? 2 : 1 }, results: [table.results.find((r) => !r.drawn)] }; },
    async draw({ results }) { if (!table.replacement) for (const r of results) r.drawn = true; },
    async toMessage(results, { messageData, messageOptions }) {
      const message = { id: `m${state.posted.size + 1}`, ...messageData, ...messageOptions, delete: async () => state.posted.delete(message.id) };
      state.posted.set(message.id, message);
      return message;
    },
    async updateEmbeddedDocuments(_n, updates) { for (const u of updates) table.results.get(u._id).drawn = u.drawn; },
    async resetResults() { for (const r of table.results) r.drawn = false; },
  });

  // playlist, sequential
  const sounds = list(["a", "b"].map((id) => ({ id, name: `song-${id}`, playing: false, volume: 0.5, pausedTime: null })));
  const apply = (updates) => { for (const u of updates) { const { _id, ...rest } = u; Object.assign(sounds.get(_id), rest); } };
  const playlist = {
    id: "pl", name: "Tavern", mode: 0, sounds, playbackOrder: ["a", "b"],
    async playAll() { apply([{ _id: "a", playing: true }]); },
    async playSound(s) { apply(sounds.map((x) => ({ _id: x.id, playing: x === s }))); },
    async stopSound(s) { apply([{ _id: s.id, playing: false, pausedTime: null }]); },
    async stopAll() { apply(sounds.map((s) => ({ _id: s.id, playing: false }))); },
    async playNext(_id, { direction }) {
      const now = sounds.findIndex((s) => s.playing);
      await this.playSound(sounds[(now + direction + sounds.length) % sounds.length]);
    },
    async update({ sounds: updates }) { apply(updates); },
    async updateEmbeddedDocuments(_n, updates) { apply(updates); },
  };

  // journal: Ola may read it, Jan may not
  const journal = document({ id: "j1", name: "Secrets", documentName: "JournalEntry" }, ["p1"]);
  const page = document({ id: "pg", name: "Map", documentName: "JournalEntryPage", type: "image", src: "worlds/w/a%20map.webp", parent: journal }, ["p1"]);
  journal.pages = list([page]);
  const npc = document({ id: "a1", name: "Villain", documentName: "Actor", img: "worlds/w/face.webp" }, []);

  const scene = { id: "s1", name: "Dock", active: true };
  scene.tokens = list([{ id: "tk", name: "Ninja", hidden: true, getCenterPoint: () => ({ x: 150, y: 250 }) }]);

  globalThis.CONST = {
    PLAYLIST_MODES: { DISABLED: -1, SEQUENTIAL: 0, SHUFFLE: 1, SIMULTANEOUS: 2 },
    IMAGE_FILE_EXTENSIONS: { webp: 1, png: 1 }, VIDEO_FILE_EXTENSIONS: { webm: 1 },
  };
  globalThis.CONFIG = { Canvas: { pings: { types: { PULL: "chevron", PULSE: "pulse" } } } };
  globalThis.foundry = {
    utils: {
      escapeHTML: (s) => String(s).replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
      parseUuid: (uuid) => ({ type: String(uuid).split(".").at(-2) }),
    },
    audio: { AudioHelper: { volumeToInput: (v) => v, inputToVolume: (v) => v } },
    applications: { apps: { FilePicker: { implementation: { async browse(source, dir) {
      if (source !== "data" || dir !== "worlds/w") throw new Error("no such directory");
      return { files: ["worlds/w/a%20map.webp", "worlds/w/face.webp"] };
    } } } } },
    documents: { collections: { Journal: {
      async show(doc, options) { state.shown.push({ id: doc.id, ...options }); },
      showImage(src, options) { state.images.push({ src, ...options }); },
    } } },
  };
  const docs = { "Actor.a1": npc };
  globalThis.fromUuid = async (uuid) => docs[uuid] ?? null;
  globalThis.canvas = {
    ready: true, scene, dimensions: { rect: { contains: (x, y) => x >= 0 && y >= 0 && x < 1000 && y < 1000 } },
    async ping(point, options) { state.pings.push({ ...point, ...options }); },
  };
  globalThis.game = {
    i18n: { lang: "pl" }, user: users[0], users, paused: false,
    togglePause(value, options) { this.paused = value; this.broadcast = options.broadcast; },
    scenes: { active: scene },
    tables: list([table]), playlists: list([playlist]), journal: list([journal]), actors: list([npc]), items: list([]),
    messages: state.posted, settings: { get: () => state.areas },
  };

  const cache = (type, doc) => h.world.docs.get(type).set(doc._id, doc);
  h.world.docs.set("RollTable", h.world.docs.get("RollTable") ?? new Map());
  h.world.docs.set("Playlist", h.world.docs.get("Playlist") ?? new Map());
  cache("RollTable", { _id: "t1", name: "Loot" });
  cache("Playlist", { _id: "pl", name: "Tavern", sounds: [{ _id: "a", name: "song-a" }, { _id: "b", name: "song-b" }] });
  cache("JournalEntry", { _id: "j1", name: "Secrets", pages: [{ _id: "pg", name: "Map" }] });

  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = {
      user: { name: "MCP" }, inTime() {},
      confirm: async (title, rows) => { state.dialogs.push({ title, rows: rows.join("") }); state.onDialog?.(); return state.answer; },
    };
    try {
      return structuredClone(await (reads[data.kind] ?? writes[data.kind])(structuredClone(data), ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = TABLE_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const out = await callTool(h.world, tool, args);
    const text = out.content[0].text;
    return out.isError ? { error: text } : JSON.parse(text);
  };
  return { state, call, table, sounds, playlist, docs, document };
}

test("every table request belongs to the table area", () => {
  for (const kind of Object.keys(writes)) assert.deepEqual(areasOf({ kind }), ["table"], kind);
});

test("a quiet draw marks the result, undo returns it", async () => {
  const { call, state, table } = await make();
  const dry = await call("table_draw", { table: "Loot", dryRun: true });
  assert.equal(dry.available, 2);
  assert.ok(!table.results[0].drawn);
  const done = await call("table_draw", { table: "loot" });
  assert.equal(done.results[0].id, "r1");
  assert.ok(table.results[0].drawn);
  assert.equal(state.dialogs.length + state.posted.size, 0);
  assert.equal((await call("undo", { id: done.undoId })).returned, 1);
  assert.ok(!table.results[0].drawn);
});

test("a public draw is confirmed with the rolled result, and refused or stale draws write nothing", async () => {
  const { call, state, table } = await make();
  state.answer = false;
  assert.match((await call("table_draw", { table: "Loot", chat: "public" })).error, /not confirmed/);
  assert.match(state.dialogs[0].rows, /&lt;r1&gt;: gold/);
  assert.match(state.dialogs[0].rows, /nie mają uprawnień/);
  assert.ok(!table.results[0].drawn);
  state.answer = true;
  state.onDialog = () => { table.results[0].drawn = true; };
  assert.match((await call("table_draw", { table: "Loot", chat: "public" })).error, /changed while/);
  assert.equal(state.posted.size, 0);
  state.onDialog = null;
  table.results[0].drawn = false;
  const done = await call("table_draw", { table: "Loot", chat: "public" });
  assert.equal(state.posted.get("m1").messageMode, "public");
  assert.equal(state.posted.get("m1").speaker.token, null);
  await call("undo", { id: done.undoId });
  assert.equal(state.posted.size, 0);
  assert.ok(!table.results[0].drawn);
});

test("reset and its undo", async () => {
  const { call, table } = await make();
  await call("table_draw", { table: "Loot" });
  const done = await call("table_reset", { table: "Loot" });
  assert.equal(done.returned, 1);
  assert.ok(!table.results[0].drawn);
  await call("undo", { id: done.undoId });
  assert.ok(table.results[0].drawn);
});

test("audio: playing and turning up ask, stopping does not, undo restores", async () => {
  const { call, state, sounds } = await make();
  state.answer = false;
  assert.match((await call("table_sound", { action: "play", playlist: "Tavern" })).error, /not confirmed/);
  assert.ok(!sounds[0].playing);
  state.answer = true;
  await call("table_sound", { action: "play", playlist: "Tavern" });
  assert.ok(sounds[0].playing);
  await call("table_sound", { action: "next", playlist: "Tavern" });
  assert.deepEqual(sounds.map((s) => s.playing), [false, true]);
  assert.equal(state.dialogs.length, 3);

  await call("table_sound", { action: "volume", playlist: "Tavern", sound: "song-b", volume: 20 });
  assert.equal(state.dialogs.length, 3);
  await call("table_sound", { action: "volume", playlist: "Tavern", sound: "song-b", volume: 90 });
  assert.equal(state.dialogs.length, 4);

  const stopped = await call("table_sound", { action: "stop" });
  assert.equal(state.dialogs.length, 4);
  assert.ok(!sounds[1].playing);
  await call("undo", { id: stopped.undoId });
  assert.equal(state.dialogs.length, 5);
  assert.ok(sounds[1].playing);

  const again = await call("table_sound", { action: "stop", playlist: "Tavern" });
  sounds[1].volume = 0.1;
  assert.match((await call("undo", { id: again.undoId })).error, /changed it since/);
});

test("a hidden journal is not shown without force, and force is said plainly", async () => {
  const { call, state } = await make();
  assert.match((await call("table_show_journal", { journal: "Secrets", to: ["Jan"] })).error, /no permission/);
  assert.match((await call("table_show_journal", { journal: "Secrets", to: ["Ela"] })).error, /offline/);
  const some = await call("table_show_journal", { journal: "Secrets" });
  assert.deepEqual([some.to, some.leftOutNoPermission], [["Ola"], ["Jan"]]);
  assert.deepEqual(state.shown[0].users, ["p1"]);
  const all = await call("table_show_journal", { journal: "Secrets", page: "Map", force: true });
  assert.deepEqual(all.shownWithoutPermission, ["Jan"]);
  assert.deepEqual(state.shown[1], { id: "pg", force: true, users: ["p1", "p2"] });
  assert.match(state.dialogs.at(-1).rows, /UKRYTE[^<]*Jan/);
  assert.equal((await call("table_show_journal", { journal: "Secrets", to: ["MG"] })).error, 'no user "MG" (users: Ola, Jan, Ela)');
});

test("pictures: only Foundry files, hidden owners are named", async () => {
  const { call, state } = await make();
  for (const path of ["https://x.y/a.png", "//x.y/a.png", "data:image/png;base64,AA", "worlds/w/../../x.png", "worlds/w/%2e%2e/x.png", "worlds/w/a.js"]) {
    assert.match((await call("table_show_image", { path })).error, /only files stored|not an image/, path);
  }
  assert.match((await call("table_show_image", { path: "worlds/w/none.webp" })).error, /no file/);
  assert.equal(state.images.length + state.dialogs.length, 0);

  await call("table_show_image", { path: "/worlds/w/a map.webp" }).then((r) => assert.ok(!r.error, r.error));
  assert.match(state.dialogs[0].rows, /UKRYWAJĄ przed: Jan/);
  await call("table_show_image", { uuid: "Actor.a1", to: ["Ola"] });
  assert.match(state.dialogs[1].rows, /Villain[\s\S]*Ola/);
  assert.deepEqual(state.images[1], { src: "worlds/w/face.webp", users: ["p1"], title: "", caption: "", showTitle: false });
});

test("pause is free, unpause asks, ping warns about a hidden token", async () => {
  const { call, state } = await make();
  const paused = await call("table_pause", { paused: true });
  assert.ok(game.paused && game.broadcast && !state.dialogs.length);
  await call("undo", { id: paused.undoId });
  assert.ok(!game.paused);
  assert.equal(state.dialogs.length, 1);

  const ping = await call("table_ping", { token: "ninja", pull: true });
  assert.deepEqual(ping.seenBy, ["Ola"]);
  assert.match(state.dialogs[1].rows, /UKRYTY/);
  assert.deepEqual(state.pings, [{ x: 150, y: 250, pull: true, style: "chevron" }]);
  assert.match((await call("table_ping", { x: 5000, y: 1 })).error, /outside/);
  canvas.scene = { id: "other" };
  assert.match((await call("table_ping", { x: 1, y: 1 })).error, /viewing the active scene/);

  const status = await call("table_status");
  assert.equal(status.paused, false);
});

test("a table that reaches one without a formula is not rolled", async () => {
  const { call, table, docs } = await make();
  let rolled = 0;
  table.roll = async () => { rolled++; return { roll: { total: 1 }, results: [] }; };
  const deep = { name: "Deep", formula: "", results: [] };
  const middle = { name: "Middle", formula: "1d1", results: [{ type: "document", documentUuid: "RollTable.deep" }] };
  Object.assign(docs, { "RollTable.deep": deep, "RollTable.mid": middle });
  Object.assign(table.results[1], { type: "document", documentUuid: "RollTable.mid" });
  assert.match((await call("table_draw", { table: "Loot" })).error, /"Deep" has no formula/);
  assert.equal(rolled, 0);
});

test("a public draw shows the description and what is linked, and warns about hidden documents", async () => {
  const { call, state, table, docs, document } = await make();
  const inner = document({ name: "Inner vault", documentName: "RollTable" }, []);
  docs["Actor.a2"] = document({ name: "Spy", documentName: "Actor", uuid: "Actor.a2" }, []);
  table.description = `<p>${"x".repeat(700)} @UUID[Actor.a1]{him} tail</p>`;
  Object.assign(table.results[0], { documentUuid: "Actor.a2", parent: inner });
  inner.results = table.results;
  state.answer = false;
  await call("table_draw", { table: "Loot", chat: "public" });
  const { rows } = state.dialogs[0];
  for (const part of [/x{700}.*tail/, /Inner vault/, /Spy \(Actor\.a2\)/, /Villain \(Actor\.a1\)/, /uprawnień do „Inner vault”/, /uprawnień do „Spy”/, /uprawnień do „Villain”/]) assert.match(rows, part);
});

test("drawing to chat and undoing it need the chat area", async () => {
  const { call, state, table } = await make();
  state.areas = { chat: false };
  assert.match((await call("table_draw", { table: "Loot", chat: "gm" })).error, /area: chat/);
  assert.ok(!table.results[0].drawn && !state.posted.size);
});

test("undo does not start a second track next to one the Gamemaster started", async () => {
  const { call, sounds } = await make();
  await call("table_sound", { action: "play", playlist: "Tavern" });
  const stopped = await call("table_sound", { action: "stop", playlist: "Tavern" });
  sounds[1].playing = true;
  assert.match((await call("undo", { id: stopped.undoId })).error, /another track/);
  assert.deepEqual(sounds.map((s) => s.playing), [false, true]);
  await call("undo", { id: stopped.undoId, force: true });
  assert.deepEqual(sounds.map((s) => s.playing), [true, false]);
});

test("an embedded hidden document: the Gamemaster is told that its contents get posted", async () => {
  const { call, state, table, docs, document } = await make();
  docs["Actor.a2"] = document({ name: "Spy", documentName: "Actor", uuid: "Actor.a2" }, []);
  table.description = "@Embed[Actor.a2] and @UUID[Actor.a2]";
  state.answer = false;
  await call("table_draw", { table: "Loot", chat: "public" });
  assert.match(state.dialogs[0].rows, /„Spy”, a zobaczą jego nazwę i jego TREŚĆ/);
});

test("answers leave out what is switched off for reading", async () => {
  const { call, state, sounds, docs } = await make();
  sounds[0].playing = true;
  state.areas = { scenes: false, documents: false, journals: false, actors: false };
  const status = await reads.table_status();
  assert.deepEqual(status.activeScene, { id: "s1", gamemasterViewsIt: true });
  assert.equal(status.playing, undefined);
  const ctx = { user: { name: "MCP" }, inTime() {}, confirm: async () => true };
  globalThis.fromUuid = async () => ({ documentName: "Actor", name: "Hidden One", img: "a.webp" });
  await assert.rejects(writes.table_show_image({ uuid: "Actor.x", dryRun: true }, ctx), /switched off reading in this area: actors/);
  await assert.rejects(writes.table_show_journal({ journal: "j1", dryRun: true }, ctx), /switched off reading in this area: journals/);
});

test("grant: observer gives the permission and shows in one dialog; undo takes it back", async () => {
  const { call, state } = await make();
  const journal = game.journal.get("j1");
  foundry.utils.deepClone = structuredClone;
  const levels = { LIMITED: 1, OBSERVER: 2 };
  journal._source = { ownership: { default: 0 } };
  journal.ownership = journal._source.ownership;
  const seen = journal.testUserPermission;
  journal.testUserPermission = (u, level) => seen(u) || (journal._source.ownership[u.id] ?? 0) >= levels[level];
  journal.update = async (changes, options) => {
    if (options?.recursive === false) journal._source.ownership = structuredClone(changes.ownership);
    else for (const [key, v] of Object.entries(changes)) journal._source.ownership[key.split(".")[1]] = v;
    journal.ownership = journal._source.ownership;
  };
  const done = await call("table_show_journal", { journal: "Secrets", to: ["Jan"], grant: "observer" });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(done.granted, ["Jan: Secrets → observer"]);
  assert.equal(state.dialogs.length, 1);
  assert.match(state.dialogs[0].rows, /uprawnienia.*Jan/);
  assert.deepEqual(journal._source.ownership, { default: 0, p2: 2 });
  assert.deepEqual(state.shown[0].users, ["p2"]);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.deepEqual(journal._source.ownership, { default: 0 });
  // taking it back says whose permission changes, and how
  assert.match(state.dialogs.at(-1).rows, /Jan: obserwator → domyślne/);

  state.areas = { journals: false };
  assert.match((await call("table_show_journal", { journal: "Secrets", to: ["Jan"], grant: "observer" })).error, /switched off.*journals/);
  assert.deepEqual(journal._source.ownership, { default: 0 });
});

test("audio: starting another track in an ordered playlist says which one it stops", async () => {
  const { call, state, sounds } = await make();
  state.answer = true;
  await call("table_sound", { action: "play", playlist: "Tavern" });
  state.dialogs.length = 0;
  await call("table_sound", { action: "next", playlist: "Tavern" });
  assert.match(state.dialogs[0].rows, /Zatrzyma się/);
  assert.match(state.dialogs[0].rows, /song-a/);
  assert.deepEqual(sounds.map((s) => s.playing), [false, true]);
});

test("audio: a sound without a file is refused, a missing local file is warned about", async () => {
  const { call, state, sounds } = await make();
  sounds[0].path = "";
  assert.match((await call("table_sound", { action: "play", playlist: "Tavern", sound: "song-a", dryRun: true })).error, /no audio file/);
  assert.match((await call("table_sound", { action: "play", playlist: "Tavern", sound: "song-a" })).error, /no audio file/);
  assert.ok(!sounds[0].playing);
  assert.equal(state.dialogs.length, 0);
  sounds[0].path = "worlds/w/gone.mp3";
  const dry = await call("table_sound", { action: "play", playlist: "Tavern", sound: "song-a", dryRun: true });
  assert.match(dry.warnings[0], /no file "worlds\/w\/gone.mp3"/);
  const done = await call("table_sound", { action: "play", playlist: "Tavern", sound: "song-a" });
  assert.match(done.warnings[0], /stay silent/);
  assert.ok(sounds[0].playing);
});
