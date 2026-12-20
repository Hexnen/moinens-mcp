// Compendium management. Reading entries is in tools.mjs (list_packs, search, get); changes go through
// writer.act() to scripts/packs.mjs in the Gamemaster's browser.
import { ToolError, resolve, folderPath, packSidebar } from "./tools.mjs";
import { folderTarget } from "./write-tools.mjs";
import { expand } from "./write/diff.mjs";
import { fold } from "./text.mjs";
import { matchDocs } from "../../scripts/match.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";
import { COLLECTIONS } from "./foundry/world.mjs";
import { REDACTED } from "./redact.mjs";

const PACK_TYPES = ["Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Cards", "Macro", "Adventure"];

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const packRef = str("Compendium id (world.name) or label");
const entryRefs = (description) => ({ type: "array", items: { type: "string" }, minItems: 1, description });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const writeTool = (name, title, description, input, run, more = {}) => tool(name, title, description, input, run, { write: true, destructive: true, ...more });

function findPack(world, ref) {
  const byId = world.packs.get(ref);
  if (byId) return byId;
  const hits = matchDocs([...world.packs.values()], ref, (p) => [p.label]);
  if (hits.length === 1) return hits[0];
  if (hits.length) throw new ToolError(`several compendiums are called "${ref}", use the id: ${hits.map((p) => p.id).join(", ")}`);
  throw new ToolError(`no compendium "${ref}" (see list_packs)`);
}

/** Refused here already; the bridge checks again. */
function writable(world, ref, { content = true } = {}) {
  const pack = findPack(world, ref);
  if (pack.packageType !== "world") {
    throw new ToolError(`"${pack.id}" belongs to a ${pack.packageType}: it would be lost on update and is never changed. Copy what you need into a world compendium.`);
  }
  if (content && pack.type === "Macro") throw new ToolError("the contents of macro compendiums are never written (macros are code)");
  return pack;
}

const entryId = (pack, ref) => resolve([...pack.index.values()], ref, `${pack.id} entry`)._id;

const packFolder = (pack, wanted) => {
  if (!wanted) return undefined;
  const folders = new Map(pack.folders.map((f) => [f._id, f]));
  const hits = pack.folders.filter((f) => f._id === wanted || fold(f.name) === fold(wanted) || fold(folderPath(folders, f._id)) === fold(wanted));
  if (hits.length !== 1) throw new ToolError(hits.length ? `several folders match "${wanted}", use the path or id` : `no folder "${wanted}" in ${pack.id}`);
  return hits[0]._id;
};

/** A folder inside the pack: its id, or the path of one to make. */
const packTarget = (pack, wanted, make) => {
  try {
    return { folder: packFolder(pack, wanted) };
  } catch (e) {
    if (!make || !e.message.startsWith("no folder")) throw e;
    return { newFolder: wanted };
  }
};

/** A folder of the compendium sidebar: its id (null = none) and the folders to make. */
const sidebarTarget = (world, wanted, make) => {
  const target = folderTarget(world, "Compendium", wanted, make);
  return { folder: target.id, newFolders: target.ops.map((op) => ({ ...op.data, _id: op.id })) };
};

const sidebarFolder = str('Folder of the compendium sidebar: name, path ("A/B") or id; "" for none');
const createFolder = { type: "boolean", description: "Create the folder if it does not exist" };

/** Run a change and make sure the next read sees the compendiums as they are now. */
async function act(world, { tool: name, title, data, packs = [] }) {
  try {
    const out = await world.writer.act({ tool: name, title, data, confirm: true });
    if (!data.dryRun) {
      if (data.kind === "pack_delete" && out.ok) world.packRemoved(data.pack);
      if (data.kind === "pack_rename" && out.ok) world.packRemoved(data.pack);
      if (out.newPack ?? (data.kind === "pack_create" && out.pack)) world.packCreated(out.newPack ?? out.pack, data.type ?? packs[0]?.type, data.label);
    }
    return out;
  } finally {
    if (!data.dryRun) for (const p of packs) world.packChanged(p.id);
  }
}

export const PACK_TOOLS = [
  tool("pack_info", "Compendium state", "Which compendiums can be changed (only those of the world), whether they are locked, who of the players sees them, and their folders. No Gamemaster tab needed.",
    object({ pack: packRef }),
    async (world, a) => {
      const config = (await world.setting("core.compendiumConfiguration")) ?? {};
      const where = await packSidebar(world);
      const sidebar = world.docs.get("Folder");
      const info = (p) => {
        const c = config[p.id] ?? {};
        return {
          id: p.id, label: p.label, type: p.type, source: p.packageType, entries: p.index.size,
          ...(sidebar.has(where.get(p.id)) ? { folder: folderPath(sidebar, where.get(p.id)) } : {}),
          writable: p.packageType === "world", locked: c.locked ?? p.packageType !== "world",
          ...(c.ownership ?? p.ownership ? { ownership: c.ownership ?? p.ownership } : {}),
        };
      };
      if (a.pack) {
        const p = findPack(world, a.pack);
        const folders = new Map(p.folders.map((f) => [f._id, f]));
        return { ...info(p), folders: p.folders.map((f) => ({ id: f._id, path: folderPath(folders, f._id) })) };
      }
      const all = [...world.packs.values()].sort((x, y) => x.id.localeCompare(y.id));
      return { world: all.filter((p) => p.packageType === "world").map(info), otherPacksReadOnly: all.filter((p) => p.packageType !== "world").length };
    }),

  writeTool("pack_create", "Create a compendium", "Create an empty compendium in the world. Hidden from players unless visibleToPlayers (the Gamemaster then confirms).",
    object({ label: str("Name shown in Foundry"), type: { enum: PACK_TYPES }, visibleToPlayers: { type: "boolean" }, folder: sidebarFolder, createFolder, dryRun }, ["label", "type"]),
    (world, a) => act(world, {
      tool: "pack_create", title: `create compendium "${a.label}"`,
      data: { kind: "pack_create", label: a.label, type: a.type, visibleToPlayers: !!a.visibleToPlayers, ...(a.folder ? sidebarTarget(world, a.folder, a.createFolder) : {}), dryRun: !!a.dryRun },
    }), { destructive: false }),

  writeTool("pack_add", "Add to a compendium", "Copy documents into a world compendium: world documents (id, name) or any document by uuid (also from other compendiums). Not for macro compendiums.",
    object({ pack: packRef, documents: entryRefs("uuid, or id/name of a world document of the compendium's type"), folder: str('Folder inside the compendium: name, path ("A/B") or id'), createFolder: { type: "boolean", description: "Create the folder if it does not exist" }, dryRun }, ["pack", "documents"]),
    (world, a) => {
      const pack = writable(world, a.pack);
      const own = [...(world.docs.get(pack.type)?.values() ?? [])];
      const sources = a.documents.map((ref) => {
        if (ref.startsWith("Compendium.") || (Object.hasOwn(COLLECTIONS, ref.split(".")[0]) && ref.includes(".")) || ref.startsWith("Adventure.")) return ref;
        if (!world.docs.has(pack.type)) throw new ToolError(`give ${pack.type} documents as compendium uuids`);
        return `${pack.type}.${resolve(own, ref, pack.type)._id}`;
      });
      const target = packTarget(pack, a.folder, a.createFolder);
      return act(world, {
        tool: "pack_add", title: `add ${sources.length} to compendium "${pack.label}"`, packs: [pack],
        data: { kind: "pack_add", pack: pack.id, sources, ...target, dryRun: !!a.dryRun },
      });
    }, { destructive: false }),

  writeTool("pack_import", "Import from a compendium", `Copy up to ${MAX_BULK} compendium entries (from any compendium) into the world, hidden from players. The Gamemaster confirms the list. Adventures: adventure_import; one macro: macro_import; scenes that run scripts are imported by hand.`,
    object({ pack: packRef, entries: entryRefs("Entry ids or names; omit for all"), folder: str("World folder: name, path or id"), createFolder: { type: "boolean" }, dryRun }, ["pack"]),
    (world, a) => {
      const pack = findPack(world, a.pack);
      if (!world.docs.has(pack.type) || pack.type === "Macro") throw new ToolError(`${pack.type} entries are imported by hand in Foundry`);
      const entries = a.entries?.map((ref) => entryId(pack, ref));
      const count = entries?.length ?? pack.index.size;
      if (count > MAX_BULK) throw new ToolError(`${count} entries, at most ${MAX_BULK} in one request: name the entries to import`);
      const target = folderTarget(world, pack.type, a.folder, a.createFolder);
      return act(world, {
        tool: "pack_import", title: `import ${entries?.length ?? "all"} from "${pack.label}"`,
        data: {
          kind: "pack_import", pack: pack.id, entries, folder: target.id,
          newFolders: target.ops.map((op) => ({ ...op.data, _id: op.id })), dryRun: !!a.dryRun,
        },
      });
    }, { destructive: false }),

  writeTool("pack_update", "Change compendium entries", "Change fields of entries of a world compendium, e.g. changes {\"name\": \"X\", \"system.price\": 5}. Embedded documents (items, pages) are given as lists with their _id. Fields that can carry code (flags, macros, scene regions) are refused. The Gamemaster confirms.",
    object({ pack: packRef, updates: { type: "array", minItems: 1, items: object({ entry: str("Entry id or name"), changes: { type: "object" } }, ["entry", "changes"]) }, dryRun }, ["pack", "updates"]),
    (world, a) => {
      const pack = writable(world, a.pack);
      const text = JSON.stringify(a.updates);
      if (text.includes(REDACTED)) throw new ToolError("a filtered value cannot be written back");
      if (/… \[\d+ chars total\]/.test(text)) throw new ToolError('the text ends in a "chars total" marker: it was shortened when you read it, writing it back would cut the original. Read the whole value first.');
      const updates = a.updates.map((u) => ({ entry: entryId(pack, u.entry), changes: expand(u.changes) }));
      return act(world, {
        tool: "pack_update", title: `change ${updates.length} in compendium "${pack.label}"`, packs: [pack],
        data: { kind: "pack_update", pack: pack.id, updates, dryRun: !!a.dryRun },
      });
    }),

  writeTool("pack_delete_entries", "Delete compendium entries", "Delete entries of a world compendium. The Gamemaster confirms the list.",
    object({ pack: packRef, entries: entryRefs("Entry ids or names"), dryRun }, ["pack", "entries"]),
    (world, a) => {
      const pack = writable(world, a.pack);
      const entries = [...new Set(a.entries.map((ref) => entryId(pack, ref)))];
      return act(world, {
        tool: "pack_delete_entries", title: `delete ${entries.length} from compendium "${pack.label}"`, packs: [pack],
        data: { kind: "pack_delete_entries", pack: pack.id, entries, dryRun: !!a.dryRun },
      });
    }),

  writeTool("pack_delete", "Delete a compendium", "Delete a whole world compendium. The Gamemaster confirms the list of entries. canUndo in the preview says whether it can be restored.",
    object({ pack: packRef, dryRun }, ["pack"]),
    (world, a) => {
      const pack = writable(world, a.pack, { content: false });
      return act(world, { tool: "pack_delete", title: `delete compendium "${pack.label}"`, data: { kind: "pack_delete", pack: pack.id, dryRun: !!a.dryRun } });
    }),

  writeTool("pack_rename", "Rename a compendium", "Rename a world compendium. Foundry has no rename: it is copied under a new id and the old one is removed, so Compendium.<old id> links stop working. The Gamemaster confirms.",
    object({ pack: packRef, label: str("New name"), dryRun }, ["pack", "label"]),
    (world, a) => {
      const pack = writable(world, a.pack, { content: false });
      return act(world, { tool: "pack_rename", title: `rename compendium "${pack.label}" to "${a.label}"`, packs: [pack], data: { kind: "pack_rename", pack: pack.id, label: a.label, dryRun: !!a.dryRun } });
    }),

  writeTool("pack_move", "File compendiums", "Put one or several compendiums into a folder of the compendium sidebar (\"\" takes them out). The Gamemaster confirms. Folders themselves: doc_create (type Folder, subtype Compendium), doc_update, doc_move, doc_delete.",
    object({ packs: entryRefs("Compendium ids or labels"), folder: sidebarFolder, createFolder, dryRun }, ["packs", "folder"]),
    (world, a) => {
      const packs = [...new Set(a.packs.map((ref) => findPack(world, ref)))];
      return act(world, {
        tool: "pack_move", title: `file ${packs.length} compendiums`,
        data: { kind: "pack_move", packs: packs.map((p) => p.id), ...sidebarTarget(world, a.folder, a.createFolder), dryRun: !!a.dryRun },
      });
    }, { destructive: false }),

  writeTool("pack_move_entries", "Move compendium entries", `Put up to ${MAX_BULK} entries of a world compendium into a folder inside it ("" = top level). The Gamemaster confirms. Not for macro compendiums.`,
    object({ pack: packRef, entries: entryRefs("Entry ids or names"), folder: str('Folder inside the compendium: name, path ("A/B") or id; "" for the top level'), createFolder, dryRun }, ["pack", "entries", "folder"]),
    (world, a) => {
      const pack = writable(world, a.pack);
      const entries = [...new Set(a.entries.map((ref) => entryId(pack, ref)))];
      if (entries.length > MAX_BULK) throw new ToolError(`at most ${MAX_BULK} entries in one request`);
      return act(world, {
        tool: "pack_move_entries", title: `move ${entries.length} in compendium "${pack.label}"`, packs: [pack],
        data: { kind: "pack_move_entries", pack: pack.id, entries, ...packTarget(pack, a.folder, a.createFolder), dryRun: !!a.dryRun },
      });
    }, { destructive: false }),

  writeTool("pack_folder", "Compendium folders", "Create, rename, move or delete (only when empty) a folder inside a world compendium. The Gamemaster confirms. pack_info lists the folders. Not for macro compendiums.",
    object({
      pack: packRef, action: { enum: ["create", "rename", "move", "delete"] },
      folder: str('The folder: name, path ("A/B") or id; for create the path to make'),
      name: str("rename: the new name"), parent: str('move: the folder to put it in, "" for the top level'), dryRun,
    }, ["pack", "action", "folder"]),
    (world, a) => {
      const pack = writable(world, a.pack);
      const data = { kind: "pack_folder", pack: pack.id, action: a.action, dryRun: !!a.dryRun };
      if (!a.folder?.trim()) throw new ToolError("give folder");
      if (a.action === "create") data.newFolder = a.folder;
      else data.folder = packFolder(pack, a.folder);
      if (a.action === "rename") {
        if (!a.name?.trim()) throw new ToolError("give name");
        data.name = a.name.trim();
      }
      if (a.action === "move") {
        if (a.parent === undefined) throw new ToolError("give parent");
        data.parent = packFolder(pack, a.parent) ?? null;
      }
      return act(world, { tool: "pack_folder", title: `${a.action} folder in compendium "${pack.label}"`, packs: [pack], data });
    }),

  writeTool("pack_lock", "Lock or unlock a compendium", "Set the lock of a world compendium. Unlocking is confirmed by the Gamemaster. The other pack_ tools unlock and lock again by themselves.",
    object({ pack: packRef, locked: { type: "boolean" }, dryRun }, ["pack", "locked"]),
    (world, a) => {
      const pack = writable(world, a.pack, { content: false });
      return act(world, { tool: "pack_lock", title: `${a.locked ? "lock" : "unlock"} compendium "${pack.label}"`, data: { kind: "pack_lock", pack: pack.id, locked: a.locked, dryRun: !!a.dryRun } });
    }),
];
