import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { DOCUMENT_TOOLS } from "../src/documents-tools.mjs";

const KEY = "plain-value-9431";

async function start(t) {
  const made = await setup();
  t.after(() => { made.world.close(); rmSync(made.dir, { recursive: true, force: true }); });
  return made;
}

test("a connection lost during a write is reported as 'may have happened' and stays in the history", async (t) => {
  const { world, call, socket } = await start(t);
  const s = socket();
  const emit = s.emit.bind(s);
  s.emit = (event, ...args) => {
    if (event !== "modifyDocument" || args[0].action === "get") return emit(event, ...args);
    emit(event, ...args.slice(0, -1), () => {}); // written, the answer is lost with the connection
    s.connected = false;
    s.receive("disconnect", "transport close");
    return true;
  };
  const result = await call("journal_update", { journal: "j1", name: "Renamed" });
  assert.match(result.error, /may have been made.*undo id/);
  const [entry] = world.writer.summary();
  assert.equal(entry.status, "unknown");
});

test("the report of a change hides values stored under credential keys", async (t) => {
  const { state, call, socket } = await start(t);
  socket().gmTab = true;
  state.actors[1].system = { apiKey: KEY };
  const result = await call("actor_update", { actor: "a2", system: { apiKey: "replacement-000" }, dryRun: true });
  assert.equal(result.changes?.[0].fields[0].path, "system.apiKey", JSON.stringify(result));
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test("a setting changed after connecting is learned although the broadcast has no key", async (t) => {
  const { world, state } = await start(t);
  world.apply({ type: "Setting", action: "create", operation: {}, result: [{ _id: "s9", key: "other.apiKey", value: JSON.stringify("first-value-111") }] });
  world.apply({ type: "Setting", action: "update", operation: {}, result: [{ _id: "s9", value: JSON.stringify(KEY) }] });
  assert.equal(world.redactor.text(`x ${KEY}`), "x [REDACTED]");
  const modules = Object.fromEntries(state.modules.map((m) => [m.id, m.id === "off"]));
  world.apply({ type: "Setting", action: "create", operation: {}, result: [{ _id: "mc", key: "core.moduleConfiguration", value: "{}" }] });
  world.apply({ type: "Setting", action: "update", operation: {}, result: [{ _id: "mc", value: JSON.stringify(modules) }] });
  assert.deepEqual(world.info.modules.map((m) => m.id), ["off"]);
});

test("bulk_update makes a new parent folder once", async (t) => {
  const { world } = await start(t);
  let ops;
  world.writer.run = async (plan) => { ops = (await plan()).ops; return {}; };
  const result = await callTool(world, DOCUMENT_TOOLS.find((x) => x.name === "bulk_update"), {
    type: "Actor", createFolder: true,
    updates: [{ doc: "a2", changes: { folder: "New/X" } }, { doc: "a3", changes: { folder: "New/Y" } }],
  });
  assert.ok(!result.isError, result.content[0].text);
  assert.deepEqual(ops.filter((o) => o.type === "Folder").map((o) => o.data.name), ["New", "X", "Y"]);
});
