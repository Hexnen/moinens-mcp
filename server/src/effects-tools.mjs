// Active Effects of actors, items and tokens, and the own data of tokens (unlinked ones have an actor of their own).
// The work (checks, confirmation, undo) is in scripts/effects.mjs and scripts/token-actor.mjs.
import { ToolError, resolve } from "./tools.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";
import { EFFECT_HELP } from "../../scripts/effect-fields.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const dryRun = { type: "boolean", description: "Preview without writing (says what the effect does and whether the Gamemaster will be asked)" };
const many = (description) => ({ type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_BULK, description });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

const docs = (world, type) => [...world.docs.get(type).values()];
const actorId = (world, ref) => resolve(docs(world, "Actor"), ref, "actor")._id;
const sceneId = (world, ref) => resolve(docs(world, "Scene"), ref, "scene")._id;

const TARGET = {
  actor: str("World actor, id or name"),
  scene: str("Scene id or name (with token)"),
  token: str("Token id or name: an unlinked token has effects of its own, a linked one is its world actor"),
  item: str("Item of that actor (id or name): its own effects"),
};

/** actor, or scene and token; plus the optional item. */
function target(world, a) {
  if (!a.actor === !(a.token || a.scene)) throw new ToolError("give actor, or scene and token");
  if (a.token || a.scene) {
    if (!a.token || !a.scene) throw new ToolError("give scene and token together");
    return { scope: "scene", fields: { scene: sceneId(world, a.scene), token: a.token } };
  }
  return { scope: "actor", fields: { actor: actorId(world, a.actor) } };
}

const withItem = (a) => (a.item !== undefined ? { item: a.item } : {});
const label = (a) => (a.token ? `token "${a.token}"` : `actor "${a.actor}"`) + (a.item ? ` / "${a.item}"` : "");

function effects(world, a, op, effects) {
  const { scope, fields } = target(world, a);
  return world.writer.act({
    tool: `effect_${op === "toggle" ? "toggle" : op}`, title: `effects of ${label(a)}: ${op}`, confirm: true,
    data: { kind: `${scope}_effect_change`, ...fields, ...withItem(a), op, effects, ...(a.enabled !== undefined && op === "toggle" ? { enabled: a.enabled } : {}), dryRun: !!a.dryRun },
  });
}

const EFFECT = { type: "object", description: `One effect: ${EFFECT_HELP}` };
const ASKS = "The Gamemaster confirms in Foundry what players would see, several effects, deletions and effects that change values. Undo with undo. Needs a Gamemaster tab.";

export const EFFECT_TOOLS = [
  tool("effect_list", "List active effects", "Active Effects of a world actor, of one of its items (item), or of a placed token (scene and token; an unlinked token has its own, a linked one shows the world actor's). Each effect: id, name, disabled, transfer, origin, statuses, duration and \"does\" (what its modifiers do). Needs a Gamemaster tab.",
    object({ ...TARGET, withItems: { type: "boolean", description: "Also list the effects of the actor's items (default true)" } }),
    (world, a) => {
      const { scope, fields } = target(world, a);
      return world.writer.ask({ kind: `${scope}_effect_list`, ...fields, ...withItem(a), ...(a.withItems === false ? { withItems: false } : {}) });
    }),
  tool("effect_create", "Create active effects", `Add Active Effects to an actor, an item or a token. Each effect: ${EFFECT_HELP}. dryRun shows what each does. ${ASKS}`,
    object({ ...TARGET, effects: { type: "array", items: EFFECT, minItems: 1, maxItems: MAX_BULK, description: "The new effects (name needed)" }, dryRun }, ["effects"]),
    (world, a) => effects(world, a, "create", a.effects),
    { write: true, destructive: true }),
  tool("effect_update", "Change active effects", `Change existing Active Effects (name, picture, modifiers, duration, statuses, origin, transfer, disabled...). Each entry: {effect: id or name, set: {...}}; set takes: ${EFFECT_HELP}. "changes" replaces the whole list of modifiers. ${ASKS}`,
    object({ ...TARGET, effects: { type: "array", items: object({ effect: str("Effect id or name"), set: EFFECT }, ["effect", "set"]), minItems: 1, maxItems: MAX_BULK }, dryRun }, ["effects"]),
    (world, a) => effects(world, a, "update", a.effects),
    { write: true, destructive: true }),
  tool("effect_toggle", "Switch active effects on or off", `Disable or enable Active Effects (without enabled they flip). ${ASKS}`,
    object({ ...TARGET, effects: many("Effect ids or names"), enabled: { type: "boolean", description: "true: on, false: off; omitted: flip each" }, dryRun }, ["effects"]),
    (world, a) => effects(world, a, "toggle", a.effects),
    { write: true, destructive: true }),
  tool("effect_delete", "Delete active effects", `Delete Active Effects. Always confirmed by the Gamemaster; undo restores them. Needs a Gamemaster tab.`,
    object({ ...TARGET, effects: many("Effect ids or names"), dryRun }, ["effects"]),
    (world, a) => effects(world, a, "delete", a.effects),
    { write: true, destructive: true }),

  tool("token_actor_get", "Read a token's own actor data", "Data of the actor behind a token on a scene: for an UNLINKED token its own synthetic actor (health and other system values, items, effects; ownData shows what differs from the world actor), for a LINKED token the world actor (the answer says so). paths limits system data, e.g. [\"system.attributes\"]. Needs a Gamemaster tab.",
    object({ scene: str("Scene id or name"), token: str("Token id or name"), paths: { type: "array", items: { type: "string" }, maxItems: 30, description: "Only these paths of the actor, e.g. system.attributes.hp" } }, ["scene", "token"]),
    (world, a) => world.writer.ask({ kind: "scene_unlinked_get", scene: sceneId(world, a.scene), token: a.token, ...(a.paths?.length ? { paths: a.paths } : {}) })),
  tool("token_actor_update", "Change a token's own actor data", "Set values of the actor behind placed tokens: {\"system.attributes.hp.value\": 3, name: \"Guard 2\", img: ...}. For an unlinked token only that token changes (other tokens of the same actor and the world actor stay as they are); for a linked token the world actor changes (the answer says so). Values are checked against the system's data model. The Gamemaster confirms what players would see and several tokens at once. Undo with undo. Needs a Gamemaster tab.",
    object({ scene: str("Scene id or name"), tokens: many("Token ids or names"), set: { type: "object", description: "path -> value (name, img, system.*)" }, dryRun }, ["scene", "tokens", "set"]),
    (world, a) => world.writer.act({
      tool: "token_actor_update", title: `data of ${a.tokens.length} token(s)`, confirm: true,
      data: { kind: "scene_unlinked_update", scene: sceneId(world, a.scene), tokens: a.tokens, set: a.set, dryRun: !!a.dryRun },
    }),
    { write: true, destructive: true }),
  tool("token_items", "Items of a token's own actor", "Add, change or remove items of the actor behind a token (an unlinked token's own items; for a linked token the world actor's). add: [{name, type, img, system}], update: [{item: id or name, set: {name, img, system.*}}], remove: [ids or names]. Checked against the item data models. The Gamemaster confirms what players would see, several changes and deletions. Undo with undo. Needs a Gamemaster tab.",
    object({
      scene: str("Scene id or name"), token: str("Token id or name"),
      add: { type: "array", items: { type: "object" }, maxItems: 50, description: "New items: {name, type, img?, system?}" },
      update: { type: "array", items: object({ item: str("Item id or name"), set: { type: "object" } }, ["item", "set"]), maxItems: 50 },
      remove: { type: "array", items: { type: "string" }, maxItems: 50, description: "Items to delete" },
      dryRun,
    }, ["scene", "token"]),
    (world, a) => world.writer.act({
      tool: "token_items", title: `items of token "${a.token}"`, confirm: true,
      data: { kind: "scene_unlinked_items", scene: sceneId(world, a.scene), token: a.token, add: a.add, update: a.update, remove: a.remove, dryRun: !!a.dryRun },
    }),
    { write: true, destructive: true }),
];
