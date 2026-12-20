// Scene settings. Reading uses the cache (no Gamemaster tab needed); changes go through writer.act().
import { ToolError, resolve, folderPath } from "./tools.mjs";
import { fold, paginate, prune } from "./text.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

/** Placed things: counted here, edited in Foundry. */
const CONTENT = ["tokens", "walls", "lights", "sounds", "tiles", "notes", "drawings", "regions"];

const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const docs = (world, type) => [...world.docs.get(type).values()];
const scene = (world, ref) => resolve(docs(world, "Scene"), ref, "scene");
const nameOf = (world, type, id) => (id ? { id, name: world.docs.get(type).get(id)?.name } : null);
const folderOf = (world, doc) => (doc.folder ? folderPath(world.docs.get("Folder"), doc.folder) : null);

function row(world, s) {
  return {
    id: s._id, name: s.name, ...(s.navName ? { navName: s.navName } : {}),
    active: !!s.active, inNavigation: !!s.navigation, folder: folderOf(world, s),
    width: s.width, height: s.height,
  };
}

function detail(world, s) {
  const { _id, _stats, levels = [], flags = {}, thumb, ...settings } = s;
  for (const key of CONTENT) delete settings[key];
  return {
    id: _id,
    settings,
    folderPath: folderOf(world, s),
    journalName: nameOf(world, "JournalEntry", s.journal)?.name,
    playlistName: nameOf(world, "Playlist", s.playlist)?.name,
    levels: levels.map(({ _stats: _ignored, ...level }) => level),
    ...(Object.keys(flags).length ? { flags: prune(flags, { maxString: 500, maxArray: 30, maxDepth: 6 }) } : {}),
    ...(thumb && !thumb.startsWith("data:") ? { thumb } : {}),
    placed: Object.fromEntries(CONTENT.map((c) => [c, s[c]?.length ?? 0])),
  };
}

/** {grid: {size: 100}} and {"grid.size": 100} both become {"grid.size": 100}. */
export function flatten(changes, prefix = "", out = {}) {
  for (const [key, value] of Object.entries(changes)) {
    const path = prefix + key;
    if (isPlain(value)) {
      if (!Object.keys(value).length) throw new ToolError(`${path}: empty object`);
      flatten(value, `${path}.`, out);
    } else out[path] = value;
  }
  return out;
}

function sceneFolder(world, wanted) {
  const folders = world.docs.get("Folder");
  const key = fold(wanted);
  const hits = docs(world, "Folder").filter((f) => f.type === "Scene"
    && (f._id === wanted || fold(f.name) === key || fold(folderPath(folders, f._id)) === key));
  if (hits.length !== 1) throw new ToolError(hits.length ? `several scene folders match "${wanted}", use the path or id` : `no scene folder "${wanted}"`);
  return hits[0];
}

/** Names given for linked documents become ids. */
function linkIds(world, s, changes) {
  const given = (key) => typeof changes[key] === "string" && changes[key] !== "";
  const id = (list, key, what) => resolve(list, changes[key], what)._id;
  if (given("folder")) changes.folder = sceneFolder(world, changes.folder)._id;
  if (given("journal")) changes.journal = id(docs(world, "JournalEntry"), "journal", "journal");
  if (given("playlist")) changes.playlist = id(docs(world, "Playlist"), "playlist", "playlist");
  if (given("initialLevel")) changes.initialLevel = id(s.levels ?? [], "initialLevel", "level");
  const seen = changes["level.visibility.levels"];
  if (Array.isArray(seen)) changes["level.visibility.levels"] = seen.map((ref) => resolve(s.levels ?? [], ref, "level")._id);
  for (const [child, parent, type, inner] of [["journalEntryPage", "journal", "JournalEntry", "pages"], ["playlistSound", "playlist", "Playlist", "sounds"]]) {
    if (!given(child)) continue;
    const doc = world.docs.get(type).get(parent in changes ? changes[parent] : s[parent]);
    if (!doc) throw new ToolError(`${child}: the scene has no ${parent}, set it in the same change`);
    changes[child] = id(doc[inner] ?? [], child, child);
  }
  return changes;
}

export const SCENE_TOOLS = [
  tool("scene_list", "List scenes", "Scenes of the world: name, active, shown in navigation, folder, size.",
    object({ search: str("Part of the name or navigation name"), active: { type: "boolean", description: "Only the active scene (true) or the others (false)" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 100 } }),
    (world, a) => {
      const needle = fold(a.search ?? "");
      const hits = docs(world, "Scene")
        .filter((s) => (a.active === undefined || !!s.active === a.active) && fold(`${s.name} ${s.navName ?? ""}`).includes(needle))
        .sort((x, y) => x.name.localeCompare(y.name));
      return paginate(hits.map((s) => row(world, s)), a);
    }),
  tool("scene_get", "Read scene settings", "All settings of one scene (the scene configuration window): navigation, dimensions, grid, vision, fog, environment, weather, initial view, journal, playlist, levels (background, foreground), module flags, and how many things are placed on it. options: true adds the values this world accepts (weather, grid style, transitions...; needs a Gamemaster tab).",
    object({ scene: str("Scene id or name"), options: { type: "boolean" } }, ["scene"]),
    async (world, a) => {
      const out = detail(world, scene(world, a.scene));
      if (a.options) out.options = await world.writer.ask({ kind: "scene.options" });
      return out;
    }),
  tool("scene_set", "Change scene settings", [
    "Change settings of one scene. changes maps a path as shown by scene_get to the new value, e.g. {\"environment.darknessLevel\": 0.6, \"weather\": \"rain\", \"level.background.src\": \"maps/a.webp\"}.",
    "Writable: name, thumb, navigation, navName, navOrder, folder, sort, ownership.default (0 or 2), width, height, padding, shiftX, shiftY, initial.x/y/scale, initialLevel,",
    "grid.type/size/style/thickness/color/alpha/distance/units, tokenVision, fog.mode, fog.colors.explored/unexplored,",
    "environment.darknessLevel/darknessLock/cycle, environment.globalLight.*, environment.base.*, environment.dark.*, transition.type/duration/activeOnly, playlist, playlistSound, journal, journalEntryPage, weather,",
    "level.name, level.sort, level.elevation.bottom/top, level.visibility.levels (list of other levels seen from it), level.background.src/color/tint/alphaThreshold, level.foreground.*, level.fog.src/tint and level.textures.* (of the initial level unless `level` is given), and single values of a module's flags (flags.<module>.<key>).",
    "scenes: [...] instead of scene applies the same changes to several, with one confirmation.",
    "The Gamemaster confirms in Foundry when players would see the change or placed things are affected. Resizing and grid changes do not move tokens or walls.",
  ].join(" "),
    object({
      scene: str("Scene id or name"), scenes: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "Instead of scene" },
      changes: { type: "object", description: "Path -> new value" }, level: str("Level id or name, for level.* paths"), dryRun,
    }, ["changes"]),
    (world, a) => {
      if (!a.scene === !a.scenes?.length) throw new ToolError("give either scene or scenes");
      const targets = (a.scenes ?? [a.scene]).map((ref) => scene(world, ref));
      if (new Set(targets.map((t) => t._id)).size !== targets.length) throw new ToolError("a scene is listed twice");
      const planned = targets.map((target) => {
        const changes = linkIds(world, target, flatten(a.changes ?? {}));
        if (!Object.keys(changes).length) throw new ToolError("no changes given");
        return { scene: target._id, level: a.level, changes };
      });
      const paths = Object.keys(planned[0].changes).join(", ");
      return world.writer.act({
        tool: "scene_set", title: `${targets.map((t) => `"${t.name}"`).join(", ")}: ${paths}`, confirm: true,
        data: { kind: "scene.update", ...(a.scene ? planned[0] : { scenes: planned }), dryRun: !!a.dryRun },
      });
    }, { write: true, destructive: true }),
  tool("scene_activate", "Activate a scene", "Make a scene the active one: all players are moved to it and its playlist starts. The Gamemaster confirms in Foundry.",
    object({ scene: str("Scene id or name"), dryRun }, ["scene"]),
    (world, a) => {
      const target = scene(world, a.scene);
      return world.writer.act({
        tool: "scene_activate", title: `activate scene "${target.name}"`, confirm: true,
        data: { kind: "scene.activate", scene: target._id, dryRun: !!a.dryRun },
      });
    }, { write: true, destructive: true }),
];
