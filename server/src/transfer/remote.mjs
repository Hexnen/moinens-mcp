// Files on the Foundry host: the same calls the file picker makes.
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { request, FoundryError } from "../foundry/login.mjs";
import { dataUrl, isPrivate } from "./paths.mjs";

const TRANSFER_TIMEOUT = 10 * 60_000;

/** manageFiles runs decodeURIComponent over the folder it is given, so "%" in a name must be encoded. */
const encoded = (path) => path.split("/").map(encodeURIComponent).join("/");
const decoded = (path) => { try { return decodeURIComponent(path); } catch { return path; } };

/** `conn` is {socket, sessionId, url}. */
export async function browse(conn, path, storage = "data") {
  const r = await request(conn.socket, "manageFiles", { action: "browseFiles", storage, target: encoded(path) }, {});
  if (r?.error) throw new FoundryError("protocol", `cannot list "${path}": ${r.error}`);
  const clean = (list = []) => list.map(decoded).filter((p) => !isPrivate(p));
  return { dirs: clean(r.dirs), files: clean(r.files) };
}

export async function walk(conn, path, limit = 50_000) {
  const files = [];
  const dirs = [path];
  while (dirs.length) {
    const found = await browse(conn, dirs.pop());
    dirs.push(...found.dirs);
    files.push(...found.files);
    if (files.length > limit) throw new FoundryError("protocol", `more than ${limit} files under "${path}"; pick a smaller folder`);
  }
  return files;
}

/** Files under a folder whose path `match`es, breadth first; stops at enough hits or too many folders. */
export async function find(conn, path, match, { storage = "data", hits = 500, folders = 1000 } = {}) {
  const files = [];
  let level = [path];
  let listed = 0;
  while (level.length && files.length < hits && listed < folders) {
    const some = level.splice(0, Math.min(8, folders - listed));
    listed += some.length;
    for (const found of await Promise.all(some.map((dir) => browse(conn, dir, storage)))) {
      level.push(...found.dirs);
      files.push(...found.files.filter((f) => match(f)));
    }
  }
  return { files: files.slice(0, hits), ...(level.length || files.length > hits ? { truncated: "not everything was searched: narrow path or search" } : {}) };
}

/** Stream one file to disk. Returns its size, or null when the host has no such file. */
export async function download(conn, path, to) {
  const response = await fetch(dataUrl(conn.url, path), { redirect: "error", signal: AbortSignal.timeout(TRANSFER_TIMEOUT) });
  if (response.status === 404) return null;
  if (!response.ok) throw new FoundryError("protocol", `HTTP ${response.status}`);
  await mkdir(dirname(to), { recursive: true });
  const part = `${to}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(part));
    await rename(part, to);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return (await stat(to)).size;
}

export async function exists(conn, path) {
  const response = await fetch(dataUrl(conn.url, path), { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (response.ok) return true;
  if (response.status === 404) return false;
  throw new FoundryError("protocol", `HTTP ${response.status}`);
}

/** Create a folder and its parents; folders that already exist are fine. */
export async function makeDirs(conn, path, made = new Set()) {
  const parts = path.split("/").filter((p) => p && p !== ".");
  for (let i = 1; i <= parts.length; i++) {
    const target = parts.slice(0, i).join("/");
    if (made.has(target)) continue;
    const r = await request(conn.socket, "manageFiles", { action: "createDirectory", storage: "data", target: encoded(target) }, {});
    if (r?.error && !/EEXIST|already exists/i.test(String(r.error))) throw new FoundryError("protocol", `cannot create "${target}": ${r.error}`);
    made.add(target);
  }
}

export async function upload(conn, from, path) {
  const form = new FormData();
  form.set("source", "data");
  form.set("target", posix.dirname(path));
  form.set("upload", await openAsBlob(from), posix.basename(path));
  const response = await fetch(`${conn.url}/upload`, {
    method: "POST", redirect: "error", body: form,
    headers: { Cookie: `session=${conn.sessionId}` },
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error || body.status !== "success") {
    throw new FoundryError("protocol", String(body?.error ?? body?.message ?? `HTTP ${response.status}`).slice(0, 200));
  }
}

/** Run `job` over the items a few at a time; failures are collected, not thrown. */
export async function pool(items, job, size = 6) {
  const failed = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try { await job(item); } catch (e) { failed.push({ item, error: String(e?.message ?? e) }); }
    }
  }));
  return failed;
}
