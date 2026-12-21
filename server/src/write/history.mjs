// The undo journal: one JSON file per change, on this computer, outside Foundry's Data folder.
// It holds unfiltered document content (needed to restore it), so it is never returned to the model.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomId } from "./diff.mjs";

// Newest entries kept per world, and a cap on the folder size (the oldest go first). MOINENS_MCP_HISTORY_KEEP / _MB override.
const KEEP = Number(process.env.MOINENS_MCP_HISTORY_KEEP) > 0 ? Math.floor(Number(process.env.MOINENS_MCP_HISTORY_KEEP)) : 2000;
const MAX_BYTES = (Number(process.env.MOINENS_MCP_HISTORY_MB) > 0 ? Number(process.env.MOINENS_MCP_HISTORY_MB) : 1024) * 1024 * 1024;
const safe = (s) => String(s).replace(/[^\w.-]+/g, "_");

export class History {
  constructor(dir, keep = KEEP) {
    this.dir = dir;
    this.keep = keep;
  }

  #dir(scope) {
    const dir = join(this.dir, safe(scope));
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  newId() {
    this.last = Math.max(Date.now(), (this.last ?? 0) + 1); // ids sort by time
    return `${this.last.toString(36)}-${randomId(4)}`;
  }

  save(scope, entry) {
    const dir = this.#dir(scope);
    const file = join(dir, `${entry.id}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(entry));
    renameSync(`${file}.tmp`, file);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
    for (const f of files.slice(0, -this.keep)) rmSync(join(dir, f), { force: true });
    // Size cap: drop the oldest until under it, but never the entry just written.
    const left = files.slice(-this.keep);
    const sizes = left.map((f) => { try { return statSync(join(dir, f)).size; } catch { return 0; } });
    let total = sizes.reduce((a, b) => a + b, 0);
    for (let i = 0; i < left.length - 1 && total > MAX_BYTES; i++) { rmSync(join(dir, left[i]), { force: true }); total -= sizes[i]; }
  }

  remove(scope, id) {
    rmSync(join(this.#dir(scope), `${safe(id)}.json`), { force: true });
  }

  /** Newest first. */
  list(scope) {
    const dir = this.#dir(scope);
    return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().reverse().flatMap((f) => {
      try { return [JSON.parse(readFileSync(join(dir, f), "utf8"))]; } catch { return []; }
    });
  }
}
