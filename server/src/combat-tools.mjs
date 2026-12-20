// Combat. See write/engine.mjs: ask() and act().
import { ToolError } from "./tools.mjs";

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const names = (description) => ({ type: "array", items: { type: "string" }, description });
const dryRun = bool("Preview without writing");
const combat = str("Combat id (see combat_list). Default: the one the Gamemaster is viewing");
const who = names("Combatant ids or names");
const ASKS = "Anything players would see is first confirmed by the Gamemaster in Foundry.";
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

/** A change: the bridge handler of the same kind does it in the Gamemaster's tab. It asks the Gamemaster
 *  about anything players would see, so every change gets the longer wait (confirm: true). */
const change = (name, title, description, input, kind, check, more = {}) =>
  tool(name, title, name === "combat_end" ? description : `${description} ${ASKS}`, input, (world, a) => {
    check?.(a);
    return world.writer.act({ tool: name, title: [title, a.action, a.combat].filter(Boolean).join(" "), data: { ...a, kind }, confirm: true });
  }, { write: true, destructive: !!more.destructive });

export const COMBAT_TOOLS = [
  tool("combat_list", "List combats", "Combats of the world with scene, round, turn, whose turn it is and which initiative system runs them (initiative, cards, tactics). Needs a Gamemaster tab.",
    object({}), (world) => world.writer.ask({ kind: "combat_list" })),
  tool("combat_get", "Read combat", "One combat: combatants in turn order with initiative, hidden, defeated, and their actor's health, resolve and statuses. Needs a Gamemaster tab.",
    object({ combat }), (world, a) => world.writer.ask({ kind: "combat_get", combat: a.combat })),
  change("combat_create", "Create a combat", 'Create a combat for a scene, optionally with combatants from its tokens. initiative "missing" (everybody) or "npc" rolls initiative and start: true begins the combat, all with one Gamemaster confirmation.',
    object({ scene: str("Scene id or name; default: the Gamemaster's current scene"), tokens: names("Token ids or names on that scene"), all: bool("Add every token that has an actor"), activate: bool("Make it the active combat (default true)"), initiative: { enum: ["missing", "npc"], description: "Roll for the new combatants" }, start: bool("Start it at once"), dryRun }),
    "combat_create"),
  change("combat_add", "Add combatants", "Add tokens of the combat's scene to the combat.",
    object({ combat, scene: str("Only for a combat without a scene"), tokens: names("Token ids or names"), all: bool("Every token that has an actor"), hidden: bool("Add them hidden (default: as the token)"), dryRun }),
    "combat_add", (a) => { if (!a.all && !a.tokens?.length) throw new ToolError("give tokens or all: true"); }),
  change("combat_remove", "Remove combatants", "Take combatants out of a combat (tokens stay on the scene).",
    object({ combat, combatants: who, dryRun }, ["combatants"]), "combat_remove", null, { destructive: true }),
  change("combat_initiative", "Initiative", "Roll initiative (posts to chat, or draws cards) or set it. Not possible in a tactical combat, which deals its own cards.",
    object({
      combat,
      roll: { anyOf: [{ enum: ["missing", "npc"] }, names("Combatant ids or names")], description: '"missing": everybody without initiative, "npc": non-player ones without, or a list (rolls again)' },
      set: { type: "array", items: object({ combatant: str("Id or name"), value: { type: ["number", "null"] } }, ["combatant", "value"]), description: "Set values instead of rolling" },
      formula: str("Roll formula instead of the system's"),
      dryRun,
    }),
    "combat_initiative", (a) => {
      if (!a.roll === !a.set?.length) throw new ToolError("give either roll or set");
      if (typeof a.roll === "string" && !["missing", "npc"].includes(a.roll)) throw new ToolError('roll is "missing", "npc" or a list of combatants');
    }),
  change("combat_turn", "Run the turns", "Start the combat, or move to the next or previous turn or round. The system's and modules' rules apply, so the result says where the combat really is.",
    object({ combat, action: { enum: ["start", "next_turn", "previous_turn", "next_round", "previous_round"] }, tactical: bool("With start: begin an invincible-plus-ultra tactical combat"), dryRun }, ["action"]),
    "combat_turn"),
  change("combat_combatant", "Hide or defeat", "Set hidden and/or defeated on combatants. Defeated also marks the actor, as the combat tracker does.",
    object({ combat, combatants: who, hidden: bool("Hidden from players"), defeated: bool("Defeated"), dryRun }, ["combatants"]),
    "combat_flags", (a) => { if (a.hidden === undefined && a.defeated === undefined) throw new ToolError("give hidden and/or defeated"); }),
  change("combat_end", "End combat", "End a combat and delete it. The Gamemaster confirms in Foundry; cannot be undone.",
    object({ combat: str("Combat id"), dryRun }, ["combat"]), "combat_end", null, { destructive: true }),
];
