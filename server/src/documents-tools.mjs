// Items, roll tables, playlists, card stacks, scenes and folders, and bulk changes over many documents.
// Like write-tools.mjs these only describe the change; write/engine.mjs carries it out. What players
// would notice, every deletion and every bulk change is confirmed by the Gamemaster in Foundry.
import { resolve, folderSet, folderPath, folderDocs, usedIn, ToolError } from "./tools.mjs";
import { writeTool, folderTarget, ownership } from "./write-tools.mjs";
import { randomId, expand } from "./write/diff.mjs";
import { fold } from "./text.mjs";
import { CHILDREN, FOLDER_TYPES, MAX_BULK, checkOp, playersSee, unsafe, runsCode } from "../../scripts/guard.mjs";

const LEVELS = ["inherit", "none", "limited", "observer", "owner"];
const STEP = 100000;
const WATCH = { watch: true }; // ask the Gamemaster when players would notice

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const list = (items, description) => ({ type: "array", items, description });
const data = (description) => ({ type: "object", description });
const dryRun = { type: "boolean", description: "Preview the differences without writing" };
const folder = str('Folder name, path ("A/B") or id; "" for the root');
const createFolder = { type: "boolean", description: "Create the folder if it does not exist" };
const level = { enum: LEVELS };
const users = { type: "object", additionalProperties: level, description: "Ownership per user name" };
const oneOf = (types) => ({ enum: types, description: "Document type" });

const all = (world, type) => [...world.docs.get(type).values()];
const find = (world, type, ref) => resolve(all(world, type), ref, type);
const players = (world) => [...world.users.values()].filter((u) => !(u.role >= 3)).map((u) => u.id);
const childOf = (type) => Object.entries(CHILDREN).find(([name, rule]) => rule.parent === type && name !== "Item" && name !== "JournalEntryPage");

/** Every op obeys the bridge's rules, whether the Gamemaster's tab or this connection writes it. */
function checked(world, ops) {
  for (const op of ops) {
    try {
      checkOp(op);
    } catch (e) {
      const name = world.docs.get((op.parent ?? op).type)?.get((op.parent ?? op).id)?.name;
      throw new ToolError(name ? `"${name}": ${e.message}` : e.message);
    }
    const root = op.parent ?? op;
    const why = unsafe(op, world.docs.get(root.type)?.get(root.id));
    if (why) throw new ToolError(why);
  }
  return ops;
}

const plain = (changes) => expand(changes ?? {});

/** Ranges and a formula for the results of a table that come without them: in order, sized by weight. */
function ranged(results, start = 0) {
  let top = Math.max(start, ...results.map((r) => r.range?.[1] ?? 0));
  return results.map((r) => {
    if (r.range) return r;
    const weight = r.weight ?? 1;
    const range = [top + 1, top + weight];
    top += weight;
    return { ...r, range };
  });
}

/** New embedded entries of a table, playlist or card stack, after the existing ones. */
function entries(type, given, existing = []) {
  const [name] = childOf(type) ?? [];
  if (!name) throw new ToolError(`${type} has no embedded documents to add`);
  let sort = Math.max(0, ...existing.map((e) => e.sort ?? 0));
  const made = given.map((raw) => {
    const entry = plain(raw);
    delete entry._id;
    if (name === "TableResult") return { type: "text", ...entry };
    if (!entry.name) throw new ToolError(`every new ${name} needs a "name"`);
    if (name === "PlaylistSound" && !entry.path) throw new ToolError(`sound "${entry.name}" needs a "path"`);
    return { ...(name === "Card" ? { type: "base" } : {}), sort: (sort += STEP), ...entry };
  });
  return name === "TableResult" ? ranged(made, Math.max(0, ...existing.map((e) => e.range?.[1] ?? 0))) : made;
}

/** A table result has no required name: find it by id, name, description or range. */
function entry(doc, type, ref) {
  const [name, rule] = childOf(type) ?? [];
  if (!name) throw new ToolError(`${type} has no embedded documents`);
  const known = (doc[rule.field] ?? []).map((e) => ({ ...e, name: e.name || e.description?.replace(/<[^>]*>/g, "").slice(0, 80) || e.range?.join("-") || e._id }));
  return resolve(known, ref, name)._id;
}

const inside = (world, id) => {
  const folders = world.docs.get("Folder");
  const doc = folders.get(id);
  // compendium folders hold no documents: see compendiumFolder
  if (!doc || doc.type === "Compendium") return [];
  const ids = folderSet(world, doc.type, id);
  return all(world, doc.type).filter((d) => ids.has(d.folder));
};

/** Renaming or filing a folder shows to players when something they see is in it. */
const seenFolder = (world, id) => inside(world, id).some((d) => playersSee(d, players(world)));
/** The compendium sidebar is in front of everybody who has compendiums: renaming or filing there is asked. */
const compendiumFolder = (doc) => doc.type === "Compendium";

/** The documents a bulk tool works on: named one by one, or picked by a filter. */
function selection(world, type, a) {
  if (!!a.docs?.length === !!a.filter) throw new ToolError('give either "docs" or "filter"');
  let found;
  if (a.docs?.length) found = a.docs.map((ref) => find(world, type, ref));
  else {
    const { folder: where, subtype, name, all: everything } = a.filter;
    if (where === undefined && !subtype && !name && everything !== true) throw new ToolError('the filter is empty: give folder, subtype, name, or all: true');
    const folders = where ? folderSet(world, type, where) : null;
    found = all(world, type).filter((d) => (where === undefined || (where === "" ? !d.folder : folders.has(d.folder)))
      && (!subtype || d.type === subtype) && (!name || fold(d.name ?? "").includes(fold(name))));
  }
  return capped([...new Map(found.map((d) => [d._id, d])).values()], type);
}

function capped(found, type) {
  if (!found.length) throw new ToolError(`no ${type} matches`);
  if (found.length > MAX_BULK) throw new ToolError(`${found.length} documents match, at most ${MAX_BULK} in one request: narrow it down`);
  return found;
}

/** Changes of one top-level document, with the folder given by name. Returns the folder ops needed too. */
function rootChange(world, type, changes, made) {
  const next = plain(changes);
  delete next._id;
  if (next.folder !== undefined) {
    const key = fold(next.folder ?? "");
    if (!made.has(key)) {
      const target = folderTarget(made.world, type, next.folder, made.create);
      // the next path may share a parent with this one: it must be found, not made again
      for (const op of target.ops) made.world.docs.get("Folder").set(op.id, { _id: op.id, ...op.data });
      made.set(key, target);
    }
    next.folder = made.get(key).id;
  }
  return next;
}

const BULK_TYPES = ["Item", "RollTable", "Playlist", "Cards", "Scene", "Actor", "JournalEntry"];
const filter = object({
  folder: str('Folder name, path or id, with subfolders; "" for documents outside folders'),
  subtype: str("Document subtype"), name: str("Part of the name"), all: { type: "boolean", description: "Every document of the type" },
});
const docList = list(str("Id or name"), "The documents, instead of filter");

export const DOCUMENT_TOOLS = [
  writeTool("doc_create", "Create document",
    'Create a world Item, RollTable, Playlist, card stack (Cards), Scene or Folder (also of macros and of the compendium sidebar). A Scene takes background (image path; width and height default to its pixel size), grid ({"size": 100, ...}), width, height and activate: true, all with one Gamemaster confirmation. subtype: the Item or Cards type, or for a Folder which documents it holds. data: further fields (see "schema"), e.g. {"system": {...}} or {"formula": "1d6"}. children: table results, playlist sounds or cards. Results without "range" get consecutive ranges. Nothing starts playing.',
    object({
      type: oneOf(["Item", "RollTable", "Playlist", "Cards", "Scene", "Folder"]), name: str("Name"), subtype: str("e.g. weapon, deck, RollTable"),
      data: data("Other fields"), children: list({ type: "object" }, "Results, sounds or cards"),
      folder: str("Folder (for a Folder: the parent folder)"), createFolder, default: level, users,
      background: str("Scene: background image path"), grid: data('Scene grid, e.g. {"size": 100, "type": 1}'),
      width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 },
      activate: { type: "boolean", description: "Scene: make it the active one (players are moved to it)" }, dryRun,
    }, ["type", "name"]),
    async (world, a) => {
      const sceneOnly = ["background", "grid", "width", "height", "activate"].filter((k) => a[k] !== undefined);
      if (a.type !== "Scene" && sceneOnly.length) throw new ToolError(`${sceneOnly.join(", ")}: only for type Scene`);
      const extra = plain(a.data);
      for (const key of ["_id", "name", "type", "folder"]) delete extra[key];
      const body = { ...extra, name: a.name };
      const holds = a.type === "Folder" ? a.subtype : null;
      if (a.type === "Folder" && !FOLDER_TYPES.includes(holds)) throw new ToolError(`a Folder needs "subtype": one of ${FOLDER_TYPES.join(", ")}`);
      if (["Item", "Cards"].includes(a.type) && !a.subtype) throw new ToolError(`${a.type} needs "subtype" (see "schema")`);
      if (a.subtype) body.type = a.subtype;
      const target = folderTarget(world, holds ?? a.type, a.folder, a.createFolder);
      body.folder = target.id;
      if (a.default || a.users) body.ownership = ownership(world, a);
      const more = {};
      if (a.type === "Scene") {
        Object.assign(body, { navigation: false, active: false });
        if (a.grid) body.grid = plain(a.grid);
        for (const key of ["width", "height"]) if (a[key] !== undefined) body[key] = a[key];
        if (a.background) {
          // only the Gamemaster's browser can tell whether the file is there and how large it is
          const image = await world.writer.ask({ kind: "scene.image", src: a.background });
          body.width ??= image.width;
          body.height ??= image.height;
          body.levels = [{ _id: "defaultLevel0000", name: "Level", background: { src: image.src } }];
          body.initialLevel = "defaultLevel0000";
        }
        if (a.activate) {
          more.activates = true;
          const before = all(world, "Scene").find((s) => s.active);
          if (before) Object.assign(more, { previousActiveScene: { id: before._id, name: before.name }, undoNote: "to undo, first activate the previous scene (scene_activate), then undo: an active scene is not deleted" });
        }
      }
      const rule = childOf(a.type)?.[1];
      const given = [...(rule ? body[rule.field] ?? [] : []), ...(a.children ?? [])];
      if (a.children?.length && !rule) throw new ToolError(`${a.type} has no children`);
      if (given.length) body[rule.field] = entries(a.type, given).map((e) => ({ _id: randomId(), ...e }));
      if (a.type === "RollTable" && !body.formula && body.results) body.formula = `1d${Math.max(...body.results.map((r) => r.range[1]))}`;
      const op = { action: "create", type: a.type, id: randomId(), parent: null, data: body, ...(a.activate ? { activate: true } : {}) };
      return { ops: checked(world, [...target.ops, op]), extra: { uuid: `${a.type}.${op.id}`, ...more }, ...WATCH };
    }),

  writeTool("doc_update", "Edit document",
    'Change an Item, RollTable, Playlist, card stack or Folder: changes maps fields to values (dot paths allowed, e.g. "system.price"); add, edit and remove work on table results, playlist sounds and cards. Sounds are not started or stopped. Scene settings: scene_set; actors and journals: actor_*, journal_*. Removing needs the Gamemaster\'s confirmation.',
    object({
      type: oneOf(["Item", "RollTable", "Playlist", "Cards", "Folder"]), doc: str("Id or name"), changes: data("Field -> new value"),
      add: list({ type: "object" }, "New results, sounds or cards"),
      edit: list(object({ ref: str("Id or name (a result: also its text or range)"), changes: data("Field -> new value") }, ["ref", "changes"])),
      remove: list(str("Id or name")), default: level, users, dryRun,
    }, ["type", "doc"]),
    (world, a) => {
      const doc = find(world, a.type, a.doc);
      const parent = { type: a.type, id: doc._id };
      const [name, rule] = childOf(a.type) ?? [];
      const changes = plain(a.changes);
      delete changes._id;
      if (changes.folder !== undefined) throw new ToolError("use doc_move to change the folder");
      if (a.default || a.users) changes.ownership = ownership(world, a);
      const removed = (a.remove ?? []).map((ref) => entry(doc, a.type, ref));
      const embedded = [
        ...(a.edit ?? []).map((e) => ({ action: "update", type: name, id: entry(doc, a.type, e.ref), parent, data: plain(e.changes) })),
        ...(a.add?.length ? entries(a.type, a.add, doc[rule?.field] ?? []).map((body) => ({ action: "create", type: name, id: randomId(), parent, data: body })) : []),
        ...removed.map((id) => ({ action: "delete", type: name, id, parent })),
      ];
      const ops = [...(Object.keys(changes).length ? [{ action: "update", type: a.type, id: doc._id, parent: null, data: changes }] : []), ...embedded];
      return {
        ops: checked(world, ops), extra: { uuid: `${a.type}.${doc._id}` }, ...WATCH,
        confirm: a.type === "Folder" && (compendiumFolder(doc) || seenFolder(world, doc._id)),
      };
    }, { destructive: true }),

  writeTool("doc_move", "Move document", "Put a document (or a folder, into another folder) into a folder.",
    object({ type: oneOf([...BULK_TYPES, "Folder"]), doc: str("Id or name"), folder, createFolder, dryRun }, ["type", "doc", "folder"]),
    (world, a) => {
      const doc = find(world, a.type, a.doc);
      const target = folderTarget(world, a.type === "Folder" ? doc.type : a.type, a.folder, a.createFolder);
      if (a.type === "Folder") {
        const folders = world.docs.get("Folder");
        for (let f = folders.get(target.id), i = 0; f && i < 20; f = folders.get(f.folder), i++) {
          if (f._id === doc._id) throw new ToolError(`folder "${doc.name}" cannot be put inside itself`);
        }
      }
      return {
        ops: checked(world, [...target.ops, { action: "update", type: a.type, id: doc._id, parent: null, data: { folder: target.id } }]),
        ...WATCH, confirm: a.type === "Folder" && (compendiumFolder(doc) || seenFolder(world, doc._id)),
      };
    }),

  writeTool("doc_duplicate", "Duplicate document",
    "Copy a world document with everything in it. A copied scene is neither active nor in the navigation; a copied playlist is silent. Scenes whose regions run scripts or macros are refused. Needs a Gamemaster tab for scenes, items, actors and cards.",
    object({ type: oneOf(BULK_TYPES), doc: str("Id or name"), name: str("Name of the copy"), folder, createFolder, dryRun }, ["type", "doc"]),
    async (world, a) => {
      const doc = find(world, a.type, a.doc);
      if (a.type === "Scene" && runsCode(doc)) throw new ToolError(`"${doc.name}" has regions that run scripts or macros: duplicate it by hand in Foundry`);
      const target = a.folder === undefined ? { id: doc.folder ?? null, ops: [] } : folderTarget(world, a.type, a.folder, a.createFolder);
      const over = { name: a.name ?? `${doc.name} (copy)`, folder: target.id };
      const id = randomId();
      // These two types are copied here, from the unfiltered stored document; the rest in the Gamemaster's tab.
      let op;
      if (a.type === "RollTable" || a.type === "Playlist" || a.type === "JournalEntry") {
        const [source] = await world.raw(a.type, [doc._id]);
        if (!source) throw new ToolError(`no ${a.type} "${a.doc}"`);
        const { _id, _stats, ...body } = source;
        if (a.type === "Playlist") {
          body.playing = false;
          body.sounds = (body.sounds ?? []).map((s) => ({ ...s, playing: false, pausedTime: null }));
        }
        op = { action: "create", type: a.type, id, parent: null, data: { ...body, ...over }, restore: true };
      } else op = { action: "create", type: a.type, id, parent: null, data: over, from: `${a.type}.${doc._id}`, duplicate: true };
      const copy = { ...doc, playing: false, sounds: [], active: false, ...(a.type === "Scene" ? { navigation: false } : {}) };
      return {
        ops: checked(world, [...target.ops, op]), extra: { uuid: `${a.type}.${id}` }, ...WATCH,
        confirm: playersSee(copy, players(world)),
      };
    }),

  writeTool("doc_delete", "Delete document",
    "Delete an Item, RollTable, Playlist, card stack, Scene or empty Folder. The Gamemaster confirms in Foundry; can be undone. Refused where undo could not bring everything back: the active scene, scenes with a combat or explored fog, card stacks with drawn cards, playing playlists. Actors and journals: actor_delete, journal_delete.",
    object({ type: oneOf(["Item", "RollTable", "Playlist", "Cards", "Scene", "Folder"]), doc: str("Id or name"), dryRun }, ["type", "doc"]),
    async (world, a) => {
      const doc = find(world, a.type, a.doc);
      if (a.type === "Folder") {
        const held = (await folderDocs(world, doc.type)).filter((d) => d.folder === doc._id).length;
        const sub = all(world, "Folder").filter((f) => f.folder === doc._id).length;
        if (held || sub) throw new ToolError(`folder "${folderPath(world.docs.get("Folder"), doc._id)}" is not empty (${held} documents, ${sub} subfolders): move or delete them first`);
      }
      const op = { action: "delete", type: a.type, id: doc._id, parent: null, ...(a.type === "Folder" ? { emptyOnly: true } : {}) };
      const used = a.type === "Playlist" ? usedIn(world, "Playlist", doc._id) : {};
      return { ops: checked(world, [op]), ...(Object.keys(used).length ? { extra: { usedIn: used } } : {}), ...WATCH };
    }, { destructive: true }),

  writeTool("bulk_update", "Edit many documents",
    `Change up to ${MAX_BULK} documents of one type at once: the same "changes" for those in docs or matching filter, or different ones per document in "updates". Fields as in doc_update (also "folder", ownership through default/users). The Gamemaster confirms the full list in Foundry.`,
    object({
      type: oneOf(BULK_TYPES), docs: docList, filter, changes: data("Field -> new value, for all"),
      updates: list(object({ doc: str("Id or name"), changes: data("Field -> new value") }, ["doc", "changes"]), "Instead of docs/filter + changes"),
      createFolder, default: level, users, dryRun,
    }, ["type"]),
    (world, a) => {
      const shared = { ...plain(a.changes), ...(a.default || a.users ? { ownership: ownership(world, a) } : {}) };
      let targets;
      if (a.updates?.length) {
        if (a.docs || a.filter || a.changes || a.default || a.users) throw new ToolError('"updates" is used alone, without docs, filter, changes or ownership');
        targets = a.updates.map((u, i) => {
          try {
            return { doc: find(world, a.type, u.doc), changes: u.changes };
          } catch (e) {
            throw new ToolError(`updates[${i}]: ${e.message}; nothing was changed`);
          }
        });
        capped(targets, a.type);
        if (new Set(targets.map((t) => t.doc._id)).size !== targets.length) throw new ToolError("a document is listed twice in updates");
      } else targets = selection(world, a.type, a).map((doc) => ({ doc, changes: shared }));
      const view = { docs: new Map(world.docs).set("Folder", new Map(world.docs.get("Folder"))) };
      const made = Object.assign(new Map(), { create: a.createFolder, world: view });
      const updates = targets.map(({ doc, changes }) => {
        const next = rootChange(world, a.type, changes, made);
        if (!Object.keys(next).length) throw new ToolError(`no changes for "${doc.name}" [${doc._id}]: give "changes" (or default/users)`);
        return { action: "update", type: a.type, id: doc._id, parent: null, data: next };
      });
      return { ops: checked(world, [...[...made.values()].flatMap((t) => t.ops), ...updates]), extra: { documents: updates.length }, confirm: true, ...WATCH };
    }, { destructive: true }),

  writeTool("bulk_delete", "Delete many documents",
    `Delete up to ${MAX_BULK} documents of one type at once. The Gamemaster confirms the full list in Foundry; can be undone. The same refusals as doc_delete: one refused document stops the whole request.`,
    object({ type: oneOf(BULK_TYPES), docs: docList, filter, dryRun }, ["type"]),
    (world, a) => {
      const ops = selection(world, a.type, a).map((d) => ({ action: "delete", type: a.type, id: d._id, parent: null }));
      return { ops: checked(world, ops), extra: { documents: ops.length }, confirm: true, ...WATCH };
    }, { destructive: true }),
];
