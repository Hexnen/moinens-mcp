// World databases on this PC, in the layout Foundry uses: "!actors!<id>", "!actors.items!<actor>.<id>".
// classic-level comes with the installed Foundry application, so nothing extra is downloaded.
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ToolError } from "../tools.mjs";

const effects = {};
/** Embedded collections of each primary document: how a nested document splits into database records. */
export const TREE = {
  actors: { items: { effects }, effects },
  items: { effects },
  journal: { pages: {}, categories: {} },
  scenes: {
    drawings: {}, tokens: { delta: { items: { effects }, effects } }, lights: {}, notes: {}, sounds: {},
    regions: { behaviors: {} }, templates: {}, tiles: {}, walls: {}, levels: {},
  },
  tables: { results: {} },
  playlists: { sounds: {} },
  cards: { cards: {} },
  combats: { combatants: {}, groups: {} },
};

/** Database records [key, value] of one nested document. */
export function flatten(collection, doc, rows = []) {
  const visit = (document, tree, sub, ids) => {
    const stored = { ...document };
    for (const [field, child] of Object.entries(tree)) {
      const value = stored[field];
      const one = (c) => { visit(c, child, `${sub}.${field}`, [...ids, c._id]); return c._id; };
      if (Array.isArray(value)) stored[field] = value.map((v) => (v && typeof v === "object" ? one(v) : v));
      else if (value && typeof value === "object" && value._id) stored[field] = one(value);
    }
    rows.push([`!${sub}!${ids.join(".")}`, stored]);
  };
  visit(doc, TREE[collection] ?? {}, collection, [doc._id]);
  return rows;
}

/** The nested documents of one collection from its records (a Map). */
export function hydrate(collection, records) {
  const build = (stored, tree, sub, ids) => {
    const doc = { ...stored };
    for (const [field, child] of Object.entries(tree)) {
      const value = doc[field];
      const one = (id) => {
        const path = [...ids, id];
        const found = records.get(`!${sub}.${field}!${path.join(".")}`);
        return found ? build(found, child, `${sub}.${field}`, path) : null;
      };
      if (Array.isArray(value)) doc[field] = value.map((v) => (typeof v === "string" ? one(v) : v)).filter(Boolean);
      else if (typeof value === "string") doc[field] = one(value);
    }
    return doc;
  };
  const prefix = `!${collection}!`;
  const out = [];
  for (const [key, value] of records) {
    if (key.startsWith(prefix)) out.push(build(value, TREE[collection] ?? {}, collection, [key.slice(prefix.length)]));
  }
  return out;
}

export function loadLevel(foundryApp) {
  try {
    return createRequire(join(foundryApp, "package.json"))("classic-level").ClassicLevel;
  } catch {
    throw new ToolError(`the Foundry application was not found at "${foundryApp}" (set "foundryApp" to its resources/app folder)`);
  }
}

async function open(ClassicLevel, dir, createIfMissing) {
  const db = new ClassicLevel(dir, { keyEncoding: "utf8", valueEncoding: "json", createIfMissing });
  try {
    await db.open();
  } catch (e) {
    throw new ToolError(`cannot open the database ${dir}: ${e.cause?.code === "LEVEL_LOCKED" ? "the world is running, close it first" : (e.cause?.message ?? e.message)}`);
  }
  return db;
}

export async function writeRecords(ClassicLevel, dir, rows) {
  const db = await open(ClassicLevel, dir, true);
  try { await db.batch(rows.map(([key, value]) => ({ type: "put", key, value }))); } finally { await db.close(); }
}

export async function readRecords(ClassicLevel, dir) {
  const db = await open(ClassicLevel, dir, false);
  try { return new Map(await db.iterator().all()); } finally { await db.close(); }
}

/** Throws when a running Foundry holds the world. */
export async function assertClosed(ClassicLevel, worldDir) {
  const data = join(worldDir, "data");
  if (!existsSync(data)) return;
  for (const name of readdirSync(data)) {
    if (existsSync(join(data, name, "CURRENT"))) await (await open(ClassicLevel, join(data, name), false)).close();
  }
}
