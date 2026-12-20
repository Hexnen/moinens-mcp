// Importing adventures (and single macros) from compendiums into the world. Done by the bridge in the Gamemaster's tab
// (scripts/adventure.mjs, scripts/macros.mjs), which lists everything that will be created or overwritten and waits for a click.
import { ToolError, resolve } from "./tools.mjs";
import { folderTarget } from "./write-tools.mjs";
import { randomId } from "./write/diff.mjs";
import { matchDocs } from "../../scripts/match.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const dryRun = { type: "boolean", description: "Preview without importing anything" };
const FIELDS = ["actors", "combats", "items", "journal", "scenes", "tables", "macros", "cards", "playlists", "folders"];

function findPack(world, ref, type) {
  const byId = world.packs.get(ref);
  const hits = byId ? [byId] : matchDocs([...world.packs.values()].filter((p) => p.type === type), ref, (p) => [p.label]);
  if (hits.length !== 1) throw new ToolError(hits.length ? `several compendiums match "${ref}", use the id: ${hits.map((p) => p.id).join(", ")}` : `no ${type} compendium "${ref}" (see list_packs)`);
  if (hits[0].type !== type) throw new ToolError(`"${hits[0].id}" is a compendium of ${hits[0].type}, not of ${type}`);
  return hits[0];
}

const entryOf = (pack, ref) => resolve([...pack.index.values()], ref, `${pack.id} entry`);

export const ADVENTURE_TOOLS = [
  tool("adventure_import", "Import an adventure",
    `Import an Adventure document from a compendium (a module's, the system's or the world's) into the world, as Foundry's Import button does: actors, items, scenes, journals, tables, playlists, cards, combats and folders keep their ids. dryRun lists what would be created and what would be overwritten, which areas it needs and what is left out. Existing documents of the world are never overwritten unless overwrite is true (otherwise nothing is imported at all). Scenes are not activated and stay out of the navigation bar, playlists do not start, scenes whose regions run scripts are left out, and macros (code) are left out unless the Gamemaster has switched the "macros" area on; then each one is shown to them in full. Every kind of document it creates must be switched on in the bridge window (fields limits the import to some of them: ${FIELDS.join(", ")}). The Gamemaster confirms the list in Foundry. Needs a Gamemaster tab. Undo deletes what was created and puts overwritten documents back (with another confirmation).`,
    object({
      pack: str("Compendium id or label (a compendium of Adventures)"), adventure: str("Adventure id or name"),
      fields: { type: "array", items: { enum: FIELDS }, description: "Import only these parts (default: everything)" },
      overwrite: { type: "boolean", description: "Allow replacing documents of the world that have the same id" }, dryRun,
    }, ["pack", "adventure"]),
    (world, a) => {
      const pack = findPack(world, a.pack, "Adventure");
      const entry = entryOf(pack, a.adventure);
      return world.writer.act({
        tool: "adventure_import", title: `import adventure "${entry.name}"`, confirm: true,
        data: { kind: "pack_adventure", pack: pack.id, entry: entry._id, ...(a.fields?.length ? { fields: a.fields } : {}), ...(a.overwrite ? { overwrite: true } : {}), dryRun: !!a.dryRun },
      });
    }, { write: true, destructive: true }),
  tool("macro_import", "Import a macro from a compendium",
    'Copy one macro of a compendium into the world, with the same rules as macro_create: the Gamemaster has to have switched the "macros" area on, sees the whole code and confirms in Foundry, no player gets access, nothing is run. folder files it in a macro folder (created when missing); name renames the copy. Undo deletes the copy. Macro code is world content: read it before relying on what it does.',
    object({ pack: str("Compendium id or label (a compendium of Macros)"), macro: str("Macro id or name"), name: str("Name of the copy (default: the same)"), folder: str('Macro folder: name, path ("A/B") or id; "" for the root'), dryRun }, ["pack", "macro"]),
    (world, a) => {
      const pack = findPack(world, a.pack, "Macro");
      const entry = entryOf(pack, a.macro);
      let folder = {};
      if (a.folder !== undefined) {
        const target = folderTarget(world, "Macro", a.folder.split("/").map((s) => s.trim()).filter(Boolean).join("/"), true);
        folder = { folder: target.id, ...(target.ops.length ? { newFolders: target.ops.map((op) => ({ id: op.id, name: op.data.name, folder: op.data.folder })) } : {}) };
      }
      return world.writer.act({
        tool: "macro_import", title: `import macro "${entry.name}"`, confirm: true,
        data: { kind: "macro_import", id: randomId(), pack: pack.id, entry: entry._id, ...(a.name ? { name: a.name } : {}), ...folder, dryRun: !!a.dryRun },
      });
    }, { write: true, destructive: true }),
];
