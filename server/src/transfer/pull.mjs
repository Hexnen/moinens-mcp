// Copy the running world (host) into the local Foundry data folder.
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { request, FoundryError } from "../foundry/login.mjs";
import { ToolError } from "../tools.mjs";
import { joinData, localPath, referencedAssets, under } from "./paths.mjs";
import { walk, download, pool } from "./remote.mjs";
import { assertClosed, flatten, hydrate, loadLevel, readRecords, writeRecords } from "./leveldb.mjs";

/** Database name -> key in the "world" dump. */
const DUMP = {
  actors: "actors", cards: "cards", combats: "combats", folders: "folders", items: "items", journal: "journal",
  macros: "macros", messages: "messages", playlists: "playlists", scenes: "scenes", settings: "settings",
  tables: "tables", users: "users",
};
/** Not part of the dump: asked for separately. */
const EXTRA = { fog: "FogExploration", effects: "ActiveEffect" };
export const PACK_COLLECTION = {
  Actor: "actors", Item: "items", JournalEntry: "journal", Scene: "scenes", RollTable: "tables",
  Playlist: "playlists", Cards: "cards", Macro: "macros", Adventure: "adventures",
};
export const SAFE_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

async function getAll(conn, type, more = {}) {
  const r = await request(conn.socket, "modifyDocument", { type, action: "get", operation: { query: {}, ...more } });
  if (r?.error) throw new FoundryError("protocol", `Foundry refused to read ${type}: ${r.error.message}`);
  return r?.result ?? [];
}

/** Every database of the world as {path inside the world folder: [[collection, documents]]}. */
async function readWorld(conn) {
  const dump = await request(conn.socket, "world");
  if (!dump?.world) throw new FoundryError("protocol", "Foundry returned no world data; try again shortly");
  const databases = {};
  for (const [name, key] of Object.entries(DUMP)) databases[`data/${name}`] = [[name, dump[key] ?? []]];
  for (const [name, type] of Object.entries(EXTRA)) databases[`data/${name}`] = [[name, await getAll(conn, type)]];
  for (const pack of dump.packs ?? []) {
    if (pack.packageType !== "world") continue;
    const collection = PACK_COLLECTION[pack.type];
    if (!collection || !SAFE_NAME.test(pack.name)) throw new ToolError(`cannot copy the world compendium "${pack.name}" (${pack.type})`);
    databases[`packs/${pack.name}`] = [[collection, await getAll(conn, pack.type, { pack: `world.${pack.name}` })], ["folders", pack.folders ?? []]];
  }
  return { dump, databases };
}

export async function pullWorld({ conn, config, dryRun = false, replace = false }) {
  if (!config.localData) throw new ToolError('set "localData" in the config: the Foundry user data folder on this PC (it contains Data/)');
  const ClassicLevel = loadLevel(config.foundryApp);
  const { dump, databases } = await readWorld(conn);
  const id = dump.world.id;
  if (!SAFE_NAME.test(id)) throw new ToolError(`unexpected world id "${id}"`);
  const data = join(config.localData, "Data");
  if (!existsSync(data)) throw new ToolError(`no Data folder in localData: ${config.localData}`);
  const target = join(data, "worlds", id);
  const present = existsSync(target);
  const prefix = `worlds/${id}`;
  const files = (await walk(conn, prefix)).filter((f) => f.startsWith(`${prefix}/`) && !f.startsWith(`${prefix}/data/`) && !f.startsWith(`${prefix}/packs/`) && !f.split("/").includes(".."));
  const assets = [...referencedAssets(Object.values(databases))].filter((p) => !under(p, prefix) && !/^worlds\/[^/]+\/(data|packs)\//i.test(p));
  const counts = Object.fromEntries(Object.entries(databases).map(([path, sets]) => [path, sets.reduce((n, [, docs]) => n + docs.length, 0)]));
  const plan = { world: id, system: `${dump.system.id} ${dump.system.version}`, target, existsLocally: present, documents: counts, worldFiles: files.length, otherAssets: assets.length };
  if (dryRun) return { dryRun: true, nothingWritten: true, ...plan };
  if (present && !replace) throw new ToolError(`the world "${id}" already exists on this PC. With replace: true it is moved to a backup folder first.`);
  if (present) await assertClosed(ClassicLevel, target);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const staging = join(config.localData, "_mcp-staging", `${id}-${stamp}`);
  try {
    await mkdir(staging, { recursive: true });
    const failed = await pool(files, async (path) => {
      if (await download(conn, path, localPath(staging, path.slice(prefix.length + 1))) === null) throw new Error("not found");
    });

    const differing = [];
    for (const [path, sets] of Object.entries(databases)) {
      const rows = [];
      for (const [collection, docs] of sets) for (const doc of docs) flatten(collection, doc, rows);
      const dir = localPath(staging, path);
      await mkdir(dir, { recursive: true });
      await writeRecords(ClassicLevel, dir, rows);
      // read back and compare document by document
      const records = await readRecords(ClassicLevel, dir);
      for (const [collection, docs] of sets) {
        const stored = new Map(hydrate(collection, records).map((d) => [d._id, d]));
        for (const doc of docs) if (!isDeepStrictEqual(stored.get(doc._id), doc)) differing.push(`${path}:${doc._id}`);
      }
    }

    const manifestPath = join(staging, "world.json");
    let manifest;
    try { manifest = JSON.parse((await readFile(manifestPath, "utf8")).replace(/^﻿/, "")); } catch { manifest = { ...dump.world }; }
    // Foundry never sends password hashes: without this nobody could log in to the copy
    await writeFile(manifestPath, JSON.stringify({ ...manifest, id, resetKeys: true }, null, 2));

    // assets elsewhere in Data: added when missing, never written over what is already here
    const kept = [], missing = [];
    let added = 0, n = 0;
    const assetFailed = await pool(assets, async (path) => {
      const to = localPath(data, path);
      if (existsSync(to)) return void kept.push(path);
      const temp = localPath(staging, `_assets/${n++}`);
      if (await download(conn, path, temp) === null) return void missing.push(path);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(temp, joinData(data, path));
      added++;
    });
    await rm(join(staging, "_assets"), { recursive: true, force: true });

    const incomplete = failed.length > 0 || differing.length > 0;
    // never trade a good local world for a copy with holes
    if (present && incomplete) {
      return {
        ok: false, ...plan, localWorldUnchanged: true, incompleteCopyLeftIn: staging,
        ...(failed.length ? { failed: failed.slice(0, 30), failedCount: failed.length } : {}),
        ...(differing.length ? { storedDifferently: differing.slice(0, 30), storedDifferentlyCount: differing.length } : {}),
        note: "The copy is incomplete, so the existing world was not replaced. Run world_pull again.",
      };
    }
    let backup;
    if (present) {
      backup = join(config.localData, "_mcp-backups", `${id}-${stamp}`);
      await mkdir(dirname(backup), { recursive: true });
      await rename(target, backup);
    }
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(staging, target);
    } catch (e) {
      if (backup) await rename(backup, target);
      throw e;
    }

    return {
      ok: !failed.length && !assetFailed.length && !differing.length,
      ...plan, ...(backup ? { previousWorldMovedTo: backup } : {}),
      filesCopied: files.length - failed.length,
      otherAssetsAdded: added, otherAssetsAlreadyHere: kept.length,
      ...(missing.length ? { otherAssetsNotOnHost: missing.slice(0, 30), otherAssetsNotOnHostCount: missing.length } : {}),
      ...(failed.length || assetFailed.length ? { failed: [...failed, ...assetFailed].slice(0, 30), failedCount: failed.length + assetFailed.length } : {}),
      ...(differing.length ? { storedDifferently: differing.slice(0, 30), storedDifferentlyCount: differing.length } : {}),
      notes: [
        "Passwords cannot be copied: every user of the copy gets an empty password on its first launch. Set them before letting anyone in.",
        "Modules and the system are not copied: install the same versions on this PC.",
        "The API key store of moinens-ai-gen is not copied.",
      ],
    };
  } catch (e) {
    await rm(staging, { recursive: true, force: true });
    if (e.code === "EPERM" || e.code === "EBUSY") throw new ToolError(`cannot move the local world, close it in Foundry first (${e.code})`);
    throw e;
  }
}
