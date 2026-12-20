// What is placed on a scene. The work (grid maths, checks, confirmation) is in scripts/placeables.mjs.
import { ToolError, resolve } from "./tools.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";
import { TOKEN_HELP } from "../../scripts/token-fields.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const many = (description, items = { type: "object" }) => ({ type: "array", items, minItems: 1, maxItems: MAX_BULK, description });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

const TYPES = ["token", "tile", "light", "sound", "wall", "note", "drawing", "region"];
const OTHER = TYPES.slice(1);
const sceneArg = str("Scene id or name");

const docs = (world, type) => [...world.docs.get(type).values()];
const sceneOf = (world, ref) => resolve(docs(world, "Scene"), ref, "scene");

const PLACE = "Position: square [column, row] ([1,1] is the top left square of the map) or x, y in pixels (top left corner of tokens, drawings and rectangle regions; centre of tiles, lights, sounds, notes).";
const FIELDS = [
  `Keys by type. token: hidden, locked, elevation, level, sort, shape, ${TOKEN_HELP}`,
  "tile: src (image path on the server), size [columns, rows] or width, height (pixels), rotation, alpha, elevation, sort, hidden, locked, restrictions {light, weather}, occlusion {modes: list of fade, surface, radial, vision; alpha 0-1}, video {loop, autoplay, volume 0-1}.",
  "light: bright, dim (distance units), color, alpha, angle, rotation, animation {type, speed, intensity}, walls, vision, negative, darkness {min, max}, priority (whole number), attenuation 0-1, luminosity 0-1, saturation -1..1, contrast -1..1, shadows 0-1, coloration (technique number), hidden.",
  "sound: path (audio file on the server), radius (distance units), volume 0-1, repeat, walls, easing, darkness, hidden.",
  "wall: from, to (grid corners, [1,1] top left of the map) or c [x1,y1,x2,y2]; preset (wall, terrain, invisible, ethereal, door, secret); move (none, normal); sight, light, sound (none, limited, normal, proximity, distance); direction (both, left, right); door (none, door, secret); state (closed, open, locked); doorSound; threshold {light, sight, sound (distance or null), attenuation} for proximity/distance walls; doorAnimation {type (ascend, descend, slide, swing, swivel), direction -1|1, double, flip, duration ms, strength 0-2}.",
  "note: journal (entry id or name), page, text (label), icon, iconSize, fontSize, textColor, global.",
  "drawing: shape (rectangle, ellipse) with size or width, height, or points (polygon, grid corners); text, fontSize, textColor, fillColor, fillAlpha, strokeColor, strokeWidth, rotation, name, hidden.",
  "region (without behaviors): name, color, shape (rectangle, circle, ellipse, cone, line, polygon), size/width/height, radius, length (distance units), angle, rotation, points, elevation {bottom, top}, visibility (unlocked, layer, gamemaster, observer, always), hidden.",
  "level (name or id) puts an object on one scene level.",
].join(" ");
const ASKS = "The Gamemaster confirms in Foundry deletions, changes of several objects and whatever players would see at once (active or viewed scene). Undo with undo. Needs a Gamemaster tab.";

/** Journal names become ids here, where the other tools resolve names. */
function linkJournal(world, object) {
  if (typeof object?.journal !== "string") return object;
  return { ...object, journal: resolve(docs(world, "JournalEntry"), object.journal, "journal entry")._id };
}

function write(world, name, a, title, data) {
  const scene = sceneOf(world, a.scene);
  return world.writer.act({ tool: name, title: `scene "${scene.name}": ${title}`, confirm: true, data: { ...data, scene: scene._id, dryRun: !!a.dryRun } });
}

export const PLACEABLE_TOOLS = [
  tool("scene_contents", "What is on a scene", "Tokens, tiles, lights, sounds, walls and doors, notes, drawings or regions of a scene, with ids and grid squares. Without type: the grid and how many of each. Tokens list their statuses; details: true adds every token setting under the keys scene_change takes. Needs a Gamemaster tab.",
    object({
      scene: sceneArg, type: { enum: TYPES }, name: str("Part of the name (tokens: also the actor's)"),
      hidden: { type: "boolean", description: "Only hidden (true) or only visible (false)" }, doors: { type: "boolean", description: "Walls: only doors" },
      level: str("Only this scene level"), details: { type: "boolean", description: "Tokens: every setting" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: MAX_BULK },
    }, ["scene"]),
    async (world, a) => {
      const out = await world.writer.ask({ ...a, kind: "scene_place_list", scene: sceneOf(world, a.scene)._id });
      // the offset lets an oversized page be cut without losing its place (see fit)
      return out?.items ? { offset: a.offset ?? 0, ...out } : out;
    }),
  tool("token_place", "Place tokens", `Put tokens of world actors on a scene, as dragging the actor there would. Each entry: actor (id or name) plus position and any token key of scene_change (hidden, elevation, level, name, width, lightDim, sightRange...). ${PLACE} ${ASKS}`,
    object({ scene: sceneArg, tokens: many("{actor, square | x, y, ...token keys}"), dryRun }, ["scene", "tokens"]),
    (world, a) => {
      const objects = a.tokens.map((t) => {
        if (!t.actor) throw new ToolError("every token needs an actor");
        return { ...t, actor: resolve(docs(world, "Actor"), t.actor, "actor")._id };
      });
      return write(world, "token_place", a, `place ${objects.length} token(s)`, { kind: "scene_place_create", type: "token", objects });
    }, { write: true }),
  tool("scene_add", "Add to a scene", `Add tiles, lights, sounds, walls and doors, map notes, drawings or regions. ${PLACE} A wall entry may give points (grid corners) instead of from/to: one wall per side. ${FIELDS} ${ASKS}`,
    object({ scene: sceneArg, type: { enum: OTHER }, objects: many("One object per entry"), dryRun }, ["scene", "type", "objects"]),
    (world, a) => {
      let objects = a.objects.map((o) => linkJournal(world, o));
      if (a.type === "wall") {
        objects = objects.flatMap((o) => {
          if (!o.points) return [o];
          const { points, ...rest } = o;
          if (!Array.isArray(points) || points.length < 2) throw new ToolError("points needs at least two grid corners");
          return points.slice(1).map((to, i) => ({ ...rest, from: points[i], to }));
        });
        if (objects.length > MAX_BULK) throw new ToolError(`at most ${MAX_BULK} walls in one request`);
      }
      return write(world, "scene_add", a, `add ${objects.length} ${a.type}(s)`, { kind: "scene_place_create", type: a.type, objects });
    }, { write: true }),
  tool("scene_change", "Change what is on a scene", `Move, rotate, hide, show, resize or edit tokens and other objects. Either updates [{ref, ...keys}] or objects (ids or names) with one set of keys for all of them. Moving: square, x/y, or by [columns, rows]. Walls and movement cost do not stop tokens. Tokens can move two ways: by default they jump to the new place without animation; with animate: true they visibly walk there in a straight line (use it when the user wants to see the tokens move; regions on the way react). Level or size changes and undo always jump. ${FIELDS} ${ASKS}`,
    object({
      scene: sceneArg, type: { enum: TYPES }, updates: many("[{ref: id or name, ...keys}]"),
      objects: many("Ids or names (walls: ids)", { type: "string" }), set: { type: "object", description: "Keys for all of objects" },
      animate: { type: "boolean", description: "Tokens: true to animate the move (default false: jump)" }, dryRun,
    }, ["scene", "type"]),
    (world, a) => {
      if (!a.updates === !(a.objects && a.set)) throw new ToolError("give updates, or objects with set");
      const updates = (a.updates ?? a.objects.map((ref) => ({ ...a.set, ref }))).map((u) => {
        if (!u.ref) throw new ToolError("every update needs ref");
        return linkJournal(world, u);
      });
      return write(world, "scene_change", a, `change ${updates.length} ${a.type}(s)`, { kind: "scene_place_update", type: a.type, updates, ...(a.animate ? { animate: true } : {}) });
    }, { write: true, destructive: true }),
  tool("scene_door", "Open, close or lock doors", `Set the state of doors (wall ids from scene_contents, type wall, doors true). ${ASKS}`,
    object({ scene: sceneArg, walls: many("Wall ids", { type: "string" }), all: { type: "boolean", description: "Every door of the scene" }, state: { enum: ["closed", "open", "locked"] }, dryRun }, ["scene", "state"]),
    (world, a) => {
      if (!a.all === !a.walls?.length) throw new ToolError("give walls or all: true");
      return write(world, "scene_door", a, `doors ${a.state}`, { kind: "scene_place_doors", walls: a.walls, all: !!a.all, state: a.state });
    }, { write: true, destructive: true }),
  tool("scene_remove", "Delete from a scene", `Delete tokens or other objects from a scene (the actor stays). Always confirmed by the Gamemaster. ${ASKS}`,
    object({ scene: sceneArg, type: { enum: TYPES }, objects: many("Ids or names (walls: ids)", { type: "string" }), dryRun }, ["scene", "type", "objects"]),
    (world, a) => write(world, "scene_remove", a, `delete ${a.objects.length} ${a.type}(s)`, { kind: "scene_place_delete", type: a.type, objects: a.objects }),
    { write: true, destructive: true }),
];
