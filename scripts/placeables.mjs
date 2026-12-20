// What is placed on a scene (tokens, tiles, lights, sounds, walls, notes, drawings, regions), in the
// Gamemaster's browser. Same contract as combat.mjs: reads[kind](data, ctx), writes[kind](data, ctx) ->
// { result, undo }. Every kind starts with "scene_", so the "scenes" area switch applies.
//
// Safeguards:
// - only the fields listed here are written: no flags, no actor data, no region behaviors;
// - regions with behaviors (or attached to a token) are never written;
// - a token is not put into, moved through or taken out of a region that runs a script or macro, or one
//   that switches behaviors on and off; regions with other behaviors are named to the Gamemaster first;
// - the Gamemaster confirms deletions, changes of several existing objects, and everything players would
//   see at once (active or viewed scene).
import * as view from "./dialog-view.mjs";
import { assertArea, readAllowed } from "./admin.mjs";
import { MAX_BULK, capped } from "./guard.mjs";
import { uuidTail } from "./match.mjs";
import { DISPOSITIONS, nest, tokenRead } from "./token-fields.mjs";
import { fail, say, list, sourceOf, get, choose, named, json, equalColor as equal, viewers, confirmUnchanged } from "./util.mjs";
import { TYPES, LIGHT_NUMBERS, OCCLUSION, SENSE, MOVE, DIRECTIONS, DOORS, DOOR_STATES, MOVEMENT, stored, findScene, typeOf, entryName, actorName, reference, labelOf, findObject, levelId, squareAt, position, patch, tokenPatch, changesOf, triggered, placeOf, regionGuard } from "./placeable-data.mjs";

export const reads = {};
export const writes = {};

/* ---------- asking the Gamemaster ---------- */

export { TYPES, viewers };
export const onStage = (scene) => !!scene.active || viewers(scene).length > 0;
const hiddenKind = (type) => !["wall", "note"].includes(type);
/** Could players notice this object, as it is or as it will be? */
const seen = (scene, type, ...states) => onStage(scene) && states.some((s) => s && !(hiddenKind(type) && s.hidden));

const short = (v) => {
  const s = typeof v === "string" ? v : json(v);
  return s.length > 300 ? `${s.slice(0, 300)}… (${s.length})` : s;
};

function reasons({ scene, deletes, visible, several, triggers, combatants, relinked }) {
  const out = [];
  if (relinked) out.push(say("Zmienia się powiązanie tokenu z aktorem: własne dane tokenu mogą przepaść.", "The link between token and actor changes: data of the token's own may be lost."));
  if (deletes) out.push(say("Usuwanie obiektów ze sceny.", "Objects are deleted from the scene."));
  if (visible) out.push(scene.active ? say("To jest aktywna scena: gracze zobaczą zmianę od razu.", "This is the active scene: players see the change at once.")
    : say("Gracze właśnie oglądają tę scenę.", "Players are viewing this scene right now."));
  if (several) out.push(say("Zmiana wielu obiektów naraz.", "Several objects are changed at once."));
  for (const r of triggers) out.push(say(`Zadziała region „${r.name}” (${r.types.join(", ")}).`, `The region "${r.name}" will react (${r.types.join(", ")}).`));
  if (combatants?.length) out.push(say(`Znikną też z walki (cofnięcie ich tam nie przywróci): ${combatants.join(", ")}.`, `Also removed from combat (undo does not put them back): ${combatants.join(", ")}.`));
  return out;
}

/** Ask if there is a reason to, and make sure what was shown is still true afterwards. */
export async function approve(ctx, scene, why, rows, state, meta) {
  if (why.length) {
    const title = `${say("Claude chce zmienić zawartość sceny", "Claude wants to change what is on the scene")}: ${scene.name}`;
    const items = [...why.map((r) => view.note(r)), ...(typeof rows === "function" ? rows() : rows).map((r) => (typeof r === "string" ? view.line(r) : r.li))];
    await confirmUnchanged(ctx, title, items, { players: !!scene.active || viewers(scene).length > 0, ...meta }, { snap: () => json(state()), stale: "the scene changed while the dialog was open, nothing was changed" });
  }
  ctx.inTime();
}

const sceneState = (scene, type, ids) => json([!!scene.active, viewers(scene).length > 0,
  ids.map((id) => { const d = scene[TYPES[type].coll].get(id); return d ? stored(d) : null; })]);

const head = (scene, type) => ({ scene: scene.name, sceneId: scene.id, type });
/** A new (or restored) object with all its data. */
const newBlock = (type, data) => ({ li: view.group({
  kind: "new", type: TYPES[type].doc, name: data.name || data.text || TYPES[type].doc,
  rows: Object.entries(data).filter(([key]) => !["_id", "_stats"].includes(key)).map(([key, v]) => view.field(view.fieldLabel(key, TYPES[type].doc), v)),
}) });
const failed = (e) => ({ ok: false, error: e.message, warning: "only part may have been applied" });

/* ---------- creating ---------- */

/** A new token from a world actor, as dragging the actor onto the map would make it. */
async function tokenData(scene, input, level) {
  const { actor: ref, ...rest } = input;
  const actor = game.actors.get(ref) ?? fail(`no actor "${ref}" in the world`);
  const proto = actor.prototypeToken.toObject();
  const cls = getDocumentClass("Token");
  const temporary = new cls({ ...proto, actorId: actor.id }, { parent: scene });
  const data = await patch(scene, "token", rest, null, proto);
  const at = position(scene, "token", rest, null, {
    doc: temporary, width: data.width ?? proto.width ?? 1, height: data.height ?? proto.height ?? 1, shape: data.shape ?? temporary.shape,
  });
  if (!at) fail("say where the token goes (square or x/y)");
  Object.assign(data, at);
  if (level) data.level ??= level;
  if (data.elevation === undefined) {
    const bottom = scene.levels?.get(data.level ?? "")?.elevation?.bottom;
    if (Number.isFinite(bottom)) data.elevation = bottom;
  }
  return { actor, data: nest(data), name: data.name ?? proto.name ?? actor.name, hidden: data.hidden ?? !!proto.hidden };
}

async function createObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  const { doc: docName, coll } = typeOf(type);
  const inputs = capped(data.objects, "the objects to add");
  const level = list(scene.levels).length > 1 ? scene.initialLevel?.id : undefined;
  const planned = [];
  const probes = [];
  const triggersNow = () => [...new Map(probes.flatMap(([probe, to]) => triggered(scene, probe, null, to)).map((r) => [r.id, r])).values()];
  for (const [i, input] of inputs.entries()) {
    try {
      if (type === "token") {
        // a token is on exactly one level; left out, Foundry stores "defaultLevel0000", which this scene may not have
        const made = await tokenData(scene, input, level ?? scene.initialLevel?.id ?? list(scene.levels)[0]?.id);
        const probe = new (getDocumentClass("Token"))({ ...made.actor.prototypeToken.toObject(), actorId: made.actor.id, ...made.data }, { parent: scene });
        probes.push([probe, placeOf(sourceOf(probe), made.data)]);
        triggered(scene, probe, null, probes.at(-1)[1]); // refused here, so that the object is named
        planned.push(made);
      } else {
        const flat = await patch(scene, type, input, null);
        if (level) flat.levels ??= [level];
        const full = nest(flat);
        new (getDocumentClass(docName))(structuredClone(full), { parent: scene, strict: true });
        planned.push({ data: full, hidden: !!full.hidden });
      }
    } catch (e) {
      fail(`object ${i + 1}: ${e.message}`);
    }
  }
  const visible = planned.some((p) => seen(scene, type, p));
  const rows = () => planned.map((p) => newBlock(type, type === "token" ? { name: p.name, ...p.data } : p.data));
  const why = reasons({ scene, visible, triggers: triggersNow() });
  if (data.dryRun) return { ...head(scene, type), add: planned.map((p) => (p.name ? { name: p.name, ...p.data } : p.data)), ...(why.length ? { gamemasterConfirms: why } : {}), gamemasterAsked: why.length > 0 };
  await approve(ctx, scene, why, rows, () => [sceneState(scene, type, []), triggersNow()]);

  const made = [];
  let error;
  try {
    if (type === "token") {
      // one at a time: each new token sees the numbers taken by those before it
      for (const p of planned) {
        const token = await p.actor.getTokenDocument(p.data, { parent: scene });
        const [created] = await scene.createEmbeddedDocuments("Token", [token.toObject()]);
        if (created) made.push(created);
      }
    } else made.push(...await scene.createEmbeddedDocuments(docName, planned.map((p) => p.data)));
  } catch (e) {
    if (!made.length) throw e;
    error = failed(e);
  }
  if (!made.length) fail("Foundry, the system or a module refused, nothing was added");
  return {
    result: { ...head(scene, type), added: made.map((d) => row(scene, type, d)), ...(made.length < planned.length ? { warning: `${planned.length - made.length} were not added` } : {}), ...error },
    undo: { kind: "scene_place_remove", scene: scene.id, type, ids: made.map((d) => d.id), expect: Object.fromEntries(made.map((d) => [d.id, stored(scene[coll].get(d.id) ?? d)])), confirm: true },
  };
}

/* ---------- changing ---------- */

/** How a token gets to its new place: a jump ("displace"), or when asked to animate its own way of moving
 *  (walking if that one teleports). A change of level or of size alone has no path to walk. */
function moveAction(doc, flat, animate) {
  if (!animate || "level" in flat || !("x" in flat || "y" in flat)) return "displace";
  const actions = globalThis.CONFIG?.Token?.movement?.actions;
  const walks = (name) => !!name && (actions ? !!actions[name] && !actions[name].teleport : name !== "displace" && name !== "blink");
  return [doc.movementAction, "walk", ...Object.keys(actions ?? {})].find(walks) ?? "displace";
}

/** Write planned changes; returns what really changed, per object. */
async function writeChanges(scene, type, planned) {
  const { doc: docName, coll } = TYPES[type];
  const moves = {};
  const updates = [];
  for (const p of planned) {
    const flat = Object.fromEntries(p.changes.map((c) => [c.path, c.after]));
    if (type === "token" && MOVEMENT.some((k) => k in flat)) {
      // placed by the Gamemaster: no walls, no movement cost
      moves[p.doc.id] = {
        destination: { ...nest(flat), action: p.action }, method: "api", autoRotate: false, showRuler: false,
        constrainOptions: { ignoreWalls: true, ignoreCost: true },
      };
    } else updates.push({ _id: p.doc.id, ...nest(flat) });
  }
  let error;
  try {
    if (Object.keys(moves).length) await scene.moveTokens(moves);
    if (updates.length) await scene.updateEmbeddedDocuments(docName, updates);
  } catch (e) {
    error = e;
  }
  const done = [];
  for (const p of planned) {
    const source = sourceOf(scene[coll].get(p.doc.id) ?? p.doc);
    const changes = p.changes.map((c) => ({ ...c, asked: c.after, after: get(source, c.path) ?? null }))
      .filter((c) => !equal(c.before, c.after));
    if (changes.length) done.push({ id: p.doc.id, name: labelOf(type, p.doc), changes });
  }
  if (!done.length) throw error ?? new Error("Foundry, the system or a module refused the change, nothing was changed");
  return { done, error };
}

function changeResult(scene, type, done, error) {
  const differs = done.flatMap((d) => d.changes.filter((c) => c.path !== "shapes" && !equal(c.after, c.asked)).map((c) => ({ id: d.id, path: c.path, asked: c.asked, stored: c.after })));
  return {
    ...head(scene, type),
    changed: done.map((d) => ({ id: d.id, ...(d.name ? { name: d.name } : {}), changes: Object.fromEntries(d.changes.map((c) => [c.path, { before: c.before, after: c.after }])) })),
    ...(differs.length ? { storedDifferently: differs } : {}),
    ...(error ? failed(error) : {}),
  };
}

/** Plan, ask and write. `wanted` is [{doc, data}] with data as path -> value. */
async function change(ctx, scene, type, wanted, { dryRun, undo = true, animate = false }) {
  const planned = [];
  const moving = [];
  const triggersNow = () => [...new Map(moving.flatMap(([doc, flat, action]) => {
    const source = sourceOf(doc);
    const way = (how) => triggered(scene, doc, placeOf(source), placeOf(source, flat), how);
    if (action === "displace") return way(action);
    try {
      return way(action);
    } catch (e) {
      way("displace"); // refused for a jump too: say only that
      throw new Error(`${e.message} (it is on the walking path: without animate the token jumps and does not cross it)`);
    }
  }).map((r) => [r.id, r])).values()];
  for (const { doc, data } of wanted) {
    if (type === "region") regionGuard(doc);
    const changes = changesOf(doc, data);
    if (!changes.length) continue;
    let action;
    if (type === "token" && changes.some((c) => MOVEMENT.includes(c.path))) {
      const flat = Object.fromEntries(changes.map((c) => [c.path, c.after]));
      action = moveAction(doc, flat, animate);
      moving.push([doc, flat, action]);
    }
    planned.push({ doc, changes, action });
  }
  const after = (p) => ({ ...sourceOf(p.doc), ...nest(Object.fromEntries(p.changes.map((c) => [c.path, c.after]))) });
  const why = reasons({
    scene, triggers: triggersNow(), several: planned.length > 1,
    relinked: type === "token" && planned.some((p) => p.changes.some((c) => c.path === "actorLink")),
    visible: planned.some((p) => seen(scene, type, sourceOf(p.doc), after(p))),
  });
  const preview = {
    ...head(scene, type),
    changes: planned.map((p) => ({ id: p.doc.id, name: labelOf(type, p.doc), values: p.changes })),
    ...(why.length ? { gamemasterConfirms: why } : {}),
    gamemasterAsked: why.length > 0,
  };
  if (dryRun) return preview;
  if (!planned.length) return { result: { ...head(scene, type), note: "nothing needed to change" }, undo: null };

  const rows = () => planned.map((p) => ({ li: view.group({
    type: TYPES[type].doc, name: labelOf(type, p.doc) || type, tech: [p.doc.id, ...p.changes.map((c) => c.path)],
    rows: p.changes.map((c) => view.change(view.fieldLabel(c.path, TYPES[type].doc), c.before, c.after)),
  }) }));
  await approve(ctx, scene, why, rows, () => [sceneState(scene, type, planned.map((p) => p.doc.id)), triggersNow()]);
  const { done, error } = await writeChanges(scene, type, planned);
  return {
    result: changeResult(scene, type, done, error),
    undo: undo ? {
      kind: "scene_place_revert", scene: scene.id, type, confirm: true,
      changes: done.map((d) => ({ id: d.id, data: Object.fromEntries(d.changes.map((c) => [c.path, c.before])), expect: Object.fromEntries(d.changes.map((c) => [c.path, c.after])) })),
    } : null,
  };
}

async function updateObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  typeOf(type);
  const updates = capped(data.updates, "the changes");
  const wanted = [];
  const taken = new Set();
  for (const [i, { ref, ...input }] of updates.entries()) {
    const doc = findObject(scene, type, ref);
    if (taken.has(doc.id)) fail(`${type} "${ref}" is given twice`);
    taken.add(doc.id);
    try {
      wanted.push({ doc, data: type === "token" ? await tokenPatch(scene, input, doc) : await patch(scene, type, input, doc) });
    } catch (e) {
      fail(`change ${i + 1}: ${e.message}`);
    }
  }
  return change(ctx, scene, type, wanted, { dryRun: data.dryRun, animate: data.animate === true });
}

/** Open, close or lock doors. */
async function doors(data, ctx) {
  const scene = findScene(data.scene);
  const ds = choose(DOOR_STATES, data.state, "state");
  const all = list(scene.walls).filter((w) => w.door);
  const picked = data.all ? all : capped(data.walls, "walls (ids) or all: true").map((id) => {
    const wall = scene.walls.get(uuidTail(id)) ?? fail(`no wall "${id}" on scene "${scene.name}"`);
    return wall.door ? wall : fail(`wall ${id} is not a door`);
  });
  if (!picked.length) fail("this scene has no doors");
  if (picked.length > MAX_BULK) fail(`at most ${MAX_BULK} objects in one request`);
  return change(ctx, scene, "wall", picked.map((doc) => ({ doc, data: { ds } })), { dryRun: data.dryRun });
}

/* ---------- deleting ---------- */

async function remove(ctx, scene, type, docs, { dryRun, undo = true }) {
  const { doc: docName, coll } = TYPES[type];
  const triggersNow = () => (type === "token" ? [...new Map(docs.flatMap((doc) => triggered(scene, doc, placeOf(sourceOf(doc)), null)).map((r) => [r.id, r])).values()] : []);
  const combatantsNow = () => (type === "token" ? docs.filter((doc) => list(game.combats).some((c) => list(c.combatants).some((x) => x.tokenId === doc.id && (x.sceneId ?? scene.id) === scene.id))).map((doc) => doc.name) : []);
  for (const doc of docs) {
    if (type === "region") regionGuard(doc);
    if (type !== "token") continue;
    if (list(scene.regions).some((r) => (r.attachment?.token?.id ?? r.attachment?.token) === doc.id)) {
      fail(`token "${doc.name}" has a region attached that would be deleted with it: delete it by hand in Foundry`);
    }
  }
  const triggers = triggersNow();
  const combatants = combatantsNow();
  // Foundry takes their combatants along
  if (combatants.length && !dryRun) assertArea("combat");
  const why = reasons({ scene, deletes: true, visible: docs.some((d) => seen(scene, type, sourceOf(d))), triggers, combatants });
  const names = docs.map((d) => ({ id: d.id, name: labelOf(type, d) }));
  if (dryRun) return { ...head(scene, type), remove: names, gamemasterConfirms: why, gamemasterAsked: true };
  if (!docs.length) return { result: { ...head(scene, type), note: "nothing to remove" }, undo: null };

  await approve(ctx, scene, why, docs.map((d) => `- ${labelOf(type, d) || type} [${d.id}] ${type === "wall" ? short(sourceOf(d).c) : `${sourceOf(d).x ?? ""}, ${sourceOf(d).y ?? ""}`}`),
    () => [sceneState(scene, type, docs.map((d) => d.id)), triggersNow(), combatantsNow()], { danger: true, undo: true });
  if (combatants.length) assertArea("combat");
  const kept = docs.map(stored);
  let error;
  try {
    await scene.deleteEmbeddedDocuments(docName, docs.map((d) => d.id));
  } catch (e) {
    error = e;
  }
  const gone = kept.filter((d) => !scene[coll].get(d._id));
  if (!gone.length) throw error ?? new Error("Foundry, the system or a module refused, nothing was deleted");
  return {
    result: { ...head(scene, type), removed: names.filter((n) => gone.some((d) => d._id === n.id)), ...(combatants.length ? { removedFromCombat: combatants } : {}), ...(error ? failed(error) : {}) },
    undo: undo ? { kind: "scene_place_restore", scene: scene.id, type, documents: gone, confirm: true } : null,
  };
}

async function deleteObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  typeOf(type);
  const docs = [...new Set(capped(data.objects, "the objects to delete").map((ref) => findObject(scene, type, ref)))];
  return remove(ctx, scene, type, docs, { dryRun: data.dryRun });
}

/* ---------- undo ---------- */

async function undoCreate(data, ctx) {
  const scene = findScene(data.scene);
  const { coll } = typeOf(data.type);
  const docs = data.ids.map((id) => scene[coll].get(id)).filter(Boolean);
  if (!data.force && docs.some((d) => !equal(stored(d), data.expect[d.id]))) fail("not undone, something was changed since it was added. Pass force: true to delete it anyway.");
  return remove(ctx, scene, data.type, docs, { dryRun: data.dryRun, undo: false });
}

async function undoChange(data, ctx) {
  const scene = findScene(data.scene);
  const { coll } = typeOf(data.type);
  const wanted = [];
  for (const c of data.changes) {
    const doc = scene[coll].get(c.id);
    if (!doc) continue;
    // a value already back (an earlier attempt that stopped halfway) is not somebody else's change
    const now = (path) => get(sourceOf(doc), path) ?? null;
    if (!data.force && Object.entries(c.expect).some(([path, value]) => !equal(now(path), value) && !equal(now(path), c.data[path]))) {
      fail("not undone, somebody changed it since. Pass force: true to overwrite.");
    }
    // a text never set reads as null, but its field only takes ""
    const back = Object.fromEntries(Object.entries(c.data).map(([path, v]) => [path, v === null && ["name", "text", "doorSound"].includes(path) ? "" : v]));
    wanted.push({ doc, data: back });
  }
  return change(ctx, scene, data.type, wanted, { dryRun: data.dryRun, undo: false });
}

async function undoDelete(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  const { doc: docName, coll } = typeOf(type);
  const missing = data.documents.filter((d) => !scene[coll].get(d._id));
  if (type === "region" && missing.some((d) => d.behaviors?.length)) fail("a region with behaviors is not restored from here");
  const probes = type === "token" ? missing.map((d) => [new (getDocumentClass("Token"))(structuredClone(d), { parent: scene }), placeOf(d)]) : [];
  const triggersNow = () => [...new Map(probes.flatMap(([probe, to]) => triggered(scene, probe, null, to)).map((r) => [r.id, r])).values()];
  const why = reasons({ scene, visible: missing.some((d) => seen(scene, type, d)), triggers: triggersNow(), several: false });
  const names = missing.map((d) => d.name ?? d.text ?? d._id);
  if (data.dryRun) return { ...head(scene, type), restore: names, ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (!missing.length) return { result: { ...head(scene, type), note: "nothing to restore" }, undo: null };
  await approve(ctx, scene, why, () => missing.map((d) => newBlock(type, d)),
    () => [sceneState(scene, type, missing.map((d) => d._id)), triggersNow()]);
  await scene.createEmbeddedDocuments(docName, structuredClone(missing), { keepId: true });
  const restored = missing.filter((d) => scene[coll].get(d._id)).length;
  if (!restored) fail("Foundry, the system or a module refused, nothing was restored");
  return { result: { ...head(scene, type), restored, ...(restored < missing.length ? { ok: false, warning: `${missing.length - restored} were not restored` } : {}) }, undo: null };
}

/* ---------- reading ---------- */

const inLevel = (scene, type, source, id) => (type === "token" ? source.level === id : !source.levels?.length || list(source.levels).includes(id));

/** One object, in the same words the changes are given in. */
function row(scene, type, doc, details = false) {
  const s = sourceOf(doc);
  const levels = list(scene.levels);
  const levelName = (id) => levels.find((l) => l.id === id)?.name ?? id;
  const out = { id: doc.id };
  const name = labelOf(type, doc);
  if (name) out.name = name;
  if (type === "wall") {
    out.c = s.c;
    if (scene.grid.isSquare) out.from = squareAt(scene, { x: s.c[0] + 1, y: s.c[1] + 1 }), out.to = squareAt(scene, { x: s.c[2] + 1, y: s.c[3] + 1 });
    for (const k of ["move", "sight", "light", "sound"]) out[k] = named(k === "move" ? MOVE : SENSE, s[k]);
    if (s.dir) out.direction = named(DIRECTIONS, s.dir);
    if (s.door) out.door = named(DOORS, s.door), out.state = named(DOOR_STATES, s.ds);
    if (s.threshold && ["light", "sight", "sound"].some((k) => s.threshold[k] != null)) out.threshold = s.threshold;
    if (s.door && s.animation?.type) out.doorAnimation = s.animation;
  } else if (type === "region") {
    out.shapes = s.shapes;
    out.elevation = s.elevation;
    out.behaviors = list(doc.behaviors).map((b) => b.type);
    if (doc.attachment?.token) out.attached = true;
  } else {
    out.x = s.x;
    out.y = s.y;
    let at = { x: s.x, y: s.y };
    const { size } = scene.dimensions;
    if (type === "token" || type === "drawing") at = { x: s.x + size / 2, y: s.y + size / 2 };
    if (type === "tile") at = { x: s.x - s.width * (s.texture?.anchorX ?? 0.5) + size / 2, y: s.y - s.height * (s.texture?.anchorY ?? 0.5) + size / 2 };
    const square = squareAt(scene, at);
    if (square) out.square = square;
    out.elevation = s.elevation;
  }
  if (s.hidden) out.hidden = true;
  if (s.locked) out.locked = true;
  if (levels.length > 1) {
    if (type === "token") out.level = levelName(s.level);
    else if (s.levels?.length || s.levels?.size) out.levels = list(s.levels).map(levelName);
  }
  if (type === "token") Object.assign(out, {
    width: s.width, height: s.height, rotation: s.rotation, disposition: named(DISPOSITIONS, s.disposition),
    actor: s.actorId ? reference(s.actorId, actorName(s.actorId)) : null, linked: !!s.actorLink,
  });
  if (type === "token") {
    // statuses live on the actor, so they are only told where actors may be read
    const statuses = readAllowed("actors") ? [...(doc.actor?.statuses ?? [])] : [];
    if (statuses.length) out.statuses = statuses;
    if (details) {
      for (const [k, v] of Object.entries(tokenRead(s))) out[k] ??= v;
    }
  }
  if (type === "tile") {
    Object.assign(out, { src: s.texture?.src, width: s.width, height: s.height, rotation: s.rotation });
    if (details) {
      const modes = list(s.occlusion?.modes);
      Object.assign(out, { restrictions: s.restrictions, occlusion: { modes: Object.keys(OCCLUSION).filter((k) => modes.includes(OCCLUSION[k])), alpha: s.occlusion?.alpha }, video: s.video });
    }
  }
  if (type === "light") {
    Object.assign(out, { bright: s.config?.bright, dim: s.config?.dim, color: s.config?.color, animation: s.config?.animation?.type });
    if (details) for (const [k] of LIGHT_NUMBERS) out[k] = s.config?.[k];
    else if (s.config?.priority) out.priority = s.config.priority;
  }
  if (type === "sound") Object.assign(out, { path: s.path, radius: s.radius, volume: s.volume, repeat: s.repeat });
  if (type === "note") Object.assign(out, { journal: s.entryId ? reference(s.entryId, entryName(s.entryId)) : null, page: s.pageId ?? undefined });
  if (type === "drawing") Object.assign(out, { shape: s.shape, text: s.text || undefined });
  return out;
}

reads.scene_place_list = (data) => {
  const scene = findScene(data.scene);
  const { size, sceneWidth, sceneHeight, sceneX, sceneY } = scene.dimensions;
  const info = {
    scene: scene.name, sceneId: scene.id, active: !!scene.active,
    grid: { size, distance: scene.grid.distance, units: scene.grid.units, columns: Math.ceil(sceneWidth / size), rows: Math.ceil(sceneHeight / size), mapX: sceneX, mapY: sceneY },
    ...(list(scene.levels).length > 1 ? { levels: list(scene.levels).map((l) => ({ id: l.id, name: l.name, ...l.elevation })) } : {}),
  };
  if (!data.type) return { ...info, placed: Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, list(scene[t.coll]).length])) };
  const { coll } = typeOf(data.type);
  const needle = String(data.name ?? "").toLowerCase();
  const level = data.level === undefined ? null : levelId(scene, data.level);
  const rows = list(scene[coll]).filter((d) => {
    const s = sourceOf(d);
    return (!needle || labelOf(data.type, d).toLowerCase().includes(needle) || (data.type === "token" && String(actorName(s.actorId) ?? "").toLowerCase().includes(needle)))
      && (data.hidden === undefined || !!s.hidden === data.hidden)
      && (!data.doors || !!s.door)
      && (!level || inLevel(scene, data.type, s, level));
  }).map((d) => row(scene, data.type, d, !!data.details));
  const offset = Math.max(0, Number(data.offset) || 0);
  const limit = Math.min(MAX_BULK, Math.max(1, Number(data.limit) || 50));
  return { ...info, type: data.type, total: rows.length, items: rows.slice(offset, offset + limit), ...(offset + limit < rows.length ? { nextOffset: offset + limit } : {}) };
};

Object.assign(writes, {
  scene_place_create: createObjects,
  scene_place_update: updateObjects,
  scene_place_delete: deleteObjects,
  scene_place_doors: doors,
  scene_place_remove: undoCreate,
  scene_place_revert: undoChange,
  scene_place_restore: undoDelete,
});
