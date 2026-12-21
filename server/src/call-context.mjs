// The tool call a change belongs to, for the engine (write/engine.mjs), which sees only the request a tool builds:
// {tool, targets()}, targets = keys of the existing documents the call writes to ("Scene.s.Note.n", "Actor.a#actor"...),
// found as the read-before-write check finds them (stale-check.mjs WRITES). Set by callTool (server.mjs).
import { AsyncLocalStorage } from "node:async_hooks";

export const toolCall = new AsyncLocalStorage();
