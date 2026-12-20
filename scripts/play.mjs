// Cards in play, moving players between scenes, preloading scenes and targeting tokens for a player.
// Same contract as table.mjs: reads[kind](data, ctx), writes[kind](data, ctx) -> { result, undo }.
// All of it belongs to the "table" area (the kinds start with table_); scenes are also read, so that area must allow it.
import * as view from "./dialog-view.mjs";
import { assertReadArea, readAllowed } from "./admin.mjs";
import { matchDocs } from "./match.mjs";

export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
const MAX_CARDS = 60;
const MAX_STACKS = 12;
const ACTIONS = ["deal", "draw", "pass", "play", "shuffle", "recall", "reset"];
const HOW = { top: 0, bottom: 1, random: 2 };

const t = (en, pl) => (game.i18n.lang === "pl" ? pl : en);
const row = view.field;
const { warning } = view;

async function confirmed(ctx, title, rows, replan, meta) {
  const before = JSON.stringify(replan());
  if (!await ctx.confirm(title, rows, undefined, meta)) throw new Error("not confirmed by the Gamemaster, nothing was done");
  ctx.inTime();
  if (JSON.stringify(replan()) !== before) throw new Error("something changed while the dialog was open, nothing was done");
}

function one(docs, ref, what) {
  const hits = matchDocs(docs, ref);
  if (hits.length !== 1) {
    throw new Error(hits.length ? `several ${what}s match "${ref}", use an id: ${hits.slice(0, 10).map((d) => `${d.name} [${d.id}]`).join("; ")}`
      : `no ${what} "${ref}" (${what}s: ${docs.slice(0, 20).map((d) => d.name).join(", ") || "none"})`);
  }
  return hits[0];
}

const stacks = () => [...game.cards];
const stackOf = (ref, what = "card stack") => one(stacks(), ref, what);
const players = () => [...game.users].filter((u) => !u.isGM);
const names = (users) => users.map((u) => u.name).join(", ");
const kindName = (c) => ({ deck: t("deck", "talia"), hand: t("hand", "ręka"), pile: t("pile", "stos") }[c.type] ?? c.type);
const label = (c) => `${c.name} (${kindName(c)})`;
/** Who would notice a change of this stack: players who may at least see it. */
const watchers = (list) => players().filter((u) => list.some((c) => c.testUserPermission(u, "LIMITED")));

const cardNames = (c) => [...c.cards].map((x) => x.name);
const summary = (c) => ({ id: c.id, name: c.name, type: c.type, cards: c.cards.size, ...(c.type === "deck" ? { drawn: [...c.cards].filter((x) => x.drawn).length } : {}) });

reads.table_cards_status = (data) => {
  assertReadArea("documents");
  const list = data.stack ? [stackOf(data.stack)] : stacks();
  return {
    stacks: list.slice(0, 50).map((c) => ({
      ...summary(c),
      ...(data.stack ? { cardList: [...c.cards].slice(0, 120).map((x) => ({ id: x.id, name: x.name, drawn: x.drawn || undefined, from: x.origin && x.origin !== c ? x.origin.name : undefined })) } : {}),
    })),
  };
};

/* ---------- cards ---------- */

function count(value) {
  const n = value === undefined ? 1 : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CARDS) throw new Error(`number: a whole number from 1 to ${MAX_CARDS}`);
  return n;
}

/** What one request means, worked out from the world as it is now. Writes nothing. */
function cardsPlan(data) {
  let { action } = data;
  if (!ACTIONS.includes(action)) throw new Error(`action is one of ${ACTIONS.join(", ")}`);
  if (action === "reset") action = "recall";
  const how = data.how ?? "top";
  if (!Object.hasOwn(HOW, how)) throw new Error('how is "top", "bottom" or "random"');
  const chat = data.chat !== false;
  const refs = (value, what) => {
    if (value === undefined) throw new Error(`${action} needs ${what}`);
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || list.length > MAX_STACKS) throw new Error(`${what}: 1 to ${MAX_STACKS} stacks`);
    return list.map((r) => stackOf(r));
  };
  const plan = { action, chat, how, involved: [], lines: [], sources: [], targets: [] };

  if (action === "shuffle" || action === "recall") {
    const [stack] = refs(data.stack ?? data.from, "stack");
    plan.involved = [stack];
    if (action === "shuffle") {
      if (!stack.cards.size) throw new Error(`"${stack.name}" has no cards`);
      plan.lines.push(t(`Shuffle "${stack.name}" (${stack.cards.size} cards)`, `Potasować „${stack.name}” (${stack.cards.size} kart)`));
      plan.run = () => stack.shuffle({ chatNotification: chat });
      plan.order = stack;
      return plan;
    }
    const away = stack.type === "deck"
      ? stacks().filter((c) => c !== stack).flatMap((c) => [...c.cards].filter((x) => x.origin === stack).map((x) => ({ stack: c, card: x })))
      : [...stack.cards].filter((x) => !x.isHome && x.origin).map((x) => ({ stack, card: x }));
    plan.involved = [stack, ...new Set(away.map((a) => a.stack))];
    plan.lines.push(stack.type === "deck"
      ? t(`Take back every card of "${stack.name}" from other stacks (${away.length}) and mark all as in the deck`, `Zabrać do „${stack.name}” wszystkie karty z innych stosów (${away.length}) i oznaczyć wszystkie jako w talii`)
      : t(`Return the cards of "${stack.name}" to their decks (${away.length})`, `Zwrócić karty z „${stack.name}” do ich talii (${away.length})`));
    plan.lines.push(...[...new Set(away.map((a) => a.stack.name))].map((n) => t(`Taken from: ${n}`, `Zabrane z: ${n}`)));
    plan.cannotUndo = t("Recalling cannot be undone from here.", "Zbierania kart nie da się stąd cofnąć.");
    plan.run = () => stack.recall({ chatNotification: chat });
    return plan;
  }

  const [from] = refs(data.from, "from (the stack the cards come from)");
  const to = refs(data.to, "to (the stack that receives them)");
  if (action !== "deal" && to.length !== 1) throw new Error(`${action} goes to one stack: give a single "to"`);
  if (to.some((d) => d === from)) throw new Error("the cards cannot go to the stack they come from");
  plan.involved = [from, ...to];
  plan.sources = [from];
  plan.targets = to;

  if (action === "deal") {
    const number = count(data.number);
    const need = number * to.length;
    const free = [...from.cards].filter((c) => !(from.type === "deck" && c.drawn)).length;
    if (need > free) throw new Error(`"${from.name}" has ${free} cards left, ${need} are needed`);
    plan.lines.push(t(`Deal ${number} card(s) from "${from.name}" to each of: ${to.map((d) => d.name).join(", ")} (${how})`,
      `Rozdać po ${number} kart z „${from.name}” do: ${to.map((d) => d.name).join(", ")} (${{ top: "z góry", bottom: "z dołu", random: "losowo" }[how]})`));
    plan.run = () => from.deal(to, number, { how: HOW[how], chatNotification: chat });
    return plan;
  }
  if (action === "draw") {
    const number = count(data.number);
    const free = [...from.cards].filter((c) => !(from.type === "deck" && c.drawn)).length;
    if (number > free) throw new Error(`"${from.name}" has ${free} cards left, ${number} are needed`);
    plan.lines.push(t(`"${to[0].name}" draws ${number} card(s) from "${from.name}" (${how})`, `„${to[0].name}” dobiera ${number} kart z „${from.name}” (${{ top: "z góry", bottom: "z dołu", random: "losowo" }[how]})`));
    plan.run = () => to[0].draw(from, number, { how: HOW[how], chatNotification: chat });
    return plan;
  }
  // pass or play: chosen cards
  const wanted = data.cards;
  if (!Array.isArray(wanted) || !wanted.length || wanted.length > MAX_CARDS) throw new Error(`cards: a list of 1 to ${MAX_CARDS} card ids or names`);
  const chosen = wanted.map((ref) => one([...from.cards], ref, "card"));
  if (new Set(chosen.map((c) => c.id)).size !== chosen.length) throw new Error("the same card is named twice");
  for (const c of chosen) if (from.type === "deck" && c.isHome && c.drawn) throw new Error(`card "${c.name}" is already drawn`);
  plan.chosen = chosen;
  plan.lines.push(t(`${action === "play" ? "Play" : "Pass"} ${chosen.map((c) => `"${c.name}"`).join(", ")} from "${from.name}" to "${to[0].name}"`,
    `${action === "play" ? "Zagrać" : "Przekazać"} ${chosen.map((c) => `„${c.name}”`).join(", ")} z „${from.name}” do „${to[0].name}”`));
  plan.run = () => from.pass(to[0], chosen.map((c) => c.id), { action, chatNotification: chat });
  return plan;
}

const cardState = (plan) => plan.involved.map((c) => [c.id, c.cards.size, [...c.cards].map((x) => [x.id, x.drawn, x.sort])]);

writes.table_cards = async (data, ctx) => {
  const plan = cardsPlan(data);
  const seen = watchers(plan.involved);
  const needsConfirmation = plan.chat || seen.length > 0 || plan.action === "recall";
  const summaryOut = {
    action: plan.action, what: plan.lines, ...(seen.length ? { playersWhoSeeIt: names(seen) } : {}), chatNotice: plan.chat,
    ...(plan.cannotUndo ? { undo: "not possible" } : {}),
  };
  if (data.dryRun) return { ...summaryOut, needsConfirmation };
  if (needsConfirmation) {
    await confirmed(ctx, t("Claude wants to move cards", "Claude chce przesunąć karty"), [
      ...plan.lines.map((l) => row(t("Action", "Czynność"), l)),
      ...(plan.chosen ? [row(t("Cards", "Karty"), plan.chosen.map((c) => c.name).join(", "))] : []),
      row(t("Chat notice", "Wpis na czacie"), plan.chat ? t("yes, everyone sees who got how many cards", "tak, wszyscy zobaczą kto ile kart dostał") : t("no", "nie")),
      ...(seen.length ? [warning(t(`These players can see the stacks involved: ${names(seen)}`, `Ci gracze widzą zaangażowane stosy: ${names(seen)}`))] : []),
      ...(plan.cannotUndo ? [warning(plan.cannotUndo)] : []),
    ], () => cardState(cardsPlan(data)), { players: plan.chat || seen.length > 0, undo: !plan.cannotUndo });
  }
  ctx.inTime();
  // what exists before, to find what was created in the destinations
  const before = new Map(plan.involved.map((c) => [c.id, new Set([...c.cards].map((x) => x.id))]));
  const sorts = plan.order ? Object.fromEntries([...plan.order.cards].map((x) => [x.id, x.sort])) : null;
  await plan.run();

  const result = { ...summaryOut };
  let undo = null;
  if (sorts) {
    undo = { kind: "table_cards_undo", mode: "sort", stack: plan.order.id, sorts, confirm: true };
  } else if (plan.sources.length) {
    const [source] = plan.sources;
    const moves = [];
    let cleanly = true;
    for (const dest of plan.targets) {
      const fresh = [...dest.cards].filter((x) => !before.get(dest.id).has(x.id));
      // passing back only restores the original cards when the source is where they came from
      if (fresh.some((x) => x.origin !== source)) cleanly = false;
      else if (fresh.length) moves.push({ stack: dest.id, ids: fresh.map((x) => x.id), back: source.id });
    }
    if (cleanly && moves.length) undo = { kind: "table_cards_undo", mode: "back", moves, confirm: true };
    else result.undo = t("not possible: the cards did not come from their own deck", "niemożliwe: karty nie pochodziły z własnej talii");
  }
  return { result, undo };
};

/** Undo of table_cards: cards go back to their deck, or a shuffle goes back to the old order. */
writes.table_cards_undo = async (data, ctx) => {
  if (data.mode === "sort") {
    const stack = stackOf(data.stack);
    const ids = Object.keys(data.sorts).filter((id) => stack.cards.get(id));
    if (data.dryRun) return { wouldRestoreOrderOf: stack.name, cards: ids.length };
    if (ids.length !== Object.keys(data.sorts).length && !data.force) throw new Error("not undone, the cards of the stack changed since. Pass force: true to restore the order anyway.");
    const seen = watchers([stack]);
    await confirmed(ctx, t("Claude wants to restore the card order", "Claude chce przywrócić kolejność kart"),
      [row(t("Stack", "Stos"), stack.name), row(t("Cards", "Karty"), String(ids.length))], () => [stack.id, stack.cards.size], { players: seen.length > 0, undo: false });
    await stack.updateEmbeddedDocuments("Card", ids.map((id) => ({ _id: id, sort: data.sorts[id] })));
    return { result: { restored: stack.name, cards: ids.length }, undo: null };
  }
  const moves = data.moves.map((m) => ({ ...m, dest: game.cards.get(m.stack), source: game.cards.get(m.back) }));
  if (moves.some((m) => !m.dest || !m.source)) throw new Error("not undone, a card stack no longer exists");
  const present = (m) => m.ids.filter((id) => m.dest.cards.get(id));
  if (!data.force && moves.some((m) => present(m).length !== m.ids.length)) throw new Error("not undone, some of those cards were moved since. Pass force: true to return the rest.");
  const involved = moves.flatMap((m) => [m.dest, m.source]);
  if (data.dryRun) return { wouldReturn: moves.map((m) => ({ from: m.dest.name, to: m.source.name, cards: present(m).length })), gamemasterAsked: true };
  const seen = watchers(involved);
  await confirmed(ctx, t("Claude wants to take cards back", "Claude chce cofnąć ruch kart"),
    moves.map((m) => row(`${m.dest.name} → ${m.source.name}`, t(`${present(m).length} card(s)`, `${present(m).length} kart`))),
    () => moves.map((m) => [m.dest.id, present(m)]), { players: seen.length > 0, undo: false });
  let returned = 0;
  for (const m of moves) {
    const ids = present(m);
    if (!ids.length) continue;
    await m.dest.pass(m.source, ids, { chatNotification: false });
    returned += ids.length;
  }
  return { result: { returned }, undo: null };
};

/* ---------- scenes: viewing without activating ---------- */

const scenes = () => [...game.scenes];

function findScene(ref) {
  assertReadArea("scenes");
  return one(scenes(), ref, "scene");
}

/** Users to move: ids, names, "players" or "gm"; default all players who are online. */
function who(refs) {
  const others = [...game.users].filter((u) => u.id !== game.user.id);
  let wanted = others.filter((u) => !u.isGM);
  if (refs !== undefined) {
    if (!Array.isArray(refs) || !refs.length) throw new Error("to: give at least one user, or omit it for all players");
    const found = new Set();
    for (const ref of refs) {
      const key = String(ref).toLowerCase();
      const hits = key === "players" ? others.filter((u) => !u.isGM) : key === "gm" || key === "mg" ? others.filter((u) => u.isGM) : matchDocs(others, ref);
      if (hits.length > 1 && !["players", "gm", "mg"].includes(key)) throw new Error(`several users match "${ref}": ${names(hits)}`);
      if (!hits.length && key !== "players") throw new Error(`no user "${ref}" (users: ${others.map((u) => u.name).join(", ")})`);
      hits.forEach((u) => found.add(u));
    }
    wanted = [...found];
  }
  return { online: wanted.filter((u) => u.active), offline: wanted.filter((u) => !u.active).map((u) => u.name) };
}

const sceneName = (id) => (readAllowed("scenes") ? game.scenes.get(id)?.name ?? "?" : "?");

writes.table_scene_pull = async (data, ctx) => {
  const scene = findScene(data.scene);
  const plan = () => {
    const { online, offline } = who(data.to);
    const already = online.filter((u) => u.viewedScene === scene.id);
    return { online, offline, move: online.filter((u) => u.viewedScene !== scene.id), already };
  };
  const now = plan();
  if (!now.move.length) throw new Error(`nobody to move${now.already.length ? ` (${names(now.already)} already view it)` : ""}${now.offline.length ? ` (offline: ${now.offline.join(", ")})` : ""}`);
  const summary = {
    scene: scene.name, moved: now.move.map((u) => ({ user: u.name, from: sceneName(u.viewedScene) })),
    note: "the scene is not activated; the players' own view changes",
    ...(now.already.length ? { alreadyThere: now.already.map((u) => u.name) } : {}), ...(now.offline.length ? { offline: now.offline } : {}),
  };
  const needsConfirmation = now.move.some((u) => !u.isGM);
  if (data.dryRun) return { ...summary, needsConfirmation };
  if (needsConfirmation) {
    await confirmed(ctx, t("Claude wants to move players to another scene", "Claude chce przenieść graczy na inną scenę"), [
      row(t("Scene", "Scena"), scene.name),
      row(t("Moves", "Przeniesie"), now.move.map((u) => `${u.name} (${sceneName(u.viewedScene)})`).join(", ")),
      row(t("Effect", "Skutek"), t("Their screen switches to this scene now. The active scene stays as it is.", "Ich ekran przełączy się teraz na tę scenę. Scena aktywna się nie zmieni.")),
      ...(scene.active ? [] : [warning(t("This scene is not the active one: later joiners and reloads go back to the active scene.", "To nie jest scena aktywna: po odświeżeniu lub wejściu gracze wrócą na aktywną."))]),
    ], () => { const p = plan(); return [scene.id, p.move.map((u) => [u.id, u.viewedScene])]; }, { players: true, undo: true });
  }
  ctx.inTime();
  const back = now.move.filter((u) => u.viewedScene).map((u) => ({ user: u.id, scene: u.viewedScene }));
  // pullUsers skips offline users itself; only the chosen ones are passed
  scene.pullUsers(now.move.map((u) => u.id), {});
  return { result: summary, undo: back.length ? { kind: "table_scene_back", moves: back, expected: scene.id, confirm: true } : null };
};

/** Undo of table_scene_pull: each user is pulled to the scene he came from (those who moved on since are left alone). */
writes.table_scene_back = async (data, ctx) => {
  const targets = data.moves.flatMap((m) => {
    const user = game.users.get(m.user);
    const scene = game.scenes.get(m.scene);
    return user?.active && scene && user.viewedScene === data.expected ? [{ user, scene }] : [];
  });
  if (data.dryRun) return { wouldMove: targets.map((x) => `${x.user.name} → ${x.scene.name}`), gamemasterAsked: true };
  if (!targets.length) throw new Error("not undone, nobody is on that scene any more (or the old scenes are gone)");
  await confirmed(ctx, t("Claude wants to send players back", "Claude chce odesłać graczy z powrotem"),
    targets.map((x) => row(x.user.name, x.scene.name)), () => targets.map((x) => [x.user.id, x.scene.id]), { players: true, undo: false });
  for (const x of targets) x.scene.pullUsers([x.user.id], {});
  return { result: { moved: targets.map((x) => x.user.name) }, undo: null };
};

writes.table_scene_preload = async (data, ctx) => {
  const scene = findScene(data.scene);
  if (data.dryRun) return { scene: scene.name, note: "loads the scene's pictures and sounds on every connected screen; nothing is shown", needsConfirmation: false };
  ctx.inTime();
  // push: every connected client loads it, nobody switches
  await game.scenes.preload(scene.id, true);
  return { result: { scene: scene.name, preloaded: true, note: "asked every connected screen to load it in advance" }, undo: null };
};

/* ---------- targets ---------- */

const QUERY_TARGETS = `${ID}.targets`;

writes.table_targets = async (data, ctx) => {
  const action = data.action ?? "set";
  if (!["set", "add", "clear"].includes(action)) throw new Error('action is "set", "add" or "clear"');
  const user = one([...game.users].filter((u) => u.id !== game.user.id), data.user, "user");
  if (!user.active) throw new Error(`${user.name} is offline`);
  const sceneOf = user.viewedScene ? game.scenes.get(user.viewedScene) : null;
  if (!sceneOf) throw new Error(`${user.name} is not viewing a scene`);
  if (action !== "clear" && (!Array.isArray(data.tokens) || !data.tokens.length || data.tokens.length > 20)) throw new Error("tokens: 1 to 20 token ids or names");
  const tokens = action === "clear" ? [] : data.tokens.map((r) => one([...sceneOf.tokens], r, `token on "${sceneOf.name}"`));
  const summary = { user: user.name, scene: sceneOf.name, action, tokens: tokens.map((x) => x.name), note: "targets exist only in the player's browser; undo is not possible, use action clear" };
  const hidden = tokens.filter((x) => x.hidden);
  if (data.dryRun) return { ...summary, needsConfirmation: true, ...(hidden.length ? { hidden: hidden.map((x) => x.name) } : {}) };
  await confirmed(ctx, t("Claude wants to target tokens for a player", "Claude chce namierzyć żetony graczowi"), [
    row(t("Player", "Gracz"), user.name),
    row(t("Scene they view", "Scena, którą ogląda"), sceneOf.name),
    row(t("Action", "Czynność"), { set: t("set targets", "ustawić cele"), add: t("add targets", "dodać cele"), clear: t("clear targets", "wyczyścić cele") }[action]),
    ...(tokens.length ? [row(t("Tokens", "Żetony"), tokens.map((x) => x.name).join(", "))] : []),
    ...(hidden.length ? [warning(t(`HIDDEN tokens: the player will see them targeted (${hidden.map((x) => x.name).join(", ")})`, `UKRYTE żetony: gracz zobaczy je jako namierzone (${hidden.map((x) => x.name).join(", ")})`))] : []),
  ], () => [user.id, user.viewedScene, tokens.map((x) => x.id)], { players: true, undo: false });
  ctx.inTime();
  const answer = await user.query(QUERY_TARGETS, { action, tokens: tokens.map((x) => x.id), scene: sceneOf.id }, { timeout: 15_000 });
  return { result: { ...summary, targeted: answer?.targeted ?? [] }, undo: null };
};

/* ---------- the player's side of targeting ---------- */

/** Registered on every client: a Gamemaster may ask a player's browser to target tokens on the scene the player views. */
export function registerTargetsQuery() {
  CONFIG.queries[QUERY_TARGETS] = async (data, { user }) => {
    if (!user?.isGM) throw new Error("only a Gamemaster may set targets");
    if (!canvas?.ready || canvas.scene?.id !== data.scene) throw new Error("the player is not viewing that scene");
    const ids = Array.isArray(data.tokens) ? data.tokens.filter((id) => typeof id === "string").slice(0, 20) : [];
    const mode = { set: "replace", add: "acquire", clear: "replace" }[data.action];
    if (!mode) throw new Error("unknown action");
    canvas.tokens.setTargets(data.action === "clear" ? [] : ids, { mode });
    return { targeted: [...game.user.targets].map((x) => x.name) };
  };
}
