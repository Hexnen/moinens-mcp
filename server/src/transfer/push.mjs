// Send a local world to the host as a NEW world: Foundry cannot install a world package nor overwrite one.
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { login, request, openSocket, newSession, FoundryError } from "../foundry/login.mjs";
import { ToolError } from "../tools.mjs";
import { assertWritable, isPrivate, joinData, reallyPublic, referencedAssets, under } from "./paths.mjs";
import { upload, exists, makeDirs, pool } from "./remote.mjs";
import { hydrate, loadLevel, readRecords } from "./leveldb.mjs";
import { PACK_COLLECTION, SAFE_NAME } from "./pull.mjs";
import { createRedactor, isSecretSetting } from "../redact.mjs";
import { allText, macroLinks, scanContent } from "../../../scripts/macro-links.mjs";

/** Foundry lowercases and slugifies a new world's id, so only ids it keeps as they are. */
const WORLD_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Folders before content; settings go first of all (module sub-types validate once the module list is in). */
const ORDER = [
  ["Actor", "actors"], ["Item", "items"], ["JournalEntry", "journal"], ["Scene", "scenes"], ["RollTable", "tables"],
  ["Playlist", "playlists"], ["Cards", "cards"], ["Macro", "macros"], ["ChatMessage", "messages"],
  ["Combat", "combats"], ["FogExploration", "fog"], ["ActiveEffect", "effects"],
];
const major = (v) => Number(String(v ?? "").split(".")[0]);

/** What the world's own content holds of what document writes refuse or confirm (active markup, links that run a
 *  macro when clicked), as a report: a pushed world is copied as it is, nothing in it is refused. Macros are code. */
export function contentReport(local) {
  const entries = [...Object.entries(local.docs).filter(([n]) => !["settings", "users", "macros", "fog"].includes(n)).map(([n, docs]) => [n, docs]),
    ...local.packs.filter((p) => p.pack.type !== "Macro").map((p) => [`packs/${p.pack.name}`, p.docs])]
    .flatMap(([where, docs]) => docs.map((d) => ({ type: where, name: d.name ?? d._id, data: d })));
  const active = [];
  const links = [];
  for (const entry of entries) {
    const found = scanContent([entry]);
    if (found.active) active.push(`${entry.type}: "${entry.name}" holds ${found.active.what}`);
    // scanContent stops at active markup; the report still lists the links of that document
    const found2 = found.active ? macroLinks(allText(entry.data)).filter((l) => !l.unknownPack).map((l) => ({ ...l, in: `${entry.type} "${entry.name}"` })) : found.links;
    links.push(...found2.map((l) => `${l.in}: ${l.label ?? l.match}`));
  }
  return {
    contentNotChecked: "the world goes as it is: its documents are not refused or confirmed one by one for active markup or links that run a macro when clicked; what was found is listed here",
    ...(links.length ? { macroLinksFound: links.length, macroLinks: links.slice(0, 20) } : {}),
    ...(active.length ? { activeMarkupFound: active.length, activeMarkup: active.slice(0, 20) } : {}),
  };
}

async function readLocalWorld(config, id) {
  const dir = join(config.localData, "Data", "worlds", id);
  if (!existsSync(join(dir, "world.json"))) throw new ToolError(`no world "${id}" in ${join(config.localData, "Data", "worlds")}`);
  const ClassicLevel = loadLevel(config.foundryApp);
  const manifest = JSON.parse((await readFile(join(dir, "world.json"), "utf8")).replace(/^﻿/, ""));
  if (manifest.id !== id) throw new ToolError(`world.json says id "${manifest.id}" but the folder is "${id}"; they must match`);
  const read = async (path, collection) => {
    const at = join(dir, ...path.split("/"));
    return existsSync(join(at, "CURRENT")) ? hydrate(collection, await readRecords(ClassicLevel, at)) : [];
  };
  const docs = {};
  for (const name of ["settings", "folders", "users", ...ORDER.map(([, n]) => n)]) docs[name] = await read(`data/${name}`, name);
  const packs = [];
  for (const pack of manifest.packs ?? []) {
    const collection = PACK_COLLECTION[pack.type];
    const path = `packs/${pack.name}`;
    if (!collection || !SAFE_NAME.test(pack.name)) throw new ToolError(`cannot send the world compendium "${pack.name}" (${pack.type})`);
    packs.push({ pack, docs: await read(path, collection), folders: await read(path, "folders") });
  }
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).replace(/\\/g, "/"))
    .filter((f) => !/^(data|packs)\//.test(f) && f !== "world.json" && !isPrivate(f));
  return { dir, manifest, docs, packs, files };
}

/** Names that say "credential" by themselves; other suspicious names also need a value that looks like one. */
const SURE_NAME = /password|passwd|passphrase|secret|api[_-]?key|credential|webhook|licen[cs]e/i;

const strings = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

/** Does this stored world setting hold a key or password? Those stay on this PC. */
export function holdsCredential({ key = "", value }) {
  let parsed = value;
  try { parsed = JSON.parse(value); } catch { /* plain string */ }
  // the name after the module id: everything of a "token..." module must not look secret
  const name = String(key).slice(String(key).indexOf(".") + 1);
  if (isSecretSetting(name) && strings(parsed).some((s) => (SURE_NAME.test(name) ? s !== "" : s.length >= 8 && !/\s/.test(s) && /[^A-Za-z]/.test(s)))) return true;
  return JSON.stringify(createRedactor().data({ v: parsed })) !== JSON.stringify({ v: parsed });
}

/** An administrator session on a host with no world running. */
async function adminSession(config) {
  const sessionId = await newSession(config.url);
  const headers = { "Content-Type": "application/json", Cookie: `session=${sessionId}` };
  const call = async (route, body) => {
    const response = await fetch(`${config.url}${route}`, { method: "POST", redirect: "manual", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  if (config.adminPassword) await call("/auth", { adminPassword: config.adminPassword });
  const { socket } = await openSocket(config.url, sessionId);
  let setup;
  try { setup = await request(socket, "getSetupData"); } finally { socket.close(); }
  if (!setup?.worlds) throw new FoundryError("auth", 'the host refused administrator access; check "adminPassword" in the config');
  return { call, setup };
}

async function hostStatus(config) {
  const response = await fetch(`${config.url}/api/status`, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  const status = await response.json().catch(() => null);
  if (!status) throw new FoundryError("protocol", `${config.url} did not answer like Foundry (HTTP ${response.status})`);
  return status;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitActive(config, id) {
  for (let i = 0; i < 300; i++) {
    // a proxy answers 502 while the host is busy launching: keep waiting
    const status = await hostStatus(config).catch(() => null);
    if (status?.active && status.world === id) return;
    await pause(2000);
  }
  throw new FoundryError("protocol", `the new world "${id}" did not start within 10 minutes`);
}

async function loginRetry(config, password) {
  for (let attempt = 1; ; attempt++) {
    try { return await login({ ...config, user: "Gamemaster", password }); } catch (e) {
      if (attempt >= 5) throw e;
      await pause(attempt * 2000);
    }
  }
}

/** Best effort: only a host with an administrator password lets an outsider stop a world. */
async function shutDown(config) {
  if (!config.adminPassword) return false;
  try {
    const sessionId = await newSession(config.url);
    await fetch(`${config.url}/join`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(60_000),
      headers: { "Content-Type": "application/json", Cookie: `session=${sessionId}` },
      body: JSON.stringify({ action: "shutdown", adminPassword: config.adminPassword }),
    });
    await pause(3000);
    return !(await hostStatus(config)).active;
  } catch {
    return false;
  }
}

export async function pushWorld({ config, world: id, dryRun = true }) {
  if (config.readOnly) throw new ToolError('this connection is read-only ("readOnly": true)');
  if (!config.allowWorldPush) throw new ToolError('sending worlds is switched off: set "allowWorldPush": true for this connection in the config');
  if (!config.localData) throw new ToolError('set "localData" in the config: the Foundry user data folder on this PC');
  if (!WORLD_ID.test(id ?? "")) throw new ToolError(`cannot send "${id}": a world id must be lowercase letters, digits and hyphens`);
  const local = await readLocalWorld(config, id);
  const settingsNotSent = local.docs.settings.filter(holdsCredential).map((s) => s.key);
  local.docs.settings = local.docs.settings.filter((s) => !holdsCredential(s));

  const status = await hostStatus(config);
  if (status.active) throw new ToolError(`the host is running world "${status.world}". Return it to setup first: a world can only be created when none runs.`);
  const { call, setup } = await adminSession(config);
  if (setup.worlds.some((w) => w.id === id)) throw new ToolError(`the host already has a world "${id}"; Foundry cannot overwrite it`);
  if (major(status.version) !== major(local.manifest.coreVersion)) {
    throw new ToolError(`the local world is for Foundry ${local.manifest.coreVersion}, the host runs ${status.version}`);
  }
  const system = setup.systems.find((s) => s.id === local.manifest.system);
  if (!system) throw new ToolError(`the host has no system "${local.manifest.system}"`);
  const enabled = local.docs.settings.find((s) => s.key === "core.moduleConfiguration");
  const active = Object.entries(JSON.parse(enabled?.value ?? "{}")).filter(([, on]) => on).map(([m]) => m);
  const installed = new Set(setup.modules.map((m) => m.id));
  const plan = {
    world: id, host: config.url,
    documents: Object.fromEntries([...Object.entries(local.docs).filter(([n]) => n !== "users").map(([n, d]) => [n, d.length]), ...local.packs.map((p) => [`packs/${p.pack.name}`, p.docs.length])]),
    worldFiles: local.files.length,
    usersNotSent: local.docs.users.map((u) => u.name),
    ...(settingsNotSent.length ? { settingsNotSent, settingsNotSentBecause: "they look like API keys or passwords: enter them on the host by hand" } : {}),
    modulesMissingOnHost: active.filter((m) => !installed.has(m)),
    ...(system.version !== local.manifest.systemVersion ? { systemVersion: `local ${local.manifest.systemVersion}, host ${system.version}` } : {}),
    ...contentReport(local),
  };
  if (dryRun) return { dryRun: true, nothingWritten: true, ...plan };
  if (!(config.newWorldPassword?.length >= 8)) throw new ToolError('set "newWorldPassword" (at least 8 characters) in the config: it becomes the Gamemaster password of the new world');

  const created = await call("/create", { action: "createWorld", id, title: local.manifest.title ?? id, system: local.manifest.system });
  if (created.body?.error || created.body?.id !== id) throw new FoundryError("protocol", `the host did not create the world: ${created.body?.error ?? `HTTP ${created.status}`}`);
  // from here on a world exists on the host, and until its password is set it is open to anyone
  let secured = null;
  try {
    const launched = await call("/setup", { action: "launchWorld", world: id });
    if (launched.body?.error) throw new Error(`it did not start: ${launched.body.error}`);
    await waitActive(config, id);
    secured = await secureGamemaster(config);
    return { ...plan, ...(await fill(config, local, secured)) };
  } catch (e) {
    if (secured) {
      throw new FoundryError("protocol", `world "${id}" was created on the host and is INCOMPLETE (${e.message}). It runs with newWorldPassword. Delete it on the host before trying again.`);
    }
    const stopped = await shutDown(config);
    throw new FoundryError("protocol", `world "${id}" was created on the host but its Gamemaster password could not be set (${e.message}). ${stopped ? "The world was shut down; delete it in the host's setup screen." : OPEN_WARNING}`);
  }
}

const OPEN_WARNING = "THE NEW WORLD MAY BE RUNNING WITH AN EMPTY GAMEMASTER PASSWORD: stop and delete it on the host now";

/** The new Gamemaster has no password and the host may be public: close that before anything else. */
async function secureGamemaster(config) {
  const first = await loginRetry(config, "");
  try {
    const r = await request(first.socket, "modifyDocument", { type: "User", action: "update", operation: { updates: [{ _id: first.userId, password: config.newWorldPassword }] } });
    if (r?.error) throw new Error(r.error.message);
  } finally {
    first.socket.close();
  }
  return loginRetry(config, config.newWorldPassword);
}

/**
 * Compendium folders the host made itself when the new world first started (from the packFolders of the system and
 * modules) that the pushed world does not use: the world brings its own, so these would stay as empty duplicates.
 * `host`: the host's folders before the push; `local`: the pushed folders; `settings`: the host's settings before the
 * push and the pushed ones (the pushed core.compendiumConfiguration replaces the host's). Returns folder ids.
 */
export function hostFoldersToDrop(host, local, { hostSettings = [], localSettings = [] } = {}) {
  const pick = (list) => list.find((s) => s.key === "core.compendiumConfiguration" && !s.user);
  const placement = pick(localSettings) ?? pick(hostSettings);
  let used = {};
  try { used = typeof placement?.value === "string" ? JSON.parse(placement.value) : (placement?.value ?? {}); } catch { used = {}; }
  const inUse = new Set(Object.values(used ?? {}).map((c) => c?.folder).filter(Boolean));
  const pushed = new Set(local.map((f) => f._id));
  return host.filter((f) => f.type === "Compendium" && !pushed.has(f._id) && !inUse.has(f._id)).map((f) => f._id);
}

/** Write everything into the freshly started world, as its Gamemaster. */
async function fill(config, local, session) {
  const conn = { ...session, url: config.url };
  const op = async (type, action, operation) => {
    const r = await request(conn.socket, "modifyDocument", { type, action, operation: { broadcast: false, render: false, ...operation } });
    if (r?.error) throw new FoundryError("protocol", String(r.error.message).slice(0, 200));
    return r.result;
  };

  try {
    const failed = [];
    const create = async (type, docs, more = {}) => {
      const base = { keepId: true, keepEmbeddedIds: true, ...more };
      for (let i = 0; i < docs.length; i += 25) {
        const chunk = docs.slice(i, i + 25);
        // only a refusal is worth retrying one by one; a lost or silent connection stops the whole push
        try { await op(type, "create", { ...base, data: chunk }); continue; } catch (e) { if (e.code !== "protocol") throw e; }
        for (const doc of chunk) {
          try { await op(type, "create", { ...base, data: [doc] }); } catch (e) {
            if (e.code !== "protocol") throw e;
            failed.push({ item: `${type}.${doc._id}`, error: e.message });
          }
        }
      }
    };
    const folders = async (list, more) => {
      const all = new Set(list.map((f) => f._id));
      const done = new Set();
      let rest = list;
      while (rest.length) {
        const ready = rest.filter((f) => !f.folder || done.has(f.folder) || !all.has(f.folder));
        const level = ready.length ? ready : rest; // a cycle: send as is
        await create("Folder", level, more);
        level.forEach((f) => done.add(f._id));
        rest = rest.filter((f) => !done.has(f._id));
      }
    };

    const have = await op("Setting", "get", { query: {} });
    const clash = have.filter((h) => local.docs.settings.some((s) => s.key === h.key && (s.user ?? null) === (h.user ?? null))).map((h) => h._id);
    if (clash.length) await op("Setting", "delete", { ids: clash });
    const hostFolders = await op("Folder", "get", { query: {} });
    await create("Setting", local.docs.settings);
    await folders(local.docs.folders);
    const drop = hostFoldersToDrop(hostFolders, local.docs.folders, { hostSettings: have, localSettings: local.docs.settings });
    if (drop.length) {
      try { await op("Folder", "delete", { ids: drop }); } catch (e) {
        if (e.code !== "protocol") throw e;
        failed.push({ item: `Folder ${drop.join(", ")} (empty compendium folders the host made at start)`, error: e.message });
      }
    }
    for (const [type, name] of ORDER) await create(type, local.docs[name]);
    for (const { pack, docs, folders: packFolders } of local.packs) {
      const made = await request(conn.socket, "manageCompendium", { action: "create", type: pack.type, data: { label: pack.label, name: pack.name, type: pack.type }, options: {} });
      if (made?.error) { failed.push({ item: `packs/${pack.name}`, error: String(made.error.message ?? made.error) }); continue; }
      await folders(packFolders, { pack: `world.${pack.name}` });
      await create(pack.type, docs, { pack: `world.${pack.name}` });
    }

    const prefix = `worlds/${local.manifest.id}`;
    const made = new Set();
    for (const file of local.files) await makeDirs(conn, `${prefix}/${file}`.split("/").slice(0, -1).join("/"), made);
    const fileFailed = await pool(local.files, (f) => upload(conn, join(local.dir, ...f.split("/")), `${prefix}/${f}`));

    // assets elsewhere in Data that the documents point at: send those the host does not have
    const data = join(config.localData, "Data");
    const writable = (p) => { try { assertWritable(p); return true; } catch { return false; } };
    const referenced = [...referencedAssets([local.docs, local.packs])].filter((p) => !under(p, prefix) && writable(p) && existsSync(joinData(data, p)) && reallyPublic(joinData(data, p)));
    let sent = 0;
    const assetFailed = await pool(referenced, async (path) => {
      if (await exists(conn, path)) return;
      await makeDirs(conn, path.split("/").slice(0, -1).join("/"), made);
      await upload(conn, joinData(data, path), path);
      sent++;
    });

    const all = [...failed, ...fileFailed, ...assetFailed];
    return {
      ok: !all.length,
      filesUploaded: local.files.length - fileFailed.length, otherAssetsUploaded: sent,
      ...(all.length ? { failed: all.slice(0, 30), failedCount: all.length } : {}),
      notes: [
        'The world is running on the host. Log in as "Gamemaster" with newWorldPassword.',
        "Users and their passwords are not sent: create them by hand; ownership of their characters has to be set again.",
        "Change dates and authors in documents are new. The API key store and settings that look like credentials (settingsNotSent) are not sent.",
      ],
    };
  } finally {
    conn.socket.close();
  }
}
