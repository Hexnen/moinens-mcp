// Running the table. See write/engine.mjs: ask() and act(). Everything happens in the Gamemaster's tab
// (scripts/table.mjs), which also decides what the Gamemaster has to confirm.
import { ToolError, resolve } from "./tools.mjs";

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
const dryRun = bool("Preview without doing anything");
const to = { type: "array", items: { type: "string" }, description: 'Users (name or id), "players" or "gm". Default: all players who are online' };

const find = (world, type, ref, what) => resolve([...(world.docs.get(type)?.values() ?? [])], ref, what);

/** A change in the Gamemaster's tab. It may wait for the Gamemaster's click, hence confirm: true. */
const act = (world, name, title, data) => world.writer.act({ tool: name, title, data: { kind: name, ...data }, confirm: true });
const WRITE = { write: true, destructive: true };

const table = (world, ref) => find(world, "RollTable", ref, "roll table");

export const TABLE_TOOLS = [
  tool("table_status", "Table status", "Whether the game is paused, which sounds are playing, the active scene and which users are online and on it. Needs a Gamemaster tab.",
    object({}), (world) => world.writer.ask({ kind: "table_status" })),
  tool("table_draw", "Draw from a roll table",
    'Roll on a world roll table and draw the result, respecting already drawn results (tables without replacement mark them). chat: "none" (default, nothing is posted), "gm" (to Gamemasters; players see only that something was rolled) or "public" (the Gamemaster first sees the rolled result and confirms it). Undo returns the drawn results and removes the message.',
    object({ table: str("Table id or name"), chat: { enum: ["none", "gm", "public"] }, dryRun }, ["table"]),
    (world, a) => {
      const doc = table(world, a.table);
      return act(world, "table_draw", `draw from "${doc.name}"${a.chat && a.chat !== "none" ? ` (${a.chat})` : ""}`, { table: doc._id, chat: a.chat, dryRun: a.dryRun });
    }, WRITE),
  tool("table_reset", "Reset a roll table", "Return every drawn result to a world roll table. Undo marks them drawn again.",
    object({ table: str("Table id or name"), dryRun }, ["table"]),
    (world, a) => {
      const doc = table(world, a.table);
      return act(world, "table_reset", `reset "${doc.name}"`, { table: doc._id, dryRun: a.dryRun });
    }, { write: true }),
  tool("table_sound", "Music and sounds",
    "Control world playlists. play: a sound, or the whole playlist; next/previous: the track of a playing playlist; stop: a sound, a playlist, or without playlist everything; volume: 0-100 as on the slider, for a sound or all sounds of the playlist. Playing, switching tracks and turning up something that plays are confirmed by the Gamemaster; stopping and turning down are not. Undo restores the previous state.",
    object({
      action: { enum: ["play", "stop", "next", "previous", "volume"] },
      playlist: str("Playlist id or name (optional only for stop)"),
      sound: str("Sound id or name inside the playlist"),
      volume: { type: "number", minimum: 0, maximum: 100 },
      dryRun,
    }, ["action"]),
    (world, a) => {
      if (!a.playlist && (a.action !== "stop" || a.sound)) throw new ToolError("give the playlist");
      if ((a.action === "volume") !== (a.volume !== undefined)) throw new ToolError("volume goes with action volume, and only with it");
      const playlist = a.playlist ? find(world, "Playlist", a.playlist, "playlist") : null;
      const sound = a.sound ? resolve(playlist.sounds ?? [], a.sound, "sound") : null;
      return act(world, "table_sound", `${a.action} ${sound?.name ?? playlist?.name ?? "everything"}`,
        { action: a.action, playlist: playlist?._id, sound: sound?._id, volume: a.volume, dryRun: a.dryRun });
    }, WRITE),
  tool("table_show_journal", "Show a journal to players",
    "Open a world journal entry, or one page of it, on the screens of users. The Gamemaster confirms. Users whose permissions hide it are left out unless grant: \"observer\" (lasting permission to read it, then show, in the same dialog; pages hidden on their own stay hidden unless named with page) or force: true (show once without permission, the Gamemaster is warned); use either only if the user asked to reveal it. Showing cannot be undone; undo takes the granted permission back.",
    object({ journal: str("Journal id or name"), page: str("Page id or name"), to, force: bool("Show also to users without permission"), grant: { enum: ["observer"], description: "Also give the recipients permission to read it" }, dryRun }, ["journal"]),
    (world, a) => {
      const journal = find(world, "JournalEntry", a.journal, "journal");
      const page = a.page ? resolve(journal.pages ?? [], a.page, "page") : null;
      return act(world, "table_show_journal", `show journal "${journal.name}"${page ? ` / ${page.name}` : ""}`,
        { journal: journal._id, page: page?._id, to: a.to, force: a.force, grant: a.grant, dryRun: a.dryRun });
    }, WRITE),
  tool("table_show_image", "Show a picture to players",
    "Pop up a picture or video on the screens of users: a file already in Foundry (path as stored, e.g. worlds/x/map.webp; no URLs), or the picture of an actor, item, roll table or image page by uuid (also from a compendium). The Gamemaster confirms and sees the picture. Without title no name is shown. Cannot be undone.",
    object({ path: str("File path inside Foundry's data"), uuid: str("Actor.x, Item.x, JournalEntry.x.JournalEntryPage.y, Compendium..."), title: str("Title players see"), caption: str("Caption players see"), to, dryRun }),
    (world, a) => {
      if (!a.path === !a.uuid) throw new ToolError("give either path or uuid");
      return act(world, "table_show_image", `show picture ${a.path ?? a.uuid}`, { path: a.path, uuid: a.uuid, title: a.title, caption: a.caption, to: a.to, dryRun: a.dryRun });
    }, WRITE),
  tool("table_pause", "Pause or unpause", "Pause the game (no confirmation) or let it run again (the Gamemaster confirms). Undo restores the previous state.",
    object({ paused: bool("true: pause, false: unpause"), dryRun }, ["paused"]),
    (world, a) => act(world, "table_pause", a.paused ? "pause" : "unpause", { paused: a.paused, dryRun: a.dryRun }), { write: true }),
  tool("table_ping", "Ping the map",
    "Ping a point or token of the active scene for everybody viewing it; pull: true also moves their view there. The Gamemaster must be viewing that scene and confirms. x and y are scene pixel coordinates, as in token positions. Cannot be undone.",
    object({ token: str("Token id or name on the active scene"), x: { type: "number" }, y: { type: "number" }, pull: bool("Move the players' view there"), zoom: { type: "number", description: "View scale when pulling, e.g. 1; default: the Gamemaster's" }, dryRun }),
    (world, a) => {
      if (a.token !== undefined ? a.x !== undefined || a.y !== undefined : a.x === undefined || a.y === undefined) throw new ToolError("give either token, or x and y");
      return act(world, "table_ping", `${a.pull ? "pull to" : "ping"} ${a.token ?? `${a.x}, ${a.y}`}`, { token: a.token, x: a.x, y: a.y, pull: a.pull, zoom: a.zoom, dryRun: a.dryRun });
    }, WRITE),
];
