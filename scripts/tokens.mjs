// Status effects (of tokens and actors) and prototype tokens, in the Gamemaster's browser. Same contract as
// placeables.mjs. Kinds starting with "actor_" need the actors area, "scene_" ones the scenes area; a token's
// status is written to its actor, so those need both.
//
// - statuses are only those of CONFIG.statusEffects, switched with the system's own toggleStatusEffect;
// - undo puts back exactly the effects that call added, removed or changed;
// - the Gamemaster confirms what players would see, several targets and the loss of effects with modifiers.
import { assertArea, assertReadArea } from "./admin.mjs";
import { MAX_BULK } from "./guard.mjs";
import { findObject, findScene, onStage } from "./placeables.mjs";
import { PROTOTYPE_KEYS, get, nest, tokenRead, tokenValues } from "./token-fields.mjs";

export const reads = {};
export const writes = {};

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const fail = (why) => { throw new Error(why); };
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const json = (v) => JSON.stringify(sorted(v ?? null));
const equal = (a, b) => (typeof a === "string" && typeof b === "string" && a[0] === "#" ? a.toLowerCase() === b.toLowerCase() : json(a) === json(b));
const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
const findActor = (ref) => game.actors.get(ref) ?? fail(`no actor "${ref}" in the world`);

const capped = (items, what) => {
  if (!Array.isArray(items) || !items.length) fail(`give ${what}`);
  if (items.length > MAX_BULK) fail(`at most ${MAX_BULK} objects in one request`);
  return items;
};

/** Ask if there is a reason to, and make sure what was shown is still true afterwards. */
async function approve(ctx, title, why, rows, state) {
  if (why.length) {
    const before = json(state());
    const items = [...why.map((r) => `<li><strong>${esc(r)}</strong></li>`), ...rows.map((r) => `<li style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(r)}</li>`)];
    if (!await ctx.confirm(`${title} (${ctx.user?.name})`, items)) fail("the change was not confirmed by the Gamemaster");
    ctx.inTime();
    if (json(state()) !== before) fail("something changed while the dialog was open, nothing was changed");
  }
  ctx.inTime();
}

const SEVERAL = () => say("Zmiana u kilku naraz.", "Several are changed at once.");

/* ---------- which statuses exist ---------- */

function statuses() {
  // the table holds every entry under its index and its id
  const all = new Map(Object.values(CONFIG.statusEffects ?? {}).filter((s) => s?.id).map((s) => [s.id, s]));
  return [...all.values()].map((s) => {
    const key = s.name ?? s.label ?? s.id;
    const fallback = get(game.i18n._fallback, key);
    const suffix = /(?:^|\.)Status([A-Z]\w*)$/.exec(key)?.[1];
    return {
      id: s.id, label: game.i18n.localize(key),
      english: typeof fallback === "string" ? fallback : suffix ? suffix.replace(/([a-z])([A-Z])/g, "$1 $2") : game.i18n.lang === "en" ? game.i18n.localize(key) : null,
      icon: s.img ?? s.icon,
    };
  });
}

/** An id or a label, in either language. */
function statusId(ref) {
  const all = statuses();
  const key = String(ref ?? "").trim().toLowerCase();
  const exact = all.find((s) => s.id.toLowerCase() === key);
  if (exact) return exact.id;
  const hits = all.filter((s) => [s.label, s.english].some((name) => name?.toLowerCase() === key));
  if (hits.length === 1) return hits[0].id;
  return fail(hits.length ? `several statuses are called "${ref}": ${hits.map((s) => s.id).join(", ")}`
    : `no status "${ref}" (available: ${all.map((s) => `${s.id} (${s.label})`).join(", ")})`);
}

const activeOf = (actor) => [...(actor.statuses ?? [])].sort();

/* ---------- targets ---------- */

/** {name, actor, token?} for each target; tokens sharing one actor count once. */
function targets({ scene: sceneRef, tokens, actors }) {
  let out;
  if (tokens) {
    const scene = findScene(sceneRef);
    out = capped(tokens, "the tokens").map((ref) => {
      const token = findObject(scene, "token", ref);
      const actor = token.actor ?? fail(`token "${token.name}" has no actor, so it cannot have statuses`);
      return { name: token.name, actor, token, scene, key: { scene: scene.id, token: token.id } };
    });
  } else {
    out = capped(actors, "the actors").map((ref) => {
      const actor = findActor(ref);
      return { name: actor.name, actor, key: { actor: actor.id } };
    });
  }
  return [...new Map(out.map((t) => [t.actor.uuid ?? t.actor.id ?? t.name, t])).values()];
}

/** Would players notice a status of this target? */
function visible({ actor, token, scene }) {
  if (token && onStage(scene) && !token.hidden) return true;
  if (token && !token.actorLink) return false;
  const players = [...game.users.values()].filter((u) => !u.isGM);
  const own = actor.ownership ?? actor._source?.ownership ?? {};
  if (players.some((u) => (own[u.id] ?? own.default ?? 0) >= 2)) return true;
  // unlinked tokens inherit the effects of their actor, so they show the change too
  return list(game.scenes).some((s) => onStage(s) && list(s.tokens).some((t) => t.actorId === actor.id && !t.hidden));
}

const effectData = (actor) => new Map(list(actor.effects).map((e) => [e.id, e.toObject()]));
const comparable = ({ _stats, ...data }) => json(data);
const touches = (effect, id) => list(effect.statuses).includes(id);
const overlaid = (effect) => !!effect.flags?.core?.overlay;
/** Is this the effect toggleStatusEffect switches for this status? One with a fixed id may imply further statuses. */
function ownedBy(effect, id) {
  const fixed = Object.values(CONFIG.statusEffects ?? {}).find((s) => s?.id === id)?._id;
  return fixed ? effect.id === fixed : touches(effect, id) && list(effect.statuses).length === 1;
}

/* ---------- switching ---------- */

/** Toggle and compare: what really happened to the effects, whatever the system made of it. */
async function apply(actor, set, unset, overlay) {
  const before = effectData(actor);
  let error;
  try {
    for (const id of unset) await actor.toggleStatusEffect(id, { active: false });
    for (const id of set) {
      await actor.toggleStatusEffect(id, { active: true, ...(overlay === undefined ? {} : { overlay }) });
      if (overlay === undefined) continue;
      for (const effect of list(actor.effects).filter((e) => ownedBy(e, id) && overlaid(e) !== overlay)) {
        await actor.updateEmbeddedDocuments("ActiveEffect", [{ _id: effect.id, "flags.core.overlay": overlay }]);
      }
    }
  } catch (e) {
    error = e;
  }
  const after = effectData(actor);
  return {
    created: [...after.keys()].filter((id) => !before.has(id)),
    removed: [...before].filter(([id]) => !after.has(id)).map(([, data]) => data),
    changed: [...before].filter(([id, data]) => after.has(id) && comparable(after.get(id)) !== comparable(data)).map(([, data]) => data),
    error,
  };
}

/** Token statuses are kept by the actor: that area has to be open too. */
const actorsToo = (dryRun) => (dryRun ? assertReadArea("actors") : assertArea("actors"));

async function changeStatuses(data, ctx) {
  const onTokens = data.kind === "scene_status";
  if (onTokens) actorsToo(data.dryRun);
  const set = [...new Set((data.set ?? []).map(statusId))];
  const unset = [...new Set((data.unset ?? []).map(statusId))];
  if (!set.length && !unset.length) fail("give set or unset");
  if (set.some((id) => unset.includes(id))) fail("a status is both in set and unset");
  const all = targets(onTokens ? data : { actors: data.actors });

  const plan = all.map((t) => {
    const active = activeOf(t.actor);
    const effects = list(t.actor.effects);
    const losing = effects.filter((e) => unset.some((id) => ownedBy(e, id)));
    const stuck = unset.filter((id) => active.includes(id) && !losing.some((e) => touches(e, id)));
    if (stuck.length) fail(`${t.name}: ${stuck.join(", ")} comes from an item or another effect, remove that in Foundry`);
    const changes = set.some((id) => !active.includes(id)) || losing.length
      || (data.overlay !== undefined && set.some((id) => effects.some((e) => touches(e, id) && overlaid(e) !== data.overlay)));
    const kept = new Set(effects.filter((e) => !losing.includes(e)).flatMap((e) => list(e.statuses)));
    const implied = losing.flatMap((e) => list(e.statuses)).filter((id) => !kept.has(id));
    const after = [...new Set([...active.filter((id) => !unset.includes(id) && !implied.includes(id)), ...set])].sort();
    return { ...t, before: active, after, changes: !!changes, modifiers: losing.filter((e) => e.changes?.length || e.system?.changes?.length).map((e) => e.name) };
  }).filter((p) => p.changes);

  const why = [];
  if (plan.some(visible)) why.push(say("Gracze zobaczą zmianę statusu.", "Players see the status change."));
  if (plan.length > 1) why.push(SEVERAL());
  const lost = plan.flatMap((p) => p.modifiers);
  if (lost.length) why.push(say(`Znikną efekty z modyfikatorami: ${lost.join(", ")}.`, `Effects with modifiers are removed: ${lost.join(", ")}.`));
  const rows = plan.map((p) => `${p.name}: ${p.before.join(", ") || "-"} → ${p.after.join(", ") || "-"}`);
  const preview = {
    targets: plan.map((p) => ({ name: p.name, before: p.before, after: p.after })),
    ...(why.length ? { gamemasterConfirms: why } : {}),
  };
  if (data.dryRun) return preview;
  if (!plan.length) return { result: { note: "nothing needed to change" }, undo: null };
  await approve(ctx, say("Claude chce zmienić statusy", "Claude wants to change statuses"), why, rows,
    () => plan.map((p) => [activeOf(p.actor), list(p.actor.effects).map((e) => e.id).sort(), visible(p)]));

  const done = [];
  const entries = [];
  let error;
  for (const p of plan) {
    ctx.inTime();
    const made = await apply(p.actor, set, unset, data.overlay);
    const now = activeOf(p.actor);
    if (made.created.length || made.removed.length || made.changed.length) {
      done.push({ name: p.name, before: p.before, after: now });
      entries.push({
        ...p.key, created: made.created, removed: made.removed, changed: made.changed,
        expect: Object.fromEntries([...set, ...unset].map((id) => [id, now.includes(id)])),
      });
    }
    if (made.error) { error = made.error; break; }
  }
  if (!done.length) throw error ?? new Error("Foundry, the system or a module refused, nothing was changed");
  return {
    result: { targets: done, ...(error ? { ok: false, error: error.message, warning: "only part may have been applied" } : {}) },
    undo: { kind: onTokens ? "scene_status_restore" : "actor_status_restore", entries, confirm: true },
  };
}

async function restoreStatuses(data, ctx) {
  const onTokens = data.kind === "scene_status_restore";
  if (onTokens) actorsToo(data.dryRun);
  const found = data.entries.flatMap((e) => {
    const scene = e.token ? game.scenes.get(e.scene) : null;
    const token = e.token ? scene?.tokens.get(e.token) : null;
    const actor = e.token ? token?.actor : game.actors.get(e.actor);
    return actor ? [{ ...e, actor, token, scene, name: token?.name ?? actor.name }] : [];
  });
  // already back (undone by hand, or an earlier attempt that stopped halfway): not somebody else's change
  const back = ({ actor, created, removed, changed }) => {
    const now = effectData(actor);
    return !created.some((id) => now.has(id)) && removed.every((d) => now.has(d._id))
      && changed.every((d) => now.has(d._id) && comparable(now.get(d._id)) === comparable(d));
  };
  if (!data.force && found.some((e) => !back(e) && Object.entries(e.expect).some(([id, on]) => activeOf(e.actor).includes(id) !== on))) {
    fail("not undone, somebody changed it since. Pass force: true to overwrite.");
  }
  const why = [];
  if (found.some(visible)) why.push(say("Gracze zobaczą zmianę statusu.", "Players see the status change."));
  if (found.length > 1) why.push(SEVERAL());
  if (data.dryRun) return { restore: found.map((e) => e.name), ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (!found.length) return { result: { note: "nothing to restore" }, undo: null };
  await approve(ctx, say("Claude chce cofnąć zmianę statusów", "Claude wants to undo a status change"), why, found.map((e) => e.name),
    () => [found.map((e) => activeOf(e.actor))]);
  for (const { actor, created, removed, changed } of found) {
    const have = new Set(list(actor.effects).map((x) => x.id));
    const gone = created.filter((id) => have.has(id));
    if (gone.length) await actor.deleteEmbeddedDocuments("ActiveEffect", gone);
    const missing = removed.filter((d) => !have.has(d._id));
    if (missing.length) await actor.createEmbeddedDocuments("ActiveEffect", structuredClone(missing), { keepId: true });
    const back = changed.filter((d) => have.has(d._id));
    if (back.length) await actor.updateEmbeddedDocuments("ActiveEffect", structuredClone(back), { recursive: false, diff: false });
  }
  return { result: { restored: found.map((e) => ({ name: e.name, statuses: activeOf(e.actor) })) }, undo: null };
}

/* ---------- prototype tokens ---------- */

const protoSource = (actor) => actor._source?.prototypeToken ?? actor.prototypeToken.toObject();

/** Apply to a copy of the actor, strictly, and see that the values arrive unchanged. */
function protoChanges(actor, data) {
  const source = protoSource(actor);
  const changes = Object.entries(data).map(([path, after]) => ({ path, before: structuredClone(get(source, path) ?? null), after }))
    .filter((c) => !equal(c.before, c.after));
  if (!changes.length) return [];
  const clone = actor.clone({}, { keepId: true });
  clone.updateSource({ prototypeToken: nest(Object.fromEntries(changes.map((c) => [c.path, c.after]))) }, { fallback: false });
  for (const c of changes) {
    const value = get(protoSource(clone), c.path) ?? null;
    if (!equal(value, c.after)) fail(`${c.path} would be stored as ${json(value)}, not ${json(c.after)}`);
  }
  return changes;
}

/** Write what `plan` ([{actor, changes}]) holds, after asking; used by the change and by its undo. */
async function writePrototypes(ctx, plan, { dryRun, undo }) {
  const why = plan.length > 1 ? [SEVERAL()] : [];
  const preview = {
    changes: plan.map((p) => ({ actor: p.actor.name, id: p.actor.id, values: p.changes })),
    ...(why.length ? { gamemasterConfirms: why } : {}),
  };
  if (dryRun) return preview;
  if (!plan.length) return { result: { note: "nothing needed to change" }, undo: null };
  const rows = plan.flatMap((p) => p.changes.map((c) => `${p.actor.name} ${c.path}: ${json(c.before)} → ${json(c.after)}`));
  await approve(ctx, say("Claude chce zmienić domyślne tokeny", "Claude wants to change default tokens"), why, rows,
    () => plan.map((p) => protoSource(p.actor)));

  const done = [];
  let error;
  for (const p of plan) {
    ctx.inTime();
    try {
      await p.actor.update({ prototypeToken: nest(Object.fromEntries(p.changes.map((c) => [c.path, c.after]))) });
    } catch (e) {
      error = e;
    }
    const real = p.changes.map((c) => ({ ...c, asked: c.after, after: get(protoSource(p.actor), c.path) ?? null })).filter((c) => !equal(c.before, c.after));
    if (real.length) done.push({ actor: p.actor, changes: real });
    if (error) break;
  }
  if (!done.length) throw error ?? new Error("Foundry, the system or a module refused the change, nothing was changed");
  const differs = done.flatMap((d) => d.changes.filter((c) => !equal(c.after, c.asked)).map((c) => ({ actor: d.actor.name, path: c.path, asked: c.asked, stored: c.after })));
  return {
    result: {
      changed: done.map((d) => ({ actor: d.actor.name, id: d.actor.id, changes: Object.fromEntries(d.changes.map((c) => [c.path, { before: c.before, after: c.after }])) })),
      ...(differs.length ? { storedDifferently: differs } : {}),
      ...(error ? { ok: false, error: error.message, warning: "only part may have been applied" } : {}),
    },
    undo: undo ? {
      kind: "actor_prototype_revert", confirm: true,
      actors: done.map((d) => ({ id: d.actor.id, data: Object.fromEntries(d.changes.map((c) => [c.path, c.before])), expect: Object.fromEntries(d.changes.map((c) => [c.path, c.after])) })),
    } : null,
  };
}

async function updatePrototypes(data, ctx) {
  if (!isPlain(data.set) || !Object.keys(data.set).length) fail("set is {key: value}");
  for (const [key, value] of Object.entries(data.set)) {
    if (!PROTOTYPE_KEYS.includes(key)) fail(`"${key}" cannot be set on a prototype token (known: ${PROTOTYPE_KEYS.join(", ")})`);
    if (json(value).includes("[REDACTED]")) fail(`${key}: a filtered value cannot be written back`);
  }
  const plan = [];
  for (const actor of new Set(capped(data.actors, "the actors").map(findActor))) {
    const values = await tokenValues(data.set, protoSource(actor), { prototype: true });
    const changes = protoChanges(actor, values);
    if (changes.length) plan.push({ actor, changes });
  }
  return writePrototypes(ctx, plan, { dryRun: data.dryRun, undo: true });
}

async function revertPrototypes(data, ctx) {
  const plan = [];
  for (const { id, data: back, expect } of data.actors) {
    const actor = game.actors.get(id);
    if (!actor) continue;
    const now = (path) => get(protoSource(actor), path) ?? null;
    if (!data.force && Object.entries(expect).some(([path, v]) => !equal(now(path), v) && !equal(now(path), back[path]))) {
      fail("not undone, somebody changed it since. Pass force: true to overwrite.");
    }
    const values = Object.fromEntries(Object.entries(back).map(([path, v]) => [path, v === null && path === "name" ? "" : v]));
    const changes = protoChanges(actor, values);
    if (changes.length) plan.push({ actor, changes });
  }
  return writePrototypes(ctx, plan, { dryRun: data.dryRun, undo: false });
}

/* ---------- reads ---------- */

reads.actor_statuses = (data) => {
  if (data.token) assertReadArea("scenes");
  const out = { statuses: statuses() };
  if (!data.token && !data.actor) return out;
  const [{ name, actor }] = targets(data.token ? { scene: data.scene, tokens: [data.token] } : { actors: [data.actor] });
  return { name, active: activeOf(actor), ...out };
};

reads.actor_prototype = (data) => {
  const actor = findActor(data.actor);
  return { actor: actor.name, id: actor.id, token: tokenRead(protoSource(actor), { prototype: true }) };
};

Object.assign(writes, {
  scene_status: changeStatuses,
  actor_status: changeStatuses,
  scene_status_restore: restoreStatuses,
  actor_status_restore: restoreStatuses,
  actor_prototype_update: updatePrototypes,
  actor_prototype_revert: revertPrototypes,
});
