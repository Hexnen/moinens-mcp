// Importing an Adventure from a compendium into the world, with Foundry's own Adventure#import.
// Same contract as packs.mjs: writes[kind](data, ctx) -> { result, undo }; with dryRun the plan only.
// The kinds start with pack_, so the "compendiums" area rules; every kind of document it would create or
// overwrite must also be switched on in the bridge window. Macros are code: they are left out (and said so)
// unless the "macros" area is on, and then every one is shown to the Gamemaster in full.
import * as view from "./dialog-view.mjs";
import { areaStates } from "./admin.mjs";
import { areaOfType } from "./areas.mjs";
import { codeProblem, nameProblem, normalizeCode, runsCode, MACRO_TYPES } from "./guard.mjs";
import { UNDO_CAP, assertDeletable, fingerprint } from "./packs.mjs";
import { t, list, ID } from "./util.mjs";
import { linkedResult } from "./macro-links.mjs";
import { contentLinks } from "./content-check.mjs";

export const reads = {};
export const writes = {};

/** The content fields of an Adventure document. */
export const FIELDS = ["actors", "combats", "items", "journal", "scenes", "tables", "macros", "cards", "playlists", "folders"];
const MAX_LISTED = 12;
const clone = (v) => foundry.utils.deepClone(v);
const cls = (type) => getDocumentClass(type);

function adventureOf(data) {
  const pack = game.packs.get(data.pack);
  if (!pack) throw new Error(`no compendium "${data.pack}"`);
  if (pack.documentName !== "Adventure") throw new Error(`"${data.pack}" is a compendium of ${pack.documentName}, not of Adventure`);
  return pack;
}

const areaOfDoc = (type, doc) => (type === "Folder" ? areaOfType(doc?.type) : areaOfType(type));

/** Make the import safe, in place. Returns what was left out. `macrosOn`: the macros area is switched on. */
function filter(importData, { macrosOn }) {
  const skipped = [];
  const skip = (type, name, why) => skipped.push({ type, name, why });
  for (const group of ["toCreate", "toUpdate"]) {
    const set = importData[group] ?? {};
    for (const [type, docs] of Object.entries(set)) {
      const kept = [];
      for (const doc of docs) {
        if (type === "Macro") {
          const problem = !macrosOn ? "macros are code and the macros area is switched off"
            : (codeProblem(normalizeCode(doc.command ?? "")) ?? nameProblem(doc.name) ?? (MACRO_TYPES.includes(doc.type) ? null : `a macro is "script" or "chat", not "${doc.type}"`));
          if (problem) { skip(type, doc.name, problem); continue; }
          doc.command = normalizeCode(doc.command ?? "");
          // like every macro made here: no player gets access
          if (group === "toCreate") doc.ownership = { default: 0 };
        } else if (type === "Scene") {
          if (runsCode(doc)) { skip(type, doc.name, "it has regions that run scripts or macros: import it by hand in Foundry"); continue; }
          // an existing scene that is overwritten keeps being the active one; a new one is never activated
          Object.assign(doc, { active: group === "toUpdate" ? !!game.scenes.get(doc._id)?.active : false, navigation: false });
        } else if (type === "Playlist") {
          doc.playing = false;
          doc.sounds = (doc.sounds ?? []).map((s) => ({ ...s, playing: false, pausedTime: null }));
        } else if (type === "Combat") {
          doc.active = false;
        }
        kept.push(doc);
      }
      if (kept.length) set[type] = kept; else delete set[type];
    }
  }
  importData.documentCount = Object.values(importData.toCreate ?? {}).concat(Object.values(importData.toUpdate ?? {})).reduce((n, docs) => n + docs.length, 0);
  return skipped;
}

/** The bridge areas of everything that would be created or overwritten. */
const areasNeeded = (creates, updates) => [...new Set([...Object.keys(creates), ...Object.keys(updates)]
  .flatMap((type) => [...(creates[type] ?? []), ...(updates[type] ?? [])].map((d) => areaOfDoc(type, d))))];

/** What the import would do, from the adventure as stored and the world as it is. */
async function plan(adventure, data) {
  const fields = data.fields?.length ? data.fields : [];
  const bad = fields.filter((f) => !FIELDS.includes(f));
  if (bad.length) throw new Error(`fields: ${bad.join(", ")} (known: ${FIELDS.join(", ")})`);
  const importData = await adventure.prepareImport({ importFields: fields });
  const states = areaStates();
  const skipped = filter(importData, { macrosOn: !!states.macros });
  const creates = importData.toCreate ?? {};
  const updates = importData.toUpdate ?? {};
  const types = [...new Set([...Object.keys(creates), ...Object.keys(updates)])];
  const areas = areasNeeded(creates, updates);
  return { importData, skipped, creates, updates, types, areas, off: areas.filter((a) => !states[a]) };
}

const names = (docs) => docs.map((d) => d.name).filter(Boolean);
const shortList = (docs) => {
  const n = names(docs);
  return n.slice(0, MAX_LISTED).join(", ") + (n.length > MAX_LISTED ? ` +${n.length - MAX_LISTED}` : "");
};

const summaryOf = (p) => ({
  create: Object.fromEntries(Object.entries(p.creates).map(([type, docs]) => [type, { count: docs.length, names: names(docs).slice(0, 30) }])),
  overwrite: Object.fromEntries(Object.entries(p.updates).map(([type, docs]) => [type, { count: docs.length, names: names(docs).slice(0, 30) }])),
  ...(p.skipped.length ? { skipped: p.skipped } : {}),
  areas: p.areas,
});

/** Everything the import writes as imported content ([{type, name, data}]), macros apart (code, shown in full), and
 *  the macros it creates (links to them work once imported: an adventure keeps its ids). */
const contentOf = (creates, updates) => [creates, updates].flatMap((set) => Object.entries(set).filter(([type]) => type !== "Macro")
  .flatMap(([type, docs]) => docs.map((d) => ({ type, name: d.name, data: d }))));
const macrosOf = (creates, updates) => [...(creates.Macro ?? []), ...(updates.Macro ?? [])];
/** Active markup refused, macro links checked (content-check.mjs); the dialog lists them apart. */
const checkContent = (data, creates, updates) => contentLinks(contentOf(creates, updates), { area: !data.dryRun, more: macrosOf(creates, updates) });
const linkIds = (links) => JSON.stringify(links.map((l) => [l.label, l.macro.uuid]));

/** The ids a plan stands for: the world must give the same plan after the dialog. */
const identity = (p) => JSON.stringify([p.creates, p.updates].map((set) => Object.entries(set).map(([type, docs]) => [type, docs.map((d) => d._id)])));

writes.pack_adventure = async (data, ctx) => {
  const pack = adventureOf(data);
  const adventure = await pack.getDocument(data.entry);
  if (!adventure) throw new Error(`no adventure "${data.entry}" in ${pack.collection}`);
  const p = await plan(adventure, data);
  const links = checkContent(data, p.creates, p.updates);
  const overwrites = Object.values(p.updates).reduce((n, docs) => n + docs.length, 0);
  const total = Object.values(p.creates).reduce((n, docs) => n + docs.length, 0) + overwrites;
  const preview = {
    adventure: adventure.name, pack: pack.collection, ...summaryOf(p),
    ...(overwrites && !data.overwrite ? { blocked: `${overwrites} existing documents of this world would be overwritten: nothing is imported unless overwrite is true` } : {}),
    ...(p.off.length ? { blockedAreas: `switched off in the bridge window: ${p.off.join(", ")}` } : {}),
    needsConfirmation: total > 0,
    ...linkedResult(links),
  };
  if (data.dryRun) return preview;
  if (!total) throw new Error("there is nothing to import (everything was left out or the fields are empty)");
  if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
  if (p.off.length) throw new Error(`the Gamemaster has switched off changes in this area: ${p.off.join(", ")} (Moinens MCP Bridge window in the module settings). Switch it on, or import only the fields of other areas (fields).`);
  if (overwrites && !data.overwrite) throw new Error(`${overwrites} existing documents of this world would be overwritten (${Object.entries(p.updates).map(([type, docs]) => `${type}: ${shortList(docs)}`).join("; ")}). Nothing was imported; pass overwrite: true to replace them.`);

  // what the overwritten documents are now, for undo
  const snapshots = Object.fromEntries(Object.entries(p.updates).map(([type, docs]) => [type, docs.flatMap((d) => game.collections.get(type)?.get(d._id)?.toObject() ?? [])]));
  const keep = JSON.stringify(snapshots).length <= UNDO_CAP;
  const seen = Object.entries(p.creates).some(([, docs]) => docs.some((d) => (d.ownership?.default ?? 0) >= 1));
  const rows = [
    ...(links.length ? [view.macroLinks(links)] : []),
    view.field(t("Adventure", "Przygoda"), `${adventure.name} (${pack.metadata.label})`),
    ...(overwrites ? [view.warning(t(`${overwrites} existing documents of this world are OVERWRITTEN.`, `${overwrites} istniejących dokumentów tego świata zostanie NADPISANYCH.`)), ...(keep ? [] : [view.warning(t("Too big to keep for undo: this cannot be undone.", "Za duże, żeby je zachować do cofnięcia: tego nie da się cofnąć."))])] : []),
    ...p.types.map((type) => view.group({
      kind: p.updates[type]?.length ? "edit" : "new", type, name: `${(p.creates[type]?.length ?? 0) + (p.updates[type]?.length ?? 0)} × ${view.typeName(type)}`,
      badge: p.updates[type]?.length ? t("Overwrite", "Nadpisanie") : t("New", "Nowe"),
      rows: [
        ...(p.creates[type]?.length ? [view.field(t("New", "Nowe"), shortList(p.creates[type]))] : []),
        ...(p.updates[type]?.length ? [view.field(t("Overwritten", "Nadpisane"), shortList(p.updates[type]))] : []),
        // code the Gamemaster has to be able to read in full
        ...((type === "Macro" ? [...(p.creates[type] ?? []), ...(p.updates[type] ?? [])] : []).flatMap((m) => [view.field(`${m.name} (${m.type})`, m.command)])),
      ],
    })),
    ...p.skipped.map((s) => view.warning(t(`Left out: ${s.type} "${s.name}" (${s.why})`, `Pominięte: ${s.type} „${s.name}” (${s.why})`))),
    view.note(t("Scenes are not activated and stay out of the navigation bar; playlists do not start.", "Sceny nie są aktywowane i nie trafiają na pasek nawigacji; playlisty się nie włączają.")),
  ];
  if (!await ctx.confirm(t("Claude wants to import an adventure from a compendium", "Claude chce zaimportować przygodę z kompendium"), rows, undefined, { players: seen, undo: keep, danger: overwrites > 0 })) {
    throw new Error("the import was not confirmed by the Gamemaster");
  }
  ctx.inTime();
  const shownIdentity = identity(p);
  let result;
  try {
    result = await adventure.import({
      dialog: false, importFields: data.fields?.length ? data.fields : [],
      // the same checks again on exactly the data Foundry is about to write
      preImport: [async (importData) => {
        const again = { importData, skipped: filter(importData, { macrosOn: !!areaStates().macros }), creates: importData.toCreate ?? {}, updates: importData.toUpdate ?? {} };
        const off = areasNeeded(again.creates, again.updates).filter((a) => !areaStates()[a]);
        if (off.length) throw new Error(`the Gamemaster has switched off changes in this area: ${off.join(", ")}, nothing was imported`);
        if (identity(again) !== shownIdentity) throw new Error("the world changed while the dialog was open, nothing was imported");
        if (!data.overwrite && Object.keys(again.updates).length) throw new Error("existing documents would be overwritten, nothing was imported");
        if (linkIds(checkContent(data, again.creates, again.updates)) !== linkIds(links)) throw new Error("the adventure's macro links changed while the dialog was open, nothing was imported");
        ctx.inTime();
      }],
    });
  } catch (e) {
    throw new Error(`${e.message}`);
  }
  const created = Object.fromEntries(Object.entries(result.created ?? {}).map(([type, docs]) => [type, list(docs)]).filter(([, docs]) => docs.length));
  const updated = Object.fromEntries(Object.entries(result.updated ?? {}).map(([type, docs]) => [type, list(docs)]).filter(([, docs]) => docs.length));
  const count = (o) => Object.values(o).reduce((n, docs) => n + docs.length, 0);
  if (!count(created) && !count(updated)) throw new Error("Foundry, the system or a module refused the import, nothing was imported");
  // overwritten documents that are too big to keep make the whole import unrecoverable
  const undo = overwrites && !keep ? null : {
    kind: "pack_adventure_undo",
    created: Object.fromEntries(Object.entries(created).map(([type, docs]) => [type, docs.map((d) => d.id)])),
    expect: Object.fromEntries(Object.entries(created).map(([type, docs]) => [type, Object.fromEntries(docs.map((d) => [d.id, fingerprint(d)]))])),
    ...(overwrites ? { snapshots } : {}), confirm: true,
  };
  return {
    result: {
      adventure: adventure.name, pack: pack.collection,
      created: Object.fromEntries(Object.entries(created).map(([type, docs]) => [type, docs.length])),
      ...(count(updated) ? { overwritten: Object.fromEntries(Object.entries(updated).map(([type, docs]) => [type, docs.length])) } : {}),
      ...(p.skipped.length ? { skipped: p.skipped } : {}),
      ...linkedResult(links),
      ...(overwrites && !keep ? { note: "the overwritten documents are too big to keep: this cannot be undone" } : {}),
    },
    undo,
  };
};

/** Reached only through "undo", with what this server recorded. */
writes.pack_adventure_undo = async (data, ctx) => {
  const created = data.created ?? {};
  const snapshots = data.snapshots ?? {};
  const types = Object.keys(created);
  const docs = (type) => (created[type] ?? []).flatMap((id) => game.collections.get(type)?.get(id) ?? []);
  const states = areaStates();
  const off = [...new Set([...types, ...Object.keys(snapshots)].map((type) => (type === "Folder" ? "documents" : areaOfType(type))))].filter((a) => !states[a]);
  if (off.length && !data.dryRun) throw new Error(`the Gamemaster has switched off changes in this area: ${off.join(", ")}`);
  const moved = [];
  for (const type of types) for (const d of docs(type)) if (!data.force && data.expect?.[type]?.[d.id] !== fingerprint(d)) moved.push(d.name);
  if (moved.length) throw new Error(`not undone, somebody changed it since: ${moved.slice(0, 10).join(", ")}. Pass force: true to delete anyway.`);
  for (const type of types.filter((x) => x !== "Folder")) await assertDeletable(type, docs(type));
  const restoring = Object.entries(snapshots).flatMap(([type, objs]) => objs.map((o) => ({ type, o })));
  const preview = { delete: Object.fromEntries(types.map((type) => [type, docs(type).map((d) => d.name)])), restore: restoring.map(({ type, o }) => `${type}: ${o.name}`) };
  if (data.dryRun) return preview;
  const rows = [
    ...types.flatMap((type) => docs(type).map((d) => view.removed(`${type}: ${d.name}`))),
    ...restoring.map(({ type, o }) => view.line(`${t("Restored", "Przywrócone")} ${type}: ${o.name}`)),
  ];
  if (!await ctx.confirm(t("UNDO: Claude wants to take back an adventure import", "COFNIĘCIE: Claude chce cofnąć import przygody"), rows, undefined, { danger: true, undo: false })) throw new Error("the change was not confirmed by the Gamemaster");
  ctx.inTime();
  for (const { type, o } of restoring) await cls(type).updateDocuments([clone(o)], { diff: false, recursive: false, noHook: true });
  // content first, folders last (and only those that are empty by then)
  for (const type of types.filter((x) => x !== "Folder")) await cls(type).deleteDocuments(docs(type).map((d) => d.id));
  const removed = [];
  for (const d of [...docs("Folder")].reverse()) {
    const inside = list(game.folders).some((f) => (f.folder?.id ?? f.folder) === d.id) || list(d.contents ?? []).length;
    if (inside) continue;
    await cls("Folder").deleteDocuments([d.id]);
    removed.push(d.name);
  }
  return { result: { deleted: Object.fromEntries(types.map((type) => [type, created[type].length])), restored: restoring.length, ...(removed.length ? { removedFolders: removed } : {}) }, undo: null };
};
