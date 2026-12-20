// Cards in play, roll requests, moving players between scenes and targeting. Everything happens in the
// Gamemaster's tab (scripts/play.mjs, scripts/roll-request.mjs), which also decides what the Gamemaster confirms.
import { ToolError } from "./tools.mjs";

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const dryRun = bool("Preview without doing anything");
const WRITE = { write: true, destructive: true };
const users = { type: "array", items: { type: "string" }, description: 'Users (name or id), "players" or "gm". Default: all players who are online' };

const act = (world, name, title, data, confirm = true) => world.writer.act({ tool: name, title, data: { kind: data.kind, ...data }, confirm });

export const PLAY_TOOLS = [
  tool("cards_status", "Card stacks",
    "World card stacks (decks, hands, piles) with how many cards each holds and how many of a deck are drawn. With stack: the cards of that one stack. Needs a Gamemaster tab.",
    object({ stack: str("Stack id or name") }),
    (world, a) => world.writer.ask({ kind: "table_cards_status", stack: a.stack })),
  tool("cards_move", "Cards in play",
    'Move cards between world card stacks, as the card sheet buttons do. deal: from a deck to several stacks (number each, how: top/bottom/random). draw: to takes number cards from from. pass: chosen cards (ids or names) from from to to. play: like pass, recorded as a played card (use a pile as to). shuffle: stack. recall (alias reset): a deck takes back every drawn card, a hand or pile returns its cards to their decks. chat: false posts no notice in the chat (default true: Foundry tells everyone who got how many cards). The Gamemaster confirms whenever players could notice (chat notice, or a stack players can see) and always for recall. Undo: deal, draw, pass and play return the cards to their own deck, shuffle restores the old order; recall and moves between stacks that are not the cards\' own deck cannot be undone.',
    object({
      action: { enum: ["deal", "draw", "pass", "play", "shuffle", "recall", "reset"] },
      from: str("Stack the cards come from (deal, draw, pass, play)"),
      to: { type: "array", items: { type: "string" }, description: "Receiving stack(s); one for draw, pass, play, several for deal" },
      stack: str("The stack to shuffle or recall"),
      number: { type: "integer", minimum: 1, maximum: 60, description: "Cards (each, for deal); default 1" },
      cards: { type: "array", items: { type: "string" }, description: "Card ids or names inside from (pass, play)" },
      how: { enum: ["top", "bottom", "random"], description: "Which cards of the source (deal, draw); default top" },
      chat: bool("Post the notice in the chat (default true)"),
      dryRun,
    }, ["action"]),
    (world, a) => {
      if (["shuffle", "recall", "reset"].includes(a.action)) {
        if (!(a.stack ?? a.from)) throw new ToolError(`${a.action} needs stack`);
      } else if (!a.from || !a.to) throw new ToolError(`${a.action} needs from and to`);
      if (["pass", "play"].includes(a.action) && !a.cards?.length) throw new ToolError(`${a.action} needs cards`);
      return act(world, "cards_move", `cards: ${a.action} ${a.stack ?? a.from ?? ""}`.trim(), { kind: "table_cards", ...a, ...(a.to ? { to: [].concat(a.to) } : {}) });
    }, WRITE),
  tool("roll_request", "Ask a player for a roll",
    'Post a chat card asking one player (to) or the player who owns a character (actor) to roll. button "roll" (default): the card has a Roll button with your formula (e.g. 2d6+3, or 4d6cs=6 to count sixes); only that player can click it, and the roll is made by the player in their own browser. button "sheet": the button opens the character\'s sheet so the player rolls with the game system (Invincible: its own attribute and power rolls); needs actor. visibility "player" (default): only that player and Gamemasters see the card; "everyone": public. The Gamemaster confirms the exact text first. Undo deletes the card. The result appears in the chat when the player clicks: read it with chat_read.',
    object({
      to: str("Player (user name or id)"), actor: str("Character (actor id or name); its owner is asked"),
      label: str("What the roll is for, shown on the card, plain text"),
      formula: str("Dice formula for button roll"), button: { enum: ["roll", "sheet"] },
      visibility: { enum: ["player", "everyone"] }, dryRun,
    }),
    (world, a) => {
      if (!a.to && !a.actor) throw new ToolError("name the player (to) or the character (actor)");
      return act(world, "roll_request", `ask ${a.to ?? a.actor} for a roll`, { kind: "chat_roll_request", ...a });
    }, WRITE),
  tool("scene_pull", "Move players to a scene",
    "Switch the screens of users to a scene WITHOUT activating it (the active scene and everybody else stay as they are). Default: every player online who is elsewhere. Players who reload or join later return to the active scene. The Gamemaster confirms. Undo sends them back to the scenes they were on (those who moved on since are left alone). To activate a scene use scene_activate.",
    object({ scene: str("Scene id or name"), to: users, dryRun }, ["scene"]),
    (world, a) => act(world, "scene_pull", `pull players to "${a.scene}"`, { kind: "table_scene_pull", ...a })),
  tool("scene_preload", "Preload a scene",
    "Ask every connected screen to load a scene's pictures and sounds in advance, so that switching to it later is quick. Nothing is shown and nobody switches. No confirmation, no undo needed.",
    object({ scene: str("Scene id or name"), dryRun }, ["scene"]),
    (world, a) => act(world, "scene_preload", `preload "${a.scene}"`, { kind: "table_scene_preload", ...a }, false), { write: true }),
  tool("target_tokens", "Target tokens for a player",
    'Make tokens targeted on a player\'s screen (the marker players use to pick a target), on the scene that player is viewing. action: set (default; replaces their targets), add, clear. The player must be online. The Gamemaster confirms; it cannot be undone (use clear). Targets are not kept: they vanish when the player reloads.',
    object({ user: str("Player (user name or id)"), tokens: { type: "array", items: { type: "string" }, description: "Token ids or names on the scene the player views" }, action: { enum: ["set", "add", "clear"] }, dryRun }, ["user"]),
    (world, a) => act(world, "target_tokens", `target tokens for ${a.user}`, { kind: "table_targets", ...a }), WRITE),
];
