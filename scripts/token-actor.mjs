// The own data of a token on a scene: for an UNLINKED token its synthetic actor (Foundry's ActorDelta:
// health and other system values, name, picture, items), for a LINKED token the world actor it is.
// Same contract as tokens.mjs; every kind is "scene_unlinked_*": it needs the scenes area and the actors area.
// (Effects of such a token go through the effect tools, which take a scene and a token as well.)
//
// - values are checked against the actor's data model before anything is written, and read back afterwards;
// - undo puts the changed values back (for an unlinked token a value that was inherited becomes the token's own);
// - the Gamemaster confirms what players would see and changes of several tokens at once.
import * as view from "./dialog-view.mjs";
import { assertArea, assertReadArea } from "./admin.mjs";
import { findObject, findScene } from "./placeable-data.mjs";
import { IMAGE, file, nest } from "./token-fields.mjs";
import { matchDocs } from "./match.mjs";
import { expand, capped } from "./guard.mjs";
import { checkSystem, checkSubtype } from "./system-check.mjs";
import { approve, visible, SEVERAL } from "./tokens.mjs";
import { applyPlan, record, undoable, revert } from "./embedded.mjs";
import { leaves } from "./effect-fields.mjs";
import { isPlain, fail, say, strip, get, json, equal, list } from "./util.mjs";

export const reads = {};
export const writes = {};


const rights = (data) => {
  (data.dryRun || data.kind.endsWith("_get") ? assertReadArea : assertArea)("actors");
};

/** {token, scene, actor, linked, name, note, key} */
function target(scene, ref) {
  const token = findObject(scene, "token", ref);
  const actor = token.actor ?? fail(`token "${token.name}" has no actor`);
  const linked = !!token.actorLink;
  return {
    token, scene, actor, linked, name: token.name,
    note: linked
      ? say(`Token „${token.name}” jest powiązany z aktorem „${actor.name}”: to jest aktor ze świata, zmiana dotknie wszystkich jego powiązanych tokenów.`, `Token "${token.name}" is linked to actor "${actor.name}": this is the world actor, so the change reaches every linked token of it.`)
      : undefined,
    key: { scene: scene.id, token: token.id },
  };
}

const fromKey = (e) => {
  const scene = game.scenes.get(e.scene);
  const token = scene?.tokens.get(e.token);
  if (!token?.actor) fail("the token is gone");
  return { token, scene, actor: token.actor, name: token.name, linked: !!token.actorLink };
};

const itemLine = (i) => ({ id: i.id, name: i.name, type: i.type, ...(i.system?.quantity !== undefined ? { quantity: i.system.quantity } : {}) });

/* ---------- read ---------- */

reads.scene_unlinked_get = (data) => {
  rights(data);
  const t = target(findScene(data.scene), data.token);
  const source = t.actor.toObject();
  const paths = data.paths?.length ? data.paths : null;
  const pick = (path) => get(source, path) ?? null;
  const delta = !t.linked && t.token.delta ? strip(t.token.delta.toObject?.() ?? t.token.delta._source ?? {}) : null;
  return {
    token: t.name, id: t.token.id, linked: t.linked, ...(t.note ? { note: t.note } : {}),
    actor: {
      id: t.actor.id, baseActor: t.token.actorId ?? null, name: t.actor.name, type: t.actor.type, img: t.actor.img,
      ...(paths ? { values: Object.fromEntries(paths.map((p) => [p, pick(p)])) } : { system: source.system }),
      items: list(t.actor.items).map(itemLine),
      effects: list(t.actor.effects).map((e) => ({ id: e.id, name: e.name, disabled: !!e.disabled })),
    },
    ...(delta ? {
      // only what the token has of its own; everything else comes from the world actor
      ownData: {
        ...(delta.name != null ? { name: delta.name } : {}), ...(delta.img != null ? { img: delta.img } : {}),
        ...(delta.system && Object.keys(delta.system).length ? { system: delta.system } : {}),
        items: delta.items?.length ?? 0, effects: delta.effects?.length ?? 0,
      },
    } : {}),
  };
};

/* ---------- values ---------- */

const KEYS = ["name", "img", "system"];

/** {path: value} of what may be set: name, img and values under system. Flat paths or nested objects. */
async function asked(set) {
  if (!isPlain(set) || !Object.keys(set).length) fail("set is {path: value}, e.g. {\"system.attributes.hp.value\": 3}");
  const nested = expand(set);
  for (const k of Object.keys(nested)) if (!KEYS.includes(k)) fail(`"${k}" cannot be set here (name, img and system.* can)`);
  if (nested.name !== undefined && (typeof nested.name !== "string" || !nested.name.trim() || /[\n\t]/.test(nested.name))) fail("name is one line of text");
  if (nested.img !== undefined) {
    nested.img = await file(nested.img, "img");
    if (!IMAGE.test(nested.img)) fail("img is a picture file");
  }
  return nested;
}

async function changeValues(data, ctx) {
  rights(data);
  const scene = findScene(data.scene);
  const nested = await asked(data.set);
  const plan = [];
  for (const ref of capped(data.tokens, "the tokens")) {
    const t = target(scene, ref);
    if (plan.some((p) => p.actor === t.actor)) continue;
    checkSystem("Actor", t.actor.type, nested.system);
    const source = t.actor.toObject();
    const probe = new (getDocumentClass("Actor"))(foundry.utils.deepClone(source), {});
    probe.updateSource(foundry.utils.deepClone(nested), { fallback: false });
    const after = probe.toObject();
    const changes = Object.entries(leaves(nested)).map(([path, to]) => ({ path, before: get(source, path) ?? null, after: to }))
      .filter((c) => !equal(c.before, c.after));
    for (const c of changes) if (!equal(get(after, c.path) ?? null, c.after)) fail(`${t.name}: ${c.path} would be stored as ${json(get(after, c.path))}, not ${json(c.after)}`);
    if (changes.length) plan.push({ ...t, changes });
  }
  const why = [];
  if (plan.some(visible)) why.push(say("Gracze zobaczą zmianę.", "Players see the change."));
  if (plan.length > 1) why.push(SEVERAL());
  const out = { changes: plan.map((p) => ({ token: p.name, linked: p.linked, ...(p.note ? { note: p.note } : {}), values: p.changes })) };
  if (data.dryRun) return { ...out, ...(why.length ? { gamemasterConfirms: why } : {}), gamemasterAsked: why.length > 0 };
  if (!plan.length) return { result: { note: "nothing needed to change" }, undo: null };
  const rows = () => plan.map((p) => ({ li: view.group({
    type: "Actor", name: p.name, img: p.actor.img, tech: [p.token.uuid ?? p.token.id, ...p.changes.map((c) => c.path)], seen: visible(p),
    head: p.note ? view.note(p.note) : "",
    rows: p.changes.map((c) => view.change(view.fieldLabel(c.path, "Actor", p.actor.type), c.before, c.after)),
  }) }));
  await approve(ctx, say("Claude chce zmienić dane tokenów", "Claude wants to change token data"), why, rows,
    () => plan.map((p) => [p.actor.toObject(), visible(p)]), { players: plan.some(visible), undo: true });

  const done = [];
  let error;
  for (const p of plan) {
    ctx.inTime();
    try {
      await p.actor.update(foundry.utils.deepClone(nest(Object.fromEntries(p.changes.map((c) => [c.path, c.after])))));
    } catch (e) {
      error = e;
    }
    const now = p.actor.toObject();
    const real = p.changes.map((c) => ({ ...c, asked: c.after, after: get(now, c.path) ?? null })).filter((c) => !equal(c.before, c.after));
    if (real.length) done.push({ ...p, changes: real });
    if (error) break;
  }
  if (!done.length) throw error ?? new Error("Foundry, the system or a module refused, nothing was changed");
  const differs = done.flatMap((d) => d.changes.filter((c) => !equal(c.after, c.asked)).map((c) => ({ token: d.name, path: c.path, asked: c.asked, stored: c.after })));
  return {
    result: {
      changed: done.map((d) => ({ token: d.name, linked: d.linked, ...(d.note ? { note: d.note } : {}), changes: Object.fromEntries(d.changes.map((c) => [c.path, { before: c.before, after: c.after }])) })),
      ...(differs.length ? { storedDifferently: differs } : {}),
      ...(error ? { ok: false, error: error.message, warning: "only part may have been applied" } : {}),
    },
    undo: { kind: "scene_unlinked_revert", confirm: true, entries: done.map((d) => ({ ...d.key, before: Object.fromEntries(d.changes.map((c) => [c.path, c.before])), expect: Object.fromEntries(d.changes.map((c) => [c.path, c.after])) })) },
  };
}

async function revertValues(data, ctx) {
  rights(data);
  const plan = [];
  for (const e of data.entries) {
    const t = fromKey(e);
    const now = t.actor.toObject();
    const changes = Object.entries(e.before).map(([path, to]) => ({ path, before: get(now, path) ?? null, after: to })).filter((c) => !equal(c.before, c.after));
    if (!data.force && changes.some((c) => !equal(c.before, e.expect[c.path]))) fail("not undone, somebody changed it since. Pass force: true to overwrite.");
    if (changes.length) plan.push({ ...t, changes });
  }
  const why = plan.some(visible) ? [say("Gracze zobaczą zmianę.", "Players see the change.")] : [];
  if (plan.length > 1) why.push(SEVERAL());
  if (data.dryRun) return { restore: plan.map((p) => p.name), ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (!plan.length) return { result: { note: "nothing to restore" }, undo: null };
  await approve(ctx, say("Claude chce cofnąć zmianę danych tokenów", "Claude wants to undo a change of token data"), why, plan.map((p) => p.name),
    () => plan.map((p) => [p.actor.toObject()]), { players: plan.some(visible), undo: false });
  for (const p of plan) {
    ctx.inTime();
    await p.actor.update(foundry.utils.deepClone(nest(Object.fromEntries(p.changes.map((c) => [c.path, c.after])))));
  }
  return { result: { restored: plan.map((p) => p.name) }, undo: null };
}

/* ---------- items ---------- */

const ITEM_KEYS = ["name", "type", "img", "system", "sort"];

async function itemData(input, creating) {
  if (!isPlain(input)) fail("an item is an object");
  const data = expand(input);
  for (const k of Object.keys(data)) if (!(creating ? ITEM_KEYS : ITEM_KEYS.filter((x) => x !== "type")).includes(k)) fail(`item: "${k}" cannot be set (${ITEM_KEYS.filter((x) => creating || x !== "type").join(", ")})`);
  if (creating && !data.name) fail("a new item needs a name");
  if (data.name !== undefined && (typeof data.name !== "string" || !data.name.trim() || /[\n\t]/.test(data.name))) fail("item name is one line of text");
  if (data.img !== undefined) {
    data.img = await file(data.img, "img");
    if (!IMAGE.test(data.img)) fail("img is a picture file");
  }
  return data;
}

async function changeItems(data, ctx) {
  rights(data);
  const t = target(findScene(data.scene), data.token);
  const steps = [];
  const itemOf = (ref) => {
    const hits = matchDocs(list(t.actor.items), ref);
    if (hits.length === 1) return hits[0];
    return fail(hits.length ? `several items of "${t.name}" match "${ref}", use an id: ${hits.map((i) => `${i.name} [${i.id}]`).join("; ")}` : `no item "${ref}" on "${t.name}"`);
  };
  const Item = getDocumentClass("Item");
  const touched = new Set();
  const once = (doc) => { if (touched.has(doc.id)) fail(`item "${doc.name}" is given twice (in update and/or remove)`); touched.add(doc.id); return doc; };
  for (const input of data.add ?? []) {
    const made = await itemData(input, true);
    checkSubtype("Item", made.type);
    checkSystem("Item", made.type, made.system);
    const _id = foundry.utils.randomID();
    const after = strip(new Item(foundry.utils.deepClone({ ...made, _id }), { strict: true }).toObject());
    steps.push({ action: "create", id: _id, name: after.name, data: { ...made, _id }, after, before: null });
  }
  for (const u of data.update ?? []) {
    const doc = once(itemOf(u.item));
    const set = await itemData(u.set ?? fail("give set for every item"), false);
    if (!Object.keys(set).length) fail("set is empty");
    checkSystem("Item", doc.type, set.system);
    const clone = doc.clone({}, { keepId: true });
    clone.updateSource(foundry.utils.deepClone(set), { fallback: false });
    const before = strip(doc.toObject());
    const after = strip(clone.toObject());
    const paths = Object.keys(leaves(set)).filter((p) => !equal(get(before, p), get(after, p)));
    for (const [p, v] of Object.entries(leaves(set))) if (!equal(get(after, p), v)) fail(`${doc.name}: ${p} would be stored as ${json(get(after, p))}, not ${json(v)}`);
    if (paths.length) steps.push({ action: "update", id: doc.id, name: doc.name, set, before, after, paths });
  }
  for (const ref of data.remove ?? []) {
    const doc = once(itemOf(ref));
    steps.push({ action: "delete", id: doc.id, name: doc.name, before: strip(doc.toObject()), after: null });
  }
  if (!steps.length && !(data.add ?? []).length && !(data.update ?? []).length && !(data.remove ?? []).length) fail("give add, update or remove");
  if (steps.length > 100) fail("at most 100 changes in one request");

  const seen = visible(t);
  const why = [];
  if (seen) why.push(say("Gracze zobaczą zmianę.", "Players see the change."));
  if (steps.length > 1) why.push(SEVERAL());
  if (steps.some((s) => s.action === "delete")) why.push(say("Przedmioty zostaną usunięte.", "Items are deleted."));
  const out = { token: t.name, linked: t.linked, ...(t.note ? { note: t.note } : {}) };
  const rowsOf = () => steps.map((s) => (s.action === "create" ? view.added(`${s.name} (${s.after.type})`)
    : s.action === "delete" ? view.removed(`${s.name} (${s.before.type})`)
      : view.note(`${s.name}`) + s.paths.map((p) => view.change(view.fieldLabel(p, "Item", s.before.type), get(s.before, p) ?? null, get(s.after, p) ?? null)).join("")));
  if (data.dryRun) {
    return { ...out, items: steps.map((s) => ({ action: s.action, id: s.id, name: s.name, ...(s.paths ? { changes: s.paths.map((p) => ({ path: p, before: get(s.before, p) ?? null, after: get(s.after, p) ?? null })) } : {}) })), ...(why.length ? { gamemasterConfirms: why } : {}), gamemasterAsked: why.length > 0 };
  }
  if (!steps.length) return { result: { ...out, note: "nothing needed to change" }, undo: null };
  const rows = () => [{ li: view.group({ type: "Actor", name: t.name, img: t.actor.img, tech: [t.token.uuid ?? t.token.id, ...steps.map((s) => s.id)], seen, head: t.note ? view.note(t.note) : "", rows: rowsOf() }) }];
  await approve(ctx, say("Claude chce zmienić przedmioty tokenu", "Claude wants to change the items of a token"), why, rows,
    () => [list(t.actor.items).map((i) => strip(i.toObject())), seen], { players: seen, undo: true });

  const done = await applyPlan(t.actor, "Item", "items", steps.map(({ action, id, data: d, set }) => ({ action, id, data: d, set })), ctx);
  if (!done.created.length && !done.removed.length && !done.changed.length) throw done.error ?? new Error("Foundry, the system or a module refused, nothing was changed");
  return {
    result: {
      ...out,
      created: done.created.map((id) => ({ id, name: steps.find((s) => s.id === id)?.name })),
      deleted: done.removed.map((d) => ({ id: d._id, name: d.name })),
      changed: done.changed.map((c) => ({ id: c._id, name: steps.find((s) => s.id === c._id)?.name, changes: Object.fromEntries(Object.keys(c.after).map((p) => [p, { before: c.before[p], after: c.after[p] }])) })),
      ...(done.error ? { ok: false, error: done.error.message, warning: "only part may have been applied" } : {}),
    },
    undo: { kind: "scene_unlinked_items_revert", ...t.key, ...record(done), confirm: true },
  };
}

async function revertItems(data, ctx) {
  rights(data);
  const t = fromKey(data);
  const entry = { created: data.created, removed: data.removed, changed: data.changed };
  const problem = undoable(t.actor, "items", entry);
  if (problem && !data.force) fail(`not undone, ${problem}. Pass force: true to overwrite.`);
  const seen = visible(t);
  const why = seen ? [say("Gracze zobaczą zmianę.", "Players see the change.")] : [];
  if (data.dryRun) return { restore: t.name, created: data.created.length, removed: data.removed.length, changed: data.changed.length };
  await approve(ctx, say("Claude chce cofnąć zmianę przedmiotów", "Claude wants to undo a change of items"), why, [t.name],
    () => [list(t.actor.items).map((i) => strip(i.toObject())), seen], { players: seen, undo: false });
  return { result: { restored: t.name, ...(await revert(t.actor, "Item", "items", entry, ctx)) }, undo: null };
}

Object.assign(writes, {
  scene_unlinked_update: changeValues,
  scene_unlinked_revert: revertValues,
  scene_unlinked_items: changeItems,
  scene_unlinked_items_revert: revertItems,
});
