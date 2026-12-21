// The GM-client executor: document writes here; settings, scene settings, chat and combat in their own files.
import { isAllowed, checkOp, expand, CHILDREN, MAX_BULK, isBulk, playersSee, unsafe, runsCode, externalAddresses, activeRefusal } from "./guard.mjs";
import { assertSceneDeletable } from "./deletion.mjs";
import * as scenes from "./scenes.mjs";
import * as chat from "./chat.mjs";
import * as chatEdit from "./chat-edit.mjs";
import * as adventure from "./adventure.mjs";
import * as worldTime from "./time.mjs";
import * as combat from "./combat.mjs";
import * as combatMore from "./combat-more.mjs";
import * as packs from "./packs.mjs";
import * as admin from "./admin.mjs";
import * as actions from "./actions.mjs";
import * as macros from "./macros.mjs";
import * as placeables from "./placeables.mjs";
import * as table from "./table.mjs";
import * as play from "./play.mjs";
import * as rollRequest from "./roll-request.mjs";
import * as tokens from "./tokens.mjs";
import * as levels from "./levels.mjs";
import * as behaviors from "./behaviors.mjs";
import * as effects from "./effects.mjs";
import * as tokenActor from "./token-actor.mjs";
import * as consoleLog from "./console.mjs";
import * as sheet from "./sheet.mjs";
import * as view from "./dialog-view.mjs";
import { withMarkdown } from "./journal-markdown.mjs";
import { PROTOTYPE_KEYS, nest, tokenValues } from "./token-fields.mjs";
import { kind, checkSystem, checkSubtype } from "./system-check.mjs";
import { listSettings, planConfiguration, applyConfiguration, confirmConfiguration } from "./settings.mjs";
import { ID } from "./util.mjs";
import { newMacroLinks, scanContent } from "./macro-links.mjs";
import { packType, resolveMacro, checkMacroLinks, requestLinks, LINKS_IN_HANDLER_DIALOG } from "./content-check.mjs";

export const QUERY = `${ID}.call`;
const MAX_CONFIRM_MS = 45_000;

const docClass = (type) => getDocumentClass(type);

const COLLECTION = { Actor: "actors", Item: "items", JournalEntry: "journal", Folder: "folders", RollTable: "tables", Playlist: "playlists", Cards: "cards", Scene: "scenes", Macro: "macros", Compendium: "packs" };
const collectionOf = (type) => game[COLLECTION[type]];

function find(op, pending) {
  if (!op.parent) return collectionOf(op.type).get(op.id) ?? null;
  const parent = pending.get(op.parent.id) ?? collectionOf(op.parent.type).get(op.parent.id);
  if (!parent) throw new Error(`${op.parent.type}.${op.parent.id} does not exist`);
  return parent[CHILDREN[op.type].field].get(op.id) ?? null;
}

const parentOf = (op, pending) => {
  if (!op.parent) return null;
  return pending.get(op.parent.id) ?? collectionOf(op.parent.type).get(op.parent.id);
};

/** Items taken from a compendium or the world (actor_import, actor_items add with "from"). */
async function resolveFrom(op) {
  if (!op.from) return op;
  if (op.duplicate) return duplicate(op);
  const source = await fromUuid(op.from);
  if (!source || source.documentName !== op.type) throw new Error(`no ${op.type} at "${op.from}"`);
  const collection = op.type === "Actor" ? game.actors : game.items;
  const data = collection.fromCompendium(source, { clearFolder: true });
  delete data._id;
  const overrides = expand(op.data ?? {});
  if (overrides.system) checkSystem(op.type, source.type, overrides.system);
  // a compendium entry is new to the world: its text obeys the rules of text written here (active markup, macro links)
  const imported = source.pack ? { imported: op.from } : {};
  return { ...op, from: undefined, restore: true, ...imported, data: foundry.utils.mergeObject(data, { ...overrides, _id: op.id }) };
}

/** actor_create/actor_import with token settings: checked like prototype_token_change, stored with the actor. */
async function withToken(op) {
  for (const key of Object.keys(op.token)) {
    if (!PROTOTYPE_KEYS.includes(key)) throw new Error(`"${key}" cannot be set on a prototype token (known: ${PROTOTYPE_KEYS.join(", ")})`);
  }
  const base = op.data.prototypeToken ?? {};
  const values = await tokenValues(op.token, base, { prototype: true });
  const prototypeToken = foundry.utils.mergeObject(foundry.utils.deepClone(base), nest(values), { inplace: false });
  return { ...op, token: undefined, data: { ...op.data, prototypeToken } };
}

/** A full copy of a world document. Nothing in it starts by itself: no active or listed scene, no playing audio. */
async function duplicate(op) {
  const source = collectionOf(op.type).get(op.from.split(".")[1]);
  if (!source || op.from !== `${op.type}.${source.id}`) throw new Error(`no ${op.type} at "${op.from}"`);
  const data = source.toObject();
  delete data._id;
  delete data._stats;
  if (op.type === "Scene") {
    if (runsCode(data)) throw new Error(`"${data.name}" has regions that run scripts or macros: duplicate it by hand in Foundry`);
    Object.assign(data, { active: false, navigation: false });
  }
  if (op.type === "Playlist") {
    data.playing = false;
    for (const sound of data.sounds) Object.assign(sound, { playing: false, pausedTime: null });
  }
  for (const key of Object.keys(op.data ?? {})) {
    if (!["_id", "name", "folder"].includes(key)) throw new Error(`a copy only takes a name and a folder, not "${key}"`);
  }
  return { ...op, from: undefined, duplicate: undefined, copyOf: source.name, restore: true, data: { ...data, ...op.data, _id: op.id } };
}

/** What cannot be seen from the documents alone: deleting a scene also deletes its combats and explored fog. */
async function checkDeletion(op, doc, deleted) {
  if (op.type === "Scene" && !op.parent) await assertSceneDeletable({ id: op.id, name: doc.name });
  if (op.type === "Folder" && op.emptyOnly) {
    const held = folderContents(doc, deleted);
    if (held.documents || held.folders) throw new Error(`folder "${doc.name}" is not empty (${held.documents} documents, ${held.folders} subfolders)`);
  }
}

function folderContents(folder, deleted = new Set()) {
  const left = (collection) => [...collection].filter((d) => (d.folder?.id ?? d.folder) === folder.id && !deleted.has(d.id)).length;
  return { documents: left(collectionOf(folder.type)), folders: left(game.folders) };
}

/** Throws before anything is written. Returns the ops with compendium sources filled in. */
async function prepare(ops) {
  const prepared = [];
  const pending = new Map(); // documents created earlier in this same request
  const deleted = new Set(ops.filter((o) => o.action === "delete").map((o) => o.id));
  if (new Set(ops.map((o) => (o.parent ? o.parent.id : o.id))).size > MAX_BULK * 2) throw new Error(`too many documents in one request (at most ${MAX_BULK})`);
  for (const raw of ops) {
    checkOp(raw);
    let op = withMarkdown(await resolveFrom(raw));
    const scanned = op.imported ? scanContent([{ type: op.type, name: op.data?.name ?? op.id, data: op.data }]) : null;
    if (scanned?.active) throw new Error(activeRefusal(`${op.type} "${scanned.active.name}" from ${op.imported}`, scanned.active.what));
    if (op.token) op = await withToken(op);
    // the server chose the id: it is how it finds the document again (and Item data given for undo already has it)
    if (op.action === "create") op.data = { ...op.data, _id: op.id };
    const doc = find(op, pending);
    const data = foundry.utils.deepClone(op.data ?? {});
    if (op.action === "create") {
      if (doc) throw new Error(`${op.type}.${op.id} already exists`);
      const cls = docClass(op.type);
      // a restored playlist never starts to play
      if (op.type === "Playlist" && op.restore && data.playing) data.playing = op.data.playing = false;
      if (!op.restore && (op.type === "Actor" || op.type === "Item")) {
        checkSubtype(op.type, data.type);
        checkSystem(op.type, data.type, data.system);
        for (const item of data.items ?? []) {
          checkSubtype("Item", item.type);
          checkSystem("Item", item.type, item.system);
        }
      }
      // strict: invalid values throw instead of being replaced by defaults
      const temporary = new cls(foundry.utils.deepClone(data), { parent: parentOf(op, pending), strict: true });
      pending.set(op.id, temporary);
    } else {
      if (!doc) throw new Error(`${op.type}.${op.id} does not exist`);
      const root = op.parent ? parentOf(op, pending) : doc;
      const why = unsafe(op, root?.toObject?.());
      if (why) throw new Error(why);
      if (op.action === "delete") await checkDeletion(op, doc, deleted);
      if (op.action === "update") {
        if (!op.restore && (op.type === "Actor" || op.type === "Item")) checkSystem(op.type, doc.type, data.system);
        const clone = doc.clone({}, { keepId: true });
        clone.updateSource(data, { fallback: false, recursive: !op.replace });
      }
    }
    prepared.push(op);
  }
  return prepared;
}

async function apply(op) {
  const none = new Map();
  if (op.action === "create") {
    const made = op.parent
      ? (await parentOf(op, none).createEmbeddedDocuments(op.type, [op.data], { keepId: true }))[0]
      : await docClass(op.type).create(op.data, { keepId: true });
    if (!made) throw new Error(`Foundry or the system refused to create ${op.type} "${op.data.name}"`);
    // activation as the scene menu does it: one active scene, its playlist started
    if (op.activate) await made.activate();
    return;
  }
  const doc = find(op, none);
  if (!doc) throw new Error(`${op.type}.${op.id} does not exist`);
  if (op.action === "delete") await doc.delete();
  else await doc.update(foundry.utils.deepClone(op.data), op.replace ? { recursive: false, diff: false } : {});
}

/** Links a request adds that RUN a macro when clicked (scripts/macro-links.mjs), resolved in this world. Both the ops
 *  as asked and as prepared (Markdown turned into HTML, compendium entries read in) are read. They make the request
 *  one the Gamemaster has to agree to. */
function macroLinksOf(asked, prepared, { area = true } = {}) {
  const stored = (op) => (op.parent ? collectionOf(op.parent.type)?.get(op.parent.id) : collectionOf(op.type)?.get(op.id))?.toObject?.() ?? null;
  const found = [asked, prepared].flatMap((ops) => newMacroLinks(ops, { packType, stored, resolve: (link) => resolveMacro(link) }));
  return checkMacroLinks(found, { area });
}

/** Which requests the Gamemaster has to agree to, whatever the server says. */
function needsConfirmation(ops) {
  if (ops.some((o) => o.action === "delete" || o.activate) || isBulk(ops)) return true;
  const players = [...game.users].filter((u) => !u.isGM).map((u) => u.id);
  const none = new Map();
  return ops.some((op) => {
    const type = op.parent?.type ?? op.type;
    if (!["Item", "RollTable", "Playlist", "Cards", "Scene"].includes(type)) return false;
    if (op.parent) return playersSee(collectionOf(type).get(op.parent.id)?.toObject(), players);
    const doc = op.action === "create" ? null : find(op, none);
    return playersSee(doc?.toObject(), players)
      || (op.action !== "delete" && playersSee(foundry.utils.mergeObject(doc?.toObject() ?? {}, expand(op.data ?? {}), { inplace: false }), players));
  });
}

/** One block per document with everything that happens to it, values in full; and what the headline needs. */
function changeRows(ops) {
  const none = new Map();
  const pl = game.i18n.lang === "pl";
  const made = new Map(ops.filter((o) => !o.parent && o.action === "create").map((o) => [o.id, o]));
  const flat = (data, path, out) => {
    for (const [key, value] of Object.entries(data)) {
      const at = path ? `${path}.${key}` : key;
      if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length) flat(value, at, out);
      else out.push([at, value]);
    }
    return out;
  };
  const users = [...(game.users ?? [])];
  const players = users.filter((u) => !u.isGM).map((u) => u.id);
  // "ownership.<id>: 0 -> 2" says nothing to a person: name who and what
  const LEVEL = pl ? ["brak", "ograniczony", "obserwator", "właściciel"] : ["none", "limited", "observer", "owner"];
  const level = (v) => (v === undefined || v === null || v === -1 ? (pl ? "domyślne" : "default") : LEVEL[v] ?? v);
  const who = (id) => (id === "default" ? (pl ? "wszyscy gracze" : "all players") : users.find((u) => u.id === id)?.name ?? id);
  // an id of another document is shown with its name
  const LINKS = { folder: "folders", playlist: "playlists", journal: "journal" };
  const named = (path, v) => {
    const found = typeof v === "string" ? game[LINKS[path.split(".").pop()]]?.get?.(v) : null;
    return found ? view.value(found.name) : view.value(v);
  };
  let playersAffected = false;
  const warnings = (op, doc) => {
    const type = op.parent?.type ?? op.type;
    const root = op.parent ? collectionOf(type).get(op.parent.id) : doc;
    const before = root?.toObject?.();
    const after = op.parent || op.action === "delete" ? null : foundry.utils.mergeObject(before ?? {}, expand(op.data ?? {}), { inplace: false });
    let out = "";
    if (players.length && type !== "Folder" && (playersSee(before, players) || playersSee(after, players))) {
      playersAffected = true;
      groups.get(`${type}.${op.parent?.id ?? op.id}`).seen = true;
    }
    const known = new Set(externalAddresses(doc?.toObject?.()));
    const fresh = externalAddresses(op.data).filter((a) => !known.has(a));
    if (fresh.length) {
      out += `<p class="mm-warn"><strong>⚠ ${pl ? "Adres obcego serwera, przeglądarka połączy się z nim przy wyświetleniu" : "Address of another server, browsers call it when this is shown"}: ${fresh.map(view.esc).join(", ")}</strong></p>`;
    }
    return out;
  };
  /** What disappears together with a deleted document. */
  const goesWith = (doc) => {
    const data = doc.toObject?.() ?? {};
    return ["items", "pages", "categories", "effects", "results", "sounds", "cards", "levels", "tokens", "walls", "lights", "tiles", "notes", "drawings", "regions", "templates"].flatMap((key) => {
      if (!Array.isArray(data[key]) || !data[key].length) return [];
      // walls and lights have no names: the count says it, their ids would not
      const names = data[key].map((d) => d.name || d.text).filter(Boolean);
      return [view.removed(`${view.fieldLabel(key)} (${data[key].length})${names.length ? `: ${names.join(", ")}` : ""}`)];
    });
  };

  const groups = new Map();
  for (const op of ops) {
    const doc = op.action === "create" ? null : find(op, none);
    if (op.action !== "create" && !doc) throw new Error(`${op.type}.${op.id} does not exist`);
    const id = op.parent?.id ?? op.id;
    const type = op.parent?.type ?? op.type;
    let group = groups.get(`${type}.${id}`);
    if (!group) {
      const root = op.parent ? collectionOf(type).get(id) : doc;
      const data = op.parent ? made.get(id)?.data : op.data;
      group = {
        kind: "edit", type, name: root?.name ?? data?.name ?? id, img: root?.thumb ?? root?.img,
        head: "", rows: [], tech: [`${type}.${id}`],
      };
      groups.set(`${type}.${id}`, group);
    }
    if (!op.parent && op.action !== "update") group.kind = op.action === "create" ? "new" : "delete";

    const rows = [];
    let extra = "";
    if (op.action === "delete") {
      const held = op.type === "Folder" && !op.parent ? folderContents(doc, new Set(ops.map((o) => o.id))) : null;
      if (held && (held.documents || held.folders)) {
        rows.push(view.note(pl ? `Zawartość przejdzie poziom wyżej: ${held.documents} dok., ${held.folders} folderów` : `Contents move up: ${held.documents} documents, ${held.folders} folders`));
      }
      rows.push(...goesWith(doc));
    } else if (op.copyOf !== undefined) {
      rows.push(view.note(pl ? `Kopia „${op.copyOf}”` : `Copy of "${op.copyOf}"`));
      if (op.data?.folder) rows.push(view.field(view.fieldLabel("folder", op.type), game.folders.get(op.data.folder)?.name ?? made.get(op.data.folder)?.data?.name ?? op.data.folder));
    } else {
      const old = doc?.toObject();
      const subtype = doc?.type ?? op.data?.type;
      if (op.replace) rows.push(view.note(pl ? "Cała zawartość zostaje zastąpiona: pola spoza tej listy wracają do domyślnych." : "The whole content is replaced: fields not listed go back to their defaults."));
      for (const [path, next] of flat(expand(op.data ?? {}), "", [])) {
        // the name of something new is the title of its block
        if (path === "_id" || (!old && !op.parent && path === "name")) continue;
        const owner = /^ownership\.([^.]+)$/.exec(path)?.[1];
        const shown = (v) => (owner ? view.value(level(v)) : named(path, v));
        const label = owner ? `${pl ? "Uprawnienia" : "Permission"}: ${who(owner)}` : view.fieldLabel(path, op.type, subtype);
        rows.push(view.changeHtml(label, old ? shown(foundry.utils.getProperty(old, path)) : null, shown(next)));
        group.tech.push(`${op.parent ? `${op.type}.${op.id}: ` : ""}${path}`);
      }
    }
    if (op.activate) {
      extra = `<p class="mm-warn"><strong>${pl ? "Scena zostanie aktywowana: wszyscy gracze zostaną na nią przeniesieni. Teraz aktywna" : "The scene is activated: all players are moved to it. Active now"}: ${view.esc(game.scenes.active?.name ?? "—")}</strong></p>`;
      playersAffected ||= players.length > 0;
    }
    const head = warnings(op, doc) + extra;
    if (!op.parent) {
      group.head += head;
      group.rows.push(...rows);
    } else {
      const tag = { create: ["add", pl ? "Dodane" : "Added"], update: ["field", pl ? "Zmiana w" : "Change in"], delete: ["remove", pl ? "Usuwane" : "Removed"] }[op.action];
      const name = doc?.name ?? op.data?.name ?? op.id;
      group.rows.push(`<li class="mm-${tag[0]}"><span class="mm-tag">${tag[1]}</span> ${view.esc(view.typeName(op.type))}: <strong>${view.esc(name)}</strong>${head}${rows.length ? `<ul>${rows.join("")}</ul>` : ""}</li>`);
    }
  }
  const list = [...groups.values()];
  // one marker in the headline says it for all; a block only says it when others are not seen
  const quiet = list.every((g) => g.seen);
  return { rows: list.map((g) => view.group({ ...g, quiet })), names: list.map((g) => g.name), kinds: new Set(list.map((g) => g.kind)), players: playersAffected };
}

async function confirmChanges(ops, user, ms, links = []) {
  const pl = game.i18n.lang === "pl";
  const onlyDeletes = ops.every((o) => o.action === "delete");
  const { rows, names, kinds, players } = changeRows(ops);
  // what a click will run stands first, apart from the document blocks
  if (links.length) rows.unshift(view.macroLinks(links));
  const kind = kinds.size === 1 ? [...kinds][0] : null;
  const verb = kind === "delete" ? (pl ? "usunąć" : "delete") : kind === "new" ? (pl ? "utworzyć" : "create") : pl ? "zmienić" : "change";
  const what = names.length > 4 ? (pl ? `dokumentów: ${names.length}` : `${names.length} documents`) : names.join(", ");
  return view.ask({
    title: onlyDeletes ? game.i18n.localize("MOINENSMCP.Confirm.Title") : pl ? "Potwierdź zmiany" : "Confirm changes",
    headline: `${pl ? "Claude chce" : "Claude wants to"} ${verb}: ${what}${ops.some((o) => o.activate) ? (pl ? " (i aktywować scenę)" : " (and activate the scene)") : ""}`,
    rows, by: user.name, players, ms,
    // the server keeps what was there before and can put it back
    undo: true,
    danger: ops.some((o) => o.action === "delete"),
    yes: onlyDeletes ? "delete" : undefined,
  });
}

function describe(type, subtype) {
  const types = game.documentTypes[type] ?? [];
  const typed = ["Actor", "Item"].includes(type);
  if (typed && !subtype) return { type, subtypes: types.filter((t) => t !== "base") };
  if (subtype && !types.includes(subtype)) throw new Error(`no ${type} type "${subtype}"`);
  const out = [];
  const walk = (fields, path) => {
    for (const [name, field] of Object.entries(fields)) {
      const at = path ? `${path}.${name}` : name;
      const k = kind(field);
      if (k === "SchemaField" || k === "EmbeddedDataField") { walk(field.fields, at); continue; }
      const entry = { path: at, type: k };
      if (field.required) entry.required = true;
      if (field.nullable) entry.nullable = true;
      if (typeof field.initial !== "function" && field.initial !== undefined && field.initial !== "") entry.initial = field.initial;
      const choices = typeof field.choices === "function" ? field.choices() : field.choices;
      if (choices) entry.choices = Array.isArray(choices) ? choices : Object.keys(choices);
      for (const bound of ["min", "max"]) if (field[bound] !== undefined) entry[bound] = field[bound];
      out.push(entry);
    }
  };
  const model = typed ? CONFIG[type].dataModels?.[subtype] : CONFIG[type]?.dataModels?.[subtype];
  if (model) walk(model.schema.fields, "system");
  else if (typed) return { type, subtype, source: "template", defaults: game.model[type][subtype] };
  else walk(docClass(type).schema.fields, "");
  return { type, subtype, source: "model", fields: out };
}

const EXTENSIONS = [scenes, chat, combat, combatMore, packs, admin, actions, macros, placeables, table, play, rollRequest, tokens, levels, behaviors, effects, tokenActor, consoleLog, sheet, chatEdit, adventure, worldTime];
const extension = (table, kind) => EXTENSIONS.map((e) => e[table]).find((t) => Object.hasOwn(t, kind))?.[kind];

/** The window of every other request. `meta`: headline flags, see view() in dialog-view.mjs. */
const confirmDialog = (title, rows, ms, meta) => view.ask({ headline: title, rows, ...meta, ms });

export function createBridge(page) {
  const seen = new Map();   // requestId -> result, so a repeated request never writes twice
  const approved = new Map(); // requestId -> the exact ops whose deletions the Gamemaster agreed to
  let queue = Promise.resolve();

  // never write once the asker has given up: it would report "not done" for something that then happens
  const inTime = (deadline) => {
    if (Date.now() > deadline) throw new Error("the request waited too long and was not applied");
  };

  const editsOn = () => {
    if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
  };

  async function confirm(data, user) {
    editsOn();
    admin.assertAllowed(data); // switched off while this waited in the queue: ask nothing
    const asked = JSON.stringify(data.ops); // before prepare, which fills in the ops
    const ops = await prepare(data.ops ?? []);
    const links = macroLinksOf(data.ops ?? [], ops);
    const ms = Math.min(Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS);
    if (!await confirmChanges(ops, user, ms, links)) {
      throw new Error(`${ops.some((o) => o.action === "delete") ? "deletion" : "the change"} was not confirmed by the Gamemaster`);
    }
    approved.set(data.requestId, asked);
    return { confirmed: true };
  }

  async function write(data, user, deadline) {
    editsOn();
    const asked = JSON.stringify(data.ops);
    const ops = await prepare(data.ops ?? []);
    const links = macroLinksOf(data.ops ?? [], ops, { area: !data.dryRun });
    if (data.dryRun) return { ops };
    if (needsConfirmation(ops) || links.length) {
      if (approved.get(data.requestId) !== asked) throw new Error(`${ops.some((o) => o.action === "delete") ? "deletion" : "the change"} was not confirmed by the Gamemaster`);
      approved.delete(data.requestId);
    }
    inTime(deadline);
    // a folder deleted on the way no longer says which documents it held: note that before writing
    const checked = { ...data, ops: ops.map((op) => (op.type === "Folder" && !op.data?.type
      ? { ...op, data: { ...op.data, type: game.folders.get(op.id)?.type } } : op)) };
    admin.assertAllowed(checked);
    let done = 0;
    try {
      // the emergency stop also ends a request that is already being written
      for (const op of ops) { admin.assertAllowed(checked); await apply(op); done++; }
    } catch (e) {
      throw new Error(`${e.message} (${done} of ${ops.length} operations were applied)`);
    }
    return { done };
  }

  /** Settings and modules: every real change is shown to the Gamemaster first. */
  async function configure(data, user, deadline) {
    editsOn();
    const plan = planConfiguration(data);
    if (data.dryRun || !(plan.changes.length || plan.enabled.length || plan.disabled.length)) return plan;
    const ms = Math.min(Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS);
    if (!await confirmConfiguration(plan, user, ms)) throw new Error("the change was not confirmed by the Gamemaster");
    inTime(deadline);
    admin.assertAllowed(data);
    editsOn();
    // the world may have moved while the dialog was open: apply only what was shown
    const now = planConfiguration(data);
    if (JSON.stringify(now) !== JSON.stringify(plan)) throw new Error("the settings changed while the dialog was open, nothing was applied");
    await applyConfiguration(plan, () => { admin.assertAllowed(data); editsOn(); });
    return plan;
  }

  /** What a handler gets. `links`: macro links the request adds that the Gamemaster has not seen yet. The handler's
   *  own dialog (confirm) shows them as a section of its own and, approved, they are seen; until then inTime(),
   *  which handlers pass before writing, refuses with `linksUnconfirmed`, so nothing is written. */
  const context = (data, user, deadline, links = []) => {
    let pending = links;
    return {
      user,
      remaining: () => deadline - Date.now(),
      inTime: () => {
        inTime(deadline);
        admin.assertAllowed(data);
        if (pending.length) throw Object.assign(new Error("the links that run a macro were not confirmed by the Gamemaster, nothing was written"), { linksUnconfirmed: true });
      },
      confirm: async (title, rows, ms, meta) => {
        const shown = pending;
        const ok = await confirmDialog(title, shown.length ? [view.macroLinks(shown), ...rows] : rows, Math.min(Number(ms) || Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS), { by: user?.name, ...meta });
        if (ok) pending = [];
        return ok;
      },
    };
  };

  /** An extension request. One that adds macro links is never written before the Gamemaster has seen them: in the
   *  handler's own dialog for the kinds in LINKS_IN_HANDLER_DIALOG (one window), else (or when that handler had no
   *  reason to ask and stopped at inTime) in a dialog of their own, after which the handler runs. */
  async function extensionWrite(data, user, deadline, handler) {
    editsOn();
    const links = await requestLinks(data);
    if (data.dryRun) return handler(data, context(data, user, deadline));
    context(data, user, deadline).inTime(); // the stop or an area may have been switched off while this waited in the queue
    if (links.length && LINKS_IN_HANDLER_DIALOG.has(data.kind)) {
      try {
        return await handler(data, context(data, user, deadline, links));
      } catch (e) {
        if (!e?.linksUnconfirmed) throw e;
      }
    }
    if (links.length) {
      await confirmRequestLinks(data, user, links);
      context(data, user, deadline).inTime();
    }
    return handler(data, context(data, user, deadline));
  }

  /** The dialog of its own for the macro links a request adds, with the fields of the request that hold them. */
  async function confirmRequestLinks(data, user, links) {
    const fields = [];
    const walk = (value, path) => {
      if (typeof value === "string") { if (links.some((l) => value.includes(l.link) || value.includes(l.label))) fields.push(view.field(path || data.kind, value)); }
      else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k);
    };
    walk(Object.fromEntries(Object.entries(data).filter(([k]) => !["kind", "requestId", "confirmMs", "restores", "dryRun", "linkTargets"].includes(k))), "");
    const pl = game.i18n.lang === "pl";
    const ok = await confirmDialog(`${pl ? "Claude chce zapisać tekst z linkami, które uruchamiają makro" : "Claude wants to write text with links that run a macro"} (${data.kind})`,
      [view.macroLinks(links), ...fields.slice(0, 20)], Math.min(Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS), { by: user?.name });
    if (!ok) throw new Error("the change was not confirmed by the Gamemaster");
  }

  return async function bridge(data, { user, timeout } = {}) {
    const deadline = Date.now() + (Number(timeout) || 30_000) - 1000;
    await page.silentUnlessActing(timeout);
    if (!game.user.isGM) throw new Error("the bridge only runs in a Gamemaster's browser");
    if (!isAllowed(user, game.settings.get(ID, "allowedAccounts"))) {
      throw new Error("this account may not use the MCP bridge (module setting \"allowed accounts\")");
    }
    if (data?.kind === "ping") {
      // features: raised when known requests take something an older bridge would silently drop
      return { version: game.modules.get(ID).version, features: 1, allowEdits: game.settings.get(ID, "allowEdits"), gm: game.user.name };
    }
    if (data?.kind === "schema") return describe(data.type, data.subtype);
    if (data?.kind === "settings") return listSettings(data, (module) => admin.moduleAllowed(module, "read"));
    const read = extension("reads", data?.kind);
    if (read) return read(data, context(data, user, deadline));
    const extra = extension("writes", data?.kind);
    if (!(extra || ["write", "confirm", "configure"].includes(data?.kind)) || !data.requestId) throw new Error("unknown request");
    // writing twice is worse than not writing: check again right before
    if (!await page.confirm()) return new Promise(() => {});
    const key = `${data.requestId}:${data.kind}${data.dryRun ? ":dry" : ""}`;
    if (!seen.has(key)) {
      const run = { confirm: () => confirm(data, user), write: () => write(data, user, deadline), configure: () => configure(data, user, deadline) }[data.kind];
      const result = queue.then(run ?? (() => extensionWrite(data, user, deadline, extra)));
      queue = result.catch(() => {});
      seen.set(key, result);
      if (seen.size > 200) seen.delete(seen.keys().next().value);
    }
    return seen.get(key);
  };
}
