// What made agents stumble: aliases and uuids, one name matcher, fuller reads and previews.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "./harness.mjs";
import { callTool, inputSchema } from "../src/server.mjs";
import { TOOLS } from "../src/tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import { SETTINGS_TOOLS } from "../src/settings-tools.mjs";
import { TRANSFER_TOOLS } from "../src/transfer-tools.mjs";
import { TOKEN_TOOLS } from "../src/token-tools.mjs";
import { aliased } from "../src/aliases.mjs";
import { createRedactor } from "../src/redact.mjs";
import { matchDocs } from "../../scripts/match.mjs";
import { checkOp } from "../../scripts/guard.mjs";

const tool = (name) => [...TOOLS, ...WRITE_TOOLS, ...SETTINGS_TOOLS, ...TRANSFER_TOOLS, ...TOKEN_TOOLS].find((t) => t.name === name);
const raw = async (world, name, args) => {
  const result = await callTool(world, tool(name), args);
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
};

test("one matcher: id, uuid, exact name, part of a name; several hits are all returned", () => {
  const docs = [{ _id: "a1", name: "Łucja Żar" }, { _id: "a2", name: "Guard" }, { _id: "a3", name: "Guard Captain" }];
  const ids = (ref) => matchDocs(docs, ref).map((d) => d._id);
  assert.deepEqual([ids("a2"), ids("Actor.a2"), ids("lucja zar"), ids("guard"), ids("capt"), ids("uar")], [["a2"], ["a2"], ["a1"], ["a2"], ["a3"], ["a2", "a3"]]);
  assert.deepEqual(ids(" "), []);
});

test("parameter aliases are renamed, also before the schema check; real names are left alone", async () => {
  assert.deepEqual(aliased(tool("actor_get"), { actorId: "a1" }), { actor: "a1" });
  assert.deepEqual(aliased(tool("actor_get"), { name: "a1", itemId: "i1" }), { actor: "a1", itemId: "i1" });
  assert.deepEqual(aliased(tool("actor_create"), { name: "N", type: "npc" }), { name: "N", type: "npc" });
  assert.deepEqual(aliased(tool("actor_status"), { actor: "a1" }), { actors: ["a1"] });
  assert.deepEqual(aliased(tool("search"), { q: "x" }), { query: "x" });
  const checked = await inputSchema(tool("actor_get"))["~standard"].validate({ id: "a1" });
  assert.equal(checked.issues, undefined);
  assert.deepEqual(checked.value, { actor: "a1" });
  assert.ok((await inputSchema(tool("actor_get"))["~standard"].validate({ actor: "a1", bogus: 1 })).issues);
});

test("a uuid works wherever an id or name does", async () => {
  const { call } = await setup();
  assert.equal((await call("actor_get", { actor: "Actor.a1" })).id, "a1");
  assert.equal((await call("actor_get", { id: "Actor.a1" })).id, "a1");
  assert.equal((await call("journal_get", { journal: "JournalEntry.j1", page: "JournalEntry.j1.JournalEntryPage.p2" })).page.id, "p2");
  assert.match((await call("actor_get", { actor: "gu" })).error, /2 actors match.*Guard \[a2\]/);
});

test("reads show ownership by name, effects, images and where a thing is used", async () => {
  const h = await setup();
  const docs = h.world.docs;
  Object.assign(docs.get("Actor").get("a1"), {
    img: "a.webp", prototypeToken: { texture: { src: "t.webp" } }, ownership: { default: 0, gm: 3 },
    effects: [{ _id: "e1", name: "Slow", changes: [{ key: "system.health", value: "-1" }], origin: "Actor.a1.Item.i1" }],
  });
  docs.get("Actor").get("a1").items[0].img = "i.webp";
  docs.get("Scene").set("s1", { _id: "s1", name: "Dock", journal: "j1", tokens: [{ _id: "tk", actorId: "a1" }], notes: [{ _id: "n1", entryId: "j1" }] });
  docs.get("Combat").set("c1", { _id: "c1", scene: "s1", combatants: [{ actorId: "a1" }] });

  const actor = await h.call("actor_get", { actor: "a1" });
  assert.deepEqual(actor.ownership, { default: "none", GM: "owner" });
  assert.equal(actor.tokenImg, "t.webp");
  assert.equal(actor.items.items[0].img, "i.webp");
  assert.deepEqual(actor.effects[0], { id: "e1", name: "Slow", disabled: false, changes: [{ key: "system.health", value: "-1" }], source: "Actor.a1.Item.i1" });
  assert.deepEqual(actor.usedIn, { scenes: [{ id: "s1", name: "Dock", tokens: ["tk"] }], combats: [{ id: "c1", scene: "s1" }] });
  assert.equal((await h.call("actor_search", { query: "zar" })).items[0].img, "a.webp");
  assert.deepEqual((await h.call("journal_get", { journal: "j1" })).usedIn.scenes, [{ id: "s1", name: "Dock", sceneLink: true, notes: ["n1"] }]);
  assert.deepEqual((await h.call("status")).users, [{ name: "GM", role: "GAMEMASTER", online: true }]);
});

test("search finds sounds, table results and cards with their ids", async () => {
  const h = await setup();
  h.world.docs.get("Playlist").set("pl", { _id: "pl", name: "Tavern", sounds: [{ _id: "s1", name: "Lute solo" }] });
  h.world.docs.get("RollTable").set("t1", { _id: "t1", name: "Loot", results: [{ _id: "r1", name: "", description: "<p>A lute</p>" }] });
  h.world.docs.get("Cards").set("d1", { _id: "d1", name: "Deck", cards: [{ _id: "k1", name: "Lute of spades" }] });
  const found = (await h.call("search", { query: "lute" })).items;
  assert.deepEqual(found.map((f) => [f.id, f.matches[0].id]).sort(), [["d1", "k1"], ["pl", "s1"], ["t1", "r1"]]);
  assert.equal(found.find((f) => f.id === "pl").matches[0].uuid, "Playlist.pl.PlaylistSound.s1");
});

test("previews show new data, what goes with a deletion, and whether the Gamemaster is asked", async () => {
  const h = await setup();
  h.socket().gmTab = true;
  const made = await h.call("journal_create", { name: "New", pages: [{ name: "P", content: "hello" }], dryRun: true });
  assert.equal(made.gamemasterAsked, false);
  assert.equal(made.changes[0].data.pages[0].text.content, "<p>hello</p>");
  const gone = await h.call("journal_delete", { journal: "j1", dryRun: true });
  assert.equal(gone.gamemasterAsked, true);
  assert.deepEqual(gone.changes[0].contains.pages, { count: 2, names: ["Later", "First"] });
});

test("one page's permissions, shown by user name", async () => {
  const h = await setup();
  h.state.users.push({ _id: "p1", name: "Ola", role: 1 });
  h.world.users.set("p1", { id: "p1", name: "Ola", role: 1 });
  h.socket().gmTab = true;
  const done = await h.call("journal_ownership", { journal: "j1", page: "Later", users: { ola: "observer" } });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(h.journal().pages.find((p) => p._id === "p2").ownership, { p1: 2 });
  assert.match(JSON.stringify(done.changes), /pages\.p2\.ownership.*"Ola":"observer"/);
});

test("settings_set changes several at once; a single one still needs all three", async () => {
  const sent = [];
  const world = { redactor: createRedactor(), writer: { configure: async (r) => { sent.push(r); return { changes: r.changes.map((c) => ({ ...c, scope: c.key === "a" ? "client" : "world" })) }; } } };
  const settings = tool("settings_set");
  const out = await settings.run(world, { changes: [{ module: "m", key: "a", value: 1 }, { module: "m", key: "b", value: false }] });
  assert.equal(sent[0].changes.length, 2);
  assert.match(out.clientOnly, /^m\.a: client/);
  await assert.rejects(settings.run(world, { module: "m", key: "a" }), /needs module, key and a value/);
  await assert.rejects(settings.run(world, {}), /either/);
});

test("the files folder and Foundry's public files can be browsed and searched", async () => {
  const filesDir = mkdtempSync(join(tmpdir(), "mcp-local-"));
  mkdirSync(join(filesDir, "maps"));
  writeFileSync(join(filesDir, "maps", "cave.webp"), "x");
  const asked = [];
  const tree = { icons: { dirs: ["icons/svg"], files: [] }, "icons/svg": { dirs: [], files: ["icons/svg/sword.svg", "icons/svg/door.svg"] } };
  const socket = { connected: true, on() {}, off() {}, once() {}, emit: (_e, data, _o, ack) => { asked.push([data.storage, data.target]); ack(tree[data.target]); return true; } };
  const world = { redactor: createRedactor(), sync: async () => {}, config: { filesDir }, setting: async () => undefined, connection: () => ({ socket }), writer: {} };
  const run = async (args) => JSON.parse((await callTool(world, tool("files_list"), args)).content[0].text);
  assert.deepEqual((await run({ local: true })).folders, ["maps"]);
  assert.deepEqual((await run({ local: true, search: "cave" })).files, ["maps/cave.webp"]);
  assert.deepEqual((await run({ source: "public", search: "sword" })).files, ["icons/svg/sword.svg"]);
  assert.deepEqual(asked, [["public", "icons"], ["public", "icons/svg"]]);
});

test("the new operation flags only go with what they are for", () => {
  const scene = (more) => ({ action: "create", type: "Scene", id: "s", data: { name: "s" }, ...more });
  checkOp(scene({ activate: true }));
  checkOp(scene({ data: { name: "s", grid: { size: 50 }, levels: [{ _id: "l", name: "L", background: { src: "a.webp" } }] } }));
  assert.throws(() => checkOp(scene({ data: { name: "s", levels: [{ _id: "l", background: { src: "https://x/a.webp" } }] } })), /not an address/);
  assert.throws(() => checkOp(scene({ data: { name: "s", levels: [{ _id: "l", foreground: { src: "a.webp" } }] } })), /one level/);
  assert.throws(() => checkOp({ action: "create", type: "Item", id: "i", data: { name: "i" }, activate: true }), /only a new scene/);
  assert.throws(() => checkOp({ action: "update", type: "Actor", id: "a", data: {}, token: {} }), /new actor/);
});
