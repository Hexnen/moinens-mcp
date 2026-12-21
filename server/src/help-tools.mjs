// The full key lists of the change tools, read on demand (field_help) instead of sitting in every tool
// description. The tool descriptions keep the common keys and point here; nothing below is shortened.
import { TOKEN_HELP } from "../../scripts/token-fields.mjs";
import { EFFECT_HELP } from "../../scripts/effect-fields.mjs";
import { object, tool } from "./schema.mjs";

/** Keys of the placeables other than tokens, one entry per type (scene_add, scene_change). */
export const PLACED_HELP = {
  tile: "tile: src (server image path), size [columns, rows] or width, height (pixels), rotation, alpha, elevation, sort, hidden, locked, restrictions {light, weather}, occlusion {modes: [fade|surface|radial|vision], alpha 0-1}, video {loop, autoplay, volume 0-1}.",
  light: "light: bright, dim (distance units), color, alpha, angle, rotation, animation {type, speed, intensity}, walls, vision, negative, darkness {min, max}, priority (integer), attenuation 0-1, luminosity 0-1, saturation -1..1, contrast -1..1, shadows 0-1, coloration (technique number), hidden.",
  sound: "sound: path (server audio file), radius (distance units), volume 0-1, repeat, walls, easing, darkness, hidden.",
  wall: "wall: from, to (grid corners, [1,1] top left of the map) or c [x1,y1,x2,y2]; preset wall|terrain|invisible|ethereal|door|secret; move none|normal; sight, light, sound none|limited|normal|proximity|distance; direction both|left|right; door none|door|secret; state closed|open|locked; doorSound; threshold {light, sight, sound (distance or null), attenuation} for proximity/distance walls; doorAnimation {type ascend|descend|slide|swing|swivel, direction -1|1, double, flip, duration ms, strength 0-2}.",
  note: "note: journal (entry id or name), page, text (label), icon, iconSize, fontSize, textColor, global.",
  drawing: "drawing: shape rectangle|ellipse with size or width, height, or points (polygon, grid corners); text, fontSize, textColor, fillColor, fillAlpha, strokeColor, strokeWidth, rotation, name, hidden.",
  region: "region (no behaviors): name, color, shape rectangle|circle|ellipse|cone|line|polygon, size/width/height, radius, length (distance units), angle, rotation, points, elevation {bottom, top}, visibility unlocked|layer|gamemaster|observer|always, hidden.",
};

/** Writable scene paths (scene_set). */
export const SCENE_HELP = [
  "Writable: name, thumb, navigation, navName, navOrder, folder, sort, ownership.default (0 or 2), width, height, padding, shiftX, shiftY, initial.x/y/scale, initialLevel,",
  "grid.type/size/style/thickness/color/alpha/distance/units, tokenVision, fog.mode, fog.colors.explored/unexplored,",
  "environment.darknessLevel/darknessLock/cycle, environment.globalLight.*, environment.base.*, environment.dark.*, transition.type/duration/activeOnly, playlist, playlistSound, journal, journalEntryPage, weather,",
  "level.name, level.sort, level.elevation.bottom/top, level.visibility.levels (list of other levels seen from it), level.background.src/color/tint/alphaThreshold, level.foreground.*, level.fog.src/tint and level.textures.* (of the initial level unless `level` is given), and single values of a module's flags (flags.<module>.<key>).",
].join(" ");

/** Region behavior types and their keys (region_behavior_add, region_behavior_change). */
export const BEHAVIOR_HELP = [
  "teleportToken: destinations [region name/id of this scene, {scene, region} or \"Scene.<id>.Region.<id>\"; each must exist], placement random|center|relative, snap, choice (the player confirms), revealed, dialog {revealed, unrevealed}, transition {type, duration 500-10000 ms}. Fires when a token is moved in.",
  "toggleBehavior: events [tokenEnter, tokenExit, tokenMoveIn, tokenMoveOut, tokenTurnStart, tokenTurnEnd, tokenRoundStart, tokenRoundEnd], enable/disable [behavior ids or names; never one that runs code]. Create the targets first.",
  "adjustDarknessLevel: mode override|brighten|darken, modifier 0-1.",
  "changeLevel: movementActions [walk, fly, ...] (not displace).",
  "displayScrollingText: events [tokenAnimateIn, tokenAnimateOut, tokenTurnStart, tokenTurnEnd, tokenRoundStart, tokenRoundEnd], text, color \"#rrggbb\", visibility gamemaster|observer|anyone, once.",
  "modifyMovementCost: difficulties {walk: 2, fly: 1, ...} multipliers 0-5 in 0.25 steps.",
  "suppressWeather: no keys.",
  "pauseGame: once.",
  "applyActiveEffect: effects [uuids of active effects of world actors or items].",
  "defineSurface: placement bottom|top|both, light, move, sight, sound, occlusion, exposure, culling.",
].join(" ");
export const BEHAVIOR_COMMON = "Every behavior also takes name, disabled. executeScript and executeMacro run code: never created, changed, switched or deleted from here (the GM does that by hand in Foundry).";

/** What only a prototype token takes on top of the token keys. */
export const PROTOTYPE_EXTRA = "Also randomImg, appendNumber, prependAdjective. With randomImg true, src may be a pattern like tokens/orc-*.webp (\"*\" in the file name only; folder must exist, an image must match).";

/** How rich journal pages are written (journal_create, journal_update, journal_get). Checked against Foundry 14. */
export const JOURNAL_HELP = [
  "LINKS: @UUID[<uuid>]{label} in page text (HTML or Markdown) becomes a clickable link; without {label} Foundry shows the document's name. The uuid is the \"uuid\" of search, actor_search, journal_search, get... results: any document (Actor.<id>, Item.<id>, JournalEntry.<id>, Scene.<id>, RollTable.<id>, Playlist.<id>, Macro.<id> (runs it: see MACRO BUTTON), Cards.<id>, embedded ones such as Actor.<id>.Item.<id> or Playlist.<id>.PlaylistSound.<id>) and compendium entries (Compendium.<package>.<pack>.<Type>.<id>, see list_packs/search with pack).",
  "PAGES AND HEADINGS: a page: @UUID[JournalEntry.<id>.JournalEntryPage.<pageId>]{label}; a heading of it: the same with #<slug> before the closing bracket, e.g. @UUID[JournalEntry.ab.JournalEntryPage.cd#cele]{Cele}. Clicking opens the journal at that page and scrolls to the heading. Inside journal_create/journal_update a page of the same journal can be named before it exists: @UUID[page:<page name or id>#slug]{label}; the server writes the real uuid (an unknown page stays as written and is warned about).",
  "SLUG of a heading (Foundry's JournalEntryPage.slugifyHeading): its text as shown; every character mapped by Foundry's table (Polish ą ć ę ł ń ó ś ź ż -> a c e l n o s z z, also capitals; other Latin accents likewise; & -> and, $ -> dollar), trimmed, lower case, every run of spaces and hyphens -> one \"-\", quotes ' \" removed, cut to 64 characters; other characters (digits, : , . ! ? ( ) — etc.) stay. \"Cele i plany\" -> cele-i-plany, \"Żółć: część 2\" -> zolc:-czesc-2. A heading with an id attribute uses the id. The page title (shown unless showTitle is false) is the first heading of the page, so a heading with the same text as the page name gets \"$1\" (pochodzenie$1); every repeated slug gets $1, $2... journal_create/journal_update results list each page with uuid and headings [{level, text, slug}]: copy the slugs from there.",
  "TABLE OF CONTENTS: Foundry builds it by itself in the journal's sidebar: every page (in page order, grouped by category), and under a text page its headings of the two highest levels the page uses (e.g. h2 and h3), the page title left out: in the one-page view under the open page, in the scrolling view under every page. No manual TOC is needed; a contents page with page/heading links is optional. headingLevel (1-3 in Foundry's own form) indents the page in that list and sets the size of the page title.",
  "TITLES: each page shows its name as a heading (h<headingLevel>, default h1). Do not start the text with the same heading (it would show twice): leave it out, or set showTitle: false and write your own.",
  "SOUND AND MEDIA in a text page: <audio controls src=\"path/file.ogg\"></audio> (there is no audio page type; a link to a Playlist or PlaylistSound is another way: the GM's click on it starts or stops it for everyone; a player's click does so only with Owner permission on the playlist, with less nothing plays); <video controls src=\"path.webm\"></video>; <img src=\"path.webp\" alt=\"...\">; <iframe src=\"...\"></iframe> (Foundry stores it with sandbox=\"allow-scripts allow-forms\"). Paths are files of this Foundry (files_list); an http(s) address of another server is shown to the GM to confirm first. Pages of type image (src, caption), video (src, video {controls, loop, autoplay, volume, timestamp, width, height}) and pdf (src) show one file each; a video page also plays an audio file (.ogg, .mp3) with its controls in a dark frame.",
  "ALSO FINE: headings, paragraphs, bold/italic, lists, tables, blockquote, <a href>, <section class=\"secret\"> (only owners and the GM see it), inline rolls [[/r 1d6]]. REFUSED: <script>, <object>, <embed>, <form>, <base>, <meta>, <link>, srcdoc and formaction attributes, event handlers (onclick=...), javascript: and data: document addresses (Foundry would also strip most of them on saving).",
  "MACRO BUTTON: a link that RUNS a world macro when clicked: @UUID[Macro.<id>]{▶ Label} (id from macro_list), or in journal_create/journal_update simply @UUID[macro:<name or id>]{▶ Label} (the server writes the real uuid; a name must fit one macro). A compendium macro: @UUID[Compendium.<package>.<pack>.Macro.<id>]{▶ Label}. The click runs the macro with the permissions of whoever clicks (the clicker): a player needs at least limited permission on the macro, else Foundry refuses with \"no permission\"; a script macro runs as that player's code. Allowed only when the Gamemaster has the \"macros\" area switched on; every macro named must exist (otherwise the write is refused); the GM always confirms a write that adds such a link (one already stored there with the same macro and label is not added; a changed label or macro is), in a dialog that lists each link -> macro, its type and who can run it (the macro's code is read with macro_get). The same holds for @Macro[...], old-form compendium references and raw <a data-uuid=\"Macro...\"> anchors, in pages and in other document text. Chat never posts macro links.",
  "CHECKS: journal_create/journal_update (dryRun too) check every new @UUID link against the world and the compendium indexes and every #slug against the headings of the target page (pages of the same call included): problems come back in warnings (the change is still made), what cannot be checked cheaply in linksNotChecked. journal_get without html shows links as label (uuid) and media as [audio: path], [video: path], [image: path \"alt\"], [iframe: src].",
].join(" ");

/** topic -> one line for the topic list, the full text, the tools that point here. */
export const TOPICS = {
  token: { about: "every key of a placed token (scene_change, token_place)", text: `token: hidden, locked, elevation, level, sort, shape, ${TOKEN_HELP}`, tools: ["scene_change", "token_place"] },
  prototype_token: { about: "every key of an actor's default token (prototype_token_change, actor_create/actor_import token)", text: `${TOKEN_HELP} ${PROTOTYPE_EXTRA}`, tools: ["prototype_token_change", "actor_create", "actor_import"] },
  ...Object.fromEntries(Object.entries(PLACED_HELP).map(([type, text]) => [type, { about: `every key of a ${type} (scene_add, scene_change)`, text, tools: ["scene_add", "scene_change"] }])),
  scene: { about: "every writable scene path (scene_set)", text: SCENE_HELP, tools: ["scene_set"] },
  effect: { about: "every key of an Active Effect and of its changes (effect_create, effect_update)", text: EFFECT_HELP, tools: ["effect_create", "effect_update"] },
  behavior: { about: "every region behavior type and its keys (region_behavior_add, region_behavior_change)", text: `${BEHAVIOR_HELP} ${BEHAVIOR_COMMON}`, tools: ["region_behavior_add", "region_behavior_change"] },
  journal: { about: "rich journal pages: links to documents, pages and headings (slug rule), macro buttons, table of contents, page titles, sound, video, images, iframes, what is refused, link warnings", text: JOURNAL_HELP, tools: ["journal_create", "journal_update", "journal_get"] },
};
export const TOPIC_NAMES = Object.keys(TOPICS);

/** The pointer the descriptions and error messages carry. */
export const pointer = (...topics) => `Full keys, values and ranges: field_help {topic: ${topics.map((t) => `"${t}"`).join(" | ")}}.`;

/** Errors that come from a wrong key or value: they get the pointer appended (server.mjs). Errors about
 *  the Gamemaster, permissions or an unsure outcome do not. */
const KEY_ERROR = /cannot be set|not a field|is not a (scene|level) setting|\(known:|is one of|must be|\bis (a|an|the|\{|\[|-?\d|at most|milliseconds|rectangle|initial|add)\b|invalid|would be stored as|\bneeds?\b|\bgive\b/i;
const NOT_KEYS = /Gamemaster|read-only|switched off|not confirmed|by hand|may still happen|may have been|check before retrying|no answer|unreachable/i;
export function withHelp(tool, args, message) {
  if (!tool.help || !KEY_ERROR.test(message) || NOT_KEYS.test(message)) return message;
  const topics = typeof tool.help === "function" ? tool.help(args ?? {}) : tool.help;
  return topics.length ? `${message}. ${pointer(...topics)}` : message;
}

export const HELP_TOOLS = [
  tool("field_help", "Full key lists of the change tools", `Every key, allowed value and range for: ${TOPIC_NAMES.join(", ")}. Call it when a key or value you need is not in the tool description, or after an "unknown key"/bad value error. Without topic: the topics. Answered by this server, no GM tab needed.`,
    object({ topic: { enum: TOPIC_NAMES, description: "Omit to list the topics" } }),
    (world, a) => {
      if (!a.topic) return { topics: Object.fromEntries(TOPIC_NAMES.map((t) => [t, TOPICS[t].about])) };
      const { text, tools } = TOPICS[a.topic];
      return { topic: a.topic, usedBy: tools, keys: text };
    }, { offline: true }),
];
