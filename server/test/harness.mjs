// A fake world that stores what is written, with a fake GM tab, around the real engine and tools.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { World } from "../src/foundry/world.mjs";
import { callTool } from "../src/server.mjs";
import { TOOLS } from "../src/tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import { Writer } from "../src/write/engine.mjs";
import { History } from "../src/write/history.mjs";
import { StaleCheck } from "../src/stale-check.mjs";
import { merge, expand } from "../src/write/diff.mjs";
import { makeDump, FakeSocket, SECRET } from "./fixture.mjs";

export { SECRET };

const KEYS = { Actor: "actors", JournalEntry: "journal", Folder: "folders" };

/** A FakeSocket that applies writes; `bridge` answers userQuery like the module would. */
class StoreSocket extends FakeSocket {
  gmTab = false;
  confirm = true;
  silentWrite = false;
  dropWrite = false;
  writes = [];
  emit(event, ...args) {
    if (event === "modifyDocument" && args[0].action !== "get") {
      const [{ type, action, operation }, ack] = args;
      this.writes.push({ type, action, operation });
      if (!operation.dryRun) this.apply(type, action, operation);
      const result = action === "delete" ? operation.ids : operation.data ?? operation.updates;
      return ack({ type, action, operation, result }), true;
    }
    if (event === "modifyDocument" && args[0].type === "Setting") {
      const found = this.state.settings.filter((s) => s.key === args[0].operation.query.key);
      return args[1]({ result: found }), true;
    }
    if (event === "modifyDocument" && args[0].type === "Folder") {
      const ids = args[0].operation.query._id__in;
      return args[1]({ result: structuredClone(this.state.folders.filter((d) => ids.includes(d._id))) }), true;
    }
    if (event === "userQuery") {
      const [userId, , , data, , ack] = args;
      if (!this.gmTab) return true; // Foundry never answers for a user without a tab
      if (data.kind === "ping") return ack({ status: "fulfilled", value: { allowEdits: true } }), true;
      if (data.dryRun) return ack({ status: "fulfilled", value: { ops: data.ops } }), true;
      if (data.kind === "confirm") {
        this.onConfirm?.();
        return ack(this.confirm ? { status: "fulfilled", value: { confirmed: true } } : { status: "rejected", reason: "deletion was not confirmed by the Gamemaster" }), true;
      }
      if (this.dropWrite) return ack({ status: "rejected", reason: "operation has timed out" }), true;
      for (const op of data.ops) {
        const doc = { ...op.data, _id: op.id };
        this.apply(op.type, op.action, {
          parentUuid: op.parent && `${op.parent.type}.${op.parent.id}`,
          data: [doc], updates: [doc], ids: [op.id], recursive: !op.replace,
        });
      }
      if (!this.silentWrite) ack({ status: "fulfilled", value: { done: data.ops.length } });
      else ack({ status: "rejected", reason: "operation has timed out" });
      return true;
    }
    return super.emit(event, ...args);
  }
  apply(type, action, operation) {
    let list, field;
    if (operation.parentUuid) {
      const [rootType, rootId] = operation.parentUuid.split(".");
      const root = this.state[KEYS[rootType]].find((d) => d._id === rootId);
      field = { Item: "items", JournalEntryPage: "pages", JournalEntryCategory: "categories" }[type];
      list = root[field] ??= [];
    } else list = this.state[KEYS[type]];
    if (action === "create") list.push(...structuredClone(operation.data));
    if (action === "delete") for (const id of operation.ids) list.splice(list.findIndex((d) => d._id === id), 1);
    if (action === "update") {
      for (const u of operation.updates) {
        const i = list.findIndex((d) => d._id === u._id);
        list[i] = operation.recursive === false ? { ...list[i], ...structuredClone(u) } : merge(list[i], expand(u));
      }
    }
  }
}

/** stale: true gives the calls an MCP session with the read-before-write check (h.session). */
export async function setup({ allowEdits = true, module = true, readOnly = false, stale = false } = {}) {
  const state = makeDump();
  if (module) state.modules.push({ id: "moinens-mcp", title: "Bridge", version: "0.2.0", active: true });
  state.settings.push({ key: "moinens-mcp.allowEdits", value: JSON.stringify(allowEdits) });
  let socket;
  const config = { name: "test", password: "config-password-777", readOnly, confirmSeconds: 1 };
  const world = new World(config, {
    connect: async () => {
      socket = new StoreSocket(state);
      return { socket, userId: "gm", status: { version: "14.363" } };
    },
  });
  await world.sync();
  const dir = mkdtempSync(join(tmpdir(), "moinens-mcp-test-"));
  world.writer = new Writer(world, { history: new History(dir), config, timeouts: { ping: 20, write: 50 } });
  const session = stale ? new StaleCheck() : null;
  const call = async (name, args = {}) => {
    const result = await callTool(world, [...TOOLS, ...WRITE_TOOLS].find((t) => t.name === name), args, session);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  const journal = () => state.journal.find((j) => j._id === "j1");
  return { world, state, call, journal, dir, session, socket: () => socket };
}
