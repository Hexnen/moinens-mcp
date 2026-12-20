// Scene levels, fog of war and the actor of a placed token. The work is in scripts/levels.mjs.
import { resolve } from "./tools.mjs";
import { flatten } from "./scenes-tools.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const scene = str("Scene id or name");
const docs = (world, type) => [...world.docs.get(type).values()];

function act(world, name, a, title, data) {
  const target = resolve(docs(world, "Scene"), a.scene, "scene");
  return world.writer.act({ tool: name, title: `scene "${target.name}": ${title}`, confirm: true, data: { ...data, scene: target._id, dryRun: !!a.dryRun } });
}

export const LEVEL_TOOLS = [
  tool("scene_level_add", "Add a scene level", "Add a level to a scene. values: the level settings scene_set takes, without the \"level.\" prefix, e.g. {\"elevation.bottom\": 20, \"elevation.top\": 40, \"background.src\": \"maps/roof.webp\"} (images: files of the server only). Edit a level with scene_set (level.* and level). The Gamemaster confirms when players would see it. Undo with undo while the level is still empty and unchanged. Needs a Gamemaster tab.",
    object({ scene, name: str("Name of the new level"), values: { type: "object", description: "Level setting -> value" }, dryRun }, ["scene", "name"]),
    (world, a) => act(world, "scene_level_add", a, `add level "${a.name}"`, { kind: "scene_level_add", name: a.name, values: flatten(a.values ?? {}) }),
    { write: true, destructive: true }),
  tool("scene_level_delete", "Delete a scene level", "Delete a level. Whatever is only on it (tokens, walls, lights, tiles...) is deleted with it, what is also on other levels stays there; the answer lists both (use dryRun first). Always confirmed by the Gamemaster; undo restores the level and everything. Refused for the only or initial level, and when undo could not restore it all: explored fog on the level, tokens in combat, regions with behaviors or attached to tokens. Needs a Gamemaster tab.",
    object({ scene, level: str("Level id or name"), dryRun }, ["scene", "level"]),
    (world, a) => act(world, "scene_level_delete", a, `delete level "${a.level}"`, { kind: "scene_level_delete", level: a.level }),
    { write: true, destructive: true }),
  tool("scene_level_reorder", "Reorder scene levels", "Set the order of a scene's levels: list every level once, first to last. The Gamemaster confirms when players would see it. Undo with undo. Needs a Gamemaster tab.",
    object({ scene, order: { type: "array", items: { type: "string" }, minItems: 1, description: "Level ids or names" }, dryRun }, ["scene", "order"]),
    (world, a) => act(world, "scene_level_reorder", a, "reorder levels", { kind: "scene_level_reorder", order: a.order }),
    { write: true, destructive: true }),
  tool("scene_fog_reset", "Reset fog of war", "Erase what every player has explored on a scene (all levels). CANNOT be undone. Always confirmed by the Gamemaster. Needs a Gamemaster tab.",
    object({ scene, dryRun }, ["scene"]),
    (world, a) => act(world, "scene_fog_reset", a, "reset fog of war", { kind: "scene_fog_reset" }),
    { write: true, destructive: true }),
  tool("token_actor", "Change a token's actor", "Make a placed token represent another actor of the world. It keeps its name, image and settings. An unlinked token's own actor data (items, statuses, changed values) is reset. Always confirmed by the Gamemaster; undo restores actor and data. Refused for a token in combat. Needs a Gamemaster tab.",
    object({ scene, token: str("Token id or name"), actor: str("Actor id or name"), dryRun }, ["scene", "token", "actor"]),
    (world, a) => {
      const actor = resolve(docs(world, "Actor"), a.actor, "actor")._id;
      return act(world, "token_actor", a, `actor of token "${a.token}"`, { kind: "scene_token_actor", token: a.token, actor });
    }, { write: true, destructive: true }),
];
