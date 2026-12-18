// Live test against a DISPOSABLE local world: drives the server over stdio with a real MCP client,
// and a second socket writes (then deletes) "ZZ-mcp-live" documents to check live updates.
//   MOINENS_MCP_LIVE_URL=http://localhost:30001 MOINENS_MCP_LIVE_WORLD=my-test-world node test/live.mjs
// Optional: MOINENS_MCP_LIVE_USER (default Gamemaster), MOINENS_MCP_LIVE_PASSWORD (default empty),
// MOINENS_MCP_LIVE_WORLD (required): id of the disposable world, a guard against writing elsewhere.
// MOINENS_MCP_LIVE_STOP / MOINENS_MCP_LIVE_START: shell commands that stop/start that Foundry server
// (enables the restart check). Refuses port 30000 and non-loopback hosts.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { login, request } from "../src/foundry/login.mjs";

const url = new URL(process.env.MOINENS_MCP_LIVE_URL ?? "http://invalid");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port && url.port !== "30000", "set MOINENS_MCP_LIVE_URL to a local test server, not port 30000");
const config = { name: "live", url: url.origin, user: process.env.MOINENS_MCP_LIVE_USER ?? "Gamemaster", password: process.env.MOINENS_MCP_LIVE_PASSWORD ?? "" };

const dir = mkdtempSync(join(tmpdir(), "moinens-mcp-live-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ connections: { live: { url: config.url, user: config.user, password: config.password } } }));

const outputs = [];
let stderr = "";
async function start(mode) {
  const client = new Client({ name: "live-test", version: "0" }, mode ? { versionNegotiation: { mode } } : {});
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/index.mjs", import.meta.url))],
    env: { ...process.env, MOINENS_MCP_CONFIG: join(dir, "config.json"), MOINENS_MCP_CONNECTION: "live" },
    stderr: "pipe",
  });
  transport.stderr.on("data", (d) => { stderr += d; });
  await client.connect(transport);
  return client;
}

let client;
async function call(name, args = {}, { expectError = false } = {}) {
  const t0 = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  outputs.push(text);
  if (!expectError) assert.ok(!result.isError, `${name}: ${text.slice(0, 300)}`);
  const json = result.isError ? null : JSON.parse(text.replace(/\n\[(shortened|cut)[^\]]*\]$/, ""));
  return { isError: !!result.isError, text, json, ms: Date.now() - t0 };
}
const ok = (label, info = "") => console.log(`ok  ${label} ${info}`);

let writer;
const created = [];
async function modify(type, action, operation) {
  const r = await request(writer.socket, "modifyDocument", { type, action, operation });
  assert.ok(!r.error, `${action} ${type}: ${r.error?.message}`);
  return r.result ?? r.results?.at(-1)?.result;
}
const settle = () => new Promise((r) => setTimeout(r, 700));

try {
  client = await start();
  const { tools } = await client.listTools();
  assert.ok(tools.every((t) => t.annotations.readOnlyHint));
  ok("handshake (legacy era, as Claude Code)", `${client.getNegotiatedProtocolVersion()}, ${tools.length} tools: ${tools.map((t) => t.name).join(" ")}`);

  const status = (await call("status")).json;
  assert.equal(status.world.id, process.env.MOINENS_MCP_LIVE_WORLD, "set MOINENS_MCP_LIVE_WORLD to the id of the disposable world; nothing is written otherwise");
  ok("status", `Foundry ${status.version}, system ${status.system.id} ${status.system.version}, ${status.modules.length} modules, ${JSON.stringify(status.counts)}, packs ${status.compendiums}`);

  writer = await login(config);

  const actors = await call("actor_search", { limit: 100 });
  const withItems = actors.json.items.filter((a) => a.items > 0);
  assert.ok(withItems.length, "need an actor with items");
  const actor = await call("actor_get", { actor: withItems[0].id });
  assert.ok(actor.json.items.items[0].name, "embedded items are full objects");
  assert.ok(Object.keys(actor.json.system).length);
  ok("actor_search/actor_get", `${actors.json.total} actors; first with items: ${actor.text.length} chars, ${actor.json.items.total} items, text fields ${Object.keys(actor.json.text).length}, ${actor.ms} ms`);
  await call("actor_get", { actor: withItems[0].id, itemId: actor.json.items.items[0].id });

  let biggest = 0;
  for (const a of actors.json.items) biggest = Math.max(biggest, (await call("actor_get", { actor: a.id })).text.length);
  ok("actor_get on every listed actor", `${actors.json.items.length} actors, largest reply ${biggest} chars`);

  const journals = await call("journal_search", { limit: 100 });
  const journal = await call("journal_get", { journal: journals.json.items.find((j) => j.pageCount).id });
  ok("journal_search/journal_get", `${journals.json.total} journals; first: ${journal.json.pages.length} pages, ${journal.text.length} chars`);

  const everything = await call("search", { includePacks: true });
  const packs = await call("list_packs");
  const pack = packs.json.items.find((p) => p.entries && p.type === "Item") ?? packs.json.items.find((p) => p.entries);
  const entries = await call("list_packs", { pack: pack.id });
  const doc = await call("get", { uuid: entries.json.items[0].uuid });
  assert.ok(doc.json.data.name);
  ok("search/list_packs/get(compendium)", `${everything.json.total} hits incl. compendiums, ${packs.json.total} packs, ${doc.text.length} chars`);
  const scenes = await call("search", { types: ["Scene"] });
  if (scenes.json.total) await call("get", { uuid: scenes.json.items[0].uuid });
  await call("search", { types: ["ChatMessage", "RollTable", "Playlist", "Macro", "Combat"] });
  for (const type of ["Actor", "Item", "JournalEntry"]) await call("list_folder", { type });
  const described = await call("describe", { type: "Actor", subtype: actors.json.items[0].type });
  ok("list_folder/describe", `${described.json.total} fields for actor subtype ${actors.json.items[0].type}`);

  /* ---------- live updates ---------- */
  const fake = "sk-" + "test-" + "a9".repeat(16);
  const [j] = await modify("JournalEntry", "create", { data: [{ name: "ZZ-mcp-live journal", pages: [{ name: "Note", type: "text", text: { content: `<p>quetzalcoatl harbour ${fake}</p>` } }] }] });
  created.push(["JournalEntry", j._id]);
  await settle();
  assert.equal((await call("journal_search", { query: "quetzalcoatl" })).json.items[0].id, j._id);
  const read = await call("journal_get", { journal: j._id });
  assert.ok(read.text.includes("[REDACTED]") && !read.text.includes(fake));
  ok("created journal appears without reconnect, fake key redacted");

  const [page] = await modify("JournalEntryPage", "update", { parentUuid: `JournalEntry.${j._id}`, updates: [{ _id: j.pages[0]._id, "text.content": "<p>axolotl lagoon</p>" }] });
  assert.ok(page);
  await settle();
  assert.equal((await call("journal_search", { query: "axolotl" })).json.total, 1);
  assert.equal((await call("journal_search", { query: "quetzalcoatl" })).json.total, 0);
  ok("edited page (embedded update) is seen");

  const [a] = await modify("Actor", "create", { data: [{ name: "ZZ-mcp-live actor", type: actors.json.items[0].type }] });
  created.push(["Actor", a._id]);
  await modify("Item", "create", { parentUuid: `Actor.${a._id}`, data: [{ name: "ZZ-mcp-live item", type: actor.json.items.items[0].type }] });
  await settle();
  const fresh = (await call("actor_get", { actor: "ZZ-mcp-live actor" })).json;
  assert.equal(fresh.items.items[0].name, "ZZ-mcp-live item");
  ok("new actor with an embedded item is seen");

  await modify("Actor", "delete", { ids: [a._id] });
  await modify("JournalEntry", "delete", { ids: [j._id] });
  created.length = 0;
  await settle();
  assert.equal((await call("actor_search", { query: "ZZ-mcp-live" })).json.total, 0);
  assert.equal((await call("journal_search", { query: "ZZ-mcp-live" })).json.total, 0);
  ok("deletions are seen");

  /* ---------- 2026-07-28 era ---------- */
  const legacy = client;
  client = await start("auto");
  assert.equal(client.getProtocolEra(), "modern");
  await call("status");
  ok("modern era client", client.getNegotiatedProtocolVersion());
  await client.close();
  client = legacy;

  /* ---------- restart ---------- */
  const { MOINENS_MCP_LIVE_STOP: stop, MOINENS_MCP_LIVE_START: startCmd } = process.env;
  if (stop && startCmd) {
    writer.socket.close();
    writer = null;
    execSync(stop, { stdio: "ignore" });
    await settle();
    const down = await call("status", {}, { expectError: true });
    assert.ok(down.isError);
    ok("Foundry stopped: clear error", `"${down.text}"`);
    execSync(startCmd, { stdio: "ignore" });
    const t0 = Date.now();
    let back;
    do {
      await new Promise((r) => setTimeout(r, 2000));
      back = await call("status", {}, { expectError: true });
    } while (back.isError && Date.now() - t0 < 120_000);
    assert.ok(!back.isError, back.text);
    ok("same server process reconnected after the restart", `${Math.round((Date.now() - t0) / 1000)} s`);
    assert.ok((await call("actor_search")).json.total);
  }

  const leak = outputs.join("\n").match(/\bsk-[A-Za-z0-9_-]{20,}|\bAIza[0-9A-Za-z_-]{30,}|\bghp_[A-Za-z0-9]{20,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|"(password|passwordSalt|apiKey)":\s*"(?!\[REDACTED\]|")/);
  assert.ok(!leak, "a credential-shaped string reached the client");
  ok("no credential-shaped string in any reply", `${outputs.length} replies`);
  console.log("LIVE TEST PASSED");
} catch (e) {
  console.error("LIVE TEST FAILED:", e.message);
  console.error(stderr.slice(-2000));
  process.exitCode = 1;
} finally {
  if (created.length) {
    writer ??= await login(config);
    for (const [type, id] of created) await modify(type, "delete", { ids: [id] }).catch((e) => console.error("cleanup", type, id, e.message));
  }
  writer?.socket.close();
  await client?.close().catch(() => {});
  rmSync(dir, { recursive: true, force: true });
}
