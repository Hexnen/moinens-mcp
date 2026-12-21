// Pure checks of the bridge (no Foundry globals, so they run in node tests).

import { isPlain, fail } from "./util.mjs";
export const ASSISTANT = 3;

/** May this user drive the bridge? `list` is the comma separated world setting (names or ids). */
export function isAllowed(user, list) {
  if (!user || !(user.role >= ASSISTANT)) return false;
  const allowed = String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.includes(user.id) || allowed.includes(user.name);
}

/** Names of the allowed accounts that have the full Gamemaster role: actions of other modules (plus-ultra) wait
 *  for a Gamemaster other than the one asking, so with such an account they time out. Pure. */
export function gmAccounts(users, list) {
  const allowed = String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...(users ?? [])].filter((u) => u?.role >= 4 && (allowed.includes(u.id) || allowed.includes(u.name))).map((u) => u.name);
}

/** Top-level documents the bridge will touch, with the keys it accepts. */
const ROOT_KEYS = {
  Actor: ["_id", "name", "type", "img", "folder", "system", "ownership", "sort", "items"],
  JournalEntry: ["_id", "name", "folder", "ownership", "sort", "pages", "categories"],
  Folder: ["_id", "name", "type", "folder", "color", "sorting", "sort"],
  Item: ["_id", "name", "type", "img", "folder", "system", "ownership", "sort"],
  RollTable: ["_id", "name", "img", "description", "formula", "replacement", "displayRoll", "folder", "sort", "ownership", "results"],
  Playlist: ["_id", "name", "description", "channel", "mode", "fade", "sorting", "seed", "folder", "sort", "ownership", "sounds"],
  Cards: ["_id", "name", "type", "img", "description", "width", "height", "rotation", "displayCount", "folder", "sort", "ownership", "cards"],
  // only a blank scene; its settings are changed by scene.update, here it can only be filed
  Scene: ["_id", "name", "folder", "width", "height", "sort", "navigation", "active", "grid", "levels", "initialLevel"],
};
const ROOT_UPDATE_KEYS = { Scene: ["_id", "folder", "sort"] };

/** Embedded documents: the parent's type, the parent's field, the accepted keys. No `playing`: audio is never started here. */
export const CHILDREN = {
  Item: { parent: "Actor", field: "items", keys: ["_id", "name", "type", "img", "system", "sort"] },
  JournalEntryPage: { parent: "JournalEntry", field: "pages", keys: ["_id", "name", "type", "text", "src", "image", "video", "title", "category", "system", "ownership", "sort"] },
  JournalEntryCategory: { parent: "JournalEntry", field: "categories", keys: ["_id", "name", "sort"] },
  TableResult: { parent: "RollTable", field: "results", keys: ["_id", "type", "name", "img", "description", "documentUuid", "weight", "range", "drawn"] },
  PlaylistSound: { parent: "Playlist", field: "sounds", keys: ["_id", "name", "description", "path", "channel", "repeat", "volume", "fade", "sort"] },
  Card: { parent: "Cards", field: "cards", keys: ["_id", "name", "type", "description", "suit", "value", "back", "faces", "face", "width", "height", "rotation", "sort"] },
};

export const FOLDER_TYPES = ["Actor", "JournalEntry", "Item", "RollTable", "Playlist", "Cards", "Scene", "Macro", "Compendium"];
/** Most documents one request may change or delete. */
export const MAX_BULK = 100;
/** Behavior types that run a script or a macro. */
export const CODE = /^execute(Script|Macro)$/;

/** A non-empty list of at most MAX_BULK things asked for, or a refusal. */
export const capped = (items, what, unit = "objects") => {
  if (!Array.isArray(items) || !items.length) fail(`give ${what}`);
  if (items.length > MAX_BULK) fail(`at most ${MAX_BULK} ${unit} in one request`);
  return items;
};

export function checkOp(op) {
  const child = Object.hasOwn(CHILDREN, op?.type) ? CHILDREN[op.type] : null;
  const root = Object.hasOwn(ROOT_KEYS, op?.type) ? ROOT_KEYS[op.type] : null;
  if (!root && !child) throw new Error(`the bridge does not write ${op?.type} documents`);
  if (!["create", "update", "delete"].includes(op.action)) throw new Error(`unknown action "${op.action}"`);
  if (op.parent ? op.parent.type !== child?.parent : !root) throw new Error(`${op.type} has the wrong parent`);
  if (!op.id) throw new Error("operation without an id");
  if (op.token !== undefined && !(op.type === "Actor" && op.action === "create")) throw new Error("token settings only go with a new actor");
  // a restore puts back values read from the real document, whatever keys it has
  if (op.action === "delete" || op.restore) return;
  const keys = op.parent ? child.keys : (op.action === "update" && ROOT_UPDATE_KEYS[op.type]) || root;
  const only = (data, allowed, what) => {
    for (const key of Object.keys(data ?? {})) {
      if (allowed.includes(key)) continue;
      const hint = what === "Scene" && op.action === "update" ? "; only folder and sort here, scene settings are changed with scene_set (scenes: [...] for several)" : `; accepted: ${allowed.filter((k) => k !== "_id").join(", ")}`;
      throw new Error(`${what}: "${key}" cannot be written${hint}`);
    }
  };
  only(op.data, keys, op.type);
  const active = activeMarkup(op.data);
  if (active) throw new Error(activeRefusal(op.type, active));
  // embedded documents given inside the parent's data obey the same rules
  for (const [type, rule] of Object.entries(CHILDREN)) {
    if (rule.parent !== op.type || op.data?.[rule.field] === undefined) continue;
    if (op.action !== "create" || !Array.isArray(op.data[rule.field])) throw new Error(`${op.type}: "${rule.field}" cannot be replaced as a whole`);
    for (const entry of op.data[rule.field]) only(entry, rule.keys, type);
  }
  if (op.action === "create" && !op.parent && !op.from && !op.data?.name) throw new Error(`${op.type}: a new document needs a name`);
  if (op.type === "Folder" && op.action === "create" && !FOLDER_TYPES.includes(op.data?.type)) {
    throw new Error(`only folders of ${FOLDER_TYPES.join(", ")}`);
  }
  if (op.type === "Scene") checkScene(op);
  if (op.activate !== undefined && !(op.type === "Scene" && op.action === "create")) throw new Error("only a new scene is activated here");
  if (op.action === "update" && op.data?.type !== undefined && op.type !== "TableResult") throw new Error("the document type cannot be changed");
}

/** A new scene may have one level with a background picture of this server. It is never written as active:
 *  activation is asked for with the operation's own `activate` flag, which is always confirmed. */
function checkScene(op) {
  if (op.data?.active) throw new Error("a scene is not activated here");
  const levels = op.data?.levels;
  if (levels === undefined) return;
  const only = (data, keys) => Object.keys(data ?? {}).every((k) => keys.includes(k));
  if (!Array.isArray(levels) || levels.length > 1 || levels.some((l) => !only(l, ["_id", "name", "background"]) || !only(l.background, ["src", "color"]))) {
    throw new Error("Scene: a new scene takes one level with a background (src, color)");
  }
  if (externalAddresses(levels).length) throw new Error("Scene: the background is a file of this server, not an address");
}

/** Would players notice this document (as stored) right away? `players` are the ids of non-GM users. */
export function playersSee(doc, players) {
  if (!doc) return false;
  if (doc.active || doc.playing || doc.sounds?.some?.((s) => s.playing)) return true;
  const owned = (o) => !!o && ((o.default ?? 0) >= 1 || players.some((id) => (o[id] ?? 0) >= 1));
  if (doc.navigation !== undefined) return !!doc.navigation && owned(doc.ownership); // a scene
  return owned(doc.ownership) || (doc.pages ?? []).some((p) => owned(p.ownership));
}

/** Does the request change or delete more than one existing top-level document? */
export function isBulk(ops) {
  const roots = new Set(ops.filter((o) => o.parent || o.action !== "create").map((o) => (o.parent ? `${o.parent.type}.${o.parent.id}` : `${o.type}.${o.id}`)));
  const created = ops.filter((o) => !o.parent && o.action === "create").map((o) => `${o.type}.${o.id}`);
  for (const key of created) roots.delete(key);
  return roots.size > 1;
}

const ADDRESS_KEY = /^(img|src|path|back|face|thumb|banner|icon)$/i;
const ADDRESS_LIKE = /^(img|src|path|back|face|thumb|banner|icon|href|url|uri|link|action|poster)$/i;
const ENTITIES = { colon: ":", sol: "/", bsol: "\\", tab: "", newline: "", quot: '"', apos: "'", amp: "&" };
export const unentity = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));?/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = parseInt(hex ?? dec, hex ? 16 : 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/** Addresses of other servers that a browser would call just by showing this data (images, media,
 *  frames, styles): text hidden from players could leave the machine in such an address. */
export function externalAddresses(value, key = "", out = new Set()) {
  if (typeof value === "string") {
    const text = unentity(value).replace(/[\t\r\n\0]/g, "").replace(/\\/g, "/");
    const add = (address) => { const a = String(address ?? "").replace(/^[\x00-\x20]+/, "").trim(); if (/^(https?:|\/\/)/i.test(a)) out.add(a); };
    if (ADDRESS_KEY.test(key.split(".").at(-1))) add(text);
    for (const m of text.matchAll(/\b(src|srcset|poster|background|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      const found = m[2] ?? m[3] ?? m[4];
      for (const part of m[1].toLowerCase() === "srcset" ? found.split(",") : [found]) add(part);
    }
    for (const m of text.matchAll(/(?:url\(|@import\s)\s*["']?\s*((?:https?:|\/\/)[^)"'\s;]*)/gi)) add(m[1]);
    for (const set of text.matchAll(/image-set\(([^;{}<>]*)/gi)) {
      for (const m of set[1].matchAll(/["']\s*((?:https?:|\/\/)[^"']*)/gi)) add(m[1]);
    }
    for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?((?:https?:|\/\/)[^)\s>]*)/g)) add(m[1]);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) externalAddresses(v, Array.isArray(value) ? key : k, out);
  }
  return [...out];
}

/** Markup that runs code in the browser of whoever shows the document (journal pages, biographies, descriptions):
 *  scripts, event handlers, script addresses, documents inside documents. Foundry does not clean HTML written
 *  through its API, so the bridge refuses it. Returns what was found, or null. Looks at every text in the value. */
const ACTIVE = [
  [/<\/?(script|object|embed|base|meta|link|form|applet|portal|template)\b/i, "a <$1> tag"],
  [/\b(?:srcdoc|formaction)\s*=/i, "a srcdoc or formaction attribute"],
  // only where an address stands (a value, a link target): "<h2>JavaScript: notes</h2>" is a heading
  [/(?:^|["'=(`]|\]:)\s*(?:javascript|vbscript|livescript)\s*:/i, "a javascript: address"],
  [/(?:href|src|action|data|poster|xlink:href|background|content)\s*=\s*["']?\s*data\s*:\s*(?:text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml)/i, "a data: document address"],
];
/** The attribute names of every tag in the text, read the way a browser's tokenizer reads them (names end at a space,
 *  "/", ">" or "="; quoted and unquoted values are skipped), so that "online=1" inside a value is not a handler. */
function handlerAttribute(text) {
  for (const tag of text.matchAll(/<[a-z][^\s\/>]*/gi)) {
    let i = tag.index + tag[0].length;
    for (;;) {
      while (i < text.length && /[\s\/]/.test(text[i])) i++;
      if (i >= text.length || text[i] === ">") break;
      let j = i + 1;
      while (j < text.length && !/[\s\/>=]/.test(text[j])) j++;
      const name = text.slice(i, j);
      i = j;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] !== "=") continue; // an attribute without a value runs nothing
      if (/^on[a-z]{2,}$/i.test(name)) return true;
      i++;
      while (i < text.length && /\s/.test(text[i])) i++;
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        const end = text.indexOf(quote, i + 1);
        i = end < 0 ? text.length : end + 1;
      } else {
        const from = i;
        while (i < text.length && !/[\s>]/.test(text[i])) i++;
        // "<img/src=x/onerror=1>": some parsers start the next attribute at the slash
        if (/\/on[a-z]{2,}\s*=/i.test(text.slice(from, i))) return true;
      }
    }
  }
  return false;
}

/** Entities as a browser reads them inside an address, except those that would make markup (they stay text). */
const decodeEntities = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));?/gi, (all, hex, dec, name) => {
  let ch = name ? ENTITIES[name.toLowerCase()] : undefined;
  if (!name) { const code = parseInt(hex ?? dec, hex ? 16 : 10); ch = code <= 0x10ffff ? String.fromCodePoint(code) : undefined; }
  return ch === undefined || /[<>&"']/.test(ch) ? all : ch;
});
/** The one refusal of active markup, for direct writes, extension requests and imported content alike. */
export const activeRefusal = (what, active) => `${what}: the data holds ${active}: scripts and event handlers are not written into documents (plain HTML such as <p>, <a href="path">, <img src="path">, <audio>, <video>, <iframe src> is fine)`;

export function activeMarkup(value, depth = 0, budget = { n: 0 }, key = "") {
  if (typeof value === "string") {
    if (!value.includes("<") && !/script\s*:|data\s*:/i.test(value)) return null;
    // read as a browser reads it: entities decoded, tabs and line breaks inside a word dropped
    const text = decodeEntities(value).replace(/[\t\r\n\0\u00ad\u200b-\u200f\u2060\ufeff]/g, "");
    // a text without markup is only an address when it is nothing but one
    if (!text.includes("<") && /\]\(\s*<?\s*(?:javascript|vbscript|livescript)\s*:|^\s*\[[^\]]*\]:\s*(?:javascript|vbscript|livescript)\s*:/im.test(text)) return "a Markdown link to a script address";
    // a sentence that starts with "JavaScript: ..." is not an address, unless it stands where an address does
    if (!text.includes("<")) {
      const lone = !/\s/.test(text.trim()) || ADDRESS_LIKE.test(key.split(".").at(-1));
      const script = /^\s*(?:javascript|vbscript|livescript)\s*:/i.test(text);
      const document = /^\s*data\s*:\s*(?:text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml)/i.test(text);
      return document || (script && lone) ? "a script or document address" : null;
    }
    for (const [pattern, what] of ACTIVE) {
      const m = pattern.exec(text);
      if (m) return what.replace("$1", (m[1] ?? "").toLowerCase());
    }
    // line breaks between a tag name and its attributes are spaces
    return handlerAttribute(decodeEntities(value).replace(/[\0\u00ad\u200b-\u200f\u2060\ufeff]/g, "")) ? "an event handler attribute" : null;
  }
  if (!value || typeof value !== "object") return null;
  if (depth > 40 || ++budget.n > 100_000) return "data nested too deeply or too large to check";
  for (const [k, v] of Array.isArray(value) ? value.map((x) => [key, x]) : Object.entries(value)) {
    const found = activeMarkup(v, depth + 1, budget, k);
    if (found) return found;
  }
  return null;
}

/** Why an update or deletion cannot be done safely, or null. `root` is the stored top-level document. */
export function unsafe(op, root) {
  if (!root || op.action === "create") return null;
  const child = op.parent ? root[CHILDREN[op.type]?.field]?.find((e) => e._id === op.id) : null;
  if (root.sounds && (op.parent?.type ?? op.type) === "Playlist") {
    const playing = op.parent ? child?.playing : root.playing || root.sounds.some((s) => s.playing);
    if (playing && (op.action === "delete" || op.data?.path !== undefined || op.data?.mode !== undefined)) {
      return `"${(child ?? root).name}" is playing: stop it in Foundry first (audio is not started or stopped from here)`;
    }
  }
  if (op.action !== "delete") return null;
  if ((op.parent?.type ?? op.type) === "Cards") {
    const away = (c) => c.drawn || (c.origin && c.origin !== root._id);
    if (op.parent ? child && away(child) : root.cards?.some(away)) {
      return `"${root.name}" has drawn or dealt cards: deleting would move cards between stacks and could not be undone. Recall them in Foundry first.`;
    }
  }
  if (op.type === "Scene" && !op.parent) {
    if (root.active) return `"${root.name}" is the active scene: activate another one first`;
    if (runsCode(root)) return `"${root.name}" has regions that run scripts or macros: delete it by hand in Foundry`;
  }
  return null;
}

/** A scene whose region behaviors run code: creating or deleting it would execute them. */
export const runsCode = (scene) => !!scene?.regions?.some((r) => r.behaviors?.some((b) => CODE.test(b.type)));

/* ---------- macros: code the Gamemaster has to be able to read in full before agreeing ---------- */

export const MACRO_TYPES = ["script", "chat"];
export const MAX_CODE = 20_000;
export const MAX_CODE_LINES = 600;
export const MAX_MACRO_NAME = 200;

// characters that are not seen, or that reorder what is seen (bidi controls); the emoji selector, the joiner of an emoji sequence and the Persian half-space stay
const UNSEEN = /(?<![\p{Extended_Pictographic}#*0-9])\uFE0F|(?![\t\n\uFE0F])(?!(?<=[\p{Extended_Pictographic}\uFE0F\u{1F3FB}-\u{1F3FF}])\u200D(?=\p{Extended_Pictographic}))(?!(?<=\p{Script=Arabic})\u200C(?=\p{Script=Arabic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/** One kind of line break, so that what is shown is what is stored and run. */
export const normalizeCode = (code) => code.replace(/\r\n?/g, "\n");

function unseen(text) {
  const hit = UNSEEN.exec(text);
  return hit ? `an invisible or text-reordering character (U+${hit[0].codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}, write it as an escape)` : null;
}

/** Why this code cannot be shown faithfully and in full, or null. */
export function codeProblem(code) {
  if (typeof code !== "string") return "the code must be text";
  if (code.length > MAX_CODE) return `the code is too long to show to the Gamemaster (${code.length} characters, at most ${MAX_CODE})`;
  const lines = code.split("\n").length;
  if (lines > MAX_CODE_LINES) return `the code is too long to show to the Gamemaster (${lines} lines, at most ${MAX_CODE_LINES})`;
  const why = unseen(code);
  return why && `the code holds ${why}`;
}

export function nameProblem(name) {
  if (typeof name !== "string" || !name.trim()) return "a macro needs a name";
  if (name.length > MAX_MACRO_NAME || /[\n\t]/.test(name)) return `a macro name is one line of at most ${MAX_MACRO_NAME} characters`;
  const why = unseen(name);
  return why && `the name holds ${why}`;
}


/** Turn {"a.b": 1} into {a: {b: 1}}, merging with nested keys. */
export function expand(data) {
  if (!isPlain(data)) return data;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    const parts = key.split(".");
    if (parts.some((p) => /^(__proto__|constructor|prototype)$/.test(p))) throw new Error(`key "${key}" is not allowed`);
    let node = out;
    for (const part of parts.slice(0, -1)) node = node[part] = isPlain(node[part]) ? node[part] : {};
    const last = parts.at(-1);
    const next = expand(value);
    node[last] = isPlain(node[last]) && isPlain(next) ? { ...node[last], ...next } : next;
  }
  return out;
}

const BAD_KEY = /^(-=|==)|^(__proto__|constructor|prototype)$/;

// Foundry clamps and rounds numbers without a word; refuse instead
function checkNumber(field, value, at) {
  const n = Number(value);
  if (typeof value === "object" || typeof value === "boolean" || value === "" || !Number.isFinite(n)) return [`${at} must be a number`];
  if (field.min !== undefined && field.min !== null && n < field.min) return [`${at} must be at least ${field.min}`];
  if (field.max !== undefined && field.max !== null && n > field.max) return [`${at} must be at most ${field.max}`];
  if (field.integer && !Number.isInteger(n)) return [`${at} must be a whole number`];
  return [];
}

/** Problems with system data that Foundry would silently drop or cast into something else.
 *  `fields` are DataModel schema fields ({name: field}), `kind(field)` names the field class. */
export function checkFields(fields, data, kind, path = "system") {
  const errors = [];
  if (!isPlain(data)) return [`${path} must be an object`];
  for (const [key, value] of Object.entries(data)) {
    const at = `${path}.${key}`;
    if (BAD_KEY.test(key)) errors.push(`${at}: operator keys are not allowed`);
    else if (!Object.hasOwn(fields, key)) errors.push(`${at}: no such field (known: ${Object.keys(fields).slice(0, 30).join(", ")})`);
    else {
      const field = fields[key];
      const type = kind(field);
      if (type === "SchemaField" || type === "EmbeddedDataField") errors.push(...checkFields(field.fields, value, kind, at));
      else if (value === null) continue;
      else if (type === "NumberField") errors.push(...checkNumber(field, value, at));
      else if (type === "BooleanField" && typeof value !== "boolean") errors.push(`${at} must be true or false`);
      else if (/^(String|HTML|FilePath|Color|DocumentId|DocumentUUID)Field$/.test(type) && typeof value === "object") errors.push(`${at} must be text`);
    }
  }
  return errors;
}

/** The same for systems without DataModels: compare with the template defaults (game.model). */
export function checkTemplate(template, data, path = "system") {
  const errors = [];
  if (!isPlain(data)) return [`${path} must be an object`];
  for (const [key, value] of Object.entries(data)) {
    const at = `${path}.${key}`;
    if (BAD_KEY.test(key)) errors.push(`${at}: operator keys are not allowed`);
    else if (!Object.hasOwn(template, key)) errors.push(`${at}: no such field (known: ${Object.keys(template).slice(0, 30).join(", ")})`);
    else if (isPlain(template[key]) && Object.keys(template[key]).length) errors.push(...checkTemplate(template[key], value, at));
    else if (typeof template[key] === "number" && value !== null && !Number.isFinite(Number(value))) errors.push(`${at} must be a number`);
    else if (typeof template[key] === "boolean" && typeof value !== "boolean") errors.push(`${at} must be true or false`);
  }
  return errors;
}
