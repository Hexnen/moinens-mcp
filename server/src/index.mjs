#!/usr/bin/env node
// stdio entry point. stdout carries the protocol; all logging goes to stderr.
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.mjs";
import { World } from "./foundry/world.mjs";
import { createServer } from "./server.mjs";

let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`moinens-mcp: ${e.message}`);
  process.exit(1);
}

const log = (message) => console.error(`moinens-mcp: ${world.redactor.text(message)}`);
const world = new World(config, { log });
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
