// Combat in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.
//
// Changes go through Combat's own methods, so that whatever replaces them keeps its rules:
// - Year Zero Engine: Combat ("yze-combat"): card initiative, combatants duplicated by speed;
// - invincible-plus-ultra tactical combat: a combat with its state flag; turns are requests to its engine
//   and initiative is cards dealt by that engine, so it is never rolled or set from here.
//
// Whatever players can see is confirmed by the Gamemaster first, with the exact change listed. A change
// that fails halfway is returned with its undo data (ok: false), or rolled back.
import * as view from "./dialog-view.mjs";
import { assertArea, readAllowed } from "./admin.mjs";
import { checkFormula } from "./chat.mjs";
import { matchDocs as matches, uuidTail } from "./match.mjs";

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

/* ---------- asking the Gamemaster ---------- */

/** Everything a change can touch: if it differs after the dialog, what was shown is no longer true. */
const snapshot = (combat) => JSON.stringify([combat.round, combat.turn ?? null, tacticsRaw(combat),
  list(combat.combatants).map((c) => [c.id, !!c.hidden, !!c.defeated, c.initiative ?? null])]);

async function approve(ctx, title, rows, combat, meta) {
  const seen = combat && snapshot(combat);
  const items = rows.map((row) => (typeof row === "string" ? view.line(row) : row.li));
  if (!await ctx.confirm(`Claude: ${title}`, items, undefined, meta)) throw new Error("the change was not confirmed by the Gamemaster");
  ctx.inTime();
  if (combat && (!game.combats.get(combat.id) || snapshot(combat) !== seen)) throw new Error("the combat changed while the dialog was open, nothing was changed");
}

const yesNo = (v) => (v ? say("tak", "yes") : say("nie", "no"));
const named = (c, hidden = c.hidden) => `${c.name}${hidden ? say(" (ukryty)", " (hidden)") : ""}`;
const where = (combat) => `${say("Walka w scenie", "Combat on scene")}: ${combat.scene?.name ?? "-"}`;
/** Players see nothing of hidden combatants, unless their place in a running turn order moves the turn. */
const unseen = (combat, hidden) => !(combat.round > 0) && hidden.every(Boolean);
const failed = (e) => ({ ok: false, error: e.message, warning: "only part may have been applied" });

/** A scene's name, unless reading scenes is switched off. */
const sceneName = (scene) => (readAllowed("scenes") ? scene?.name : undefined);
const inScene = (scene) => (sceneName(scene) === undefined ? {} : { scene: scene.name });

/* ---------- finding things ---------- */

function findCombat(ref) {
  const all = list(game.combats);
  if (ref) {
    const combat = all.find((c) => c.id === uuidTail(ref));
    if (!combat) throw new Error(`no combat "${ref}" (see combat_list)`);
    return combat;
  }
  const combat = game.combats.viewed ?? game.combats.active ?? (all.length === 1 ? all[0] : null);
  if (!combat) throw new Error(all.length ? `say which combat: ${all.map((c) => c.id).join(", ")}` : "there is no combat (see combat_create)");
  return combat;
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
  if (ref && !readAllowed("scenes") && !scenes.some((s) => s.id === ref)) throw new Error("give the scene by id: reading of scenes is switched off");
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
    const hits = matches(docs, ref, (t) => [t.name ?? "", (readAllowed("actors") && t.actor?.name) || ""]);
    if (hits.length !== 1) throw new Error(hits.length ? `several tokens match "${ref}", use an id: ${tell(hits)}` : `no token "${ref}" on scene "${sceneName(scene) ?? scene.id}"`);
    picked.add(hits[0]);
  }
  return { add: [...picked].filter((t) => !present.has(t.id)), already: [...picked].filter((t) => present.has(t.id)).map((t) => t.name) };
}

// the same data as TokenDocument.createCombatants, which would also skip tokens that are in ANOTHER, viewed combat
const combatantData = (token, hidden) => ({ tokenId: token.id, sceneId: token.parent.id, actorId: token.actorId ?? null, hidden: hidden ?? !!token.hidden });

/* ---------- reading ---------- */

const bar = (v) => (v && v.value !== undefined ? { value: v.value, max: v.max } : undefined);

function describeCombatant(c, current) {
  const actor = readAllowed("actors") ? c.actor : null;
  const derived = actor?.system?.derived;
  return {
    id: c.id, name: c.name, initiative: c.initiative ?? null, hidden: !!c.hidden, defeated: !!c.defeated,
    ...(c.isDefeated && !c.defeated ? { defeatedByStatus: true } : {}),
    ...(current ? { current: true } : {}),
    tokenId: c.tokenId ?? null, sceneId: c.sceneId ?? null,
    ...(c.actorId && !c.tokenId ? { withoutToken: true } : {}),
    ...(c._source?.group ? { group: c._source.group } : {}),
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
  scene: combat.scene ? { id: combat.scene.id, ...(sceneName(combat.scene) === undefined ? {} : { name: combat.scene.name }) } : null,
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
  const groups = list(combat.groups).map((g) => ({
    id: g.id, name: g.name || null, initiative: g.initiative ?? null, hidden: !!g.hidden, defeated: !!g.defeated,
    members: [...(g.members ?? [])].map((m) => m.id),
  }));
  return { ...head(combat), ...(groups.length ? { groups } : {}), combatants: turns.map((c) => describeCombatant(c, c.id === currentId)) };
};

/* ---------- creating, adding, removing ---------- */

writes.combat_create = async (data, ctx) => {
  const scene = findScene(data.scene);
  const { add } = findTokens(scene, data);
  const activate = data.activate !== false;
  const { initiative, start } = data;
  if (initiative !== undefined && !["missing", "npc"].includes(initiative)) throw new Error('initiative is "missing" or "npc"');
  if ((initiative || start) && !add.length) throw new Error("initiative and start need combatants (tokens or all: true)");
  // a new combatant has no initiative yet, so "missing" is all of them
  const rolls = !initiative ? [] : add.filter((t) => initiative === "missing" || !t.actor?.hasPlayerOwner);
  const more = { ...(initiative ? { rollInitiative: rolls.map((t) => t.name) } : {}), ...(start ? { start: true } : {}) };
  if (data.dryRun) return { preview: { ...inScene(scene), activate, combatants: add.map((t) => t.name), ...more }, gamemasterAsked: true };
  await approve(ctx, say("utworzyć walkę?", "create a combat?"), [
    `${say("Scena", "Scene")}: ${scene.name}`,
    `${say("Aktywna", "Active")}: ${yesNo(activate)}`,
    `${say("Uczestnicy", "Combatants")}: ${add.map((t) => named(t)).join(", ") || "-"}`,
    ...(initiative ? [`${say("Rzut na inicjatywę (na czat)", "Roll initiative (posts to chat)")}: ${rolls.map((t) => named(t)).join(", ") || "-"}`] : []),
    ...(start ? [say("Rozpocznij walkę (runda 1)", "Start the combat (round 1)")] : []),
  ], undefined, { undo: true });
  const previous = list(game.combats).find((c) => c.active && c.scene?.id === scene.id)?.id ?? null;
  const combat = await getDocumentClass("Combat").create({ scene: scene.id, active: activate });
  if (!combat) throw new Error("Foundry or a module refused to create the combat");
  if (add.length) {
    try {
      await combat.createEmbeddedDocuments("Combatant", add.map((t) => combatantData(t)));
    } catch (e) {
      try {
        await combat.delete();
        if (activate && previous) await game.combats.get(previous)?.activate();
      } catch {
        return { result: { combat: combat.id, ...failed(e) }, undo: unmake() };
      }
      throw new Error(`nothing was created, the combatants could not be added: ${e.message}`);
    }
  }
  let error;
  try {
    const ids = list(combat.combatants).filter((c) => rolls.some((t) => t.id === c.tokenId)).map((c) => c.id);
    if (ids.length) await combat.rollInitiative(ids, {});
    if (start) await combat.startCombat();
  } catch (e) {
    error = failed(e);
  }
  return {
    result: {
      combat: combat.id, ...inScene(scene),
      added: list(combat.combatants).map((c) => ({ id: c.id, name: c.name, ...(initiative ? { initiative: c.initiative ?? null } : {}) })),
      ...(start ? position(combat) : {}), ...error,
    },
    undo: unmake(),
  };

  function unmake() {
    // one started here may be taken back while it still stands where the start left it
    const at = start && combat.round > 0 ? { ifAt: { round: combat.round, turn: combat.turn ?? null } } : { ifUnstarted: true };
    return { kind: "combat_end", combat: combat.id, confirm: true, ...at, ...(activate && previous ? { reactivate: previous } : {}) };
  }
};

writes.combat_add = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const scene = data.scene ? findScene(data.scene) : combat.scene ?? findScene();
  if (combat.scene && scene.id !== combat.scene.id) throw new Error(`this combat belongs to scene "${sceneName(combat.scene) ?? combat.scene.id}"`);
  if (!data.all && !data.tokens?.length) throw new Error("give tokens or all: true");
  const { add, already } = findTokens(scene, data, combat);
  const skipped = already.length ? { alreadyInCombat: already } : {};
  if (data.dryRun) return { preview: { combat: combat.id, add: add.map((t) => t.name), ...skipped }, gamemasterAsked: add.length > 0 && !unseen(combat, add.map((t) => combatantData(t, data.hidden).hidden)) };
  if (!add.length) return { result: { note: "nothing to add", ...skipped }, undo: null };
  const hidden = add.map((t) => combatantData(t, data.hidden).hidden);
  if (!unseen(combat, hidden)) {
    await approve(ctx, say("dodać do walki?", "add to the combat?"), [where(combat), ...add.map((t, i) => `+ ${named(t, hidden[i])}`)], combat, { undo: true });
  }
  let made, error;
  try {
    made = await combat.createEmbeddedDocuments("Combatant", add.map((t) => combatantData(t, data.hidden)));
  } catch (e) {
    made = list(combat.combatants).filter((c) => c.sceneId === scene.id && add.some((t) => t.id === c.tokenId));
    if (!made.length) throw e;
    error = failed(e);
  }
  return {
    result: { combat: combat.id, added: made.map((c) => ({ id: c.id, name: c.name })), ...skipped, ...error },
    // by token: card initiative adds copies of a combatant on its own, they have to go too
    undo: made.length ? { kind: "combat_remove", combat: combat.id, tokens: made.map((c) => c.tokenId), confirm: true } : null,
  };
};

writes.combat_remove = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const gone = data.tokens ? list(combat.combatants).filter((c) => data.tokens.includes(c.tokenId)) : findCombatants(combat, data.combatants);
  if (data.dryRun) return { preview: { combat: combat.id, remove: gone.map((c) => ({ id: c.id, name: c.name })) }, gamemasterAsked: gone.length > 0 && !unseen(combat, gone.map((c) => c.hidden)) };
  if (!gone.length) return { result: { note: "nothing to remove" }, undo: null };
  if (!unseen(combat, gone.map((c) => c.hidden))) {
    await approve(ctx, say("usunąć z walki?", "remove from the combat?"), [where(combat), ...gone.map((c) => `- ${named(c)}`)], combat, { undo: true });
  }
  const kept = gone.map((c) => c.toObject());
  const names = gone.map((c) => c.name);
  let error;
  try {
    await combat.deleteEmbeddedDocuments("Combatant", gone.map((c) => c.id));
  } catch (e) {
    if (kept.every((d) => list(combat.combatants).some((c) => c.id === d._id))) throw e;
    error = failed(e);
  }
  return {
    result: { combat: combat.id, removed: names, ...error },
    undo: { kind: "combat_restore_combatants", combat: combat.id, combatants: kept, confirm: true },
  };
};

writes.combat_restore_combatants = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const missing = data.combatants.filter((d) => !list(combat.combatants).some((c) => c.id === d._id));
  if (data.dryRun) return { preview: { combat: combat.id, add: missing.map((d) => d._id) } };
  if (!unseen(combat, missing.map((d) => d.hidden))) {
    const scenes = list(game.scenes);
    const nameOf = (d) => d.name || list(scenes.find((s) => s.id === d.sceneId)?.tokens).find((t) => t.id === d.tokenId)?.name || d._id;
    await approve(ctx, say("przywrócić do walki?", "put back into the combat?"), [where(combat), ...missing.map((d) => `+ ${named({ name: nameOf(d) }, d.hidden)}`)], combat, { undo: false });
  }
  if (missing.length) await combat.createEmbeddedDocuments("Combatant", missing, { keepId: true });
  const restored = missing.filter((d) => list(combat.combatants).some((c) => c.id === d._id)).length;
  if (missing.length && !restored) throw new Error("Foundry, the system or a module refused, nothing was restored");
  return { result: { combat: combat.id, restored, ...(restored < missing.length ? { ok: false, warning: `${missing.length - restored} were not restored` } : {}) }, undo: null };
};

/* ---------- initiative ---------- */

writes.combat_initiative = async (data, ctx) => {
  const combat = findCombat(data.combat);
  if (isTactics(combat)) throw new Error("this is a tactical combat (invincible-plus-ultra): initiative is cards dealt by its own engine, it cannot be rolled or set from here");
  const before = new Map(list(combat.combatants).map((c) => [c.id, c.initiative ?? null]));
  const changed = () => list(combat.combatants).filter((c) => before.has(c.id) && (c.initiative ?? null) !== before.get(c.id));
  const report = (docs) => docs.map((c) => ({ id: c.id, name: c.name, initiative: c.initiative ?? null }));
  const undo = (docs) => (docs.length ? {
    kind: "combat_initiative_restore", combat: combat.id, confirm: true,
    values: docs.map((c) => ({ id: c.id, initiative: before.get(c.id) })),
    expect: docs.map((c) => ({ id: c.id, initiative: c.initiative ?? null })),
  } : null);

  if (data.set?.length) {
    if (data.roll) throw new Error("give either set or roll");
    const values = data.set.map(({ combatant, value }) => ({ doc: findCombatants(combat, [combatant], { single: true })[0], value }));
    for (const v of values) if (v.value !== null && !Number.isFinite(v.value)) throw new Error("initiative is a number or null");
    if (data.dryRun) return { preview: values.map((v) => ({ id: v.doc.id, name: v.doc.name, from: v.doc.initiative ?? null, to: v.value })), gamemasterAsked: !unseen(combat, values.map((v) => v.doc.hidden)) };
    if (!unseen(combat, values.map((v) => v.doc.hidden))) {
      await approve(ctx, say("ustawić inicjatywę?", "set initiative?"), [where(combat), ...values.map((v) => ({ li: view.change(named(v.doc), v.doc.initiative ?? "-", v.value ?? "-") }))], combat, { undo: true });
    }
    let error;
    try {
      for (const v of values) await combat.setInitiative(v.doc.id, v.value);
    } catch (e) {
      if (!changed().length) throw e;
      error = failed(e);
    }
    const done = changed();
    return { result: { combat: combat.id, combatants: report(done), ...error }, undo: undo(done) };
  }

  if (!data.roll) throw new Error('give set, or roll: "missing", "npc" or a list of combatants');
  const all = list(combat.combatants);
  let chosen;
  if (data.roll === "missing") chosen = all.filter((c) => c.initiative === null || c.initiative === undefined);
  else if (data.roll === "npc") chosen = all.filter((c) => c.isNPC && (c.initiative === null || c.initiative === undefined));
  else chosen = findCombatants(combat, data.roll);
  const formula = data.formula === undefined ? undefined : checkFormula(data.formula);
  if (data.dryRun) return { preview: { roll: chosen.map((c) => ({ id: c.id, name: c.name })), ...(formula ? { formula } : {}) }, gamemasterAsked: chosen.length > 0 };
  let error;
  if (chosen.length) {
    // always asked: a roll posts to chat, and even a private one shows players that something was rolled
    await approve(ctx, say("rzucić na inicjatywę?", "roll initiative?"), [
      where(combat),
      ...(formula ? [`${say("Formuła", "Formula")}: ${formula}`] : []),
      ...chosen.map((c) => named(c)),
    ], combat, { undo: true, players: true });
    try {
      await combat.rollInitiative(chosen.map((c) => c.id), formula ? { formula } : {});
    } catch (e) {
      if (!changed().length) throw e;
      error = failed(e);
    }
  }
  const done = changed();
  return { result: { combat: combat.id, combatants: report(done), ...(done.length ? {} : { note: "no initiative changed (already rolled, defeated or grouped)" }), ...error }, undo: undo(done) };
};

writes.combat_initiative_restore = async (data, ctx) => {
  const combat = findCombat(data.combat);
  if (isTactics(combat)) throw new Error("initiative of a tactical combat cannot be set from here");
  const get = (id) => list(combat.combatants).find((c) => c.id === id);
  // a value already back (an earlier attempt that stopped halfway) is not somebody else's change
  const back = (id) => data.values.some((v) => v.id === id && v.initiative === (get(id).initiative ?? null));
  const moved = data.expect.filter((e) => get(e.id) && (get(e.id).initiative ?? null) !== e.initiative && !back(e.id));
  if (moved.length && !data.force) throw new Error("not undone, initiative was changed since. Pass force: true to overwrite.");
  const values = data.values.filter((v) => get(v.id));
  if (data.dryRun) return { preview: values };
  if (!unseen(combat, values.map((v) => get(v.id).hidden))) {
    await approve(ctx, say("przywrócić inicjatywę?", "restore initiative?"), [where(combat), ...values.map((v) => ({ li: view.change(named(get(v.id)), get(v.id).initiative ?? "-", v.initiative ?? "-") }))], combat, { undo: false });
  }
  const before = values.map((v) => ({ id: v.id, initiative: get(v.id).initiative ?? null }));
  try {
    for (const v of values) await combat.setInitiative(v.id, v.initiative);
  } catch (e) {
    const now = before.map(({ id }) => ({ id, initiative: get(id)?.initiative ?? null }));
    if (JSON.stringify(now) === JSON.stringify(before)) throw e;
    return { result: { combat: combat.id, ...failed(e) }, undo: { kind: "combat_initiative_restore", combat: combat.id, values: before, expect: now, confirm: true } };
  }
  return { result: { combat: combat.id, restored: values.length }, undo: null };
};

/* ---------- turns and rounds ---------- */

const METHODS = { start: "startCombat", next_turn: "nextTurn", previous_turn: "previousTurn", next_round: "nextRound", previous_round: "previousRound" };
const samePlace = (a, b) => a.round === b.round && (a.turn ?? null) === (b.turn ?? null);

writes.combat_turn = async (data, ctx) => {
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
  if (data.dryRun) return { preview: { combat: combat.id, action, system: data.tactical ? "tactics" : systemOf(combat), from: position(combat) }, gamemasterAsked: true };

  const LABELS = {
    start: say("rozpocząć walkę?", "start the combat?"), next_turn: say("następna tura?", "next turn?"), previous_turn: say("poprzednia tura?", "previous turn?"),
    next_round: say("następna runda?", "next round?"), previous_round: say("poprzednia runda?", "previous round?"),
  };
  await approve(ctx, LABELS[action], [
    where(combat),
    `${say("Teraz", "Now")}: ${say("runda", "round")} ${combat.round}, ${position(combat).current?.name ?? "-"}`,
    ...(data.tactical ? [say("Walka taktyczna (karty)", "Tactical combat (cards)")] : []),
  ], combat, { undo: !data.tactical && !isTactics(combat) });

  const before = position(combat);
  const flag = tacticsRaw(combat);
  const values = () => list(combat.combatants).map((c) => ({ id: c.id, initiative: c.initiative ?? null }));
  const initiative = values();
  let error;
  try {
    await combat[METHODS[action]](...(data.tactical ? [{ tactics: true }] : []));
  } catch (e) {
    error = failed(e);
    const changed = values().filter((v) => initiative.some((i) => i.id === v.id && i.initiative !== v.initiative));
    if (samePlace(before, combat) && flag === tacticsRaw(combat)) {
      if (!changed.length && values().length === initiative.length) throw e;
      return {
        result: { combat: combat.id, ...position(combat), ...error },
        undo: changed.length && !isTactics(combat)
          ? { kind: "combat_initiative_restore", combat: combat.id, confirm: true, values: initiative.filter((i) => changed.some((c) => c.id === i.id)), expect: changed }
          : null,
      };
    }
  }
  const after = position(combat);
  if (samePlace(before, after) && flag === tacticsRaw(combat)) {
    return { result: { combat: combat.id, changed: false, note: "the combat did not move: the system or a module refused it (see the Gamemaster's notifications)", ...after }, undo: null };
  }
  if (data.tactical && !isTactics(combat)) {
    return { result: { combat: combat.id, ...after, warning: "started as an ordinary combat: tactical combat is switched off", ...error }, undo: null };
  }

  const expect = { round: after.round, turn: after.turn };
  let undo = null;
  if (isTactics(combat)) {
    // only the engine can go back, and only within a round
    const back = { next_turn: "previous_turn", previous_turn: "next_turn" }[action];
    if (back && before.round === after.round) undo = { kind: "combat_turn", combat: combat.id, action: back, expect, confirm: true };
  } else if (!(action === "start" && cardsModule())) { // card initiative draws and copies combatants on start
    undo = { kind: "combat_restore", combat: combat.id, to: { round: before.round, turn: before.turn }, expect, confirm: true };
  }
  return { result: { combat: combat.id, action, system: systemOf(combat), ...after, ...error }, undo };
};

writes.combat_restore = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const { to, expect } = data;
  if (isTactics(combat)) throw new Error("turns of a tactical combat are moved with previous_turn");
  if (!data.force && !samePlace(combat, expect)) throw new Error("not undone, the combat has moved on since. Pass force: true to overwrite.");
  if (data.dryRun) return { preview: { combat: combat.id, to } };
  await approve(ctx, say("cofnąć turę?", "move the combat back?"), [
    where(combat),
    `${say("Runda", "Round")}: ${combat.round} → ${to.round}, ${say("tura", "turn")}: ${combat.turn ?? "-"} → ${to.turn ?? "-"}`,
  ], combat, { undo: false });
  const from = { round: combat.round, turn: combat.turn ?? null };
  const direction = to.round < combat.round || (to.round === combat.round && (to.turn ?? -1) < (combat.turn ?? -1)) ? -1 : 1;
  // card initiative keeps the cards of each round: its own round methods bring them back
  const byMethod = cardsModule() && to.round > 0 && Math.abs(to.round - combat.round) === 1;
  try {
    if (byMethod) await combat[to.round < combat.round ? "previousRound" : "nextRound"]();
    if (!samePlace(combat, to)) {
      const delta = combat.getTimeDelta(combat.round, combat.turn, to.round, to.turn);
      await combat.update({ round: to.round, turn: to.turn }, { direction, worldTime: { delta }, ...(byMethod ? { turnEvents: false } : {}) });
    }
  } catch (e) {
    if (samePlace(combat, from)) throw e;
    const now = { round: combat.round, turn: combat.turn ?? null };
    return { result: { combat: combat.id, ...position(combat), ...failed(e) }, undo: { kind: "combat_restore", combat: combat.id, to: from, expect: now, confirm: true } };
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

writes.combat_flags = async (data, ctx) => {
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
  // what of this would really change, and could a player notice it
  const edits = found.map(({ doc, change }) => {
    const now = state(doc);
    const fields = ["hidden", "defeated", "status"].filter((k) => change[k] !== undefined && change[k] !== now[k] && (k !== "status" || doc.actor));
    const offStage = doc.hidden && change.hidden !== false && (!doc.token || doc.token.hidden) && !(fields.includes("status") && doc.token?.actorLink);
    return { doc, change, now, fields, seen: fields.length > 0 && !offStage };
  });
  // the defeated mark is written to the actor: that area has to be open too
  const marksActor = () => { if (edits.some((e) => e.fields.includes("status"))) assertArea("actors"); };
  marksActor();
  if (edits.some((e) => e.seen)) {
    const label = { hidden: say("ukryty", "hidden"), defeated: say("pokonany", "defeated"), status: say("znacznik pokonania na aktorze", "defeated mark on the actor") };
    await approve(ctx, say("zmienić uczestników walki?", "change combatants?"), [
      where(combat),
      ...edits.filter((e) => e.fields.length).map((e) => `${e.doc.name}: ${e.fields.map((k) => `${label[k]}: ${yesNo(e.now[k])} → ${yesNo(e.change[k])}`).join(", ")}`),
    ], combat, { undo: true });
    marksActor(); // may have been switched off while the dialog was open
  }
  const before = found.map((f) => state(f.doc));
  let error;
  try {
    for (const f of found) await setState(f.doc, f.change);
  } catch (e) {
    error = e;
  }
  const after = found.map((f) => state(f.doc));
  const differs = before.some((b, i) => JSON.stringify(b) !== JSON.stringify(after[i]));
  if (error && !differs) throw error;
  return {
    result: { combat: combat.id, combatants: found.map((f) => ({ id: f.doc.id, name: f.doc.name, hidden: !!f.doc.hidden, defeated: !!f.doc.defeated })), ...(error ? failed(error) : {}) },
    undo: differs ? { kind: "combat_flags", combat: combat.id, changes: before, expect: after.map(({ id, hidden, defeated }) => ({ id, hidden, defeated })), confirm: true } : null,
  };
};

/* ---------- ending ---------- */

writes.combat_end = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const check = () => {
    if (data.ifUnstarted && !data.force && combat.round > 0) throw new Error("not undone, the combat has started since. Pass force: true to delete it.");
    if (data.ifAt && !data.force && !samePlace(combat, data.ifAt)) throw new Error("not undone, the combat has moved on since. Pass force: true to delete it.");
  };
  check();
  const tactics = isTactics(combat);
  const summary = { combat: combat.id, scene: combat.scene?.name ?? null, round: combat.round, combatants: list(combat.combatants).map((c) => c.name) };
  if (data.dryRun) return { preview: summary, gamemasterAsked: true };
  const rows = [
    view.field(say("Scena", "Scene"), summary.scene ?? "-"),
    view.field(say("Runda", "Round"), combat.round),
    view.field(say("Uczestnicy", "Combatants"), summary.combatants.join(", ") || "-"),
    view.warning(say("Walka zostanie usunięta, nie da się tego cofnąć.", "The combat will be deleted, this cannot be undone.")),
    ...(data.reactivate ? [view.note(say("Poprzednia walka znów stanie się aktywna.", "The previous combat becomes active again."))] : []),
    ...(tactics ? [view.note(say("Walka taktyczna: procedura końca sceny (odpoczynek) zostanie pominięta.", "Tactical combat: the end-of-scene procedure (recovery) is skipped."))] : []),
  ];
  const title = say("Claude: zakończyć walkę?", "Claude: end the combat?");
  if (!await ctx.confirm(title, rows, undefined, { danger: true, undo: false })) throw new Error("ending the combat was not confirmed by the Gamemaster");
  ctx.inTime();
  if (!game.combats.get(combat.id)) throw new Error("the combat was already ended");
  check();
  // card initiative removes its action marks only in endCombat(), which would ask a second time
  const marked = cardsModule() ? [...new Set(list(combat.combatants).map((c) => c.actor).filter(Boolean))] : [];
  await combat.delete();
  let warning;
  try {
    for (const actor of marked) {
      for (const status of ACTION_STATUSES) {
        if (actor.statuses?.has(status) && CONFIG.statusEffects.some((e) => e.id === status)) await actor.toggleStatusEffect(status, { active: false });
      }
    }
    if (data.reactivate) await game.combats.get(data.reactivate)?.activate();
  } catch (e) {
    warning = `the combat was ended, but cleaning up failed: ${e.message}`;
  }
  return { result: { ended: summary.combat, scene: summary.scene, ...(warning ? { warning } : {}) }, undo: null };
};

/* ---------- for the handlers of scripts/combat-more.mjs ---------- */

export { approve, findCombat, findCombatants, say, esc, list, where, named, unseen, failed, position, samePlace, isTactics, tell };
