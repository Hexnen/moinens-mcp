// Files and whole worlds. Reading and writing local files is confined to the files folder.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { ToolError } from "./tools.mjs";
import { matcher } from "./text.mjs";
import { assertWritable, localPath, reallyPublic, remotePath } from "./transfer/paths.mjs";
import { browse, find, walk, download, upload, exists, makeDirs, pool } from "./transfer/remote.mjs";
import { pullWorld } from "./transfer/pull.mjs";
import { pushWorld } from "./transfer/push.mjs";

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = bool("Preview without writing");
const PAGE = 500;

const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

async function filesDownload(world, a) {
  const conn = world.connection();
  const out = localPath(world.config.filesDir, a.to ?? "");
  const jobs = [];
  for (const wanted of a.paths) {
    const path = remotePath(wanted);
    const parent = posix.dirname(path) === "." ? "" : posix.dirname(path);
    const listing = await browse(conn, parent);
    if (listing.files.includes(path)) jobs.push({ path, as: posix.basename(path) });
    else if (listing.dirs.includes(path)) for (const file of await walk(conn, path)) jobs.push({ path: file, as: `${posix.basename(path)}/${file.slice(path.length + 1)}` });
    else throw new ToolError(`no file or folder "${path}" on the host`);
  }
  const targets = new Map();
  for (const job of jobs) {
    const other = targets.get(job.as.toLowerCase());
    if (other && other.path !== job.path) throw new ToolError(`"${other.path}" and "${job.path}" would be saved as the same file; download them into different folders (to)`);
    targets.set(job.as.toLowerCase(), job);
  }
  jobs.splice(0, jobs.length, ...targets.values());
  if (a.dryRun) return { dryRun: true, nothingWritten: true, files: jobs.length, to: out, first: jobs.slice(0, 30).map((j) => j.path) };
  let saved = 0, skipped = 0, bytes = 0;
  const failed = await pool(jobs, async ({ path, as }) => {
    const to = localPath(out, as);
    if (existsSync(to) && !a.overwrite) return void skipped++;
    const size = await download(conn, path, to);
    if (size === null) throw new Error("not found");
    saved++;
    bytes += size;
  });
  return { ok: !failed.length, saved, bytes, to: out, ...(skipped ? { skippedExisting: skipped } : {}), ...(failed.length ? { failed: failed.slice(0, 30), failedCount: failed.length } : {}) };
}

async function filesUpload(world, a) {
  await world.writer.assertAllowed();
  const root = world.config.filesDir;
  const source = localPath(root, a.from);
  if (!existsSync(source)) throw new ToolError(`nothing at ${source}. Only files under ${root} can be uploaded.`);
  const folder = remotePath(a.to);
  const isDir = statSync(source).isDirectory();
  const names = isDir
    ? readdirSync(source, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(source, join(e.parentPath, e.name)).replace(/\\/g, "/"))
    : [posix.basename(source.replace(/\\/g, "/"))];
  const jobs = names.map((name) => {
    const target = remotePath(`${folder}/${name}`);
    assertWritable(target);
    const from = localPath(root, isDir ? join(source, name) : source);
    if (!reallyPublic(from)) throw new ToolError(`"${name}" belongs to the API key store and is not uploaded`);
    return { from, target };
  });
  const conn = world.connection();
  const present = [];
  const unchecked = await pool(jobs, async (job) => { if (await exists(conn, job.target)) present.push(job.target); });
  if (unchecked.length) throw new ToolError(`could not check what is already on the host: ${unchecked[0].error}`);
  if (a.overwrite && present.length && !world.config.allowOverwrite) throw new ToolError('overwriting files is switched off: set "allowOverwrite": true for this connection in the config');
  const send = a.overwrite ? jobs : jobs.filter((j) => !present.includes(j.target));
  const summary = { files: send.length, ...(present.length ? { alreadyOnHost: present.slice(0, 30), alreadyOnHostCount: present.length, existing: a.overwrite ? "overwritten" : "kept" } : {}) };
  if (a.dryRun) return { dryRun: true, nothingWritten: true, gamemasterAsked: false, ...summary, paths: send.map((j) => j.target).slice(0, 200) };
  const made = new Set();
  for (const job of send) await makeDirs(conn, posix.dirname(job.target), made);
  const failed = await pool(send, (job) => upload(conn, job.from, job.target));
  const lost = new Set(failed.map((f) => f.item.target));
  const paths = send.map((j) => j.target).filter((p) => !lost.has(p));
  return {
    ok: !failed.length, ...summary, uploaded: paths.length, paths: paths.slice(0, 200),
    ...(failed.length ? { failed: failed.slice(0, 30).map((f) => ({ item: f.item.target, error: f.error })), failedCount: failed.length } : {}),
  };
}

/** The files folder on this PC, where uploads come from and downloads land. */
function localFiles(root, a) {
  const dir = localPath(root, a.path ?? "");
  if (!existsSync(dir)) return { filesFolder: root, folders: [], files: [], totalFiles: 0, note: "this folder does not exist yet" };
  const entries = readdirSync(dir, { recursive: !!a.search, withFileTypes: true }).filter((e) => reallyPublic(join(e.parentPath, e.name)));
  const name = (e) => relative(resolve(root), join(e.parentPath, e.name)).replace(/\\/g, "/");
  const match = matcher(a.search);
  return { filesFolder: root, ...page(a.search ? [] : entries.filter((e) => e.isDirectory()).map(name), entries.filter((e) => e.isFile()).map(name).filter((f) => match(f)), a.offset) };
}

const page = (folders, files, offset = 0) => ({ folders, offset, files: files.slice(offset, offset + PAGE), totalFiles: files.length, ...(offset + PAGE < files.length ? { nextOffset: offset + PAGE } : {}) });

export const TRANSFER_TOOLS = [
  tool("files_list", "List files", 'Files and folders on the Foundry host: the Data folder, or with source "public" the files Foundry ships (core icons under icons/, read-only, usable as img as they are). search finds files by words in their path, in subfolders too (public without path: icons). local: true lists the files folder on this PC instead (where files_upload reads from).',
    object({ path: str('Folder, "" for the root'), source: { enum: ["data", "public"] }, search: str("Words that must all occur in the file path"), local: { type: "boolean" }, offset: { type: "integer", minimum: 0 } }),
    async (world, a) => {
      if (a.local) return localFiles(world.config.filesDir, a);
      const source = a.source ?? "data";
      const path = remotePath(a.path, { empty: true });
      if (a.search) {
        const match = matcher(a.search);
        const found = await find(world.connection(), path || (source === "public" ? "icons" : ""), (f) => match(f), { storage: source });
        return { source, ...page([], found.files, a.offset), ...(found.truncated ? { truncated: found.truncated } : {}) };
      }
      const found = await browse(world.connection(), path, source);
      return { ...page(found.dirs, found.files, a.offset), ...(source === "public" ? { source } : {}) };
    }),
  tool("files_download", "Download files", "Copy files or folders from the host into the files folder on this PC. Existing local files are kept unless overwrite.",
    object({ paths: { type: "array", items: { type: "string" }, minItems: 1, description: "Files or folders inside Data" }, to: str("Subfolder of the files folder"), overwrite: bool("Replace local files"), dryRun }, ["paths"]),
    filesDownload, { write: true }),
  tool("files_upload", "Upload files", "Upload a file or folder from the files folder on this PC to a folder in the host's Data. Existing files are kept unless overwrite (which the config must allow). Foundry cannot delete or move files.",
    object({ from: str("File or folder, relative to the files folder"), to: str("Target folder inside Data"), overwrite: bool("Replace files on the host"), dryRun }, ["from", "to"]),
    filesUpload, { write: true, destructive: true }),
  tool("files_mkdir", "Create folder", "Create a folder (and its parents) in the host's Data.",
    object({ path: str("Folder inside Data") }, ["path"]),
    async (world, a) => {
      await world.writer.assertAllowed();
      const path = remotePath(a.path);
      assertWritable(path);
      await makeDirs(world.connection(), path);
      return { ok: true, folder: path };
    }, { write: true }),
  tool("world_pull", "Copy world to this PC", "Copy the running world from the host into the local Foundry data folder, then compare. Passwords, modules and the system are not copied. An existing local world is only replaced with replace: true (moved to a backup).",
    object({ replace: bool("Move an existing local world aside and replace it"), dryRun }),
    (world, a) => pullWorld({ conn: world.connection(), config: world.config, dryRun: a.dryRun, replace: a.replace }), { write: true }),
  tool("world_push", "Send world to host", "Create a NEW world on the host from a local, closed world. Needs allowWorldPush, adminPassword and newWorldPassword in the config, and no world running on the host. Settings that look like API keys or passwords are not sent (settingsNotSent lists them); keys kept inside documents or files still go along. dryRun is true unless set to false. Ask the user before running with dryRun: false.",
    object({ world: str("Local world id"), dryRun: bool("Default true: only report what would be sent") }, ["world"]),
    (world, a) => pushWorld({ config: world.config, world: a.world, dryRun: a.dryRun !== false }), { write: true, destructive: true, offline: true }),
];
