import { test } from "node:test";
import assert from "node:assert/strict";
import { World } from "../src/foundry/world.mjs";
import { FoundryError } from "../src/foundry/login.mjs";
import { callTool } from "../src/server.mjs";
import { TOOLS } from "../src/tools.mjs";
import { makeDump, FakeSocket, SECRET, PLAIN_SECRET, PASSWORD } from "./fixture.mjs";

async function setup() {
  const state = makeDump();
  const sockets = [];
  const world = new World({ name: "test", password: PASSWORD }, {
    connect: async () => {
      const socket = new FakeSocket(state);
      sockets.push(socket);
      return { socket, userId: "gm", status: { version: "14.363" } };
    },
  });
  await world.sync();
  const call = async (name, args) => {
    const result = await callTool(world, TOOLS.find((t) => t.name === name), args);
    const text = result.content[0].text;
    return result.isError ? { error: text, raw: text } : { ...JSON.parse(text.replace(/\n\[(shortened|cut)[^\]]*\]$/, "")), raw: text };
  };
  return { world, state, sockets, call, socket: () => sockets.at(-1) };
}

const EVERY_CALL = [
  ["status"], ["actor_search"], ["actor_search", { query: "lighthouse", inText: true }],
  ["actor_get", { actor: "a1" }], ["actor_get", { actor: "a1", itemId: "i1" }],
  ["journal_search", { query: "docks" }], ["journal_get", { journal: "j1" }],
  ["search", { includePacks: true, limit: 100 }], ["search", { types: ["Macro"], query: "fetch" }],
  ["get", { uuid: "Actor.a1" }], ["get", { uuid: "Actor.a1", path: "flags" }], ["get", { uuid: "Macro.m1", path: "command" }],
  ["get", { uuid: "Compendium.on.things.Item.c1" }], ["list_packs"], ["list_packs", { pack: "on.things" }],
  ["list_folder", { type: "Actor" }], ["describe", { type: "Actor", subtype: "character" }], ["describe", { type: "Item" }],
];

test("no tool returns a key, token, password or hash", async () => {
  const { call, world } = await setup();
  for (const [name, args] of EVERY_CALL) {
    const out = await call(name, args);
    assert.ok(!out.error, `${name} ${JSON.stringify(args)}: ${out.error}`);
    for (const secret of [SECRET, PLAIN_SECRET, PASSWORD, "hash-aaaa", "salt-bbbb"]) {
      assert.ok(!out.raw.includes(secret), `${name} leaked`);
    }
  }
  assert.equal(new Set(EVERY_CALL.map(([n]) => n)).size, TOOLS.length, "every tool is covered");
  // search cannot be used to probe for a secret, and settings/users are not documents here
  assert.equal((await call("search", { query: PLAIN_SECRET })).total, 0);
  assert.ok((await call("get", { uuid: "Setting.x" })).error);
  assert.ok((await call("get", { uuid: "User.gm" })).error);
  world.close();
});

test("actors: diacritics-insensitive search, sheet data, ambiguity", async () => {
  const { call, world } = await setup();
  assert.equal((await call("actor_search", { query: "lucja zar" })).items[0].id, "a1");
  assert.equal((await call("actor_search", { folder: "villains" })).total, 1);
  const a = await call("actor_get", { actor: "łucja" });
  assert.equal(a.system.health, 10);
  assert.match(a.text["system.biography"], /lighthouse/);
  assert.equal(a.items.items[0].about, "Flies fast.");
  assert.equal((await call("actor_get", { actor: "guard" })).id, "a2", "an exact name wins");
  assert.match((await call("actor_get", { actor: "uard" })).error, /2 actors match/);
  assert.equal((await call("list_folder", { type: "Actor", folder: "Villains/Minions" })).items[0].id, "a1");
  world.close();
});

test("journals: content search, page order, paging of long pages", async () => {
  const { call, world } = await setup();
  const found = await call("journal_search", { query: "docks guard" });
  assert.equal(found.items[0].matches[0].id, "p2");
  const first = await call("journal_get", { journal: "session" });
  assert.equal(first.content[0].name, "First");
  assert.equal(first.content[0].nextOffset, 12000);
  assert.equal(first.nextPage, 1);
  const rest = await call("journal_get", { journal: "j1", page: "p1", offset: 24000 });
  assert.equal(rest.page.offset, 24000);
  assert.equal(rest.page.nextOffset, undefined);
  assert.match((await call("journal_get", { journal: "j1", page: "Later" })).page.text, /## Docks\nSee the guard \(Actor\.a2\)\./);
  world.close();
});

test("broadcasts keep the cache current; dry runs and errors are ignored", async () => {
  const { call, world, state, socket } = await setup();
  state.actors[1].name = "Renamed Guard";
  socket().receive("modifyDocument", { type: "Actor", action: "update", operation: { dryRun: true }, result: [{ _id: "a2" }] });
  assert.equal((await call("actor_search", { query: "renamed" })).total, 0);
  socket().receive("modifyDocument", { type: "Actor", action: "update", operation: {}, result: [{ _id: "a2", name: "Renamed Guard" }] });
  assert.equal((await call("actor_search", { query: "renamed" })).total, 1);

  // embedded change re-reads the parent; batch form
  state.journal[0].pages[0].text.content = "<p>Now at the harbour.</p>";
  socket().receive("modifyDocumentBatch", { results: [{ type: "JournalEntryPage", action: "update", operation: { parentUuid: "JournalEntry.j1" }, result: [{ _id: "p2" }] }] });
  assert.equal((await call("journal_search", { query: "harbour" })).total, 1);

  state.actors.push({ _id: "a4", name: "Newcomer", type: "npc", system: {}, items: [], flags: { mod: { apiKey: PLAIN_SECRET } } });
  socket().receive("modifyDocument", { type: "Actor", action: "create", operation: {}, result: [{ _id: "a4" }] });
  const added = await call("get", { uuid: "Actor.a4" });
  assert.equal(added.name, "Newcomer");
  assert.ok(!added.raw.includes(PLAIN_SECRET));

  socket().receive("modifyDocument", { type: "Actor", action: "delete", operation: {}, result: ["a4"] });
  assert.equal((await call("actor_search", { query: "newcomer" })).total, 0);

  socket().receive("userActivity", "gm", { active: false });
  assert.deepEqual((await call("status")).online, []);

  // the server only ever reads
  for (const [event, payload] of socket().sent) {
    assert.ok(["world", "getUserActivity", "modifyDocument"].includes(event), event);
    if (event === "modifyDocument") assert.equal(payload.action, "get");
  }
  world.close();
});

test("after a lost connection the next request logs in again and reloads", async () => {
  const { call, world, state, sockets } = await setup();
  state.actors[1].name = "After Restart";
  sockets[0].connected = false;
  sockets[0].receive("disconnect", "transport close");
  assert.equal(world.connected, false);
  assert.equal((await call("actor_search", { query: "after restart" })).total, 1);
  assert.equal(sockets.length, 2);
  world.close();
});

test("login errors are reported as tool errors without the password", async () => {
  const world = new World({ name: "test", password: PASSWORD }, {
    connect: async () => { throw new FoundryError("auth", `refused ${PASSWORD}`); },
  });
  const result = await callTool(world, TOOLS[0], {});
  assert.equal(result.isError, true);
  assert.ok(!result.content[0].text.includes(PASSWORD));
  world.close();
});

test("oversized results are shortened", async () => {
  const { call, world, state, socket } = await setup();
  state.actors[1].system = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`field${i}`, "x".repeat(1400)]));
  socket().receive("modifyDocument", { type: "Actor", action: "update", operation: {}, result: [{ _id: "a2" }] });
  const out = await call("get", { uuid: "Actor.a2" });
  assert.ok(out.raw.length < 41000, String(out.raw.length));
  assert.match(out.raw, /shortened to fit/);
  world.close();
});

test("an empty world dump right after a server start is retried; deletes during the load stick", async () => {
  const state = makeDump();
  let dumps = 0;
  const world = new World({ name: "test", password: PASSWORD }, {
    dumpRetryMs: 1,
    connect: async () => {
      const socket = new FakeSocket(state);
      const emit = socket.emit.bind(socket);
      socket.emit = (event, ...args) => {
        if (event !== "world") return emit(event, ...args);
        const ack = args.pop();
        if (++dumps < 3) return ack({});
        const stale = structuredClone(state);
        state.actors = state.actors.filter((a) => a._id !== "a2");
        socket.receive("modifyDocument", { type: "Actor", action: "delete", operation: {}, result: ["a2"] });
        return ack(stale);
      };
      return { socket, userId: "gm", status: { version: "14.363" } };
    },
  });
  await world.sync();
  assert.equal(dumps, 3);
  assert.equal(world.docs.get("Actor").has("a2"), false);
  world.close();
});
