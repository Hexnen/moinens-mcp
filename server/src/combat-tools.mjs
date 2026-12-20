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
  // batch B2: jump, switch, groups, combatants without a token, rename
  change("combat_goto", "Jump to a turn or round", "Move a started combat straight to a round and/or a turn (a place in the turn order, or a combatant), forwards or back, with no steps in between. Only round: the same turn in that round. World time follows as in the combat tracker unless keepTime. Not for tactical combats (combat_turn). Undo moves back.",
    object({ combat, round: { type: "integer", minimum: 1, description: "Round to jump to (default: the current one)" }, turn: { type: "integer", minimum: 0, description: "Place in the turn order, 0 = first (see combat_get)" }, combatant: str("Combatant id or name whose turn it becomes (instead of turn)"), keepTime: bool("Do not move world time"), dryRun }),
    "combat_goto", (a) => {
      if (a.round === undefined && a.turn === undefined && a.combatant === undefined) throw new ToolError("give round, turn or combatant");
      if (a.turn !== undefined && a.combatant !== undefined) throw new ToolError("give either turn or combatant");
    }),
  change("combat_switch", "Switch the active or viewed combat", "activate: true makes this the active combat of its scene (the previous one stops being active; players then see this one in their tracker), false deactivates it. view: true shows it in the Gamemaster's own combat tracker, which is what combat_get and the other combat tools use when no combat is named. Undo puts back the previous active and viewed combat.",
    object({ combat: str("Combat id (see combat_list)"), activate: bool("Make it the active combat (false: deactivate it)"), view: { type: "boolean", enum: [true], description: "Show it in the Gamemaster's tracker" }, dryRun }, ["combat"]),
    "combat_switch", (a) => { if (a.activate === undefined && a.view === undefined) throw new ToolError("give activate and/or view"); }),
  change("combat_group", "Combatant groups", "Groups of combatants that act together (CombatantGroup; the group's initiative, when set, is the initiative of its members). create: name (+ initiative, combatants), edit: group + name and/or initiative (null clears it), assign/unassign: combatants into or out of a group, delete: removes the group and leaves its members without one. Combatants belong to one group at a time. combat_get lists groups and each combatant's group. Undo puts the groups back as they were.",
    object({
      combat, action: { enum: ["create", "edit", "assign", "unassign", "delete"] }, group: str("Group id or name (all actions except create)"), name: str("Group name"),
      initiative: { type: ["number", "null"], description: "Initiative of the whole group; null clears it" }, combatants: who, dryRun,
    }, ["action"]),
    "combat_group", (a) => {
      if (a.action === "create" && !a.name?.trim()) throw new ToolError("give the name of the new group");
      if (["edit", "assign", "delete"].includes(a.action) && !a.group) throw new ToolError("give the group (id or name)");
      if ((a.action === "assign" || a.action === "unassign") && !a.combatants?.length) throw new ToolError("give combatants");
      if (a.action === "edit" && a.name === undefined && a.initiative === undefined) throw new ToolError("give name and/or initiative");
    }),
  change("combat_add_actor", "Add actors without a token", "Add actors to the combat as combatants with no token on the map (for a monster off the map, a group initiative card, a trap or a hazard). copies: 2-20 makes numbered copies (\"Goblin 1\"...). name/img (single combatant only) set what the tracker shows. Undo removes them.",
    object({ combat, actors: names("Actor ids, names or uuids"), copies: { type: "integer", minimum: 1, maximum: 20 }, name: str("Name shown in the tracker"), img: str("Image path shown in the tracker"), hidden: bool("Add hidden"), dryRun }, ["actors"]),
    "combat_add_actor", (a) => { if (!a.actors?.length) throw new ToolError("give actors"); }),
  change("combat_edit_combatant", "Rename a combatant or change its picture", "Change the name and/or image the tracker shows for a combatant (not the actor or token). An empty string goes back to the default (the token or actor). Undo restores both.",
    object({ combat, combatant: str("Combatant id or name"), name: str("New name (\"\" = default)"), img: str("Image path (\"\" = default)"), dryRun }, ["combatant"]),
    "combat_edit_combatant", (a) => { if (a.name === undefined && a.img === undefined) throw new ToolError("give name and/or img"); }),
  change("combat_end", "End combat", "End a combat and delete it. The Gamemaster confirms in Foundry; cannot be undone.",
    object({ combat: str("Combat id"), dryRun }, ["combat"]), "combat_end", null, { destructive: true }),
];
