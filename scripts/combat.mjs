// Combat in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.
//
// Changes go through Combat's own methods, so that whatever replaces them keeps its rules:
// - Year Zero Engine: Combat ("yze-combat"): card initiative, combatants duplicated by speed;
// - invincible-plus-ultra tactical combat: a combat with its state flag; turns are requests to its engine
//   and initiative is cards dealt by that engine, so it is never rolled or set from here.
export const reads = {};
export const writes = {};

const TACTICS = "invincible-plus-ultra";
const ACTION_STATUSES = ["fastAction", "slowAction", ...Array.from({ length: 10 }, (_, i) => `action${i + 1}`)];

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const list = (collection) => [...(collection?.contents ?? collection ?? [])];

const cardsModule = () => game.modules.get("yze-combat")?.active === true;
const tacticsRaw = (combat) => {
  const raw = combat.flags?.[TACTICS]?.tactics?.state;
  return typeof raw === "string" ? raw : "";
};
const isTactics = (combat) => !!tacticsRaw(combat) && game.modules.get(TACTICS)?.active === true && !cardsModule();
const systemOf = (combat) => (isTactics(combat) ? "tactics" : cardsModule() ? "cards" : "initiative");

/* ---------- finding things ---------- */

function findCombat(ref) {
  const all = list(game.combats);
  if (ref) {
    const combat = all.find((c) => c.id === ref);
    if (!combat) throw new Error(`no combat "${ref}" (see combat_list)`);
    return combat;
  }
  const combat = game.combats.viewed ?? game.combats.active ?? (all.length === 1 ? all[0] : null);
  if (!combat) throw new Error(all.length ? `say which combat: ${all.map((c) => c.id).join(", ")}` : "there is no combat (see combat_create)");
  return combat;
}

/** By id, else by name (without case), else by part of the name. */
function matches(docs, ref, names) {
  const key = String(ref ?? "").toLowerCase();
  if (!key.trim()) return [];
  const byId = docs.filter((d) => d.id === ref);
  if (byId.length) return byId;
  const exact = docs.filter((d) => names(d).some((n) => n.toLowerCase() === key));
  return exact.length ? exact : docs.filter((d) => names(d).some((n) => n.toLowerCase().includes(key)));
}

const tell = (docs) => docs.slice(0, 15).map((d) => `${d.name} [${d.id}]`).join("; ");

/** Combatants named by the refs. Copies of one token (card initiative) count as one, unless `single`. */
function findCombatants(combat, refs, { single = false } = {}) {
  if (!Array.isArray(refs) || !refs.length) throw new Error("give combatants (ids or names)");
  const out = new Set();
  for (const ref of refs) {
    const hits = matches(list(combat.combatants), ref, (c) => [c.name ?? ""]);
    if (!hits.length) throw new Error(`no combatant "${ref}" in this combat`);
    const oneToken = hits[0].tokenId && hits.every((c) => c.tokenId === hits[0].tokenId);
    if (hits.length > 1 && (single || !oneToken)) throw new Error(`"${ref}" matches several combatants, use an id: ${tell(hits)}`);
    hits.forEach((c) => out.add(c));
  }
  return [...out];
}

function findScene(ref) {
  const scenes = list(game.scenes);
  if (!ref) {
    const scene = globalThis.canvas?.scene ?? scenes.find((s) => s.active);
    if (!scene) throw new Error("give a scene");
    return scene;
  }
  const hits = matches(scenes, ref, (s) => [s.name ?? ""]);
  if (hits.length !== 1) throw new Error(hits.length ? `several scenes match "${ref}": ${tell(hits)}` : `no scene "${ref}"`);
  return hits[0];
}

/** Tokens of the scene to add; those already in the combat are left out. */
function findTokens(scene, { tokens, all }, combat) {
  const present = new Set(list(combat?.combatants).filter((c) => c.sceneId === scene.id).map((c) => c.tokenId));
  const docs = list(scene.tokens);
  const picked = new Set();
  if (all) docs.filter((t) => t.actorId).forEach((t) => picked.add(t));
  for (const ref of tokens ?? []) {
    const hits = matches(docs, ref, (t) => [t.name ?? "", t.actor?.name ?? ""]);
    if (hits.length !== 1) throw new Error(hits.length ? `several tokens match "${ref}", use an id: ${tell(hits)}` : `no token "${ref}" on scene "${scene.name}"`);
    picked.add(hits[0]);
  }
  return { add: [...picked].filter((t) => !present.has(t.id)), already: [...picked].filter((t) => present.has(t.id)).map((t) => t.name) };
}

// the same data as TokenDocument.createCombatants, which would also skip tokens that are in ANOTHER, viewed combat
const combatantData = (token, hidden) => ({ tokenId: token.id, sceneId: token.parent.id, actorId: token.actorId ?? null, hidden: hidden ?? !!token.hidden });

/* ---------- reading ---------- */

const bar = (v) => (v && v.value !== undefined ? { value: v.value, max: v.max } : undefined);

function describeCombatant(c, current) {
  const actor = c.actor;
  const derived = actor?.system?.derived;
  return {
    id: c.id, name: c.name, initiative: c.initiative ?? null, hidden: !!c.hidden, defeated: !!c.defeated,
    ...(c.isDefeated && !c.defeated ? { defeatedByStatus: true } : {}),
    ...(current ? { current: true } : {}),
    tokenId: c.tokenId ?? null, sceneId: c.sceneId ?? null,
    ...(actor ? {
      actor: {
        id: actor.id, name: actor.name, type: actor.type,
        ...(c.token ? { linked: !!c.token.actorLink } : {}),
        ...(actor.hasPlayerOwner ? { playerOwned: true } : {}),
        ...(bar(derived?.health) ? { health: bar(derived.health) } : {}),
        ...(bar(derived?.resolve) ? { resolve: bar(derived.resolve) } : {}),
        statuses: [...(actor.statuses ?? [])],
      },
    } : {}),
  };
}

const position = (combat) => ({ round: combat.round, turn: combat.turn ?? null, current: combat.round > 0 && combat.combatant ? { id: combat.combatant.id, name: combat.combatant.name } : null });

const head = (combat) => ({
  id: combat.id,
  scene: combat.scene ? { id: combat.scene.id, name: combat.scene.name } : null,
  active: !!combat.active, started: combat.round > 0, system: systemOf(combat), ...position(combat),
});

reads.combat_list = () => ({
  viewed: game.combats.viewed?.id ?? null,
  combats: list(game.combats).map((c) => ({ ...head(c), combatants: list(c.combatants).length })),
});

reads.combat_get = ({ combat: ref }) => {
  const combat = findCombat(ref);
  const turns = combat.turns?.length ? combat.turns : list(combat.combatants);
  const currentId = combat.round > 0 ? combat.combatant?.id : null;
  return { ...head(combat), combatants: turns.map((c) => describeCombatant(c, c.id === currentId)) };
};

/* ---------- creating, adding, removing ---------- */

writes.combat_create = async (data, ctx) => {
  const scene = findScene(data.scene);
  const { add } = findTokens(scene, data);
  const activate = data.activate !== false;
  if (data.dryRun) return { preview: { scene: scene.name, activate, combatants: add.map((t) => t.name) } };
  const previous = list(game.combats).find((c) => c.active && c.scene?.id === scene.id)?.id ?? null;
  const combat = await getDocumentClass("Combat").create({ scene: scene.id, active: activate });
  if (!combat) throw new Error("Foundry or a module refused to create the combat");
  if (add.length) {
    try {
      await combat.createEmbeddedDocuments("Combatant", add.map((t) => combatantData(t)));
    } catch (e) {
      throw new Error(`combat ${combat.id} was created but its combatants were not added: ${e.message}`);
    }
  }
  return {
    result: { combat: combat.id, scene: scene.name, added: list(combat.combatants).map((c) => ({ id: c.id, name: c.name })) },
    undo: { kind: "combat_end", combat: combat.id, confirm: true, ifUnstarted: true, ...(activate && previous ? { reactivate: previous } : {}) },
  };
};

writes.combat_add = async (data) => {
  const combat = findCombat(data.combat);
  const scene = data.scene ? findScene(data.scene) : combat.scene ?? findScene();
  if (combat.scene && scene.id !== combat.scene.id) throw new Error(`this combat belongs to scene "${combat.scene.name}"`);
  if (!data.all && !data.tokens?.length) throw new Error("give tokens or all: true");
  const { add, already } = findTokens(scene, data, combat);
  const skipped = already.length ? { alreadyInCombat: already } : {};
  if (data.dryRun) return { preview: { combat: combat.id, add: add.map((t) => t.name), ...skipped } };
  if (!add.length) return { result: { note: "nothing to add", ...skipped }, undo: null };
  const made = await combat.createEmbeddedDocuments("Combatant", add.map((t) => combatantData(t, data.hidden)));
  return {
    result: { combat: combat.id, added: made.map((c) => ({ id: c.id, name: c.name })), ...skipped },
    // by token: card initiative adds copies of a combatant on its own, they have to go too
    undo: made.length ? { kind: "combat_remove", combat: combat.id, tokens: made.map((c) => c.tokenId) } : null,
  };
};

writes.combat_remove = async (data) => {
  const combat = findCombat(data.combat);
  const gone = data.tokens ? list(combat.combatants).filter((c) => data.tokens.includes(c.tokenId)) : findCombatants(combat, data.combatants);
  if (data.dryRun) return { preview: { combat: combat.id, remove: gone.map((c) => ({ id: c.id, name: c.name })) } };
  if (!gone.length) return { result: { note: "nothing to remove" }, undo: null };
  const kept = gone.map((c) => c.toObject());
  const names = gone.map((c) => c.name);
  await combat.deleteEmbeddedDocuments("Combatant", gone.map((c) => c.id));
  return {
    result: { combat: combat.id, removed: names },
    undo: { kind: "combat_restore_combatants", combat: combat.id, combatants: kept },
  };
};

writes.combat_restore_combatants = async (data) => {
  const combat = findCombat(data.combat);
  const missing = data.combatants.filter((d) => !list(combat.combatants).some((c) => c.id === d._id));
  if (data.dryRun) return { preview: { combat: combat.id, add: missing.map((d) => d._id) } };
  if (missing.length) await combat.createEmbeddedDocuments("Combatant", missing, { keepId: true });
  return { result: { combat: combat.id, restored: missing.length }, undo: null };
};

/* ---------- initiative ---------- */

writes.combat_initiative = async (data) => {
  const combat = findCombat(data.combat);
  if (isTactics(combat)) throw new Error("this is a tactical combat (invincible-plus-ultra): initiative is cards dealt by its own engine, it cannot be rolled or set from here");
  const before = new Map(list(combat.combatants).map((c) => [c.id, c.initiative ?? null]));
  const changed = () => list(combat.combatants).filter((c) => before.has(c.id) && (c.initiative ?? null) !== before.get(c.id));
  const report = (docs) => docs.map((c) => ({ id: c.id, name: c.name, initiative: c.initiative ?? null }));
  const undo = (docs) => (docs.length ? {
    kind: "combat_initiative_restore", combat: combat.id,
    values: docs.map((c) => ({ id: c.id, initiative: before.get(c.id) })),
    expect: docs.map((c) => ({ id: c.id, initiative: c.initiative ?? null })),
  } : null);

  if (data.set?.length) {
    if (data.roll) throw new Error("give either set or roll");
    const values = data.set.map(({ combatant, value }) => ({ doc: findCombatants(combat, [combatant], { single: true })[0], value }));
    for (const v of values) if (v.value !== null && !Number.isFinite(v.value)) throw new Error("initiative is a number or null");
    if (data.dryRun) return { preview: values.map((v) => ({ id: v.doc.id, name: v.doc.name, from: v.doc.initiative ?? null, to: v.value })) };
    for (const v of values) await combat.setInitiative(v.doc.id, v.value);
    const done = changed();
    return { result: { combat: combat.id, combatants: report(done) }, undo: undo(done) };
  }

  if (!data.roll) throw new Error('give set, or roll: "missing", "npc" or a list of combatants');
  const all = list(combat.combatants);
  let chosen;
  if (data.roll === "missing") chosen = all.filter((c) => c.initiative === null || c.initiative === undefined);
  else if (data.roll === "npc") chosen = all.filter((c) => c.isNPC && (c.initiative === null || c.initiative === undefined));
  else chosen = findCombatants(combat, data.roll);
  if (data.dryRun) return { preview: { roll: chosen.map((c) => ({ id: c.id, name: c.name })) } };
  if (chosen.length) await combat.rollInitiative(chosen.map((c) => c.id), data.formula ? { formula: data.formula } : {});
  const done = changed();
  return { result: { combat: combat.id, combatants: report(done), ...(done.length ? {} : { note: "no initiative changed (already rolled, defeated or grouped)" }) }, undo: undo(done) };
};

writes.combat_initiative_restore = async (data) => {
  const combat = findCombat(data.combat);
  if (isTactics(combat)) throw new Error("initiative of a tactical combat cannot be set from here");
  const get = (id) => list(combat.combatants).find((c) => c.id === id);
  const moved = data.expect.filter((e) => get(e.id) && (get(e.id).initiative ?? null) !== e.initiative);
  if (moved.length && !data.force) throw new Error("not undone, initiative was changed since. Pass force: true to overwrite.");
  const values = data.values.filter((v) => get(v.id));
  if (data.dryRun) return { preview: values };
  for (const v of values) await combat.setInitiative(v.id, v.initiative);
  return { result: { combat: combat.id, restored: values.length }, undo: null };
};

/* ---------- turns and rounds ---------- */

const METHODS = { start: "startCombat", next_turn: "nextTurn", previous_turn: "previousTurn", next_round: "nextRound", previous_round: "previousRound" };
const samePlace = (a, b) => a.round === b.round && (a.turn ?? null) === (b.turn ?? null);

writes.combat_turn = async (data) => {
  const combat = findCombat(data.combat);
  const { action } = data;
  if (!Object.hasOwn(METHODS, action)) throw new Error(`unknown action "${action}"`);
  if (data.expect && !data.force && !samePlace(combat, data.expect)) throw new Error("not undone, the combat has moved on since. Pass force: true to overwrite.");
  if (action === "start" && combat.round > 0) throw new Error("this combat has already started");
  if (action !== "start" && !(combat.round > 0)) throw new Error('this combat has not started yet (action "start")');
  if (action === "start" && !list(combat.combatants).length) throw new Error("this combat has no combatants");
  if (action === "previous_round" && isTactics(combat)) throw new Error("a tactical combat cannot go back a round: the cards of that round are gone");
  if (data.tactical && action !== "start") throw new Error("tactical applies to start only");
  if (data.tactical && (cardsModule() || game.modules.get(TACTICS)?.active !== true)) throw new Error("tactical combat of invincible-plus-ultra is not available in this world");
  if (data.dryRun) return { preview: { combat: combat.id, action, system: data.tactical ? "tactics" : systemOf(combat), from: position(combat) } };

  const before = position(combat);
  const flag = tacticsRaw(combat);
  await combat[METHODS[action]](...(data.tactical ? [{ tactics: true }] : []));
  const after = position(combat);
  if (samePlace(before, after) && flag === tacticsRaw(combat)) {
    return { result: { combat: combat.id, changed: false, note: "the combat did not move: the system or a module refused it (see the Gamemaster's notifications)", ...after }, undo: null };
  }
  if (data.tactical && !isTactics(combat)) {
    return { result: { combat: combat.id, ...after, warning: "started as an ordinary combat: tactical combat is switched off" }, undo: null };
  }

  const expect = { round: after.round, turn: after.turn };
  let undo = null;
  if (isTactics(combat)) {
    // only the engine can go back, and only within a round
    const back = { next_turn: "previous_turn", previous_turn: "next_turn" }[action];
    if (back && before.round === after.round) undo = { kind: "combat_turn", combat: combat.id, action: back, expect };
  } else if (!(action === "start" && cardsModule())) { // card initiative draws and copies combatants on start
    undo = { kind: "combat_restore", combat: combat.id, to: { round: before.round, turn: before.turn }, expect };
  }
  return { result: { combat: combat.id, action, system: systemOf(combat), ...after }, undo };
};

writes.combat_restore = async (data) => {
  const combat = findCombat(data.combat);
  const { to, expect } = data;
  if (isTactics(combat)) throw new Error("turns of a tactical combat are moved with previous_turn");
  if (!data.force && !samePlace(combat, expect)) throw new Error("not undone, the combat has moved on since. Pass force: true to overwrite.");
  if (data.dryRun) return { preview: { combat: combat.id, to } };
  const direction = to.round < combat.round || (to.round === combat.round && (to.turn ?? -1) < (combat.turn ?? -1)) ? -1 : 1;
  // card initiative keeps the cards of each round: its own round methods bring them back
  const byMethod = cardsModule() && to.round > 0 && Math.abs(to.round - combat.round) === 1;
  if (byMethod) await combat[to.round < combat.round ? "previousRound" : "nextRound"]();
  if (!samePlace(combat, to)) {
    const delta = combat.getTimeDelta(combat.round, combat.turn, to.round, to.turn);
    await combat.update({ round: to.round, turn: to.turn }, { direction, worldTime: { delta }, ...(byMethod ? { turnEvents: false } : {}) });
  }
  return { result: { combat: combat.id, ...position(combat) }, undo: null };
};

/* ---------- hidden, defeated ---------- */

const defeatedStatus = () => CONFIG.specialStatusEffects.DEFEATED;
const state = (c) => ({ id: c.id, hidden: !!c.hidden, defeated: !!c.defeated, status: !!c.actor?.statuses?.has(defeatedStatus()) });

/** As the combat tracker does it: defeated also marks the actor. */
async function setState(c, { hidden, defeated, status }) {
  const update = {};
  if (hidden !== undefined && hidden !== !!c.hidden) update.hidden = hidden;
  if (defeated !== undefined && defeated !== !!c.defeated) update.defeated = defeated;
  if (Object.keys(update).length) await c.update(update);
  if (status !== undefined && c.actor && status !== c.actor.statuses?.has(defeatedStatus())) {
    await c.actor.toggleStatusEffect(defeatedStatus(), { overlay: true, active: status });
  }
}

writes.combat_flags = async (data) => {
  const combat = findCombat(data.combat);
  let changes = data.changes;
  if (!changes) {
    const { hidden, defeated } = data;
    if (hidden === undefined && defeated === undefined) throw new Error("give hidden and/or defeated");
    changes = findCombatants(combat, data.combatants).map((c) => ({ id: c.id, hidden, ...(defeated === undefined ? {} : { defeated, status: defeated }) }));
  }
  const found = changes.map((change) => ({ change, doc: list(combat.combatants).find((c) => c.id === change.id) })).filter((f) => f.doc);
  if (data.expect && !data.force) {
    const moved = data.expect.filter((e) => {
      const doc = found.find((f) => f.doc.id === e.id)?.doc;
      return doc && (!!doc.hidden !== e.hidden || !!doc.defeated !== e.defeated);
    });
    if (moved.length) throw new Error("not undone, somebody changed it since. Pass force: true to overwrite.");
  }
  if (data.dryRun) return { preview: found.map((f) => ({ name: f.doc.name, from: state(f.doc), to: f.change })) };
  const before = found.map((f) => state(f.doc));
  for (const f of found) await setState(f.doc, f.change);
  const after = found.map((f) => state(f.doc));
  const differs = before.some((b, i) => JSON.stringify(b) !== JSON.stringify(after[i]));
  return {
    result: { combat: combat.id, combatants: found.map((f) => ({ id: f.doc.id, name: f.doc.name, hidden: !!f.doc.hidden, defeated: !!f.doc.defeated })) },
    undo: differs ? { kind: "combat_flags", combat: combat.id, changes: before, expect: after.map(({ id, hidden, defeated }) => ({ id, hidden, defeated })) } : null,
  };
};

/* ---------- ending ---------- */

writes.combat_end = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const check = () => {
    if (data.ifUnstarted && !data.force && combat.round > 0) throw new Error("not undone, the combat has started since. Pass force: true to delete it.");
  };
  check();
  const tactics = isTactics(combat);
  const summary = { combat: combat.id, scene: combat.scene?.name ?? null, round: combat.round, combatants: list(combat.combatants).map((c) => c.name) };
  if (data.dryRun) return { preview: summary };
  const rows = [
    `<li>${say("Scena", "Scene")}: <strong>${esc(summary.scene ?? "-")}</strong>, ${say("runda", "round")} ${esc(combat.round)}</li>`,
    `<li>${say("Uczestnicy", "Combatants")}: ${summary.combatants.map(esc).join(", ") || "-"}</li>`,
    `<li>${say("Walka zostanie usunięta, nie da się tego cofnąć.", "The combat will be deleted, this cannot be undone.")}</li>`,
    ...(tactics ? [`<li>${say("Walka taktyczna: procedura końca sceny (odpoczynek) zostanie pominięta.", "Tactical combat: the end-of-scene procedure (recovery) is skipped.")}</li>`] : []),
  ];
  const title = say(`${ctx.user?.name}: zakończyć walkę?`, `${ctx.user?.name}: end the combat?`);
  if (!await ctx.confirm(title, rows)) throw new Error("ending the combat was not confirmed by the Gamemaster");
  ctx.inTime();
  if (!game.combats.get(combat.id)) throw new Error("the combat was already ended");
  check();
  // card initiative removes its action marks only in endCombat(), which would ask a second time
  const marked = cardsModule() ? [...new Set(list(combat.combatants).map((c) => c.actor).filter(Boolean))] : [];
  await combat.delete();
  for (const actor of marked) {
    for (const status of ACTION_STATUSES) {
      if (actor.statuses?.has(status) && CONFIG.statusEffects.some((e) => e.id === status)) await actor.toggleStatusEffect(status, { active: false });
    }
  }
  if (data.reactivate) await game.combats.get(data.reactivate)?.activate();
  return { result: { ended: summary.combat, scene: summary.scene }, undo: null };
};
