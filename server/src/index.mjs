#!/usr/bin/env node
// stdio entry point. stdout carries the protocol; all logging goes to stderr.
import { join } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.mjs";
import { World } from "./foundry/world.mjs";
import { createServer } from "./server.mjs";
import { homeDir } from "./config.mjs";
import { History } from "./write/history.mjs";
import { Writer } from "./write/engine.mjs";

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`moinens-mcp: ${e.message}`);
  process.exit(1);
}

const log = (message) => console.error(`moinens-mcp: ${world.redactor.text(message)}`);
const world = new World(config, { log });
world.writer = new Writer(world, { history: new History(join(homeDir(), "history")), config });
const handle = serveStdio(() => createServer(world), { onerror: (e) => log(e.message) });

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  world.close();
  await handle.close().catch(() => {});
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

world.sync().catch((e) => log(e.message)); // warm the cache; tools retry on their own
