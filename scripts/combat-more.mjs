// More combat in the Gamemaster's browser (batch B2): jump to a turn or round, switch the active or viewed
// combat, combatant groups, combatants without a token, rename a combatant or change its picture.
// Same contract as scripts/combat.mjs (reads/writes, { result, undo }); the helpers come from there.
// Every kind starts with "combat", which is what puts it under the Gamemaster's combat area.
import * as view from "./dialog-view.mjs";
import { assertReadArea } from "./admin.mjs";
import { matchDocs as matches } from "./match.mjs";
import { approve, findCombat, findCombatants, say, list, where, named, unseen, failed, position, samePlace, isTactics, tell } from "./combat.mjs";

export const reads = {};
export const writes = {};

const MAX_COPIES = 20;
const whole = (v) => typeof v === "number" && Number.isInteger(v);

/* ---------- jump to a turn or round ---------- */

writes.combat_goto = async (data, ctx) => {
  const combat = findCombat(data.combat);
  if (isTactics(combat)) throw new Error("this is a tactical combat (invincible-plus-ultra): its engine moves the turns, use combat_turn");
  if (!(combat.round > 0)) throw new Error('this combat has not started yet (combat_turn action "start")');
  if (data.round === undefined && data.turn === undefined && data.combatant === undefined) throw new Error("give round, turn or combatant");
  if (data.turn !== undefined && data.combatant !== undefined) throw new Error("give either turn or combatant");
  const turns = list(combat.turns?.length ? combat.turns : combat.combatants);
  if (!turns.length) throw new Error("this combat has no combatants");

  let turn = combat.turn ?? null;
  if (data.combatant !== undefined) {
    const [c] = findCombatants(combat, [data.combatant], { single: true });
    turn = turns.findIndex((t) => t.id === c.id);
    if (turn < 0) throw new Error(`"${c.name}" has no place in the turn order (defeated or without initiative?)`);
  } else if (data.turn !== undefined) {
    if (!whole(data.turn) || data.turn < 0 || data.turn >= turns.length) throw new Error(`turn is a number from 0 to ${turns.length - 1} (place in the turn order)`);
    turn = data.turn;
  }
  const round = data.round ?? combat.round;
  if (!whole(round) || round < 1) throw new Error("round is a whole number from 1 (a started combat cannot go back to 0)");
  if (turn === null || turn >= turns.length) turn = 0;

  const from = position(combat);
  const to = { round, turn, current: { id: turns[turn].id, name: turns[turn].name } };
  if (data.dryRun) return { preview: { combat: combat.id, from, to }, gamemasterAsked: !samePlace(combat, to) };
  if (samePlace(combat, to)) return { result: { combat: combat.id, changed: false, note: "the combat is already there", ...from }, undo: null };

  await approve(ctx, say("przeskoczyć do tury?", "jump to a turn?"), [
    where(combat),
    `${say("Teraz", "Now")}: ${say("runda", "round")} ${combat.round}, ${from.current?.name ?? "-"}`,
    `${say("Po zmianie", "After")}: ${say("runda", "round")} ${round}, ${to.current.name} (${say("tura", "turn")} ${turn})`,
    ...(data.keepTime ? [say("Czas świata nie zmienia się.", "World time stays as it is.")] : []),
  ], combat, { undo: true });

  const direction = round < combat.round || (round === combat.round && turn < (combat.turn ?? -1)) ? -1 : 1;
  const options = { direction, ...(data.keepTime ? {} : { worldTime: { delta: combat.getTimeDelta(combat.round, combat.turn, round, turn) } }) };
  let error;
  try {
    await combat.update({ round, turn }, options);
  } catch (e) {
    if (samePlace(combat, from)) throw e;
    error = failed(e);
  }
  const after = position(combat);
  if (samePlace(combat, from)) {
    return { result: { combat: combat.id, changed: false, note: "the combat did not move: the system or a module refused it (see the Gamemaster's notifications)", ...after }, undo: null };
  }
  return {
    result: { combat: combat.id, ...after, ...error },
    undo: { kind: "combat_restore", combat: combat.id, to: { round: from.round, turn: from.turn }, expect: { round: after.round, turn: after.turn }, ...(data.keepTime ? { keepTime: true } : {}), confirm: true },
  };
};

/* ---------- the active and the viewed combat ---------- */

const activeOf = (combat) => list(game.combats).find((c) => c.active && (c.scene?.id ?? null) === (combat.scene?.id ?? null)) ?? null;

writes.combat_switch = async (data, ctx) => {
  // an undo: put back what was active and viewed
  if (data.restore) {
    const { active, viewed } = data.restore;
    if (active) {
      const was = list(game.combats).find((c) => c.id === active.id);
      if (was && !!was.active !== active.value) {
        if (data.dryRun) return { preview: { combat: was.id, active: active.value } };
        await approve(ctx, say("przywrócić aktywną walkę?", "put back the active combat?"), [where(was), `${say("Aktywna", "Active")}: ${active.value ? say("tak", "yes") : say("nie", "no")}`], undefined, { undo: false });
        await was.update({ active: active.value });
      }
    }
    if (viewed !== undefined) await showInTracker(viewed ? game.combats.get(viewed) : null);
    return { result: { restored: true }, undo: null };
  }

  const combat = findCombat(data.combat);
  if (data.activate === undefined && data.view === undefined) throw new Error("give activate and/or view");
  if (data.view === false) throw new Error("view is true: it shows this combat in the Gamemaster's tracker (to show another one, name it)");
  const was = activeOf(combat);
  const viewed = game.combats.viewed ?? null;
  const wantActive = data.activate;
  const changesActive = wantActive !== undefined && !!combat.active !== wantActive;
  const changesView = data.view === true && viewed?.id !== combat.id;
  if (data.dryRun) return { preview: { combat: combat.id, ...(wantActive !== undefined ? { active: wantActive, wasActive: was?.id ?? null } : {}), ...(data.view ? { view: true } : {}) }, gamemasterAsked: changesActive };
  if (!changesActive && !changesView) return { result: { combat: combat.id, changed: false, note: "nothing to change", active: !!combat.active }, undo: null };

  if (changesActive) {
    await approve(ctx, say(wantActive ? "uaktywnić walkę?" : "wyłączyć aktywną walkę?", wantActive ? "make this the active combat?" : "deactivate this combat?"), [
      where(combat),
      ...(wantActive && was && was.id !== combat.id ? [{ li: view.note(say(`Przestaje być aktywna: ${was.name || was.id}`, `Stops being the active one: ${was.name || was.id}`)) }] : []),
      { li: view.note(say("Gracze zobaczą tę walkę w śledzeniu walki.", "Players see this combat in their combat tracker.")) },
    ], undefined, { undo: true, players: true });
  }
  let error;
  try {
    if (changesActive) await combat.update({ active: wantActive });
    if (changesView) await showInTracker(combat);
  } catch (e) {
    if (!changesActive || !!combat.active === !!wantActive) throw e;
    error = failed(e);
  }
  const restore = {
    ...(changesActive ? { active: wantActive ? (was && was.id !== combat.id ? { id: was.id, value: true } : { id: combat.id, value: false }) : { id: combat.id, value: true } } : {}),
    ...(changesView ? { viewed: viewed?.id ?? null } : {}),
  };
  return {
    result: { combat: combat.id, active: !!combat.active, viewed: (game.combats.viewed?.id ?? null) === combat.id, ...error },
    undo: { kind: "combat_switch", restore, confirm: true },
  };
};

async function showInTracker(combat) {
  if (!globalThis.ui?.combat) throw new Error("the combat tracker is not available in this tab");
  ui.combat.viewed = combat;
  await ui.combat.render({ combat });
}

/* ---------- groups ---------- */

const capture = (combat) => ({
  groups: list(combat.groups).map((g) => ({ _id: g.id, name: g.name ?? "", initiative: g.initiative ?? null })),
  members: Object.fromEntries(list(combat.combatants).map((c) => [c.id, c._source?.group ?? c.group?.id ?? null])),
});

/** Make the groups and their members as `target` says: groups first, then members, then the groups that go. */
async function applyGroups(combat, target) {
  const now = capture(combat);
  const have = new Map(now.groups.map((g) => [g._id, g]));
  const want = new Map(target.groups.map((g) => [g._id, g]));
  const fresh = target.groups.filter((g) => !have.has(g._id));
  if (fresh.length) await combat.createEmbeddedDocuments("CombatantGroup", fresh.map((g) => ({ _id: g._id, name: g.name, ...(g.initiative === null ? {} : { initiative: g.initiative }) })), { keepId: true });
  const edits = target.groups.filter((g) => have.has(g._id) && (g.name !== have.get(g._id).name || (g.initiative ?? null) !== have.get(g._id).initiative));
  if (edits.length) await combat.updateEmbeddedDocuments("CombatantGroup", edits.map((g) => ({ _id: g._id, name: g.name, initiative: g.initiative ?? null })));
  const moves = Object.entries(target.members).filter(([id, group]) => id in now.members && (group ?? null) !== now.members[id]);
  if (moves.length) await combat.updateEmbeddedDocuments("Combatant", moves.map(([id, group]) => ({ _id: id, group: group ?? null })));
  const gone = now.groups.filter((g) => !want.has(g._id)).map((g) => g._id);
  if (gone.length) await combat.deleteEmbeddedDocuments("CombatantGroup", gone);
}

function findGroup(combat, ref) {
  if (ref === undefined || ref === "") throw new Error("give the group (id or name)");
  const hits = matches(list(combat.groups), ref, (g) => [g.name ?? ""]);
  if (hits.length !== 1) throw new Error(hits.length ? `several groups match "${ref}", use an id: ${tell(hits)}` : `no group "${ref}" in this combat (see combat_get)`);
  return hits[0];
}

const groupName = (g, state) => state.groups.find((x) => x._id === g)?.name || g;

writes.combat_group = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const { action } = data;
  const before = capture(combat);
  const target = structuredClone(before);
  const group = (id) => target.groups.find((g) => g._id === id);
  let touched = []; // combatants whose place in the order may change
  const rows = [];
  let id;
  if (data.initiative !== undefined && data.initiative !== null && !Number.isFinite(data.initiative)) throw new Error("initiative is a number or null");

  if (action === "create") {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("a new group needs a name");
    id = data.id ?? foundry.utils.randomID();
    target.groups.push({ _id: id, name: data.name, initiative: data.initiative ?? null });
    rows.push({ li: view.added(`${say("Grupa", "Group")}: ${data.name}`) });
    if (data.combatants?.length) {
      touched = findCombatants(combat, data.combatants);
      for (const c of touched) target.members[c.id] = id;
    }
  } else if (action === "edit") {
    const found = findGroup(combat, data.group);
    id = found.id;
    if (data.name === undefined && data.initiative === undefined) throw new Error("give name and/or initiative");
    const g = group(id);
    if (data.name !== undefined) { rows.push({ li: view.change(say("Nazwa", "Name"), g.name, data.name) }); g.name = data.name; }
    if (data.initiative !== undefined) { rows.push({ li: view.change(say("Inicjatywa grupy", "Group initiative"), g.initiative ?? "-", data.initiative ?? "-") }); g.initiative = data.initiative; }
    touched = list(combat.combatants).filter((c) => before.members[c.id] === id);
  } else if (action === "assign" || action === "unassign") {
    if (action === "assign") id = findGroup(combat, data.group).id;
    touched = findCombatants(combat, data.combatants);
    for (const c of touched) {
      const next = action === "assign" ? id : null;
      if (before.members[c.id] !== next) rows.push({ li: view.change(c.name, groupName(before.members[c.id], before) || "-", next ? groupName(next, before) : "-") });
      target.members[c.id] = next;
    }
  } else if (action === "delete") {
    id = findGroup(combat, data.group).id;
    target.groups = target.groups.filter((g) => g._id !== id);
    touched = list(combat.combatants).filter((c) => before.members[c.id] === id);
    for (const c of touched) target.members[c.id] = null;
    rows.push({ li: view.removed(`${say("Grupa", "Group")}: ${groupName(id, before)}${touched.length ? ` (${touched.map((c) => c.name).join(", ")} ${say("zostają bez grupy", "are left without a group")})` : ""}`) });
  } else throw new Error(`unknown action "${action}"`);

  const same = JSON.stringify(target) === JSON.stringify(before);
  const seen = touched.length > 0 && !unseen(combat, touched.map((c) => c.hidden));
  if (data.dryRun) return { preview: { combat: combat.id, action, groups: target.groups, members: Object.fromEntries(Object.entries(target.members).filter(([, g]) => g)) }, gamemasterAsked: seen && !same };
  if (same) return { result: { combat: combat.id, changed: false, note: "nothing to change" }, undo: null };
  if (seen) {
    await approve(ctx, say("zmienić grupy w walce?", "change the groups of the combat?"), [where(combat), ...rows, ...touched.map((c) => named(c))], combat, { undo: true });
  }
  let error;
  try {
    await applyGroups(combat, target);
  } catch (e) {
    if (JSON.stringify(capture(combat)) === JSON.stringify(before)) throw e;
    error = failed(e);
  }
  const after = capture(combat);
  return {
    result: { combat: combat.id, action, ...(id ? { group: id } : {}), groups: after.groups, members: Object.fromEntries(Object.entries(after.members).filter(([, g]) => g)), ...error },
    undo: { kind: "combat_group_restore", combat: combat.id, target: before, expect: after, confirm: true },
  };
};

writes.combat_group_restore = async (data, ctx) => {
  const combat = findCombat(data.combat);
  if (!data.force && JSON.stringify(capture(combat)) !== JSON.stringify(data.expect)) throw new Error("not undone, the groups were changed since. Pass force: true to overwrite.");
  if (data.dryRun) return { preview: { combat: combat.id, groups: data.target.groups } };
  const members = list(combat.combatants).filter((c) => (c._source?.group ?? null) !== (data.target.members[c.id] ?? null));
  if (members.length && !unseen(combat, members.map((c) => c.hidden))) {
    await approve(ctx, say("przywrócić grupy?", "put the groups back?"), [where(combat), ...members.map((c) => named(c))], combat, { undo: false });
  }
  await applyGroups(combat, data.target);
  return { result: { combat: combat.id, restored: true }, undo: null };
};

/* ---------- combatants without a token ---------- */

writes.combat_add_actor = async (data, ctx) => {
  const combat = findCombat(data.combat);
  assertReadArea("actors");
  if (!Array.isArray(data.actors) || !data.actors.length) throw new Error("give actors (ids or names)");
  const copies = data.copies ?? 1;
  if (!whole(copies) || copies < 1 || copies > MAX_COPIES) throw new Error(`copies is a number from 1 to ${MAX_COPIES}`);
  const actors = data.actors.map((ref) => {
    const hits = matches(list(game.actors), ref, (a) => [a.name ?? ""]);
    if (hits.length !== 1) throw new Error(hits.length ? `several actors match "${ref}", use an id: ${tell(hits)}` : `no actor "${ref}"`);
    return hits[0];
  });
  const entries = actors.flatMap((actor) => Array.from({ length: copies }, (_, i) => ({ actor, copy: i + 1 })));
  if ((data.name !== undefined || data.img !== undefined) && entries.length !== 1) throw new Error("name and img go with a single combatant (one actor, copies 1)");
  const hidden = !!data.hidden;
  const docs = entries.map(({ actor, copy }) => ({
    actorId: actor.id, hidden,
    ...(data.name !== undefined ? { name: data.name } : copies > 1 ? { name: `${actor.name} ${copy}` } : {}),
    ...(data.img !== undefined ? { img: data.img } : {}),
  }));
  const label = (d, i) => d.name ?? entries[i].actor.name;
  if (data.dryRun) return { preview: { combat: combat.id, add: docs.map((d, i) => ({ name: label(d, i), actor: entries[i].actor.id, hidden })) }, gamemasterAsked: !unseen(combat, docs.map(() => hidden)) };
  if (!unseen(combat, docs.map(() => hidden))) {
    await approve(ctx, say("dodać do walki (bez żetonu)?", "add to the combat (without a token)?"), [where(combat), ...docs.map((d, i) => `+ ${named({ name: label(d, i) }, hidden)}`)], combat, { undo: true });
  }
  let made, error;
  try {
    made = await combat.createEmbeddedDocuments("Combatant", docs);
  } catch (e) {
    made = list(combat.combatants).filter((c) => docs.some((d) => d.actorId === c.actorId) && !c.tokenId);
    if (!made.length) throw e;
    error = failed(e);
  }
  return {
    result: { combat: combat.id, added: made.map((c) => ({ id: c.id, name: c.name, actor: c.actorId })), ...error },
    undo: made.length ? { kind: "combat_remove", combat: combat.id, combatants: made.map((c) => c.id), confirm: true } : null,
  };
};

/* ---------- name and picture of a combatant ---------- */

const looks = (c) => ({ name: c._source?.name ?? "", img: c._source?.img ?? null });

writes.combat_edit_combatant = async (data, ctx) => {
  const combat = findCombat(data.combat);
  if (data.name === undefined && data.img === undefined) throw new Error("give name and/or img");
  for (const key of ["name", "img"]) if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "string") throw new Error(`${key} is text`);
  const [c] = findCombatants(combat, [data.combatant], { single: true });
  const old = looks(c);
  const next = {
    ...(data.name !== undefined ? { name: data.name ?? "" } : {}),
    ...(data.img !== undefined ? { img: data.img || null } : {}),
  };
  const changes = Object.keys(next).filter((k) => next[k] !== old[k]);
  if (data.dryRun) return { preview: { id: c.id, from: old, to: { ...old, ...next } }, gamemasterAsked: changes.length > 0 && !unseen(combat, [c.hidden]) };
  if (!changes.length) return { result: { combat: combat.id, changed: false, note: "nothing to change" }, undo: null };
  if (!unseen(combat, [c.hidden])) {
    await approve(ctx, say("zmienić uczestnika walki?", "change a combatant?"), [
      where(combat),
      ...changes.map((k) => ({ li: view.change(`${c.name}: ${k === "name" ? say("nazwa", "name") : say("obraz", "image")}`, old[k] || say("(domyślny)", "(default)"), next[k] || say("(domyślny)", "(default)")) })),
    ], combat, { undo: true });
  }
  await c.update(Object.fromEntries(changes.map((k) => [k, next[k]])));
  return {
    result: { combat: combat.id, id: c.id, name: c.name, img: c.img ?? null },
    undo: { kind: "combat_edit_restore", combat: combat.id, id: c.id, values: Object.fromEntries(changes.map((k) => [k, old[k]])), expect: Object.fromEntries(changes.map((k) => [k, looks(c)[k]])), confirm: true },
  };
};

writes.combat_edit_restore = async (data, ctx) => {
  const combat = findCombat(data.combat);
  const c = list(combat.combatants).find((x) => x.id === data.id);
  if (!c) throw new Error("the combatant is gone, nothing to put back");
  const now = looks(c);
  if (!data.force && Object.entries(data.expect).some(([k, v]) => now[k] !== v)) throw new Error("not undone, the combatant was changed since. Pass force: true to overwrite.");
  if (data.dryRun) return { preview: { id: c.id, to: data.values } };
  if (!unseen(combat, [c.hidden])) {
    await approve(ctx, say("przywrócić uczestnika walki?", "put the combatant back?"), [where(combat), named(c)], combat, { undo: false });
  }
  await c.update(data.values);
  return { result: { combat: combat.id, id: c.id, restored: true }, undo: null };
};
