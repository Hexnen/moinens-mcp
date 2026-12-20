// Scene settings in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.

import { fileExists, localPath } from "./files.mjs";
import { matchDocs } from "./match.mjs";
import * as view from "./dialog-view.mjs";

const ID = "moinens-mcp";

const under = (prefix, keys) => keys.split(" ").map((k) => `${prefix}.${k}`);

/** Scene fields that may be written: what the scene configuration window edits. */
export const SCENE_FIELDS = [
  ..."name navigation navName navOrder folder sort width height padding shiftX shiftY initialLevel tokenVision playlist playlistSound journal journalEntryPage weather thumb".split(" "),
  "ownership.default",
  ...under("initial", "x y scale"),
  ...under("grid", "type size style thickness color alpha distance units"),
  "fog.mode", "fog.colors.explored", "fog.colors.unexplored",
  ...under("environment", "darknessLevel darknessLock cycle"),
  ...under("environment.globalLight", "enabled alpha bright color coloration luminosity saturation contrast shadows darkness.min darkness.max"),
  ...under("environment.base", "hue intensity luminosity saturation shadows"),
  ...under("environment.dark", "hue intensity luminosity saturation shadows"),
  ...under("transition", "type duration activeOnly"),
];

/** Fields of a scene level (background, foreground, fog image), written as "level.<path>". */
export const LEVEL_FIELDS = [
  "name", "sort", "elevation.bottom", "elevation.top", "visibility.levels",
  ...under("background", "src color tint alphaThreshold"),
  ...under("foreground", "src tint alphaThreshold"),
  ...under("fog", "src tint"),
  ...under("textures", "anchorX anchorY offsetX offsetY fit scaleX scaleY rotation"),
];

const REFERENCES = ["folder", "playlist", "playlistSound", "journal", "journalEntryPage", "initialLevel", "transition.type"];
const GEOMETRY = ["width", "height", "padding", "shiftX", "shiftY", "grid.type", "grid.size", "grid.distance"];
const CONTENT = ["tokens", "walls", "lights", "sounds", "tiles", "notes", "drawings", "regions"];
const BAD_KEY = /^(-=|==)|^(__proto__|constructor|prototype)?$/;
// the same names the server's filter treats as credentials
const SECRET_KEY = /(^|[._-])(pass(word|wd|phrase)?|pwd)$|password|api[_-]?key|(client|api|app)[_-]?secret|secret[_-]?key|(access|auth|bearer|refresh|api|bot|session)[_-]?token|^authorization$|^cookie$|credential|private[_-]?key|webhook/i;

const PL = () => game.i18n.lang === "pl";
const L = (pl, en) => (PL() ? pl : en);

const get = (source, path) => path.split(".").reduce((node, k) => node?.[k], source);
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const json = (v) => JSON.stringify(v ?? null);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const equal = (a, b) => (typeof a === "string" && typeof b === "string" && a[0] === "#" ? a.toLowerCase() === b.toLowerCase() : json(sorted(a)) === json(sorted(b)));

const contentCount = (scene) => CONTENT.reduce((n, c) => n + (scene[c]?.size ?? 0), 0);
const levels = (scene) => [...scene.levels.values()];

function named(collection, ref, what) {
  const byId = collection.get(ref);
  if (byId) return byId;
  const hits = matchDocs([...collection.values()], ref);
  if (hits.length !== 1) throw new Error(hits.length ? `several ${what}s are named "${ref}", use an id` : `no ${what} "${ref}"`);
  return hits[0];
}

/* ---------- validation ---------- */

/** Refuses what Foundry would cast, clamp or round without a word. */
export function checkValue(field, value, path) {
  const fields = foundry.data.fields;
  const bad = (why) => { throw new Error(`${path} ${why}`); };
  if (value === null) return field.nullable ? null : bad("cannot be empty");
  if (field instanceof fields.NumberField) {
    if (typeof value !== "number" || !Number.isFinite(value)) bad("must be a number");
    if (typeof field.min === "number" && value < field.min) bad(`must be at least ${field.min}`);
    if (typeof field.max === "number" && value > field.max) bad(`must be at most ${field.max}`);
    if (field.positive && value <= 0) bad("must be greater than 0");
    if (field.integer && !Number.isInteger(value)) bad("must be a whole number");
  } else if (field instanceof fields.BooleanField) {
    if (typeof value !== "boolean") bad("must be true or false");
  } else if (field instanceof fields.StringField) {
    if (typeof value !== "string") bad("must be text");
    if (field instanceof fields.ColorField && !/^#[0-9a-f]{6}$/i.test(value)) bad('must be a color like "#aabbcc"');
  }
}

/** Apply to a copy of the document, strictly, and see that the values arrive unchanged. */
function dryApply(doc, entries, label) {
  if (!entries.length) return;
  const data = {};
  for (const [path, value] of entries) foundry.utils.setProperty(data, path, value);
  const clone = doc.clone({}, { keepId: true });
  try {
    clone.updateSource(data, { fallback: false });
  } catch (e) {
    throw new Error(`invalid ${label} data: ${e.message}`);
  }
  for (const [path, value] of entries) {
    const stored = get(clone._source, path);
    if (!equal(stored ?? null, value)) throw new Error(`${label}${path} would be stored as ${json(stored)}, not ${json(value)}`);
  }
}

async function checkReferences(scene, wanted, restoring) {
  const value = (path) => (wanted.has(path) ? wanted.get(path) : get(scene._source, path));
  const fail = (path, why) => { throw new Error(`${path}: ${why}`); };
  const oneOf = (path, table) => {
    if (!Object.hasOwn(table, wanted.get(path))) fail(path, `must be one of: ${Object.keys(table).join(", ")}`);
  };
  const set = (path) => wanted.has(path) && wanted.get(path) !== null && wanted.get(path) !== "";

  if (set("folder") && game.folders.get(wanted.get("folder"))?.type !== "Scene") fail("folder", "no such scene folder");
  if (set("initialLevel") && !scene.levels.get(wanted.get("initialLevel"))) fail("initialLevel", "no such level in this scene");
  if (set("weather")) oneOf("weather", CONFIG.weatherEffects);
  if (set("grid.style")) oneOf("grid.style", CONFIG.Canvas.gridStyles);
  if (set("transition.type")) oneOf("transition.type", CONFIG.Canvas.sceneTransitions);
  if (set("ownership.default") && ![0, 1, 2, 3].includes(wanted.get("ownership.default"))) fail("ownership.default", "must be 0 (Gamemaster) or 2 (all players)");

  // a page or sound belongs to its journal or playlist: it goes when that changes
  for (const [parent, child, collection, inner] of [["journal", "journalEntryPage", "journal", "pages"], ["playlist", "playlistSound", "playlists", "sounds"]]) {
    if (set(parent) && !game[collection].get(wanted.get(parent))) fail(parent, `no such ${parent}`);
    const id = value(child);
    if (!id || (!wanted.has(parent) && !wanted.has(child))) continue;
    if (game[collection].get(value(parent))?.[inner].get(id)) continue;
    if (wanted.has(child)) fail(child, `not part of the chosen ${parent}`);
    wanted.set(child, null);
  }

  const lock = scene._source.environment.darknessLock && wanted.get("environment.darknessLock") !== false;
  if (wanted.has("environment.darknessLevel") && lock) {
    fail("environment.darknessLevel", "the darkness level is locked; set environment.darknessLock to false in the same change");
  }

  for (const id of wanted.get("level.visibility.levels") ?? []) {
    if (!scene.levels.get(id)) fail("level.visibility.levels", `no level "${id}" in this scene`);
  }

  if (restoring) return;
  for (const [path, src] of wanted) {
    if (!(path.endsWith(".src") || path === "thumb") || !src) continue;
    // an outside address would make the browser of everybody on the scene call it
    const clean = localPath(src) ?? fail(path, "only a file path of this Foundry server, not an address");
    if (!await fileExists(clean)) fail(path, `no file at "${src}"`);
  }
}

/* ---------- module flags ---------- */

function checkJson(value, path) {
  if (value === null || ["string", "boolean"].includes(typeof value) || Number.isFinite(value)) return;
  if (!value || typeof value !== "object") throw new Error(`${path}: not a plain value`);
  for (const [k, v] of Object.entries(value)) {
    if (BAD_KEY.test(k) || SECRET_KEY.test(k)) throw new Error(`${path}: key "${k}" is not allowed`);
    checkJson(v, path);
  }
}

const shape = (v) => (Array.isArray(v) ? "list" : v === null ? "empty" : typeof v);

/** A module's own flag, one value at a time ("flags.<module>.<key>"). */
function checkFlag(scene, path, value, restoring) {
  const [, module, ...keys] = path.split(".");
  const fail = (why) => { throw new Error(`${path}: ${why}`); };
  // undo may remove everything a module did not have before
  if (!keys.length && !restoring) fail('give "flags.<module>.<key>"');
  if (keys.some((k) => BAD_KEY.test(k) || SECRET_KEY.test(k))) fail("this key cannot be written");
  if (module === ID || module === "core" || !(module === game.system.id || game.modules.get(module)?.active)) {
    fail(`"${module}" is not an active module or the system whose flags may be written`);
  }
  checkJson(value, path);
  if (restoring) return;
  let node = scene._source.flags;
  for (const k of path.split(".").slice(1, -1)) {
    node = node?.[k];
    if (node !== undefined && !isPlain(node)) fail("is inside a value that is not an object");
  }
  const old = node?.[keys.at(-1)];
  if (isPlain(old) || isPlain(value)) fail("set the values inside one by one (flags.<module>.<key>.<name>)");
  if (old !== undefined && old !== null && value !== null && shape(old) !== shape(value)) fail(`is a ${shape(old)} now, not a ${shape(value)}`);
}

/** What to delete to take added flag values out again: the value itself, plus the parents that came
 *  with it (up to `root`) only as far as nothing else has been put in them since. */
function removals(source, unset) {
  const copy = { flags: structuredClone(source.flags ?? {}) };
  const drop = (path) => {
    const keys = path.split(".");
    const parent = get(copy, keys.slice(0, -1).join("."));
    if (parent) delete parent[keys.at(-1)];
  };
  for (const { path } of unset) drop(path);
  const out = unset.map(({ path, root }) => {
    const keys = path.split(".");
    let gone = path;
    for (let i = keys.length - 1; i >= root.split(".").length; i--) {
      const parent = keys.slice(0, i).join(".");
      const node = get(copy, parent);
      if (!isPlain(node) || Object.keys(node).length) break;
      drop(gone = parent);
    }
    return gone;
  });
  return [...new Set(out)].filter((path) => !out.some((other) => path.startsWith(`${other}.`)));
}

/** The shortest part of a flag path that does not exist yet (how far up an undo may clean). */
function created(source, path) {
  const keys = path.split(".");
  for (let i = 2, node = source.flags?.[keys[1]]; i <= keys.length; i++) {
    if (node === undefined) return keys.slice(0, i).join(".");
    node = node?.[keys[i]];
  }
  return null;
}

/* ---------- update ---------- */

/** Validate everything and describe it. Nothing is written here. */
async function planUpdate({ scene: ref, level: levelRef, changes = {}, unset = [], expect }) {
  const scene = named(game.scenes, ref, "scene");
  const restoring = !!expect;
  const wanted = new Map();
  const flags = new Map();
  const levelWanted = new Map();
  const cls = getDocumentClass("Scene");

  for (let [path, value] of Object.entries(changes)) {
    if (value === undefined) throw new Error(`${path}: no value given`);
    if (json(value).includes("[REDACTED]")) throw new Error(`${path}: a filtered value cannot be written back`);
    if (path.startsWith("flags.")) {
      checkFlag(scene, path, value, restoring);
      flags.set(path, value);
      continue;
    }
    const isLevel = path.startsWith("level.");
    const key = isLevel ? path.slice(6) : path;
    if (!(isLevel ? LEVEL_FIELDS : SCENE_FIELDS).includes(key)) {
      throw new Error(`"${path}" is not a scene setting that can be written (known: ${[...SCENE_FIELDS, ...LEVEL_FIELDS.map((f) => `level.${f}`)].join(", ")}, flags.<module>.<key>)`);
    }
    if (value === "" && (REFERENCES.includes(key) || /\.(src|explored|unexplored)$|color$/.test(key))) value = null;
    const field = isLevel ? getDocumentClass("Level").schema.getField(key) : cls.schema.getField(key);
    // a text that was never set reads as null, but the field only takes ""
    if (value === null && field instanceof foundry.data.fields.StringField && !field.nullable && !field.required) value = "";
    if (field) checkValue(field, value, path);
    (isLevel ? levelWanted : wanted).set(key, value);
  }

  let level = null;
  if (levelWanted.size) {
    level = levelRef ? named(scene.levels, levelRef, "level") : scene.initialLevel;
    if (!level) throw new Error("the scene has no level");
  }
  const all = new Map([...wanted, ...[...levelWanted].map(([k, v]) => [`level.${k}`, v])]);
  await checkReferences(scene, all, restoring);
  for (const [path, value] of all) if (!path.startsWith("level.")) wanted.set(path, value);

  const planned = [];
  const add = (path, before, after) => { if (!equal(before ?? null, after)) planned.push({ path, before: structuredClone(before ?? null), after }); };
  for (const [path, value] of wanted) add(path, get(scene._source, path), value);
  for (const [path, value] of levelWanted) add(`level.${path}`, get(level._source, path), value);
  for (const [path, value] of flags) {
    const before = get(scene._source, path);
    if (before === undefined || !equal(before, value)) planned.push({ path, before: before ?? null, after: value, ...(before === undefined ? { added: true } : {}) });
  }
  for (const { path } of unset) {
    if (!path.startsWith("flags.")) throw new Error("only flags can be removed");
    checkFlag(scene, path, null, true);
  }
  for (const path of removals(scene._source, unset)) {
    const before = get(scene._source, path);
    if (before !== undefined) planned.push({ path, before, after: null, removed: true });
  }

  const touched = new Set(planned.map((c) => c.path));
  dryApply(scene, planned.filter((c) => SCENE_FIELDS.includes(c.path)).map((c) => [c.path, c.after]), "");
  if (level) dryApply(level, planned.filter((c) => c.path.startsWith("level.")).map((c) => [c.path.slice(6), c.after]), "level.");

  // like the configuration window: a new padding moves what is placed along with the map
  const hasImage = levels(scene).some((l) => l._source.background?.src || l._source.foreground?.src);
  const count = contentCount(scene);
  const move = touched.has("padding") && hasImage && count > 0
    && !["width", "height", "grid.size", "shiftX", "shiftY"].some((p) => touched.has(p));

  return { scene, level, changes: planned, move, count };
}

function updateData({ level, changes }) {
  const data = {};
  const levelData = {};
  for (const c of changes) {
    if (c.path.startsWith("level.")) foundry.utils.setProperty(levelData, c.path.slice(6), c.after);
    else foundry.utils.setProperty(data, c.path, c.removed ? new foundry.data.operators.ForcedDeletion() : c.after);
  }
  if (level && Object.keys(levelData).length) data.levels = [{ _id: level.id, ...levelData }];
  return data;
}

const viewers = (scene) => [...game.users.values()].filter((u) => u.active && !u.isGM && u.viewedScene === scene.id);

/** Why the Gamemaster has to agree (empty: nobody notices and nothing placed is at risk). */
function reasons({ scene, changes, move, count }) {
  const out = [];
  const touched = changes.map((c) => c.path);
  if (scene.active) out.push(L("To jest aktywna scena: gracze zobaczą zmianę od razu.", "This is the active scene: players see the change at once."));
  else if (viewers(scene).length) out.push(L("Gracze właśnie oglądają tę scenę.", "Players are viewing this scene right now."));
  const geometry = touched.some((p) => GEOMETRY.includes(p) || p.startsWith("level.textures.") || p.startsWith("level.elevation.") || p === "level.background.src");
  if (geometry && count) {
    out.push(move
      ? L(`Umieszczone elementy (${count}) zostaną przesunięte razem z mapą.`, `The ${count} placed objects will be moved along with the map.`)
      : L(`Umieszczone elementy (${count}: tokeny, ściany, światła itd.) NIE przesuną się i mogą przestać pasować do mapy.`,
        `The ${count} placed objects (tokens, walls, lights...) do NOT move and may no longer line up with the map.`));
  }
  const ownership = changes.find((c) => c.path === "ownership.default");
  const visible = scene._source.ownership?.default > 0 || ownership?.after > 0;
  if (visible && touched.some((p) => ["ownership.default", "navigation", "navName", "name"].includes(p))) {
    out.push(L("Zmienia to, co gracze widzą na liście scen.", "Changes what players see in the list of scenes."));
  }
  if (touched.some((p) => p.startsWith("flags."))) out.push(L("Zmienia dane zapisane przez moduł.", "Changes data stored by a module."));
  return out;
}

const esc = (v) => foundry.utils.escapeHTML(String(v));
const allowed = () => {
  if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
};
const head = (scene) => ({ id: scene.id, name: scene.name, active: !!scene.active });
const current = (plan, path) => (path.startsWith("level.")
  ? get(plan.scene.levels.get(plan.level.id)?._source, path.slice(6))
  : get(plan.scene._source, path));

/** One scene's plan, with the check an undo makes against later changes. */
async function planOne(data) {
  const plan = await planUpdate(data);
  const { scene } = plan;

  if (data.expect && !data.force) {
    const moved = Object.entries(data.expect)
      .filter(([path, value]) => {
        const now = path.startsWith("level.") ? get(scene.levels.get(data.level)?._source, path.slice(6)) : get(scene._source, path);
        return !equal(now ?? null, value);
      })
      .map(([path]) => path);
    if (moved.length) throw new Error(`not undone, somebody changed it since: ${moved.join(", ")}. Pass force: true to overwrite.`);
  }
  const why = reasons(plan);
  const summary = {
    scene: head(scene),
    ...(plan.level ? { level: { id: plan.level.id, name: plan.level.name } } : {}),
    changes: plan.changes.map(({ path, before, after }) => ({ path, before, after })),
    ...(plan.move ? { movesPlacedObjects: plan.count } : {}),
    ...(why.length ? { gamemasterConfirms: why } : {}),
  };
  return { plan, why, summary };
}

/** One scene, or several (`scenes`) with one dialog that lists every change of each. */
async function updateScene(data, ctx) {
  const many = !!data.scenes;
  const parts = many ? data.scenes.map((s) => ({ ...s, force: data.force })) : [data];
  const planned = [];
  for (const part of parts) planned.push(await planOne(part));
  const several = planned.filter((p) => p.plan.changes.length).length > 1;
  const asked = several || planned.some((p) => p.why.length && p.plan.changes.length);
  if (data.dryRun) {
    return many ? { scenes: planned.map((p) => p.summary), gamemasterAsked: asked } : { ...planned[0].summary, gamemasterAsked: asked };
  }
  if (planned.every((p) => !p.plan.changes.length)) {
    return { result: { note: "nothing needed to change", ...(many ? { scenes: planned.map((p) => p.summary) } : planned[0].summary) }, undo: null };
  }

  if (asked) {
    const label = (path) => (path.startsWith("level.")
      ? `${L("Poziom", "Level")} › ${view.fieldLabel(path.slice(6), "Level")}` : view.fieldLabel(path, "Scene"));
    const rows = planned.filter((p) => p.plan.changes.length).map(({ plan, why }) => view.group({
      type: "Scene", name: plan.scene.name, img: plan.scene.thumb,
      rows: [
        ...why.map((r) => view.warning(r)),
        ...plan.changes.map((c) => view.changeHtml(label(c.path), view.value(c.before), c.removed ? L("usunięte", "removed") : view.value(c.after))),
      ],
      tech: [`Scene.${plan.scene.id}`, ...plan.changes.map((c) => c.path)],
    }));
    const names = planned.map((p) => p.plan.scene.name).join(", ");
    const title = `${several ? L("Claude chce zmienić sceny", "Claude wants to change the scenes") : L("Claude chce zmienić scenę", "Claude wants to change the scene")}: ${names}`;
    const players = planned.some((p) => p.plan.changes.length && (p.plan.scene.active || viewers(p.plan.scene).length));
    if (!await ctx.confirm(title, rows, undefined, { players, undo: true })) throw new Error("the change was not confirmed by the Gamemaster");
  }
  ctx.inTime();
  allowed();
  // the world may have moved while the dialog was open: apply only what was shown
  for (const [i, part] of parts.entries()) {
    const { plan, summary } = planned[i];
    const now = await planUpdate(part);
    if (json(now.changes) !== json(plan.changes) || now.level?.id !== plan.level?.id || now.scene.active !== summary.scene.active) {
      throw new Error("the scene changed while the dialog was open, nothing was applied");
    }
  }

  const results = [];
  const undos = [];
  let error;
  for (const [i, part] of parts.entries()) {
    if (!planned[i].plan.changes.length) continue;
    try {
      const one = await writeScene(part, planned[i], ctx);
      results.push(one.result);
      undos.push(one.undo);
    } catch (e) {
      if (!results.length) throw e;
      error = `${planned[i].plan.scene.name}: ${e.message}`;
      break;
    }
  }
  if (!many) return { result: results[0], undo: undos[0] };
  return {
    result: { scenes: results, ...(error ? { ok: false, error, warning: "the scenes listed were changed, the others were not" } : {}) },
    undo: { kind: "scene.update", scenes: undos, confirm: true },
  };
}

async function writeScene(data, { plan, summary }, ctx) {
  const { scene, level } = plan;
  ctx.inTime();
  const now = await planUpdate(data);
  const roots = new Map(now.changes.filter((c) => c.added).map((c) => [c.path, created(scene._source, c.path) ?? c.path]));
  await scene.update(updateData(now), now.move ? { autoReposition: true } : {});

  // a hook of the system or a module may have dropped or altered part of it: report and undo what is real
  const done = now.changes
    .map((c) => ({ ...c, after: current(now, c.path) ?? null }))
    .filter((c) => (c.removed ? get(scene._source, c.path) === undefined : c.added ? get(scene._source, c.path) !== undefined : !equal(c.after, c.before)));
  if (!done.length) throw new Error("Foundry, the system or a module refused the change, nothing was changed");
  const stored = now.changes.filter((c) => !equal(current(now, c.path) ?? null, c.after)).map((c) => ({ path: c.path, asked: c.after, stored: current(now, c.path) ?? null }));

  const undo = { kind: "scene.update", scene: scene.id, level: level?.id, changes: {}, unset: [], expect: {}, confirm: true };
  for (const c of done) {
    undo.expect[c.path] = c.after;
    if (c.added) {
      undo.unset.push({ path: c.path, root: roots.get(c.path) });
    } else undo.changes[c.path] = c.before;
  }
  return {
    result: {
      ...summary,
      changes: done.map(({ path, before, after }) => ({ path, before, after })),
      ...(stored.length ? { storedDifferently: stored } : {}),
    },
    undo,
  };
}

/* ---------- activation ---------- */

async function activateScene(data, ctx) {
  const scene = named(game.scenes, data.scene, "scene");
  const active = () => game.scenes.active ?? null;
  const before = active();
  const off = !!data.deactivate;
  if (data.expectActive !== undefined && !data.force && (before?.id ?? null) !== data.expectActive) {
    throw new Error("not undone, another scene was activated since. Pass force: true to overwrite.");
  }
  const nothing = off ? before?.id !== scene.id : before?.id === scene.id;
  const after = off ? null : scene;
  const summary = { activeBefore: before ? head(before) : null, activeAfter: after ? { id: scene.id, name: scene.name } : null };
  if (data.dryRun) return { ...summary, ...(nothing ? { activeAfter: summary.activeBefore } : {}), gamemasterAsked: !nothing };
  if (nothing) return { result: { note: "nothing needed to change", ...summary, activeAfter: summary.activeBefore }, undo: null };

  const rows = [
    view.field(L("Teraz aktywna", "Active now"), before?.name ?? "—"),
    ...(off ? [] : [view.note(L("Wszyscy gracze zostaną na nią przeniesieni.", "All players are moved to it."))]),
  ];
  const playlist = !off && scene.playlist;
  if (playlist) rows.push(view.field(L("Uruchomi się playlista", "Starts the playlist"), playlist.name));
  const headline = `${off ? L("Claude chce wyłączyć scenę", "Claude wants to deactivate the scene") : L("Claude chce aktywować scenę", "Claude wants to activate the scene")}: ${scene.name}`;
  if (!await ctx.confirm(headline, rows, undefined, { players: true, undo: true })) {
    throw new Error("the change was not confirmed by the Gamemaster");
  }
  ctx.inTime();
  allowed();
  if ((active()?.id ?? null) !== (before?.id ?? null)) throw new Error("another scene was activated while the dialog was open, nothing was applied");
  if (off) await scene.update({ active: false });
  else await scene.activate();
  if (!!scene.active === off) throw new Error("Foundry or a module refused, the active scene did not change");

  const undo = before && !off
    ? { kind: "scene.activate", scene: before.id, expectActive: scene.id, confirm: true }
    : { kind: "scene.activate", scene: scene.id, deactivate: !off, expectActive: off ? null : scene.id, confirm: true };
  return { result: summary, undo };
}

/* ---------- reads ---------- */

/** The values scene fields accept in this world (system and modules add their own). */
function options() {
  const labels = (table) => Object.fromEntries(Object.entries(table ?? {}).map(([k, v]) => [k, v?.label ? game.i18n.localize(v.label) : k]));
  const numbers = (table) => Object.fromEntries(Object.entries(table).map(([k, v]) => [v, k]));
  return {
    "grid.type": numbers(CONST.GRID_TYPES),
    "grid.style": labels(CONFIG.Canvas.gridStyles),
    "fog.mode": numbers(CONST.FOG_EXPLORATION_MODES),
    weather: { "": "none", ...labels(CONFIG.weatherEffects) },
    "transition.type": labels(CONFIG.Canvas.sceneTransitions),
    "ownership.default": { 0: "Gamemaster only", 2: "all players" },
    "level.textures.fit": [...(CONST.TEXTURE_DATA_FIT_MODES ?? [])],
  };
}

/** For a new scene: that the picture is a file of this server, and its pixel size. */
async function image({ src }) {
  const clean = localPath(src);
  if (!clean || !await fileExists(clean)) throw new Error(`background: no file at "${src}" on this server`);
  const texture = await foundry.canvas.loadTexture(clean);
  if (!texture?.width || !texture?.height) throw new Error(`background: "${src}" is not a picture or video`);
  return { src: clean, width: Math.round(texture.width), height: Math.round(texture.height) };
}

export const reads = { "scene.options": async () => options(), "scene.image": image };
export const writes = { "scene.update": updateScene, "scene.activate": activateScene };
