// Statuses and prototype tokens. The work (checks, confirmation, undo) is in scripts/tokens.mjs.
import { ToolError, resolve, actorId, sceneId } from "./tools.mjs";
import { pointer } from "./help-tools.mjs";
import { dryRun, object, str, strings, tool } from "./schema.mjs";


const act = (world, name, title, data) => world.writer.act({ tool: name, title, confirm: true, data });

const STATUS = {
  set: strings("Statuses to turn on: id or label (e.g. sleep, \"asleep\", prone, dead)"),
  unset: strings("Statuses to turn off"),
  overlay: { type: "boolean", description: "Show the statuses of set as the big icon over the token" },
  dryRun,
};
const ASKS = "Statuses live on the actor (an unlinked token has its own). GM confirms what players would see, several targets, and removing effects that carry modifiers. Undo with undo. Needs GM tab.";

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
  tool("status_list", "List statuses", "Status effects of this world (id, label, English name, icon). With actor, or scene + token, also which are on. Needs GM tab.",
    object({ actor: str("Actor id or name"), scene: str("Scene id or name"), token: str("Token id or name") }),
    (world, a) => {
      if (!a.token !== !a.scene) throw new ToolError("give scene and token together");
      return world.writer.ask({
        kind: "actor_statuses",
        ...(a.token ? { scene: sceneId(world, a.scene), token: a.token } : a.actor ? { actor: actorId(world, a.actor) } : {}),
      });
    }),
  tool("token_status", "Set statuses of tokens", `Turn status effects on/off for tokens on a scene, and in the same call (one dialog) for world actors (actors). ${ASKS}`,
    object({ scene: str("Scene id or name"), tokens: strings("Token ids or names"), actors: strings("World actors, ids or names"), ...STATUS }),
    statuses,
    { write: true, destructive: true }),
  tool("actor_status", "Set statuses of actors", `Turn status effects on/off for world actors (their linked tokens show them). ${ASKS}`,
    object({ actors: strings("Actor ids or names"), scene: str("Scene id or name, for tokens"), tokens: strings("Also tokens of this scene"), ...STATUS }),
    statuses,
    { write: true, destructive: true }),
  tool("prototype_token_get", "Read an actor's default token", "An actor's prototype token (what new tokens start from), under prototype_token_change keys. Needs GM tab.",
    object({ actor: str("Actor id or name") }, ["actor"]),
    (world, a) => world.writer.ask({ kind: "actor_prototype", actor: actorId(world, a.actor) })),
  tool("prototype_token_change", "Change actors' default tokens", `Change the prototype token of one or more actors. Placed tokens keep their settings (use scene_change). Keys of set, common ones: name, src (image; with randomImg true a pattern like tokens/orc-*.webp), randomImg, appendNumber, prependAdjective, scale, width, height (grid squares), rotation, alpha, disposition (friendly, neutral, hostile, secret), displayName, displayBars, bar1, bar2, actorLink, lightBright, lightDim, lightColor, sightEnabled, sightRange, visionMode, ringEnabled, ringColor. ${pointer("prototype_token")} GM confirms changing several actors. Undo with undo. Needs GM tab.`,
    object({ actors: strings("Actor ids or names"), set: { type: "object", description: "Key -> new value" }, dryRun }, ["actors", "set"]),
    (world, a) => act(world, "prototype_token_change", `prototype token of ${a.actors.length} actor(s)`,
      { kind: "actor_prototype_update", actors: a.actors.map((x) => actorId(world, x)), set: a.set, dryRun: !!a.dryRun }),
    { write: true, destructive: true, help: ["prototype_token"] }),
];
