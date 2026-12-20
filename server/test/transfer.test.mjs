import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config.mjs";
import { callTool } from "../src/server.mjs";
import { TRANSFER_TOOLS } from "../src/transfer-tools.mjs";
import { flatten, hydrate } from "../src/transfer/leveldb.mjs";
import { assertWritable, localPath, referencedAssets, remotePath } from "../src/transfer/paths.mjs";
import { createRedactor } from "../src/redact.mjs";

const run = async (name, world, args) => {
  const result = await callTool({ redactor: createRedactor(), sync: async () => {}, ...world }, TRANSFER_TOOLS.find((t) => t.name === name), args);
  return result.content[0].text;
};
const folder = () => mkdtempSync(join(tmpdir(), "mcp-files-"));

test("remote paths cannot climb out, reach the key store or write code", () => {
  assert.equal(remotePath("\\worlds\\w/./maps/"), "worlds/w/maps");
  for (const bad of ["../x", "a/../../b", "c:/x", "worlds/w/moinens-ai-gen-keys-abc/keys.svg"]) assert.throws(() => remotePath(bad));
  for (const bad of ["modules/x/a.png", "Systems", "worlds/w/data/actors", "worlds/w/world.json"]) assert.throws(() => assertWritable(bad));
  assertWritable("worlds/w/maps/a.webp");
});

test("local paths stay inside the files folder, also through links", () => {
  const root = folder(), outside = folder();
  assert.equal(localPath(root, "a/b.png"), join(root, "a", "b.png"));
  assert.throws(() => localPath(root, "../secret"));
  assert.throws(() => localPath(root, join(outside, "x")));
  symlinkSync(outside, join(root, "link"), "junction");
  assert.throws(() => localPath(root, "link/x"), /link/);
});

test("database records round-trip, including token actor deltas", () => {
  const scene = { _id: "s", name: "S", tokens: [{ _id: "t", delta: { _id: "t", items: [{ _id: "i", effects: [{ _id: "e" }] }], effects: [] } }], walls: [{ _id: "w" }], levels: [] };
  const rows = new Map(flatten("scenes", scene));
  assert.deepEqual([...rows.keys()].sort(), ["!scenes!s", "!scenes.tokens!s.t", "!scenes.tokens.delta!s.t.t", "!scenes.tokens.delta.items!s.t.t.i", "!scenes.tokens.delta.items.effects!s.t.t.i.e", "!scenes.walls!s.w"].sort());
  assert.deepEqual(rows.get("!scenes!s").tokens, ["t"]);
  assert.deepEqual(hydrate("scenes", rows), [scene]);
});

test("short names, trailing dots, dot files and ./ do not get past the filters", () => {
  for (const bad of ["worlds/w/MOINEN~1/keys.svg", "worlds/w./x", "a/x ", "a/.hidden.png"]) assert.throws(() => remotePath(bad), bad);
  const found = referencedAssets([{ a: "worlds/w/MOINEN~1/keys.svg", b: "./modules/m/x.png", c: "./worlds/w/./y.png" }]);
  assert.deepEqual([...found], ["worlds/w/y.png"]);
});

test("assets referenced by documents", () => {
  const found = referencedAssets([{ img: "worlds/w/a%20b.webp?x=1", html: '<p><img src="assets/c.png"></p>', core: "icons/svg/x.svg", web: "https://x/y.png", mod: "modules/m/a.png", name: "a.png" }]);
  assert.deepEqual([...found], ["worlds/w/a b.webp", "assets/c.png"]);
});

test("config: transfers are off unless the user switches them on", () => {
  const c = parseConfig({ connections: { x: { url: "http://localhost:1", user: "u", allowWorldPush: "yes" } } });
  assert.equal(c.allowWorldPush, false);
  assert.equal(c.allowOverwrite, false);
  assert.equal(c.adminPassword, "");
});

test("world_push refuses without the switch, and needs no running world", async () => {
  let synced = false;
  assert.match(await run("world_push", { config: {}, sync: async () => { synced = true; } }, { world: "w" }), /allowWorldPush/);
  assert.equal(synced, false);
});

test("uploads are refused without the write switch and from outside the files folder", async () => {
  const filesDir = folder();
  mkdirSync(join(filesDir, "a"));
  const denied = { setting: async () => undefined, config: { filesDir }, writer: { assertAllowed: async () => { throw new Error("read-only: nope"); } } };
  assert.match(await run("files_upload", denied, { from: "a", to: "worlds/w" }), /read-only/);
  const allowed = { setting: async () => undefined, config: { filesDir }, writer: { assertAllowed: async () => {} } };
  assert.match(await run("files_upload", allowed, { from: "../config.json", to: "worlds/w" }), /outside the files folder/);
});
