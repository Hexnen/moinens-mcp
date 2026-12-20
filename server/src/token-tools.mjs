// Statuses and prototype tokens. The work (checks, confirmation, undo) is in scripts/tokens.mjs.
import { ToolError, resolve } from "./tools.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";
import { TOKEN_HELP } from "../../scripts/token-fields.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing" };
const many = (description) => ({ type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_BULK, description });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

const docs = (world, type) => [...world.docs.get(type).values()];
const actorId = (world, ref) => resolve(docs(world, "Actor"), ref, "actor")._id;
const sceneId = (world, ref) => resolve(docs(world, "Scene"), ref, "scene")._id;
const act = (world, name, title, data) => world.writer.act({ tool: name, title, confirm: true, data });

const STATUS = {
  set: many("Statuses to turn on: id or label (e.g. sleep, \"asleep\", prone, dead)"),
  unset: many("Statuses to turn off"),
  overlay: { type: "boolean", description: "Show the statuses of set as the big icon over the token" },
  dryRun,
};
const ASKS = "Statuses live on the actor (an unlinked token has its own). The Gamemaster confirms in Foundry what players would see, several targets and the removal of effects that carry modifiers. Undo with undo. Needs a Gamemaster tab.";

/** Tokens and/or actors in one request: one dialog. */
function statuses(world, a) {
  if (!a.tokens?.length && !a.actors?.length) throw new ToolError("give tokens (with scene) and/or actors");
  if (!a.tokens?.length !== !a.scene) throw new ToolError("give scene and tokens together");
  const actors = a.actors?.map((x) => actorId(world, x));
  const count = (a.tokens?.length ?? 0) + (actors?.length ?? 0);
  return act(world, a.tokens ? "token_status" : "actor_status", `statuses of ${count} target(s)`, {
    ...(a.tokens ? { kind: "scene_status", scene: sceneId(world, a.scene), tokens: a.tokens } : { kind: "actor_status" }),
    ...(actors ? { actors } : {}), ...wanted(a),
  });
}

function wanted(a) {
  if (!a.set?.length && !a.unset?.length) throw new ToolError("give set or unset");
  return { set: a.set ?? [], unset: a.unset ?? [], overlay: a.overlay, dryRun: !!a.dryRun };
}

export const TOKEN_TOOLS = [
  tool("status_list", "List statuses", "Status effects of this world (id, label, English name, icon). With actor, or scene and token, also which are on. Needs a Gamemaster tab.",
    object({ actor: str("Actor id or name"), scene: str("Scene id or name"), token: str("Token id or name") }),
    (world, a) => {
      if (!a.token !== !a.scene) throw new ToolError("give scene and token together");
      return world.writer.ask({
        kind: "actor_statuses",
        ...(a.token ? { scene: sceneId(world, a.scene), token: a.token } : a.actor ? { actor: actorId(world, a.actor) } : {}),
      });
    }),
  tool("token_status", "Set statuses of tokens", `Turn status effects on or off for tokens on a scene, and in the same call (one dialog) for world actors (actors). ${ASKS}`,
    object({ scene: str("Scene id or name"), tokens: many("Token ids or names"), actors: many("World actors, ids or names"), ...STATUS }),
    statuses,
    { write: true, destructive: true }),
  tool("actor_status", "Set statuses of actors", `Turn status effects on or off for world actors (their linked tokens show them). ${ASKS}`,
    object({ actors: many("Actor ids or names"), scene: str("Scene id or name, for tokens"), tokens: many("Also tokens of this scene"), ...STATUS }),
    statuses,
    { write: true, destructive: true }),
  tool("prototype_token_get", "Read an actor's default token", "The prototype token of an actor (what new tokens start from), under the keys prototype_token_change takes. Needs a Gamemaster tab.",
    object({ actor: str("Actor id or name") }, ["actor"]),
    (world, a) => world.writer.ask({ kind: "actor_prototype", actor: actorId(world, a.actor) })),
  tool("prototype_token_change", "Change actors' default tokens", `Change the prototype token of one or more actors. Tokens already on scenes keep their settings (use scene_change). Keys of set: ${TOKEN_HELP} Also randomImg, appendNumber, prependAdjective. With randomImg true, src may be a pattern like tokens/orc-*.webp (\"*\" in the file name only; the folder must exist and an image must match). Changing several actors is confirmed by the Gamemaster. Undo with undo. Needs a Gamemaster tab.`,
    object({ actors: many("Actor ids or names"), set: { type: "object", description: "Key -> new value" }, dryRun }, ["actors", "set"]),
    (world, a) => act(world, "prototype_token_change", `prototype token of ${a.actors.length} actor(s)`,
      { kind: "actor_prototype_update", actors: a.actors.map((x) => actorId(world, x)), set: a.set, dryRun: !!a.dryRun }),
    { write: true, destructive: true }),
];
