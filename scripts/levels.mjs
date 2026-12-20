// Scene levels, the fog of war reset and the actor a placed token represents, in the Gamemaster's browser.
// Same contract as placeables.mjs; every kind starts with "scene_", so the "scenes" area switch applies.
// Editing a level's settings is scene.update in scenes.mjs.
//
// - a level with explored fog, a token in combat or a region with behaviors among what it holds is not
//   deleted: undo could not put everything back;
// - the Gamemaster confirms deletions, the fog reset (no undo), a change of a token's actor and whatever
//   players would see at once.
import { assertArea, assertReadArea } from "./admin.mjs";
import { TYPES, approve, findObject, findScene, onStage, placeOf, stored, triggered } from "./placeables.mjs";
import { LEVEL_FIELDS, checkValue } from "./scenes.mjs";
import { file } from "./token-fields.mjs";
import { matchDocs } from "./match.mjs";

export const reads = {};
export const writes = {};

/** Most objects one level deletion may take with it (all of them are kept for undo). */
export const MAX_LEVEL_OBJECTS = 2000;
const SORT_STEP = 100_000;

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const fail = (why) => { throw new Error(why); };
const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** Comparable text: keys sorted, without the bookkeeping Foundry changes on its own. */
const clean = (v) => (Array.isArray(v) ? v.map(clean) : v instanceof Set ? [...v].sort() : isPlain(v)
  ? Object.fromEntries(Object.keys(v).filter((k) => k !== "_stats").sort().map((k) => [k, clean(v[k])])) : v);
const json = (v) => JSON.stringify(clean(v ?? null));
const sourceOf = (doc) => doc._source ?? doc.toObject();
const nameOf = (doc) => doc.name || doc.text || "";
const levelsOf = (source) => list(source.levels);
const head = (scene) => ({ scene: scene.name, sceneId: scene.id });
const levelHead = (level) => ({ id: level.id, name: level.name });
const visibleReason = (scene) => (scene.active
  ? say("To jest aktywna scena: gracze zobaczą zmianę od razu.", "This is the active scene: players see the change at once.")
  : say("Gracze właśnie oglądają tę scenę.", "Players are viewing this scene right now."));

function findLevel(scene, ref) {
  const all = list(scene.levels);
  const byId = all.find((l) => l.id === ref);
  if (byId) return byId;
  const hits = matchDocs(all, ref);
  if (hits.length === 1) return hits[0];
  return fail(hits.length ? `several levels are named "${ref}", use an id` : `no level "${ref}" (levels: ${all.map((l) => l.name).join(", ") || "-"})`);
}

async function fogOf(scene, level) {
  const cls = getDocumentClass("FogExploration");
  return list(await cls.database.get(cls, { query: { scene: scene.id, ...(level ? { level } : {}) } }));
}

const inCombat = (scene, id) => list(game.combats).some((c) => list(c.combatants).some((x) => x.tokenId === id && (x.sceneId ?? scene.id) === scene.id));

/* ---------- adding ---------- */

async function levelData(scene, name, values) {
  const cls = getDocumentClass("Level");
  if (!isPlain(values)) fail("values is {path: value}");
  const flat = {};
  for (let [path, value] of Object.entries({ ...values, name })) {
    if (!LEVEL_FIELDS.includes(path)) fail(`"${path}" is not a level setting (known: ${LEVEL_FIELDS.join(", ")})`);
    if (value === undefined) continue;
    if (json(value).includes("[REDACTED]")) fail(`${path}: a filtered value cannot be written back`);
    if (path === "visibility.levels") {
      if (!Array.isArray(value)) fail(`${path} is a list of levels`);
      value = value.map((ref) => findLevel(scene, ref).id);
    } else {
      if (value === "" && /\.src$/.test(path)) value = null;
      checkValue(cls.schema.getField(path), value, path);
      if (value !== null && /\.src$/.test(path)) value = await file(value, path);
    }
    flat[path] = value;
  }
  if (!String(flat.name ?? "").trim()) fail("a level needs a name");
  flat.sort ??= Math.max(0, ...list(scene.levels).map((l) => sourceOf(l).sort ?? 0)) + SORT_STEP;
  const data = {};
  for (const [path, value] of Object.entries(flat)) {
    const keys = path.split(".");
    let node = data;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = value;
  }
  new cls(structuredClone(data), { parent: scene, strict: true });
  return data;
}

async function addLevel(data, ctx) {
  const scene = findScene(data.scene);
  const made = await levelData(scene, data.name, data.values ?? {});
  const why = onStage(scene) ? [visibleReason(scene)] : [];
  const everywhere = Object.entries(TYPES).filter(([type]) => type !== "token")
    .reduce((n, [, t]) => n + list(scene[t.coll]).filter((d) => !levelsOf(sourceOf(d)).length).length, 0);
  const summary = { ...head(scene), ...(everywhere ? { alsoShownOnIt: `${everywhere} objects that are on all levels` } : {}), ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (data.dryRun) return { ...summary, add: made };
  await approve(ctx, scene, why, [`+ level ${made.name}: ${JSON.stringify(made)}`], () => [!!scene.active, list(scene.levels).map(sourceOf)]);
  const [level] = await scene.createEmbeddedDocuments("Level", [made]);
  if (!level) fail("Foundry, the system or a module refused, no level was added");
  return {
    result: { ...summary, level: levelHead(level) },
    undo: { kind: "scene_level_remove", scene: scene.id, level: level.id, expect: stored(level), confirm: true },
  };
}

/* ---------- deleting ---------- */

/** What goes, and what only loses the level, when it is deleted. Mirrors the server's own rule. */
function contentOf(scene, id) {
  const gone = [];
  const trimmed = [];
  for (const [type, { coll }] of Object.entries(TYPES)) {
    for (const doc of list(scene[coll])) {
      const source = sourceOf(doc);
      if (type === "token") {
        if (source.level === id) gone.push({ type, doc });
        continue;
      }
      const on = levelsOf(source);
      if (!on.includes(id)) continue;
      const rest = on.filter((l) => l !== id);
      if (rest.length) trimmed.push({ type, doc, before: on, after: rest });
      else gone.push({ type, doc });
    }
  }
  return { gone, trimmed };
}

async function planDelete(scene, level) {
  if (list(scene.levels).length < 2) fail("a scene keeps at least one level");
  if (scene.initialLevel?.id === level.id) fail(`"${level.name}" is the initial level of the scene: set another one first (scene_set initialLevel)`);
  const { gone, trimmed } = contentOf(scene, level.id);
  if (gone.length + trimmed.length > MAX_LEVEL_OBJECTS) fail(`more than ${MAX_LEVEL_OBJECTS} objects are on this level: delete it by hand in Foundry`);
  const tokens = new Set(gone.filter((x) => x.type === "token").map((x) => x.doc.id));
  for (const { type, doc } of [...gone, ...trimmed]) {
    if (type !== "region") continue;
    if (list(doc.behaviors).length) fail(`region "${doc.name}" on this level has behaviors: delete the level by hand in Foundry`);
    if (doc.attachment?.token) fail(`region "${doc.name}" on this level is attached to a token: delete the level by hand in Foundry`);
  }
  for (const region of list(scene.regions)) {
    const attached = region.attachment?.token?.id ?? region.attachment?.token;
    if (attached && tokens.has(attached)) fail(`a token on this level has the region "${region.name}" attached: delete the level by hand in Foundry`);
  }
  const fighting = gone.filter((x) => x.type === "token" && inCombat(scene, x.doc.id));
  if (fighting.length) fail(`in combat: ${fighting.map((x) => x.doc.name).join(", ")}. Deleting the level would take them out of it for good: remove them from the combat first`);
  if ((await fogOf(scene, level.id)).length) {
    fail(`"${level.name}" has explored fog of war, which undo could not restore: reset the fog first (scene_fog_reset, cannot be undone) or delete the level by hand in Foundry`);
  }
  const triggers = gone.filter((x) => x.type === "token").flatMap((x) => triggered(scene, x.doc, placeOf(sourceOf(x.doc)), null));
  return {
    gone, trimmed,
    triggers: [...new Map(triggers.map((r) => [r.id, r])).values()],
    seenFrom: list(scene.levels).filter((l) => l.id !== level.id && list(sourceOf(l).visibility?.levels).includes(level.id)).map((l) => l.name),
  };
}

const grouped = (entries) => entries.reduce((out, { type, doc }) => {
  (out[type] ??= []).push({ id: doc.id, ...(nameOf(doc) ? { name: nameOf(doc) } : {}) });
  return out;
}, {});

const planState = (scene, level, plan) => json([!!scene.active, stored(level), plan.gone.map((x) => stored(x.doc)), plan.trimmed.map((x) => stored(x.doc))]);

async function deleteLevel(data, ctx) {
  const scene = findScene(data.scene);
  const level = findLevel(scene, data.level);
  const plan = await planDelete(scene, level);
  const why = [say("Usuwanie poziomu sceny wraz z tym, co na nim stoi.", "A scene level is deleted, with what is placed on it.")];
  if (onStage(scene)) why.push(visibleReason(scene));
  for (const r of plan.triggers) why.push(say(`Zadziała region „${r.name}” (${r.types.join(", ")}).`, `The region "${r.name}" will react (${r.types.join(", ")}).`));
  const summary = {
    ...head(scene), level: levelHead(level),
    deletedWithIt: grouped(plan.gone), removedFromLevel: grouped(plan.trimmed),
    ...(plan.seenFrom.length ? { wasSeenFrom: plan.seenFrom } : {}),
  };
  if (data.dryRun) return { ...summary, gamemasterConfirms: why };
  const rows = [
    `- level ${level.name} [${level.id}]`,
    ...plan.gone.map(({ type, doc }) => `${say("USUNIĘTE", "DELETED")}: ${type} ${nameOf(doc)} [${doc.id}]`),
    ...plan.trimmed.map(({ type, doc }) => `${say("zostaje na innych poziomach", "stays on its other levels")}: ${type} ${nameOf(doc)} [${doc.id}]`),
  ];
  const before = planState(scene, level, plan);
  await approve(ctx, scene, why, rows, () => planState(scene, level, contentOf(scene, level.id)), { danger: true, undo: true });
  // fog, combat and behaviors may have appeared while the dialog was open
  const now = await planDelete(scene, level);
  if (planState(scene, level, now) !== before) fail("the scene changed while the dialog was open, nothing was changed");
  ctx.inTime();
  const kept = {
    level: stored(level),
    documents: plan.gone.map(({ type, doc }) => ({ type, data: stored(doc) })),
    trimmed: plan.trimmed.map(({ type, doc, before: on, after }) => ({ type, id: doc.id, before: on, after })),
  };
  let error;
  try {
    await scene.deleteEmbeddedDocuments("Level", [level.id]);
  } catch (e) {
    error = e;
  }
  if (scene.levels.get(kept.level._id)) throw error ?? new Error("Foundry, the system or a module refused, nothing was deleted");
  return {
    result: { ...summary, ...(error ? { ok: false, error: error.message, warning: "only part may have been applied" } : {}) },
    undo: { kind: "scene_level_restore", scene: scene.id, ...kept, confirm: true },
  };
}

/** Undo of a deletion: everything comes back under its old id; if something is in the way, nothing is written. */
async function restoreLevel(data, ctx) {
  const scene = findScene(data.scene);
  const id = data.level._id;
  const refuse = (why) => { if (!data.force) fail(`not undone, ${why}. Pass force: true to restore what can be restored.`); };
  const there = scene.levels.get(id);
  if (there && json(stored(there)) !== json(data.level)) refuse("the level exists again and differs");

  const missing = [];
  for (const d of data.documents) {
    const doc = scene[TYPES[d.type].coll].get(d.data._id);
    if (!doc) missing.push(d);
    else if (json(stored(doc)) !== json(d.data)) refuse(`${d.type} ${d.data._id} exists again and differs`);
  }
  const back = [];
  for (const t of data.trimmed) {
    const doc = scene[TYPES[t.type].coll].get(t.id);
    if (!doc) {
      refuse(`${t.type} ${t.id} was deleted since`);
      continue;
    }
    const on = json([...levelsOf(sourceOf(doc))].sort());
    if (on === json([...t.before].sort())) continue;
    if (on !== json([...t.after].sort())) refuse(`the levels of ${t.type} ${t.id} were changed since`);
    back.push(t);
  }
  const exists = (level) => level === id || !!scene.levels.get(level);
  const lost = [...missing.flatMap((d) => (d.type === "token" ? [d.data.level] : levelsOf(d.data))), ...back.flatMap((t) => t.before)].filter((l) => !exists(l));
  if (lost.length) refuse("another level these objects were on has been deleted since");
  if (missing.some((d) => d.type === "region" && d.data.behaviors?.length)) fail("a region with behaviors is not restored from here");

  const probes = missing.filter((d) => d.type === "token").map((d) => [new (getDocumentClass("Token"))(structuredClone(d.data), { parent: scene }), placeOf(d.data)]);
  const triggersNow = () => [...new Map(probes.flatMap(([probe, to]) => triggered(scene, probe, null, to)).map((r) => [r.id, r])).values()];
  const why = onStage(scene) ? [visibleReason(scene)] : [];
  for (const r of triggersNow()) why.push(say(`Zadziała region „${r.name}” (${r.types.join(", ")}).`, `The region "${r.name}" will react (${r.types.join(", ")}).`));
  const names = missing.map((d) => `${d.type} ${d.data.name || d.data.text || ""} [${d.data._id}]`);
  const summary = { ...head(scene), level: { id, name: data.level.name }, restore: names };
  if (data.dryRun) return { ...summary, ...(why.length ? { gamemasterConfirms: why } : {}) };
  await approve(ctx, scene, why, [`+ level ${data.level.name}`, ...names.map((n) => `+ ${n}`)],
    () => [!!scene.active, list(scene.levels).map(sourceOf), triggersNow(),
      missing.map((d) => !!scene[TYPES[d.type].coll].get(d.data._id)),
      back.map((t) => levelsOf(scene[TYPES[t.type].coll].get(t.id)?._source ?? {}))]);

  // the level first: everything else is on it
  if (!there) await scene.createEmbeddedDocuments("Level", [structuredClone(data.level)], { keepId: true });
  if (!scene.levels.get(id)) fail("Foundry, the system or a module refused, nothing was restored");
  const problems = [];
  for (const type of Object.keys(TYPES)) {
    const docs = missing.filter((d) => d.type === type).map((d) => structuredClone(d.data));
    const updates = back.filter((t) => t.type === type).map((t) => ({ _id: t.id, levels: t.before }));
    try {
      if (docs.length) await scene.createEmbeddedDocuments(TYPES[type].doc, docs, { keepId: true });
      if (updates.length) await scene.updateEmbeddedDocuments(TYPES[type].doc, updates);
    } catch (e) {
      problems.push(`${type}: ${e.message}`);
    }
  }
  const found = (d) => scene[TYPES[d.type].coll].get(d.data._id);
  const absent = missing.filter((d) => !found(d));
  const differs = missing.filter((d) => found(d) && json(stored(found(d))) !== json(d.data)).map((d) => `${d.type} ${d.data._id}`);
  return {
    result: {
      ...summary,
      ...(differs.length ? { restoredDifferently: differs } : {}),
      ...(absent.length || problems.length ? { ok: false, warning: `${absent.length} objects were not restored; undo again`, problems } : {}),
    },
    undo: null,
  };
}

/** Undo of an addition: only while the level is still empty (and, without force, unchanged). */
async function removeAdded(data, ctx) {
  const scene = findScene(data.scene);
  const level = scene.levels.get(data.level);
  if (!level) {
    const gone = { ...head(scene), note: "nothing to remove" };
    return data.dryRun ? gone : { result: gone, undo: null };
  }
  if (!data.force && json(stored(level)) !== json(data.expect)) fail("not undone, the level was changed since it was added. Pass force: true to delete it anyway.");
  const check = async () => {
    const { gone, trimmed } = contentOf(scene, level.id);
    const count = gone.length + trimmed.length;
    if (count) fail(`not undone, ${count} objects have been put on the level since: use scene_level_delete, which lists them`);
    await planDelete(scene, level);
  };
  await check();
  const why = [say("Usuwanie poziomu sceny.", "A scene level is deleted.")];
  if (onStage(scene)) why.push(visibleReason(scene));
  if (data.dryRun) return { ...head(scene), remove: levelHead(level), gamemasterConfirms: why };
  await approve(ctx, scene, why, [`- level ${level.name} [${level.id}]`], () => [!!scene.active, stored(level)]);
  await check();
  ctx.inTime();
  await scene.deleteEmbeddedDocuments("Level", [level.id]);
  if (scene.levels.get(data.level)) fail("Foundry, the system or a module refused, nothing was deleted");
  return { result: { ...head(scene), removed: data.level }, undo: null };
}

/* ---------- order ---------- */

const sortsNow = (scene) => Object.fromEntries(list(scene.levels).map((l) => [l.id, sourceOf(l).sort ?? 0]));
const inOrder = (scene, sorts) => list(scene.levels).sort((a, b) => sorts[a.id] - sorts[b.id]).map((l) => l.name);

async function writeSorts(ctx, scene, sorts, dryRun) {
  const before = sortsNow(scene);
  const changed = Object.keys(sorts).filter((id) => id in before && before[id] !== sorts[id]);
  const why = onStage(scene) && changed.length ? [visibleReason(scene)] : [];
  const summary = { ...head(scene), before: inOrder(scene, before), after: inOrder(scene, { ...before, ...sorts }), ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (dryRun || !changed.length) return { summary, changed: [] };
  await approve(ctx, scene, why, [`${summary.before.join(", ")} → ${summary.after.join(", ")}`], () => [!!scene.active, sortsNow(scene)]);
  await scene.updateEmbeddedDocuments("Level", changed.map((id) => ({ _id: id, sort: sorts[id] })));
  const done = changed.filter((id) => sortsNow(scene)[id] !== before[id]);
  if (!done.length) fail("Foundry, the system or a module refused, nothing was changed");
  return { summary, changed: done, before };
}

async function reorderLevels(data, ctx) {
  const scene = findScene(data.scene);
  const ids = (Array.isArray(data.order) ? data.order : []).map((ref) => findLevel(scene, ref).id);
  if (ids.length !== list(scene.levels).length || new Set(ids).size !== ids.length) {
    fail(`order lists every level of the scene once: ${list(scene.levels).map((l) => l.name).join(", ")}`);
  }
  const now = sortsNow(scene);
  const already = ids.every((id, i) => !i || now[ids[i - 1]] < now[id]);
  const sorts = already ? now : Object.fromEntries(ids.map((id, i) => [id, (i + 1) * SORT_STEP]));
  const { summary, changed, before } = await writeSorts(ctx, scene, sorts, data.dryRun);
  if (data.dryRun) return summary;
  if (!changed.length) return { result: { ...summary, note: "nothing needed to change" }, undo: null };
  const pick = (table) => Object.fromEntries(changed.map((id) => [id, table[id]]));
  return { result: summary, undo: { kind: "scene_level_sort", scene: scene.id, sorts: pick(before), expect: pick(sortsNow(scene)), confirm: true } };
}

async function restoreOrder(data, ctx) {
  const scene = findScene(data.scene);
  const now = sortsNow(scene);
  if (!data.force && Object.entries(data.expect).some(([id, v]) => now[id] !== v && now[id] !== data.sorts[id])) {
    fail("not undone, the order was changed since. Pass force: true to overwrite.");
  }
  const { summary } = await writeSorts(ctx, scene, data.sorts, data.dryRun);
  return data.dryRun ? summary : { result: summary, undo: null };
}

/* ---------- fog of war ---------- */

async function resetFog(data, ctx) {
  const scene = findScene(data.scene);
  const found = await fogOf(scene);
  const users = [...new Set(found.map((f) => f.user?.id ?? f.user ?? sourceOf(f).user))];
  const why = [say("Kasowanie mgły wojny: cała odkryta mapa wszystkich graczy przepadnie. Tego NIE DA SIĘ cofnąć.",
    "Fog of war reset: everything every player has explored is lost. This CANNOT be undone.")];
  if (onStage(scene)) why.push(visibleReason(scene));
  const summary = { ...head(scene), explorations: found.length, users: users.map((id) => game.users.get(id)?.name ?? id), notUndoable: true };
  if (data.dryRun) return { ...summary, gamemasterConfirms: why };
  if (!found.length && !onStage(scene)) return { result: { ...summary, note: "nothing is explored, nothing to reset" }, undo: null };
  await approve(ctx, scene, why, [`${scene.name}: ${found.length}`, ...summary.users], () => !!scene.active, { danger: true, undo: false });
  // the request the fog manager sends, for this scene whether or not the Gamemaster is viewing it
  game.socket.emit("resetFog", scene.id);
  let left = found.length;
  for (let i = 0; left && i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    left = (await fogOf(scene)).length;
  }
  return {
    result: { ...summary, ...(left ? { ok: false, warning: `the server has not confirmed it: ${left} explorations are still there` } : { reset: true }) },
    undo: null,
  };
}

/* ---------- which actor a token represents ---------- */

const filled = (v) => v !== null && v !== "" && !(typeof v === "object" && !Object.keys(v).length);

/** What an unlinked token holds of its own, as data that can be written back; empty for a linked one. */
function ownData(token) {
  const source = sourceOf(token);
  if (source.actorLink || !source.delta) return {};
  return Object.fromEntries(Object.entries(structuredClone(source.delta))
    .filter(([key, v]) => key !== "_id" && key !== "_stats" && filled(v)));
}

const described = (data) => Object.entries(data).map(([key, v]) => (Array.isArray(v) ? `${key} (${v.length})` : key));

const actorState = (scene, token) => json([!!scene.active, stored(token), inCombat(scene, token.id)]);

/** Point the token at an actor, emptying its own data first and then giving it `data`. */
async function writeActor(scene, token, actorId, data) {
  const now = () => scene.tokens.get(token.id);
  const had = ownData(now());
  const put = (delta) => scene.updateEmbeddedDocuments("Token", [{ _id: token.id, delta: structuredClone(delta) }]);
  // Foundry's own "reset to the base actor"
  if (Object.keys(had).length) await now().delta.restore();
  try {
    await scene.updateEmbeddedDocuments("Token", [{ _id: token.id, actorId }]);
    if (sourceOf(now()).actorId !== actorId) fail("Foundry, the system or a module refused, nothing was changed");
  } catch (e) {
    if (Object.keys(had).length) await put(had);
    throw e;
  }
  if (!Object.keys(data).length) return;
  await put(data);
  if (!Object.keys(ownData(now())).length) fail("Foundry, the system or a module refused the token's own data: undo again");
}

function refuseCombat(scene, token) {
  if (inCombat(scene, token.id)) fail(`token "${token.name}" is in combat, which remembers its actor: remove it from the combat first`);
}

async function tokenActor(data, ctx) {
  assertReadArea("actors");
  const scene = findScene(data.scene);
  const token = findObject(scene, "token", data.token);
  const actor = game.actors.get(data.actor) ?? fail(`no actor "${data.actor}" in the world`);
  const old = sourceOf(token).actorId;
  if (old === actor.id) {
    const same = { ...head(scene), token: token.name, note: "nothing needed to change" };
    return data.dryRun ? same : { result: same, undo: null };
  }
  refuseCombat(scene, token);
  const lost = described(ownData(token));
  // the name alone is what placing a renamed token leaves there; more is actor data
  const actorData = lost.some((k) => k !== "name");
  if (actorData && !data.dryRun) assertArea("actors");
  const why = [say("Token zacznie reprezentować innego aktora.", "The token will represent another actor.")];
  if (lost.length) why.push(say(`Własne dane tokenu zostaną wyzerowane: ${lost.join(", ")}.`, `The token's own data is reset: ${lost.join(", ")}.`));
  if (onStage(scene) && !token.hidden) why.push(visibleReason(scene));
  const names = { token: token.name, tokenId: token.id, before: { id: old, name: game.actors.get(old)?.name ?? null }, after: { id: actor.id, name: actor.name } };
  const summary = { ...head(scene), ...names, ...(lost.length ? { resetsTokenData: lost } : {}), keeps: "the token's name, image and settings (change them with scene_change)" };
  if (data.dryRun) return { ...summary, gamemasterConfirms: why };
  await approve(ctx, scene, why, [`${token.name} [${token.id}]: ${names.before.name ?? old} → ${actor.name}`], () => actorState(scene, token));
  if (actorData) assertArea("actors");
  const delta = ownData(token);
  await writeActor(scene, token, actor.id, {});
  return {
    result: summary,
    undo: {
      kind: "scene_token_actor_restore", scene: scene.id, token: token.id, actor: old, delta,
      expect: { actorId: actor.id, delta: structuredClone(sourceOf(scene.tokens.get(token.id)).delta ?? null) }, confirm: true,
    },
  };
}

async function restoreActor(data, ctx) {
  assertReadArea("actors");
  const scene = findScene(data.scene);
  const token = scene.tokens.get(data.token) ?? fail("not undone, the token is gone");
  const actor = game.actors.get(data.actor) ?? fail("not undone, the actor the token represented before is gone");
  const source = sourceOf(token);
  // switched back by hand, or an earlier undo stopped halfway: the token's own data may still be missing
  const switched = source.actorId === data.actor;
  if (switched && (!Object.keys(data.delta).length || Object.keys(ownData(token)).length)) {
    const same = { ...head(scene), note: "nothing to restore" };
    return data.dryRun ? same : { result: same, undo: null };
  }
  if (!data.force && !switched && (source.actorId !== data.expect.actorId || json(source.delta) !== json(data.expect.delta))) {
    fail("not undone, the token was changed since. Pass force: true to overwrite.");
  }
  refuseCombat(scene, token);
  // own data is written back, or what the token gained since is emptied: both change actor data
  const actorData = () => Object.keys(data.delta).length || Object.keys(ownData(token)).some((k) => k !== "name");
  if (actorData() && !data.dryRun) assertArea("actors");
  const why = [say("Token wróci do poprzedniego aktora.", "The token goes back to its former actor.")];
  if (onStage(scene) && !token.hidden) why.push(visibleReason(scene));
  const summary = { ...head(scene), token: token.name, actor: { id: actor.id, name: actor.name } };
  if (data.dryRun) return { ...summary, gamemasterConfirms: why };
  await approve(ctx, scene, why, [`${token.name} [${token.id}] → ${actor.name}`], () => actorState(scene, token));
  if (actorData()) assertArea("actors");
  // what the token gained with the other actor does not fit the old one: it is emptied first
  await writeActor(scene, token, data.actor, data.delta);
  return { result: summary, undo: null };
}

Object.assign(writes, {
  scene_level_add: addLevel,
  scene_level_delete: deleteLevel,
  scene_level_reorder: reorderLevels,
  scene_level_remove: removeAdded,
  scene_level_restore: restoreLevel,
  scene_level_sort: restoreOrder,
  scene_fog_reset: resetFog,
  scene_token_actor: tokenActor,
  scene_token_actor_restore: restoreActor,
});
