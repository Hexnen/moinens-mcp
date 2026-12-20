import { test } from "node:test";
import assert from "node:assert/strict";
import { fit, paginate, sliceText } from "../src/text.mjs";
import { createRedactor } from "../src/redact.mjs";
import { expand } from "../src/write/diff.mjs";
import { areasOfTool, permitted } from "../src/permissions.mjs";
import { setup } from "./harness.mjs";

const long = (n, i) => `${i} ${"x".repeat(n)}`;

test("a page too big for one result is cut and nextOffset follows, nothing is skipped", () => {
  const all = Array.from({ length: 250 }, (_, i) => ({ i, text: long(700, i) }));
  const seen = [];
  for (let offset = 0; offset !== undefined;) {
    const out = JSON.parse(fit({ document: "x", ...paginate(all, { limit: 100, offset }) }));
    seen.push(...out.items.map((x) => x.i));
    assert.ok(out.items.every((x) => x.text.length > 700));
    offset = out.nextOffset;
  }
  assert.deepEqual(seen, all.map((x) => x.i));
});

test("a cut chat page drops the oldest, which the next offset returns", () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ id: i, text: long(1500, i) }));
  const out = JSON.parse(fit({ total: 90, offset: 30, nextOffset: 60, messages }));
  assert.equal(out.messages.at(-1).id, 29);
  assert.equal(out.nextOffset, 30 + out.messages.length);
});

test("cut file lists, journal pages and text slices keep their continuation", () => {
  const files = Array.from({ length: 500 }, (_, i) => `worlds/w/${long(90, i)}.webp`);
  const list = JSON.parse(fit({ folders: [], offset: 500, files, totalFiles: 1000 }));
  assert.equal(list.nextOffset, 500 + list.files.length);

  const content = [0, 1, 2].map((n) => ({ n, ...sliceText("y".repeat(15000), 0, 15000) }));
  const journal = JSON.parse(fit({ pages: [], content }));
  assert.equal(journal.nextPage, journal.content.length);

  const slice = JSON.parse(fit({ path: "p", ...sliceText('"'.repeat(60000), 100, 30000) }));
  assert.equal(slice.nextOffset, 100 + slice.text.length);
  assert.ok(JSON.stringify(slice, null, 1).length <= 40000);
});

test("a write after Foundry asked for a reload connects again instead of crashing", async () => {
  const { world, socket } = await setup();
  socket().receive("reload");
  assert.equal(world.info, null);
  await world.writer.assertAllowed();
  assert.ok(world.info);
  world.close();
});

test("a secret that begins with another one is hidden whole", () => {
  const redactor = createRedactor(["password1", "password1-and-more"]);
  assert.equal(redactor.text("a password1-and-more b"), "a [REDACTED] b");
});

test("dot paths and nested objects merge deeply in either order", () => {
  assert.deepEqual(expand({ "a.b.d": 2, a: { b: { c: 1 } } }), { a: { b: { c: 1, d: 2 } } });
});

test("showing the picture of a document needs reading its area", async () => {
  const { world, state } = await setup();
  state.settings.push({ key: "moinens-mcp.reads", value: JSON.stringify({ actors: false }) });
  state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({ actors: false }) });
  const tool = { name: "table_show_image", write: true, run: () => ({ ok: true }) };
  assert.ok(areasOfTool(tool.name));
  await assert.rejects(permitted(world, tool, { uuid: "Actor.a1" }), /switched off reading/);
  assert.deepEqual(await permitted(world, tool, { path: "worlds/w/a.webp" }), { ok: true });
  world.close();
});

test("search within a folder does not add compendium entries", async () => {
  const { call, world } = await setup();
  const out = await call("search", { types: ["Actor"], folder: "Villains", includePacks: true });
  assert.ok(out.items.every((e) => !e.pack));
  const items = await call("search", { types: ["Item"], query: "Rope", includePacks: true });
  assert.equal(items.total, 1);
  world.close();
});
