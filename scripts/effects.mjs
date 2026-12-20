// Active Effects (modifiers, durations, statuses) of world actors, of their items and of the actors of
// placed tokens, in the Gamemaster's browser. Same contract as tokens.mjs. Kinds starting with "actor_"
// need the actors area; "scene_" ones (a token is named) the scenes area as well as the actors area.
//
// - an unlinked token has an actor of its own (its ActorDelta): its effects are changed there, never on the world actor;
//   a linked token IS the world actor and the answer says so;
// - every effect is checked by Foundry's own data model before anything is written;
// - the Gamemaster confirms what players would see, several effects, deletions and effects that change values;
// - undo puts back exactly what was created, deleted or changed.
import * as view from "./dialog-view.mjs";
import { assertArea, assertReadArea } from "./admin.mjs";
import { findObject, findScene } from "./placeable-data.mjs";
import { IMAGE, file } from "./token-fields.mjs";
import { matchDocs } from "./match.mjs";
import { approve, visible, SEVERAL, findActor } from "./tokens.mjs";
import { capped } from "./guard.mjs";
import { applyPlan, record, undoable, revert } from "./embedded.mjs";
import { effectInput, describeEffect, describeChange, describeDuration, leaves } from "./effect-fields.mjs";
import { fail, say, pl, strip, get, json, equal, list } from "./util.mjs";

export const reads = {};
export const writes = {};


/* ---------- the target: an actor, or the actor of a token; the effects of it or of one of its items ---------- */

function resolve(data) {
  const onToken = data.kind.startsWith("scene_");
  if (onToken) (data.dryRun || data.kind.endsWith("_list") ? assertReadArea : assertArea)("actors");
  let actor, token, scene;
  if (onToken) {
    scene = findScene(data.scene);
    token = findObject(scene, "token", data.token);
    actor = token.actor ?? fail(`token "${token.name}" has no actor, so it has no effects`);
  } else {
    actor = findActor(data.actor);
  }
  let item = null;
  if (data.item !== undefined) {
    const hits = matchDocs(list(actor.items), data.item);
    if (hits.length !== 1) fail(hits.length ? `several items of "${actor.name}" match "${data.item}": ${hits.map((i) => `${i.name} [${i.id}]`).join(", ")}` : `"${actor.name}" has no item "${data.item}"`);
    item = hits[0];
  }
  const linked = !token || !!token.actorLink;
  return {
    actor, token, scene, item, parent: item ?? actor, linked,
    name: `${token?.name ?? actor.name}${item ? ` / ${item.name}` : ""}`,
    note: token && linked ? say(`Token „${token.name}” jest powiązany z aktorem „${actor.name}”: zmiana dotyczy aktora ze świata, więc dotknie wszystkich jego powiązanych tokenów.`, `Token "${token.name}" is linked to actor "${actor.name}": this changes the world actor, so every linked token of it changes too.`)
      : token ? say("Niepowiązany token ma własne efekty: zmiana dotyczy tylko tego tokenu.", "An unlinked token has effects of its own: only this token changes.") : undefined,
    key: token ? { scene: scene.id, token: token.id, ...(item ? { item: item.id } : {}) } : { actor: actor.id, ...(item ? { item: item.id } : {}) },
  };
}

/** The actor and item of a stored key (for undo). */
function fromKey(data) {
  const onToken = data.kind.startsWith("scene_");
  const scene = onToken ? game.scenes.get(data.scene) : null;
  const token = onToken ? scene?.tokens.get(data.token) : null;
  const actor = onToken ? token?.actor : game.actors.get(data.actor);
  if (!actor) fail(onToken ? "the token is gone" : "the actor is gone");
  const item = data.item ? actor.items.get(data.item) ?? fail("the item is gone") : null;
  return { actor, token, scene, item, parent: item ?? actor, name: token?.name ?? actor.name };
}

const effectOf = (t, ref) => {
  const hits = matchDocs(list(t.parent.effects), ref);
  if (hits.length === 1) return hits[0];
  return fail(hits.length ? `several effects of "${t.name}" match "${ref}", use an id: ${hits.map((e) => `${e.name} [${e.id}]`).join("; ")}`
    : `no effect "${ref}" on "${t.name}" (effects: ${list(t.parent.effects).map((e) => e.name).join(", ") || "none"})`);
};

const summary = (e, from) => {
  const data = e.toObject();
  return {
    id: e.id, name: e.name, img: e.img, ...(from ? { item: { id: from.id, name: from.name } } : {}),
    disabled: !!e.disabled, active: e.active ?? undefined, suppressed: e.isSuppressed ?? undefined, transfer: !!e.transfer,
    origin: e.origin ?? null, statuses: [...(e.statuses ?? [])],
    duration: describeDuration(data.duration, pl()), expiry: data.duration?.expiry ?? null,
    does: describeEffect(data, pl()).does, changes: data.system?.changes ?? data.changes ?? [],
    ...(data.description ? { description: data.description } : {}),
  };
};

reads.actor_effect_list = reads.scene_effect_list = (data) => {
  const t = resolve(data);
  const own = list(t.parent.effects).map((e) => summary(e, t.item));
  // an actor also carries the effects of its items; they pass to it when "transfer" is on
  const fromItems = t.item || data.withItems === false ? [] : list(t.actor.items).flatMap((i) => list(i.effects).map((e) => summary(e, i)));
  return { target: t.name, actor: t.actor.id, linked: t.linked, ...(t.note ? { note: t.note } : {}), effects: own, ...(fromItems.length ? { itemEffects: fromItems } : {}) };
};

/* ---------- planning ---------- */

const KNOWN_STATUS = (id) => Object.values(globalThis.CONFIG?.statusEffects ?? {}).some((s) => s?.id === id);

async function effectData(input, creating) {
  const out = effectInput(input, { creating });
  if (out.img !== undefined) {
    out.img = await file(out.img, "img");
    if (!IMAGE.test(out.img)) fail("img is a picture file");
  }
  const unknown = (out.statuses ?? []).filter((id) => !KNOWN_STATUS(id));
  if (unknown.length) fail(`unknown status: ${unknown.join(", ")} (see status_list)`);
  return out;
}

const makeId = () => foundry.utils.randomID();

/** What each request item turns into: {action, id, name, data|set, before, after}. Nothing is written. */
async function plan(t, data) {
  const out = [];
  const effectClass = getDocumentClass("ActiveEffect");
  const items = capped(data.effects, "the effects");
  const taken = new Set();
  const once = (e) => { if (taken.has(e.id)) fail(`effect "${e.name}" is given twice`); taken.add(e.id); return e; };
  if (data.op === "create") {
    for (const input of items) {
      const made = { ...(await effectData(input, true)), _id: makeId() };
      const probe = new effectClass(foundry.utils.deepClone(made), { strict: true });
      const after = strip(probe.toObject());
      out.push({ action: "create", id: made._id, name: after.name, data: made, after, before: null, paths: Object.keys(leaves(made)).filter((p) => p !== "_id") });
    }
  } else if (data.op === "delete") {
    for (const ref of items) {
      const e = once(effectOf(t, ref));
      out.push({ action: "delete", id: e.id, name: e.name, before: strip(e.toObject()), after: null, paths: [] });
    }
  } else {
    for (const entry of items) {
      const doc = once(effectOf(t, data.op === "toggle" ? entry : entry.effect));
      const set = data.op === "toggle"
        ? { disabled: data.enabled === undefined ? !doc.disabled : !data.enabled }
        : await effectData(entry.set ?? fail("give set for every effect"), false);
      if (!Object.keys(set).length) fail("set is empty");
      const clone = doc.clone({}, { keepId: true });
      clone.updateSource(foundry.utils.deepClone(set), { fallback: false });
      const before = strip(doc.toObject());
      const after = strip(clone.toObject());
      const paths = Object.keys(leaves(set)).filter((p) => !equal(get(before, p), get(after, p)));
      // the value would be stored as something else than what was asked
      for (const [p, v] of Object.entries(leaves(set))) if (!equal(get(after, p), v) && p !== "duration.expiry") fail(`${p} would be stored as ${json(get(after, p))}, not ${json(v)}`);
      out.push({ action: "update", id: doc.id, name: doc.name, set, before, after, paths, none: !paths.length });
    }
  }
  return out;
}

const modifies = (data) => !!(data?.system?.changes ?? data?.changes ?? []).length;

function rowsOf(t, steps) {
  const lines = (data) => describeEffect(data, pl());
  const rows = [];
  for (const p of steps) {
    if (p.action === "create") {
      const d = lines(p.after);
      rows.push(view.added(`${p.name}${d.does.length ? `: ${d.does.join("; ")}` : ""} (${d.duration}${p.after.disabled ? `, ${say("wyłączony", "disabled")}` : ""})`));
      // the description is HTML that players' browsers render: the Gamemaster reads it as it is stored
      if (p.after.description) rows.push(view.field(`${p.name}: ${say("Opis", "Description")}`, p.after.description));
    } else if (p.action === "delete") {
      const d = lines(p.before);
      rows.push(view.removed(`${p.name}${d.does.length ? `: ${d.does.join("; ")}` : ""}`));
    } else {
      for (const path of p.paths) {
        const label = `${p.name}: ${path === "system.changes" ? say("Modyfikatory", "Modifiers") : view.fieldLabel(path, "ActiveEffect")}`;
        const show = (v) => (path === "system.changes" ? (v ?? []).map((c) => describeChange(c, pl())).join("; ") : v);
        rows.push(view.change(label, show(get(p.before, path) ?? null), show(get(p.after, path) ?? null)));
      }
    }
  }
  return rows;
}

const preview = (steps, why) => ({
  effects: steps.map((p) => ({
    action: p.action, id: p.id, name: p.name,
    ...(p.action === "update" ? { changes: p.paths.map((path) => ({ path, before: get(p.before, path) ?? null, after: get(p.after, path) ?? null })), ...(p.none ? { note: "nothing needed to change" } : {}) } : {}),
    does: describeEffect(p.after ?? p.before, pl()),
  })),
  ...(why.length ? { gamemasterConfirms: why } : {}),
  gamemasterAsked: why.length > 0,
});

/* ---------- the change ---------- */

async function change(data, ctx) {
  const t = resolve(data);
  const steps = (await plan(t, data)).filter((p) => !p.none);
  const seen = visible({ actor: t.actor, token: t.token, scene: t.scene });
  const why = [];
  if (seen) why.push(say("Gracze zobaczą tę zmianę.", "Players see this change."));
  if (steps.length > 1) why.push(SEVERAL());
  if (steps.some((p) => p.action === "delete")) why.push(say("Efekty zostaną usunięte.", "Effects are deleted."));
  const touching = steps.filter((p) => modifies(p.after) || (p.action === "delete" && modifies(p.before)));
  if (touching.length) why.push(say(`Efekty zmieniające wartości: ${touching.map((p) => p.name).join(", ")}.`, `Effects that change values: ${touching.map((p) => p.name).join(", ")}.`));
  const result = { target: t.name, linked: t.linked, ...(t.note ? { note: t.note } : {}) };
  if (data.dryRun) return { ...result, ...preview(steps, why) };
  if (!steps.length) return { result: { ...result, note: "nothing needed to change" }, undo: null };

  const rows = () => [{ li: view.group({ type: t.item ? "Item" : "Actor", name: t.name, img: (t.item ?? t.actor).img, tech: [`${t.parent.uuid ?? t.parent.id}`, ...steps.map((p) => p.id)], seen, rows: rowsOf(t, steps) }) }];
  await approve(ctx, say("Claude chce zmienić efekty", "Claude wants to change effects"), why, rows,
    () => [list(t.parent.effects).map((e) => strip(e.toObject())), seen], { players: seen, undo: true });

  const done = await applyPlan(t.parent, "ActiveEffect", "effects", steps.map(({ action, id, data: d, set }) => ({ action, id, data: d, set })), ctx);
  if (!done.created.length && !done.removed.length && !done.changed.length) throw done.error ?? new Error("Foundry, the system or a module refused, nothing was changed");
  const differs = steps.filter((p) => p.action === "update").flatMap((p) => {
    const c = done.changed.find((x) => x._id === p.id);
    return c ? Object.entries(leaves(p.set)).filter(([path, v]) => path in c.after && !equal(c.after[path], v)).map(([path, v]) => ({ effect: p.name, path, asked: v, stored: c.after[path] })) : [];
  });
  return {
    result: {
      ...result,
      created: done.created.map((id) => ({ id, name: steps.find((p) => p.id === id)?.name })),
      deleted: done.removed.map((d) => ({ id: d._id, name: d.name })),
      changed: done.changed.map((c) => ({ id: c._id, name: steps.find((p) => p.id === c._id)?.name, changes: Object.fromEntries(Object.keys(c.after).map((path) => [path, { before: c.before[path], after: c.after[path] }])) })),
      ...(differs.length ? { storedDifferently: differs } : {}),
      ...(done.error ? { ok: false, error: done.error.message, warning: "only part may have been applied" } : {}),
    },
    undo: { kind: data.kind.replace(/_change$/, "_revert"), ...t.key, ...record(done), confirm: true },
  };
}

async function undo(data, ctx) {
  const t = fromKey(data);
  if (data.kind.startsWith("scene_")) (data.dryRun ? assertReadArea : assertArea)("actors");
  const entry = { created: data.created, removed: data.removed, changed: data.changed };
  const problem = undoable(t.parent, "effects", entry);
  if (problem && !data.force) fail(`not undone, ${problem}. Pass force: true to overwrite.`);
  const seen = visible({ actor: t.actor, token: t.token, scene: t.scene });
  const why = seen ? [say("Gracze zobaczą zmianę efektów.", "Players see the change of effects.")] : [];
  if (data.dryRun) return { restore: t.name, created: data.created.length, removed: data.removed.length, changed: data.changed.length, ...(why.length ? { gamemasterConfirms: why } : {}) };
  await approve(ctx, say("Claude chce cofnąć zmianę efektów", "Claude wants to undo a change of effects"), why, [t.name],
    () => [list(t.parent.effects).map((e) => strip(e.toObject())), seen], { players: seen, undo: false });
  return { result: { restored: t.name, ...(await revert(t.parent, "ActiveEffect", "effects", entry, ctx)) }, undo: null };
}

Object.assign(writes, {
  actor_effect_change: change,
  scene_effect_change: change,
  actor_effect_revert: undo,
  scene_effect_revert: undo,
});
