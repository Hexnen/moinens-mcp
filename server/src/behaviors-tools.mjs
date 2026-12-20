// Behaviors and shapes of scene regions. The work (checks, confirmation) is in scripts/behaviors.mjs.
import { resolve } from "./tools.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const many = (description, items = { type: "object" }) => ({ type: "array", items, minItems: 1, maxItems: MAX_BULK, description });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const scene = str("Scene id or name");
const region = str("Region id or name (see scene_contents type region)");
const docs = (world, type) => [...world.docs.get(type).values()];

function act(world, name, a, title, data) {
  const target = resolve(docs(world, "Scene"), a.scene, "scene");
  return world.writer.act({ tool: name, title: `scene "${target.name}": ${title}`, confirm: true, data: { ...data, scene: target._id, region: a.region, dryRun: !!a.dryRun } });
}

const TYPES = [
  "teleportToken: destinations [region name/id of this scene, {scene, region} or \"Scene.<id>.Region.<id>\"; each must exist], placement (random, center, relative), snap, choice (the player confirms), revealed, dialog {revealed, unrevealed}, transition {type, duration 500-10000 ms}. Fires when a token is moved in.",
  "toggleBehavior: events [tokenEnter, tokenExit, tokenMoveIn, tokenMoveOut, tokenTurnStart, tokenTurnEnd, tokenRoundStart, tokenRoundEnd], enable / disable [behavior ids or names; never one that runs code]. Create the targets first.",
  "adjustDarknessLevel: mode (override, brighten, darken), modifier 0-1.",
  "changeLevel: movementActions [walk, fly, ...] (not displace).",
  "displayScrollingText: events [tokenAnimateIn, tokenAnimateOut, tokenTurnStart, tokenTurnEnd, tokenRoundStart, tokenRoundEnd], text, color \"#rrggbb\", visibility (gamemaster, observer, anyone), once.",
  "modifyMovementCost: difficulties {walk: 2, fly: 1, ...} multipliers 0-5 in steps of 0.25.",
  "suppressWeather: no keys.",
  "pauseGame: once.",
  "applyActiveEffect: effects [uuids of active effects of world actors or items].",
  "defineSurface: placement (bottom, top, both), light, move, sight, sound, occlusion, exposure, culling.",
].join(" ");
const COMMON = "Every behavior also takes name and disabled. executeScript and executeMacro run code: they are never created, changed, switched or deleted from here (the Gamemaster does that by hand in Foundry).";
const ASKS = "The Gamemaster confirms every change in Foundry, in words (region, what sets it off, what it does). Undo with undo. Needs a Gamemaster tab.";

export const BEHAVIOR_TOOLS = [
  tool("region_behaviors", "Region behaviors of a scene", "Behaviors of the regions of a scene (all regions with behaviors, or one region): id, type, enabled, when it fires and what it does in words, its settings, plus the region's shapes (index, holes). all: true also lists regions without behaviors. Behaviors that run code are listed but marked runsCode. Needs a Gamemaster tab.",
    object({ scene, region, all: { type: "boolean", description: "Also regions without behaviors" } }, ["scene"]),
    async (world, a) => world.writer.ask({ kind: "scene_behavior_list", scene: resolve(docs(world, "Scene"), a.scene, "scene")._id, region: a.region, all: !!a.all })),
  tool("region_behavior_add", "Add region behaviors", `Add behaviors to a scene region. Each entry: {type, ...keys}. Types: ${TYPES} ${COMMON} ${ASKS}`,
    object({ scene, region, behaviors: many("[{type, name?, disabled?, ...keys}]"), dryRun }, ["scene", "region", "behaviors"]),
    (world, a) => act(world, "region_behavior_add", a, `add ${a.behaviors.length} behavior(s) to region "${a.region}"`, { kind: "scene_behavior_add", behaviors: a.behaviors }),
    { write: true, destructive: true }),
  tool("region_behavior_change", "Change region behaviors", `Change behaviors of a region. updates: [{ref (id, name or type), ...keys of the type}]; only the keys given change, the type never. Keys as in region_behavior_add. ${COMMON} ${ASKS}`,
    object({ scene, region, updates: many("[{ref, ...keys}]"), dryRun }, ["scene", "region", "updates"]),
    (world, a) => act(world, "region_behavior_change", a, `change ${a.updates.length} behavior(s) of region "${a.region}"`, { kind: "scene_behavior_update", updates: a.updates }),
    { write: true, destructive: true }),
  tool("region_behavior_enable", "Switch region behaviors on or off", `Enable or disable behaviors of a region (a disabled behavior stays but does nothing). ${ASKS}`,
    object({ scene, region, behaviors: many("Ids, names or types", { type: "string" }), all: { type: "boolean", description: "Every behavior of the region" }, enabled: { type: "boolean" }, dryRun }, ["scene", "region", "enabled"]),
    (world, a) => {
      if (!a.all === !a.behaviors?.length) throw new Error("give behaviors or all: true");
      return act(world, "region_behavior_enable", a, `${a.enabled ? "enable" : "disable"} behaviors of region "${a.region}"`, { kind: "scene_behavior_enable", behaviors: a.behaviors, all: !!a.all, enabled: a.enabled });
    }, { write: true, destructive: true }),
  tool("region_behavior_delete", "Delete region behaviors", `Delete behaviors of a region (by id, name or type). Always confirmed by the Gamemaster; undo restores them. ${COMMON}`,
    object({ scene, region, behaviors: many("Ids, names or types", { type: "string" }), dryRun }, ["scene", "region", "behaviors"]),
    (world, a) => act(world, "region_behavior_delete", a, `delete ${a.behaviors.length} behavior(s) of region "${a.region}"`, { kind: "scene_behavior_delete", behaviors: a.behaviors }),
    { write: true, destructive: true }),
  tool("region_shapes", "Shapes of a region, attach to a token", `Set or add the shapes of a region: several shapes, and holes (hole: true cuts out of the others), and attach the region to a token (it follows the token) or detach it (attach: null). Each shape: shape (rectangle, circle, ellipse, cone, line, polygon), square or x/y, size / width / height, radius, length, angle, rotation, points, hole. mode set (default) replaces all shapes, add appends. Refused for a region that runs code. The Gamemaster confirms when players would see it, or behaviors are active. Undo with undo. Needs a Gamemaster tab.`,
    object({
      scene, region, shapes: many("[{shape, ...geometry, hole?}]"), mode: { enum: ["set", "add"] },
      attach: { type: ["string", "null"], description: "Token id or name; null detaches" }, dryRun,
    }, ["scene", "region"]),
    (world, a) => act(world, "region_shapes", a, `shapes of region "${a.region}"`, { kind: "scene_region_shapes", shapes: a.shapes, mode: a.mode, ...(a.attach !== undefined ? { attach: a.attach } : {}) }),
    { write: true, destructive: true }),
];
