// Compendiums in the Gamemaster's browser. Same contract as scenes.mjs:
// writes[kind](data, ctx) returns { result, undo } (undo = data of a later write, or null).
//
// Only packs of the world are written: module and system packs are replaced when their package is updated.
// Macro contents are never written (code). A locked pack is unlocked only after the Gamemaster agreed,
// and locked again afterwards.
import * as view from "./dialog-view.mjs";
import { assertSceneDeletable } from "./deletion.mjs";
import { expand, checkTemplate, unsafe, runsCode, MAX_BULK } from "./guard.mjs";
import { assertArea, assertReadArea } from "./admin.mjs";
import { areaOfType } from "./areas.mjs";

export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
/** Above this many characters of document data an operation is not kept for undo. */
export const UNDO_CAP = 4_000_000;
const PACK_TYPES = ["Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Cards", "Macro", "Adventure"];
const HIDDEN = { PLAYER: "NONE", ASSISTANT: "OWNER" };
const VISIBLE = { PLAYER: "OBSERVER", ASSISTANT: "OWNER" };
/** The world areas of the bridge window; other types are "documents". */
const AREA_OF = { Actor: "actors", Item: "actors", JournalEntry: "journals", Scene: "scenes" };
/** Keys that can carry code: module flags, scene region behaviours, macros inside adventures. */
const CODE_KEYS = /^(flags|command|behaviors|regions|macros)$/;

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const list = (collection) => [...(collection?.contents ?? collection ?? [])];
const clone = (v) => (v === undefined ? v : foundry.utils.deepClone(v));
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const classOf = (type) => getDocumentClass(type);

/** Fingerprint of a document's content, to notice that somebody changed it since. */
export function fingerprint(doc) {
  const { _stats, ...data } = doc.toObject();
  const text = JSON.stringify(data, (k, v) => (k === "_stats" ? undefined : v));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${h >>> 0}`;
}
const prints = (docs) => Object.fromEntries(docs.map((d) => [d.id, fingerprint(d)]));

const allowed = () => {
  if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
};

function findPack(id) {
  const pack = game.packs.get(id);
  if (!pack) throw new Error(`no compendium "${id}"`);
  return pack;
}

/** A pack that may be written; `content` also excludes macro packs. */
function writable(id, { content = true } = {}) {
  const pack = findPack(id);
  if (pack.metadata.packageType !== "world") {
    throw new Error(`"${id}" belongs to a ${pack.metadata.packageType}: it would be lost on update and is never changed. Copy what you need into a world compendium.`);
  }
  if (content && pack.documentName === "Macro") throw new Error("the contents of macro compendiums are never written (macros are code)");
  return pack;
}

const seenByPlayers = (ownership) => ["PLAYER", "TRUSTED"].some((role) => ownership?.[role] && ownership[role] !== "NONE");
const visibleToPlayers = (pack) => seenByPlayers(pack.ownership);

async function loadEntries(pack, ids, { missing = "throw" } = {}) {
  if (!Array.isArray(ids) || !ids.length) throw new Error("no entries given");
  const found = list(await pack.getDocuments({ _id__in: ids }));
  const lost = ids.filter((id) => !found.some((d) => d.id === id));
  if (lost.length && missing === "throw") throw new Error(`no entry ${lost.join(", ")} in ${pack.collection}`);
  return ids.flatMap((id) => found.find((d) => d.id === id) ?? []);
}

/** Run `job` with the pack unlocked, then lock it again. */
async function unlocked(pack, job) {
  const was = pack.locked;
  if (was) await pack.configure({ locked: false });
  try {
    return await job();
  } finally {
    if (was && game.packs.get(pack.collection)) await pack.configure({ locked: true });
  }
}

/** Ask the Gamemaster, then make sure the request is still wanted. A line is plain text, {html} inside an item, or {li}. */
async function approve(ctx, title, lines, pack, meta) {
  const rows = [...lines];
  if (pack?.locked) {
    rows.unshift(say("Kompendium jest zablokowane: zostanie odblokowane na czas zmiany i zablokowane ponownie.",
      "The compendium is locked: it is unlocked for this change and locked again."));
  }
  const items = rows.map((r) => r.li ?? (r.html ? `<li class="mm-add">${r.html}</li>` : view.line(r)));
  if (!await ctx.confirm(title, items, undefined, meta)) {
    throw new Error("the change was not confirmed by the Gamemaster");
  }
  ctx.inTime();
  allowed();
  if (pack && !game.packs.get(pack.collection)) throw new Error("the compendium was removed while the dialog was open");
}

const packLine = (pack) => `${say("Kompendium", "Compendium")}: ${pack.metadata.label} (${pack.collection})`;
const playersLine = () => say("Gracze widzą to kompendium.", "Players can see this compendium.");
const undoLine = (possible) => (possible
  ? say("Można to cofnąć.", "This can be undone.")
  : say("TEGO NIE DA SIĘ COFNĄĆ.", "THIS CANNOT BE UNDONE."));

/** Characters of document data a dialog shows: for all documents together, and at most for one. */
const SHOWN_ALL = 30_000;
const SHOWN_ONE = 4000;

/** What players will be able to read: every document with its data, cut short where it says so. */
function contentLines(documents) {
  const max = Math.min(SHOWN_ONE, Math.floor(SHOWN_ALL / documents.length));
  return documents.map((d) => {
    const { _id, _stats, name, ...rest } = d;
    const text = JSON.stringify(rest, (_k, v) => (v === null || v === "" ? undefined : v), 1) ?? "";
    // too many documents to show anything useful of each: say that instead
    if (max < 200) return `+ ${name} (${say(`treść niepokazana, ${text.length} znaków`, `contents not shown, ${text.length} characters`)})`;
    const cut = text.length - max;
    return {
      html: `<span class="mm-tag">${say("Dodane", "Added")}</span> <strong>${esc(name)}</strong><pre>${esc(text.slice(0, max))}</pre>`
        + (cut > 0 ? `<em>${say(`Nie pokazano jeszcze ${cut} znaków; gracze dostaną całość.`, `${cut} more characters are not shown; players get all of it.`)}</em>` : ""),
    };
  });
}

/** Undo data only when it is complete and not too big. */
const keep = (undo) => (JSON.stringify(undo).length <= UNDO_CAP ? undo : null);

async function unchangedSince(seen, load) {
  const now = prints(await load());
  if (JSON.stringify(now) !== JSON.stringify(seen)) throw new Error("the documents changed while the dialog was open, nothing was changed");
}

/* ---------- folders: of the compendium sidebar, and inside a pack ---------- */

const folderId = (v) => v?.id ?? v ?? null;
const sidebarOf = (pack) => folderId(pack.folder ?? pack.config?.folder);
const sidebarFolder = (id) => (id && game.folders.get(id)?.type === "Compendium" ? game.folders.get(id) : null);
/** "a/b" of a folder, "" for none; `get` finds a folder by id. */
function pathOf(id, get) {
  const names = [];
  for (let next = id; next && names.length < 20;) {
    const folder = get(next);
    if (!folder) break;
    names.unshift(folder.name);
    next = folderId(folder.folder);
  }
  return names.join("/");
}
const sidebarPath = (id, planned = []) => pathOf(id, (next) => planned.find((f) => f._id === next) ?? game.folders.get(next));
const packPath = (pack, id, planned = []) => pathOf(id, (next) => planned.find((f) => f._id === next) ?? list(pack.folders).find((f) => f.id === next));
const shownPath = (path) => path || say("(bez folderu)", "(no folder)");
const newFolderLine = (path) => `${say("Nowy folder", "New folder")}: ${path}`;

/** The sidebar folder asked for, with the ones to make: checked against the world as it is now. */
function planSidebar(folder = null, newFolders = []) {
  for (const f of newFolders) {
    if (f.type !== "Compendium" || game.folders.get(f._id)) throw new Error("that folder cannot be created, try again");
  }
  if (folder && !newFolders.some((f) => f._id === folder) && !sidebarFolder(folder)) throw new Error(`no compendium folder "${folder}"`);
  return { id: folder, newFolders };
}

const makeSidebar = async ({ newFolders }) => (newFolders.length ? (await classOf("Folder").createDocuments(clone(newFolders), { keepId: true })).map((f) => f.id) : []);

/** Deletes those of the sidebar folders that hold nothing, the innermost first. */
async function dropSidebar(ids) {
  for (const id of [...ids].reverse()) {
    if (!sidebarFolder(id)) continue;
    if (list(game.packs).some((p) => sidebarOf(p) === id) || list(game.folders).some((f) => folderId(f.folder) === id)) continue;
    await classOf("Folder").deleteDocuments([id]);
  }
}

/** The folders missing on the way to "A/B" inside a pack (parents first) and the id of the last one. */
function missingFolders(pack, path) {
  const newFolders = [];
  let parent = null;
  for (const name of String(path ?? "").split("/").map((s) => s.trim()).filter(Boolean)) {
    const found = !newFolders.length && list(pack.folders).find((f) => f.name === name && folderId(f.folder) === parent);
    if (!found) newFolders.push({ _id: foundry.utils.randomID(), name, type: pack.documentName, folder: parent });
    parent = found ? found.id : newFolders.at(-1)._id;
  }
  return { newFolders, parent };
}

const holdsSomething = async (pack, id) => list(await pack.getIndex()).some((e) => folderId(e.folder) === id)
  || list(pack.folders).some((f) => folderId(f.folder) === id);

/** The same for folders inside an (unlocked) pack. */
async function dropPackFolders(pack, ids) {
  for (const id of [...ids].reverse()) {
    if (!list(pack.folders).some((f) => f.id === id) || await holdsSomething(pack, id)) continue;
    await classOf("Folder").deleteDocuments([id], { pack: pack.collection });
  }
}

writes.pack_move = async (data, ctx) => {
  const undoing = data.moves !== undefined;
  let moves, plan;
  if (undoing) {
    // packs deleted since are left out
    const there = data.moves.filter((m) => game.packs.get(m.pack));
    const moved = there.filter((m) => ![m.from, m.to].includes(sidebarOf(game.packs.get(m.pack))));
    if (moved.length && !data.force) throw new Error(`not undone, ${moved.map((m) => m.pack).join(", ")} moved since. Pass force: true to overwrite.`);
    moves = there.map((m) => ({ pack: m.pack, from: sidebarOf(game.packs.get(m.pack)), to: sidebarFolder(m.from) ? m.from : null }));
    plan = { id: null, newFolders: [] };
  } else {
    if (!Array.isArray(data.packs) || !data.packs.length || data.packs.length > MAX_BULK) throw new Error("give compendiums");
    plan = planSidebar(data.folder, data.newFolders);
    moves = data.packs.map((id) => ({ pack: findPack(id).collection, from: sidebarOf(findPack(id)), to: plan.id }));
  }
  moves = moves.filter((m) => m.from !== m.to);
  const rows = moves.map((m) => `${game.packs.get(m.pack).metadata.label}: ${shownPath(sidebarPath(m.from))} → ${shownPath(sidebarPath(m.to, plan.newFolders))}`);
  const preview = { moves: rows, ...(plan.newFolders.length ? { createFolders: plan.newFolders.map((f) => sidebarPath(f._id, plan.newFolders)) } : {}) };
  if (data.dryRun) return preview;
  if (!moves.length) return { result: { note: "nothing needed to change" }, undo: null };
  await approve(ctx, say("Claude chce przenieść kompendia", "Claude wants to move compendiums"),
    [...(preview.createFolders ?? []).map(newFolderLine), ...rows]);
  const made = await makeSidebar(planSidebar(plan.id, plan.newFolders));
  const done = [];
  let error = null;
  for (const m of moves) {
    try {
      await game.packs.get(m.pack).configure({ folder: m.to });
      done.push(m);
    } catch (e) {
      error = e.message;
      break;
    }
  }
  if (!done.length) {
    await dropSidebar(made);
    throw new Error(error);
  }
  if (undoing) await dropSidebar(data.folders ?? []);
  return {
    result: { ...preview, moves: rows.slice(0, done.length), ...(error ? { ok: false, error } : {}) },
    undo: undoing ? null : { kind: "pack_move", moves: done, folders: made, confirm: true },
  };
};

writes.pack_move_entries = async (data, ctx) => {
  const pack = writable(data.pack);
  const type = pack.documentName;
  const undoing = data.moves !== undefined;
  const exists = (id) => !!id && list(pack.folders).some((f) => f.id === id);
  const { newFolders, parent } = missingFolders(pack, data.newFolder);
  const target = data.newFolder ? parent : data.folder ?? null;
  if (!undoing && target && !data.newFolder && !exists(target)) throw new Error(`no folder "${target}" in this compendium`);
  const docs = await loadEntries(pack, undoing ? data.moves.map((m) => m.id) : data.entries, { missing: undoing ? "skip" : "throw" });
  const at = (doc) => doc.toObject().folder ?? null;
  const recorded = (doc) => data.moves.find((m) => m.id === doc.id);
  if (undoing && !data.force) {
    const moved = docs.filter((d) => ![recorded(d).from, recorded(d).to].includes(at(d)));
    if (moved.length) throw new Error(`not undone, ${moved.map((d) => d.name).join(", ")} moved since. Pass force: true to overwrite.`);
  }
  const moves = docs.map((d) => {
    const back = undoing ? recorded(d).from : null;
    return { id: d.id, name: d.name, from: at(d), to: undoing ? (exists(back) ? back : null) : target };
  }).filter((m) => m.from !== m.to);
  const rows = moves.map((m) => `${m.name}: ${shownPath(packPath(pack, m.from))} → ${shownPath(packPath(pack, m.to, newFolders))}`);
  const preview = { pack: pack.collection, moves: rows, ...(newFolders.length ? { createFolders: newFolders.map((f) => packPath(pack, f._id, newFolders)) } : {}) };
  if (data.dryRun) return preview;
  if (!moves.length) return { result: { note: "nothing needed to change", pack: pack.collection }, undo: null };
  await approve(ctx, say("Claude chce przenieść wpisy w kompendium", "Claude wants to move compendium entries"),
    [packLine(pack), ...(preview.createFolders ?? []).map(newFolderLine), ...rows], pack);
  await unlocked(pack, async () => {
    if (newFolders.length) await classOf("Folder").createDocuments(clone(newFolders), { pack: pack.collection, keepId: true });
    try {
      await classOf(type).updateDocuments(moves.map((m) => ({ _id: m.id, folder: m.to })), { pack: pack.collection });
    } catch (e) {
      await dropPackFolders(pack, newFolders.map((f) => f._id));
      throw e;
    }
    if (undoing) await dropPackFolders(pack, data.folders ?? []);
  });
  return {
    result: preview,
    undo: undoing ? null : { kind: "pack_move_entries", pack: pack.collection, moves: moves.map(({ id, from, to }) => ({ id, from, to })), folders: newFolders.map((f) => f._id), confirm: true },
  };
};

/** create, rename, move and delete of a folder inside a pack; "drop" and "restore" only undo. */
writes.pack_folder = async (data, ctx) => {
  const pack = writable(data.pack);
  const { action } = data;
  const exists = (id) => !!id && list(pack.folders).some((f) => f.id === id);
  const ask = (lines) => approve(ctx, say("Claude chce zmienić foldery w kompendium", "Claude wants to change compendium folders"), [packLine(pack), ...lines], pack);
  const write = (method, arg, more) => unlocked(pack, () => classOf("Folder")[method](arg, { pack: pack.collection, ...more }));
  const result = (more) => ({ pack: pack.collection, action, ...more });
  const undo = (more) => ({ kind: "pack_folder", pack: pack.collection, confirm: true, ...more });

  if (action === "create") {
    const { newFolders } = missingFolders(pack, data.newFolder);
    const createFolders = newFolders.map((f) => packPath(pack, f._id, newFolders));
    if (data.dryRun) return result({ createFolders });
    if (!newFolders.length) return { result: { note: "that folder exists already", pack: pack.collection }, undo: null };
    await ask(createFolders.map(newFolderLine));
    await write("createDocuments", clone(newFolders), { keepId: true });
    return { result: result({ createFolders }), undo: undo({ action: "drop", folders: newFolders.map((f) => f._id) }) };
  }
  if (action === "drop") {
    const paths = data.folders.filter(exists).map((id) => packPath(pack, id));
    if (data.dryRun) return result({ folders: paths });
    await ask(paths.map((p) => `- ${p} (${say("jeśli pusty", "if empty")})`));
    await unlocked(pack, () => dropPackFolders(pack, data.folders));
    return { result: result({ folders: paths }), undo: null };
  }
  if (action === "restore") {
    const source = { ...data.source, folder: exists(data.source.folder) ? data.source.folder : null };
    if (exists(source._id)) throw new Error("not undone, the folder exists again");
    if (data.dryRun) return result({ folder: source.name });
    await ask([newFolderLine(source.name)]);
    await write("createDocuments", [source], { keepId: true });
    return { result: result({ folder: source.name }), undo: null };
  }

  const folder = list(pack.folders).find((f) => f.id === data.folder);
  if (!folder) throw new Error(`no folder "${data.folder}" in this compendium`);
  const path = packPath(pack, folder.id);
  if (action === "delete") {
    if (await holdsSomething(pack, folder.id)) throw new Error(`folder "${path}" is not empty: move or delete what it holds first`);
    if (data.dryRun) return result({ folder: path });
    const source = folder.toObject();
    await ask([`- ${path}`]);
    if (await holdsSomething(pack, folder.id)) throw new Error("the folder was filled while the dialog was open, nothing was deleted");
    await write("deleteDocuments", [folder.id]);
    return { result: result({ folder: path }), undo: undo({ action: "restore", source }) };
  }
  if (action !== "rename" && action !== "move") throw new Error(`unknown folder action "${action}"`);
  const before = action === "rename" ? folder.name : folderId(folder.folder);
  if (data.expect !== undefined && !data.force && before !== data.expect) throw new Error("not undone, somebody changed the folder since. Pass force: true to overwrite.");
  let after = action === "rename" ? String(data.name ?? "").trim() : data.parent ?? null;
  if (action === "rename" && !after) throw new Error("give a name");
  if (action === "move") {
    // an undo goes to the top level when the old parent is gone
    if (after && !exists(after)) {
      if (data.expect === undefined) throw new Error(`no folder "${after}" in this compendium`);
      after = null;
    }
    for (let next = after, i = 0; next && i < 20; next = folderId(list(pack.folders).find((f) => f.id === next)?.folder), i++) {
      if (next === folder.id) throw new Error(`folder "${folder.name}" cannot be put inside itself`);
    }
  }
  const change = action === "rename" ? `${path} → ${after}` : `${path} → ${shownPath(packPath(pack, after))}`;
  if (data.dryRun) return result({ change });
  if (before === after) return { result: { note: "nothing needed to change", pack: pack.collection }, undo: null };
  await ask([change]);
  await write("updateDocuments", [{ _id: folder.id, [action === "rename" ? "name" : "folder"]: after }]);
  return { result: result({ change }), undo: undo({ action, folder: folder.id, [action === "rename" ? "name" : "parent"]: before, expect: after }) };
};

/* ---------- the pack itself ---------- */

const slug = (label) => String(label).slugify({ strict: true });

function freeName(label, type) {
  const base = slug(label) || `${type.toLowerCase()}-${foundry.utils.randomID()}`;
  let name = base;
  for (let i = 2; game.packs.get(`world.${name}`); i++) name = `${base}-${i}`;
  return name;
}

async function createPack(metadata, options) {
  const Packs = foundry.documents.collections.CompendiumCollection;
  const pack = await Packs.createCompendium(metadata, options);
  if (!pack?.collection) throw new Error("Foundry refused to create the compendium");
  return pack;
}

/** Foundry keeps the settings of a removed pack under its id: a new one of that name must not inherit them. */
const settle = (pack, { ownership, folder, sort }) => pack.configure({ ownership: clone(ownership), locked: false, folder, sort });

const checkLabel = (label) => {
  if (typeof label !== "string" || !label.trim()) throw new Error("give a label");
  return label.trim();
};

writes.pack_create = async (data, ctx) => {
  const label = checkLabel(data.label);
  if (!PACK_TYPES.includes(data.type)) throw new Error(`no compendium type "${data.type}" (${PACK_TYPES.join(", ")})`);
  const name = freeName(label, data.type);
  const visible = !!data.visibleToPlayers;
  const plan = data.folder ? planSidebar(data.folder, data.newFolders) : null;
  const preview = { pack: `world.${name}`, label, type: data.type, visibleToPlayers: visible, ...(plan ? { folder: sidebarPath(plan.id, plan.newFolders) } : {}) };
  if (data.dryRun) return preview;
  if (visible) await approve(ctx, say("Utworzyć kompendium widoczne dla graczy?", "Create a compendium players can see?"), [`${label} (${data.type})`], undefined, { players: true, undo: true });
  ctx.inTime();
  const ownership = visible ? VISIBLE : HIDDEN;
  const pack = await createPack({ label, name, type: data.type, ownership });
  const undo = { kind: "pack_delete", pack: pack.collection, expect: {}, confirm: true };
  try {
    const made = plan ? await makeSidebar(plan) : [];
    if (made.length) undo.folders = made;
    await settle(pack, { ownership, folder: plan?.id });
  } catch (e) {
    // the compendium exists already: remove it again, or else report it so that it can be undone
    try {
      await pack.deleteCompendium();
    } catch {
      return { result: { ...preview, pack: pack.collection, ok: false, error: e.message, warning: "the compendium was created, but its settings could not be applied: check who can see it" }, undo };
    }
    throw new Error(`${e.message} (the new compendium was removed again, nothing was created)`);
  }
  return { result: { ...preview, pack: pack.collection }, undo };
};

/** Everything needed to make a deleted pack again, or why that is not possible. */
async function packBackup(pack) {
  if (pack.documentName === "Macro") return { docs: null, why: "macro contents are not written back" };
  const docs = list(await pack.getDocuments());
  if (pack.invalidDocumentIds?.size) return { docs, why: "it holds invalid documents" };
  const undo = keep({
    kind: "pack_restore_pack",
    metadata: {
      name: pack.metadata.name, label: pack.metadata.label, type: pack.documentName,
      ...(pack.metadata.ownership ? { ownership: clone(pack.metadata.ownership) } : {}),
      ...(pack.metadata.flags ? { flags: clone(pack.metadata.flags) } : {}),
      ...(pack.metadata.banner ? { banner: pack.metadata.banner } : {}),
    },
    config: { ...clone(pack.config ?? {}), ownership: clone(pack.ownership) },
    folders: list(pack.folders).map((f) => f.toObject()),
    documents: docs.map((d) => d.toObject()),
    confirm: true,
  });
  return { docs, undo, why: undo ? null : "it is too big to be kept" };
}

writes.pack_delete = async (data, ctx) => {
  const pack = writable(data.pack, { content: false });
  const index = list(await pack.getIndex());
  if (data.expect && !data.force) {
    const extra = index.filter((e) => !Object.hasOwn(data.expect, e._id));
    if (extra.length) throw new Error(`not undone, the compendium has entries now: ${extra.slice(0, 10).map((e) => e.name).join(", ")}. Pass force: true to delete them too.`);
  }
  const { undo = null, docs, why } = await packBackup(pack);
  const preview = {
    pack: pack.collection, label: pack.metadata.label, type: pack.documentName,
    entries: index.map((e) => e.name), canUndo: !!undo, ...(why ? { cannotUndoBecause: why } : {}),
  };
  if (data.dryRun) return preview;
  const seen = docs && prints(docs);
  await approve(ctx, say("Claude chce USUNĄĆ kompendium", "Claude wants to DELETE a compendium"), [
    packLine(pack), undoLine(!!undo), `${say("Wpisy", "Entries")}: ${index.length}`, ...index.map((e) => `- ${e.name}`),
  ], pack, { danger: true, undo: !!undo });
  if (seen) await unchangedSince(seen, () => pack.getDocuments());
  // macro compendiums keep no copy: at least nothing may be in them that the dialog did not list
  else if (list(await pack.getIndex()).some((e) => !index.some((known) => known._id === e._id))) {
    throw new Error("the documents changed while the dialog was open, nothing was changed");
  }
  const id = pack.collection;
  // deleteCompendium refuses a locked pack; if it fails, the lock is put back
  await unlocked(pack, () => pack.deleteCompendium());
  // folders made for the compendium whose creation is being undone
  if (data.folders) await dropSidebar(data.folders);
  return { result: { deleted: id, entries: index.length }, undo };
};

writes.pack_restore_pack = async (data, ctx) => {
  const { metadata, config = {}, folders = [], documents = [] } = data;
  if (metadata.type === "Macro") throw new Error("macro contents are never written");
  const id = `world.${metadata.name}`;
  if (game.packs.get(id)) throw new Error(`not undone, a compendium "${id}" exists again`);
  if (data.dryRun) return { pack: id, entries: documents.length };
  const ownership = config.ownership ?? HIDDEN;
  await approve(ctx, say("Przywrócić usunięte kompendium?", "Restore the deleted compendium?"),
    [`${metadata.label} (${id})`, ...(seenByPlayers(ownership) ? [playersLine()] : []), ...documents.map((d) => `+ ${d.name}`)], undefined, { players: seenByPlayers(ownership), undo: false });
  const pack = await createPack(clone(metadata));
  if (pack.collection !== id) throw new Error(`Foundry created "${pack.collection}" instead of "${id}"`);
  let done = 0;
  try {
    await settle(pack, { ownership, folder: config.folder, sort: config.sort });
    if (folders.length) await classOf("Folder").createDocuments(clone(folders), { pack: id, keepId: true });
    if (documents.length) done = (await classOf(pack.documentName).createDocuments(clone(documents), { pack: id, keepId: true })).length;
    if (config.locked !== undefined) await pack.configure({ locked: config.locked });
    if (done !== documents.length) throw new Error(`only ${done} of ${documents.length} entries were created`);
  } catch (e) {
    return { result: { pack: id, ok: false, error: e.message, warning: "the compendium was only partly restored; delete it and try again" }, undo: null };
  }
  return { result: { pack: id, restored: done }, undo: null };
};

/** Foundry cannot rename a pack: a copy with the new name is made and the old one removed. */
writes.pack_rename = async (data, ctx) => {
  const pack = writable(data.pack, { content: false });
  const label = checkLabel(data.label);
  const name = data.name && !game.packs.get(`world.${data.name}`) ? data.name : freeName(label, pack.documentName);
  const old = pack.collection;
  const to = `world.${name}`;
  const size = list(await pack.getIndex()).length;
  const preview = {
    pack: old, newPack: to, label, entries: size,
    note: "the compendium gets a new id: links to its entries (Compendium.<id>...) elsewhere stop working",
  };
  if (data.dryRun) return preview;
  await approve(ctx, say("Claude chce zmienić nazwę kompendium", "Claude wants to rename a compendium"), [
    packLine(pack), `→ ${label} (${to})`,
    say("Zmieni się identyfikator: linki do wpisów w tym kompendium przestaną działać.", "The id changes: links to entries of this compendium stop working."),
  ], pack);
  const m = pack.metadata;
  const config = clone(pack.config ?? {});
  const ownership = clone(pack.ownership);
  const folders = list(pack.folders).length;
  const copy = await createPack({
    label, name, type: pack.documentName,
    ...(m.ownership ? { ownership: clone(m.ownership) } : {}),
    ...(m.flags ? { flags: clone(m.flags) } : {}),
    ...(m.banner ? { banner: m.banner } : {}),
  }, { source: old });
  try {
    await settle(copy, { ownership, folder: config.folder, sort: config.sort });
  } catch (e) {
    try {
      await copy.deleteCompendium();
    } catch {
      return { result: { ...preview, newPack: copy.collection, ok: false, error: e.message, warning: "nothing was renamed, and the unfinished copy could not be removed: delete it, and check who can see it" }, undo: null };
    }
    throw new Error(`${e.message} (the copy was removed again, nothing was renamed)`);
  }
  const copied = list(await copy.getIndex()).length;
  if (copied !== size || list(copy.folders).length !== folders) {
    await copy.deleteCompendium();
    throw new Error("the copy was incomplete, nothing was renamed");
  }
  try {
    await unlocked(pack, () => pack.deleteCompendium());
    if (config.locked !== undefined) await copy.configure({ locked: config.locked });
  } catch (e) {
    return { result: { ...preview, newPack: copy.collection, ok: false, error: e.message, warning: "both compendiums may exist now, check before retrying" }, undo: null };
  }
  return {
    result: { ...preview, newPack: copy.collection },
    undo: { kind: "pack_rename", pack: copy.collection, label: m.label, name: m.name, confirm: true },
  };
};

writes.pack_lock = async (data, ctx) => {
  const pack = writable(data.pack, { content: false });
  if (typeof data.locked !== "boolean") throw new Error("locked must be true or false");
  const was = !!pack.locked;
  const preview = { pack: pack.collection, lockedBefore: was, locked: data.locked };
  if (data.dryRun) return preview;
  if (was === data.locked) return { result: { note: "nothing needed to change", ...preview }, undo: null };
  if (!data.locked) await approve(ctx, say("Claude chce ODBLOKOWAĆ kompendium", "Claude wants to UNLOCK a compendium"), [packLine(pack)]);
  ctx.inTime();
  await pack.configure({ locked: data.locked });
  return { result: preview, undo: { kind: "pack_lock", pack: pack.collection, locked: was, confirm: true } };
};

/* ---------- entries ---------- */

writes.pack_add = async (data, ctx) => {
  const pack = writable(data.pack);
  const type = pack.documentName;
  // the copy reads its source: an area switched off for reading must not leak into a compendium
  assertReadArea(areaOfType(type));
  if (!Array.isArray(data.sources) || !data.sources.length) throw new Error("give documents to add");
  if (data.folder && !list(pack.folders).some((f) => f.id === data.folder)) throw new Error(`no folder "${data.folder}" in this compendium`);
  // the folders still missing on the way to newFolder ("A/B")
  const { newFolders, parent } = missingFolders(pack, data.newFolder);
  const target = data.newFolder ? parent : data.folder;
  const documents = [];
  for (const uuid of data.sources) {
    const source = await fromUuid(uuid);
    if (!source || source.documentName !== type) throw new Error(`no ${type} at "${uuid}" (this compendium holds ${type})`);
    const doc = source.toCompendium(pack, { clearFolder: true });
    doc._id = foundry.utils.randomID();
    // without the key Foundry activates the scene itself when no scene is active
    if (type === "Scene") doc.active = false;
    if (target) doc.folder = target;
    documents.push(doc);
  }
  const names = new Set(list(await pack.getIndex()).map((e) => e.name));
  const sameName = documents.filter((d) => names.has(d.name)).map((d) => d.name);
  const preview = { pack: pack.collection, add: documents.map((d) => d.name), ...(newFolders.length ? { createFolders: newFolders.map((f) => f.name) } : {}), gamemasterAsked: !!(pack.locked || visibleToPlayers(pack)), ...(sameName.length ? { alreadyHasSameName: sameName } : {}) };
  if (data.dryRun) return preview;
  const visible = visibleToPlayers(pack);
  if (pack.locked || visible) {
    await approve(ctx, say("Claude chce dodać do kompendium", "Claude wants to add to a compendium"),
      [packLine(pack), ...newFolders.map((f) => `${say("Nowy folder", "New folder")}: ${f.name}`), ...(visible ? [playersLine(), ...contentLines(documents)] : documents.map((d) => `+ ${d.name}`))], pack);
  }
  ctx.inTime();
  const made = await unlocked(pack, async () => {
    if (newFolders.length) await classOf("Folder").createDocuments(clone(newFolders), { pack: pack.collection, keepId: true });
    return classOf(type).createDocuments(documents, { pack: pack.collection, keepId: true });
  });
  if (!made.length) throw new Error("Foundry, the system or a module refused to add the documents");
  const stored = await loadEntries(pack, made.map((d) => d.id));
  return {
    result: {
      pack: pack.collection,
      added: stored.map((d) => ({ id: d.id, name: d.name, uuid: `Compendium.${pack.collection}.${type}.${d.id}` })),
      ...(sameName.length ? { alreadyHadSameName: sameName } : {}),
      ...(made.length !== documents.length ? { ok: false, warning: `only ${made.length} of ${documents.length} were added` } : {}),
    },
    undo: { kind: "pack_delete_entries", pack: pack.collection, entries: stored.map((d) => d.id), expect: prints(stored), confirm: true, ...(newFolders.length ? { folders: newFolders.map((f) => f._id) } : {}) },
  };
};

writes.pack_delete_entries = async (data, ctx) => {
  const pack = writable(data.pack);
  // as an undo, entries somebody already removed are simply gone
  const docs = await loadEntries(pack, data.entries, { missing: data.expect ? "skip" : "throw" });
  if (data.expect && !data.force) {
    const moved = docs.filter((d) => data.expect[d.id] !== fingerprint(d)).map((d) => d.name);
    if (moved.length) throw new Error(`not undone, somebody changed it since: ${moved.join(", ")}. Pass force: true to delete anyway.`);
  }
  const ids = docs.map((d) => d.id);
  const undo = keep({ kind: "pack_restore", pack: pack.collection, documents: docs.map((d) => d.toObject()), confirm: true });
  const preview = { pack: pack.collection, delete: docs.map((d) => ({ id: d.id, name: d.name })), canUndo: !!undo };
  if (data.dryRun) return preview;
  if (!ids.length) return { result: { note: "nothing to delete", ...preview }, undo: null };
  const seen = prints(docs);
  await approve(ctx, say("Claude chce USUNĄĆ wpisy z kompendium", "Claude wants to DELETE compendium entries"),
    [packLine(pack), undoLine(!!undo), ...docs.map((d) => `- ${d.name}`)], pack, { danger: true, undo: !!undo });
  await unchangedSince(seen, () => loadEntries(pack, ids, { missing: "skip" }));
  await unlocked(pack, async () => {
    await classOf(pack.documentName).deleteDocuments(ids, { pack: pack.collection });
    // folders made by the undone add go too, innermost first, unless something is in them now
    await dropPackFolders(pack, data.folders ?? []);
  });
  const left = (await loadEntries(pack, ids, { missing: "skip" })).map((d) => d.id);
  const gone = ids.filter((id) => !left.includes(id));
  if (!gone.length) throw new Error("Foundry, the system or a module refused the deletion, nothing was deleted");
  return {
    result: {
      pack: pack.collection, deleted: preview.delete.filter((d) => gone.includes(d.id)),
      ...(left.length ? { ok: false, warning: `${left.length} entries were not deleted` } : {}),
    },
    undo: undo && { ...undo, documents: undo.documents.filter((d) => gone.includes(d._id)) },
  };
};

/** The undo of deleting and of updating entries: put the stored documents back, ids kept. */
writes.pack_restore = async (data, ctx) => {
  const pack = writable(data.pack);
  const cls = classOf(pack.documentName);
  const documents = data.documents ?? [];
  const present = await loadEntries(pack, documents.map((d) => d._id), { missing: "skip" });
  if (!data.force) {
    const moved = present.filter((d) => data.expect?.[d.id] !== fingerprint(d)).map((d) => d.name);
    // an entry that was changed and has been deleted since
    moved.push(...documents.filter((d) => data.expect?.[d._id] && !present.some((p) => p.id === d._id)).map((d) => `${d.name} (deleted)`));
    if (moved.length) throw new Error(`not undone, somebody changed it since: ${moved.join(", ")}. Pass force: true to overwrite.`);
  }
  for (const d of documents) new cls(clone(d), { pack: pack.collection }); // cannot be built: do not delete anything
  if (data.dryRun) return { pack: pack.collection, restore: documents.map((d) => d.name) };
  const seen = prints(present);
  await approve(ctx, say("Przywrócić wpisy kompendium?", "Restore compendium entries?"), [packLine(pack), ...documents.map((d) => d.name)], pack);
  const ids = documents.map((d) => d._id);
  await unchangedSince(seen, () => loadEntries(pack, ids, { missing: "skip" }));
  const folders = new Set(list(pack.folders).map((f) => f.id));
  const restore = documents.map((d) => ({ ...clone(d), ...(d.folder && !folders.has(d.folder) ? { folder: null } : {}) }));
  const backup = present.map((d) => d.toObject());
  const create = (docs) => cls.createDocuments(docs, { pack: pack.collection, keepId: true });
  /** After a failure: whatever was deleted and did not come back is put back as it was. */
  const putBack = async () => {
    const there = new Set((await loadEntries(pack, ids, { missing: "skip" })).map((d) => d.id));
    const lost = backup.filter((d) => !there.has(d._id));
    if (lost.length) await create(clone(lost));
  };
  const made = await unlocked(pack, async () => {
    if (present.length) await cls.deleteDocuments(present.map((d) => d.id), { pack: pack.collection });
    try {
      const out = await create(restore);
      if (out.length !== restore.length) await putBack();
      return out;
    } catch (e) {
      await putBack();
      throw new Error(`the entries were not restored and are left as they were: ${e.message}`);
    }
  });
  return {
    result: {
      pack: pack.collection, restored: made.map((d) => d.name),
      ...(made.length !== documents.length ? { ok: false, warning: `only ${made.length} of ${documents.length} were restored; run undo again` } : {}),
    },
    undo: null,
  };
};

function leaves(data, prefix = "", out = []) {
  for (const [key, value] of Object.entries(data)) {
    const path = prefix + key;
    if (CODE_KEYS.test(key)) throw new Error(`"${path}" can carry code and is not written`);
    if (/^(-=|==)/.test(key)) throw new Error(`"${path}": operator keys are not allowed`);
    if (plain(value) && Object.keys(value).length) leaves(value, `${path}.`, out);
    else {
      // embedded lists (items, pages...) must not smuggle the same keys in
      for (const inner of Array.isArray(value) ? value : []) if (plain(inner)) leaves(expand(inner), `${path}.`);
      out.push([path, value]);
    }
  }
  return out;
}

const loose = (a, b) => JSON.stringify(a) === JSON.stringify(b) || (a !== null && typeof a !== "object" && String(a) === String(b));
/** Validate on a copy of every entry; nothing is written. */
async function planUpdate(pack, updates) {
  if (!Array.isArray(updates) || !updates.length) throw new Error("give updates");
  const ids = updates.map((u) => u.entry);
  if (new Set(ids).size !== ids.length) throw new Error("each entry once per call");
  const docs = await loadEntries(pack, ids);
  const plan = updates.map(({ changes }, i) => {
    const doc = docs[i];
    const data = expand(clone(changes ?? {}));
    if (!Object.keys(data).length) throw new Error(`${doc.name}: no changes given`);
    if (Object.hasOwn(data, "_id") || Object.hasOwn(data, "type")) throw new Error("_id and type cannot be changed");
    if (data.folder && !list(pack.folders).some((f) => f.id === data.folder)) throw new Error(`no folder "${data.folder}" in this compendium`);
    const paths = leaves(data);
    const type = pack.documentName;
    if (data.system && ["Actor", "Item"].includes(type) && !CONFIG[type].dataModels?.[doc.type]) {
      const errors = checkTemplate(game.model?.[type]?.[doc.type] ?? {}, data.system);
      if (errors.length) throw new Error(`invalid ${type} data: ${errors.slice(0, 10).join("; ")}`);
    }
    const copy = doc.clone({}, { keepId: true });
    copy.updateSource(clone(data), { fallback: false });
    const source = copy.toObject();
    const fields = paths.flatMap(([path, after]) => {
      const before = foundry.utils.getProperty(doc.toObject(), path);
      const stored = foundry.utils.getProperty(source, path);
      if (stored === undefined && after !== null) throw new Error(`${doc.name}: "${path}" is not a field of this document, it would be dropped`);
      return loose(before, stored) ? [] : [{ path, before: before ?? null, after: stored ?? null }];
    });
    return { id: doc.id, name: doc.name, data, fields };
  });
  return { docs, plan: plan.filter((p) => p.fields.length) };
}

writes.pack_update = async (data, ctx) => {
  const pack = writable(data.pack);
  const { docs, plan } = await planUpdate(pack, data.updates);
  const ids = plan.map((p) => p.id);
  const before = docs.filter((d) => ids.includes(d.id));
  const undo = keep({ kind: "pack_restore", pack: pack.collection, documents: before.map((d) => d.toObject()), confirm: true });
  const preview = { pack: pack.collection, changes: plan.map(({ id, name, fields }) => ({ id, name, fields })), canUndo: !!undo };
  if (data.dryRun) return preview;
  if (!plan.length) return { result: { note: "nothing needed to change", ...preview }, undo: null };
  const seen = prints(before);
  await approve(ctx, say("Claude chce zmienić wpisy kompendium", "Claude wants to change compendium entries"), [
    packLine(pack), ...(visibleToPlayers(pack) ? [playersLine()] : []), undoLine(!!undo),
    ...plan.map((p) => {
      const doc = docs.find((d) => d.id === p.id);
      return { li: view.group({
        type: pack.documentName, name: p.name, img: doc?.img, tech: [p.id, ...p.fields.map((f) => f.path)],
        rows: p.fields.map((f) => view.change(view.fieldLabel(f.path, pack.documentName, doc?.type), f.before, f.after)),
      }) };
    }),
  ], pack, { players: visibleToPlayers(pack), undo: !!undo });
  await unchangedSince(seen, () => loadEntries(pack, ids, { missing: "skip" }));
  await unlocked(pack, () => classOf(pack.documentName).updateDocuments(plan.map((p) => ({ ...clone(p.data), _id: p.id })), { pack: pack.collection }));
  const after = await loadEntries(pack, ids);
  const changed = after.filter((d) => fingerprint(d) !== seen[d.id]);
  if (!changed.length) throw new Error("Foundry, the system or a module refused the change, nothing was changed");
  return {
    result: preview,
    undo: undo && { ...undo, documents: undo.documents.filter((d) => changed.some((c) => c.id === d._id)), expect: prints(changed) },
  };
};

/* ---------- into the world ---------- */

/** The bridge window switches areas off: importing writes into the world, not only into compendiums. */
const areaOn = (type) => assertArea(AREA_OF[type] ?? "documents");

const tooMany = (count) => {
  if (count > MAX_BULK) throw new Error(`${count} entries, at most ${MAX_BULK} in one request: name the entries to import`);
};

writes.pack_import = async (data, ctx) => {
  const pack = findPack(data.pack);
  const type = pack.documentName;
  if (type === "Macro" || type === "Adventure") throw new Error(`${type} entries are imported by hand in Foundry`);
  const collection = game.collections.get(type);
  if (!collection) throw new Error(`${type} documents cannot be imported`);
  if (!data.dryRun) areaOn(type);
  tooMany(data.entries?.length ?? list(await pack.getIndex()).length);
  const docs = data.entries ? await loadEntries(pack, data.entries) : list(await pack.getDocuments());
  if (!docs.length) throw new Error("the compendium is empty");
  tooMany(docs.length);
  const folders = data.newFolders ?? [];
  if (folders.some((f) => f.type !== type)) throw new Error("wrong folder type");
  const target = data.folder ?? null;
  const checkTarget = () => {
    if (target && !folders.some((f) => f._id === target) && game.folders.get(target)?.type !== type) throw new Error(`no ${type} folder "${target}"`);
  };
  checkTarget();
  const create = docs.map((doc) => {
    const made = { ...collection.fromCompendium(doc, { clearFolder: true }), _id: foundry.utils.randomID(), folder: target };
    // nothing starts or shows itself by being imported
    if (type === "Scene") {
      if (runsCode(made)) throw new Error(`"${made.name}" has regions that run scripts or macros: import it by hand in Foundry`);
      Object.assign(made, { active: false, navigation: false });
    }
    if (type === "Playlist") {
      made.playing = false;
      made.sounds = (made.sounds ?? []).map((sound) => ({ ...sound, playing: false, pausedTime: null }));
    }
    return made;
  });
  const preview = { pack: pack.collection, import: docs.map((d) => d.name), ...(folders.length ? { createFolders: folders.map((f) => f.name) } : {}) };
  if (data.dryRun) return preview;
  const seen = prints(docs);
  await approve(ctx, say("Claude chce zaimportować z kompendium do świata", "Claude wants to import from a compendium into the world"), [
    `${say("Kompendium", "Compendium")}: ${pack.metadata.label} (${pack.collection})`,
    ...folders.map((f) => `${say("Nowy folder", "New folder")}: ${f.name}`),
    ...create.map((d) => `+ ${type}: ${d.name}`),
  ]);
  areaOn(type);
  checkTarget();
  await unchangedSince(seen, () => loadEntries(pack, docs.map((d) => d.id), { missing: "skip" }));
  let madeFolders = [];
  if (folders.length) madeFolders = (await classOf("Folder").createDocuments(clone(folders), { keepId: true })).map((f) => f.id);
  let made;
  try {
    made = await classOf(type).createDocuments(create, { keepId: true });
    if (!made.length) throw new Error("Foundry, the system or a module refused the import");
  } catch (e) {
    if (madeFolders.length) await classOf("Folder").deleteDocuments(madeFolders);
    throw e;
  }
  return {
    result: {
      pack: pack.collection, imported: made.map((d) => ({ id: d.id, name: d.name, uuid: `${type}.${d.id}` })),
      ...(made.length !== create.length ? { ok: false, warning: `only ${made.length} of ${create.length} were imported` } : {}),
    },
    undo: { kind: "pack_unimport", type, ids: made.map((d) => d.id), expect: prints(made), folders: madeFolders, confirm: true },
  };
};

/** The same refusals as deleting through the document tools; `force` does not lift them. */
async function assertDeletable(type, docs) {
  for (const doc of docs) {
    const why = unsafe({ type, action: "delete", id: doc.id }, doc.toObject());
    if (why) throw new Error(why);
    if (type === "Scene") await assertSceneDeletable(doc);
  }
}

writes.pack_unimport = async (data, ctx) => {
  const { type, ids = [], expect = {}, folders = [] } = data;
  const collection = game.collections.get(type);
  if (!collection) throw new Error(`no ${type} documents`);
  if (!data.dryRun) areaOn(type);
  tooMany(ids.length);
  const current = () => ids.flatMap((id) => collection.get(id) ?? []);
  const docs = current();
  if (!data.force) {
    const moved = docs.filter((d) => expect[d.id] !== fingerprint(d)).map((d) => d.name);
    if (moved.length) throw new Error(`not undone, somebody changed it since: ${moved.join(", ")}. Pass force: true to delete anyway.`);
  }
  await assertDeletable(type, docs);
  if (data.dryRun) return { delete: docs.map((d) => ({ id: d.id, name: d.name })) };
  if (docs.length) {
    const seen = prints(docs);
    await approve(ctx, say("Claude chce cofnąć import (usunie ze świata)", "Claude wants to undo an import (deletes from the world)"), docs.map((d) => `- ${type}: ${d.name}`), undefined, { danger: true, undo: false });
    areaOn(type);
    await unchangedSince(seen, async () => current());
    await assertDeletable(type, current());
    await classOf(type).deleteDocuments(docs.map((d) => d.id));
  }
  const left = current();
  if (docs.length && left.length === docs.length) throw new Error("Foundry, the system or a module refused the deletion, nothing was deleted");
  // folders made by the import go too, unless something else is in them now
  const removed = [];
  for (const id of [...folders].reverse()) {
    const folder = game.folders.get(id);
    if (!folder) continue;
    const used = list(collection).some((d) => d.folder?.id === id || d.folder === id)
      || list(game.folders).some((f) => f.folder?.id === id || f.folder === id);
    if (used) continue;
    await classOf("Folder").deleteDocuments([id]);
    removed.push(folder.name);
  }
  return {
    result: {
      deleted: docs.filter((d) => !left.some((l) => l.id === d.id)).map((d) => d.name), ...(removed.length ? { removedFolders: removed } : {}),
      ...(left.length ? { ok: false, warning: `${left.length} were not deleted` } : {}),
    },
    undo: null,
  };
};
