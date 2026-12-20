// Rolls from the character sheet (game system "invincible"), in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
//
// Pools, damage, cards, push, stunts and damage are the system's own code: its sheet handlers and item
// automations build the roll dialog, which is taken before it is shown (its dialogs are answered here)
// and submitted as a click would. Macros attached to an automation (postExecution) are never run.
import * as view from "./dialog-view.mjs";
import { assertArea, assertReadArea } from "./admin.mjs";
import { fold, matchDocs, uuidTail } from "./match.mjs";
import { sheetInfo, vitals } from "./sheet-info.mjs";

export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
const SYSTEM = "invincible";
const ROLLS = ["rollAttack", "rollAttackWithActor", "rollAttribute", "useGear"];
const MODS = { rollAttack: ["modifyRollAttack", "modifyUsePower"], rollAttackWithActor: ["modifyRollAttack", "modifyUsePower"], rollAttribute: ["modifyUsePower"], usePower: ["modifyUsePower"] };
const SLUGFEST = { slugfest: "slugfest", "slugfest-wreck": "slugfestWreckZone", charge: "charge", "charge-wreck": "chargeWreckZone", grapple: "grapple" };
const MODES = ["public", "gm", "blind"];

/** Parts of the system that it does not put on globalThis (replaced in tests). */
export const system = {
  async load() {
    const at = "../../../systems/invincible/system";
    const [rolls, stunts, config] = await Promise.all([
      import(`${at}/helpers/rolls.mjs`),
      import(`${at}/applications/dialog/stunts.mjs`),
      import(`${at}/config/stunts.mjs`),
    ]);
    return { applyStress: rolls.applyStress, applyStunts: rolls.applyStunts, applyTargetDamage: rolls.applyTargetDamage, StuntsDialog: stunts.default, STUNTS: config.STUNTS };
  },
};

const t = (en, pl) => (game.i18n.lang === "pl" ? pl : en);
const esc = (s) => foundry.utils.escapeHTML(String(s));
const row = view.field;
const list = (collection) => [...(collection?.contents ?? collection ?? [])];
const tell = (docs) => docs.slice(0, 15).map((d) => `${d.name} [${d.id}]`).join("; ");

function checkWorld() {
  if (game.system?.id !== SYSTEM || !globalThis.invincible?.utils?.InvincibleRollDialog) {
    throw new Error(`rolls from the character sheet only work in worlds of the game system "${SYSTEM}" (this world: "${game.system?.id}"); use chat_roll`);
  }
}

/* ---------- who ---------- */

function one(docs, ref, what) {
  const hits = matchDocs(docs, String(ref), (d) => [d.name ?? ""]);
  if (hits.length !== 1) throw new Error(hits.length ? `several ${what}s match "${ref}", use an id: ${tell(hits)}` : `no ${what} "${ref}"`);
  return hits[0];
}

function findScene(ref) {
  if (ref) return one(list(game.scenes), ref, "scene");
  const scene = globalThis.canvas?.scene ?? list(game.scenes).find((s) => s.active);
  if (!scene) throw new Error("give a scene");
  return scene;
}

function findToken(ref, scene) {
  assertReadArea("scenes");
  return one(list(findScene(scene).tokens), ref, "token");
}

/** { actor, token? } from "actor" or "token". An unlinked token rolls with its own numbers. */
function who(data) {
  if (!data.actor === !data.token) throw new Error("give either actor or token");
  assertReadArea("actors");
  if (data.token) {
    const token = findToken(data.token, data.scene);
    if (!token.actor) throw new Error(`token "${token.name}" has no actor`);
    return { actor: token.actor, token };
  }
  return { actor: one(list(game.actors), data.actor, "actor") };
}

/* ---------- invincible-plus-ultra (all optional: without it nothing here changes anything) ---------- */

const PLUS = "invincible-plus-ultra";
const plusModule = () => { const m = game.modules?.get?.(PLUS); return m?.active ? m : null; };

/** Is the actor (or this token of it) a combatant of a running tactical fight? */
function inFight(actor, token) {
  const tactics = plusModule()?.api?.tactics;
  if (!tactics?.active) return false;
  // a linked token shares its health with every token of the actor; token ids repeat in duplicated scenes
  const sameToken = (c) => c.tokenId === token.id && (!c.sceneId || !token.parent?.id || c.sceneId === token.parent.id);
  const sameActor = (c) => (c.actor?.id ?? c.actorId) === actor.id;
  const theirs = (c) => (token ? sameToken(c) || (!!token.actorLink && sameActor(c)) : sameActor(c));
  return list(game.combats).some((combat) => tactics.active(combat) && list(combat.combatants).some(theirs));
}

const outsideFight = (who) => new Error(`${who} is in a running tactical fight: rolling and damage from the sheet go past its turns, action budgets and reactions. Use the actions ${PLUS}.tactics.state / .options / .declare / .answer / .gm (actions_run); pass force: true only if the user wants it done outside the fight`);

/** Stunts of a roll the tactical engine asked for are its own to ask and apply. */
function engineStunts(roll) {
  const tactics = plusModule()?.api?.tactics;
  return !!roll.options?.tactics?.inst && !!tactics?.active && list(game.combats).some((combat) => tactics.active(combat));
}

/** What tactical combat counts about size and Strike that the sheet's own roll buttons do not. */
function sizeNotes(actor) {
  let f;
  try { f = plusModule()?.api?.tactics?.adapter?.actorFacts?.(actor); } catch { return []; }
  if (!f) return [];
  const notes = [];
  const size = f.pass?.alwaysSize;
  if (size) notes.push(`always ${size.size === "grow" ? "grown" : "shrunk"}: tactical combat uses STRENGTH ${f.attrs?.strength}, AGILITY ${f.attrs?.agility}, slugfest damage ${f.slugfest?.damage}; the rolls here do not include this`);
  if (f.grown && !size) notes.push("grown right now: it reaches farther and elevated targets, some effects do not work on it");
  if (f.pass?.shrunkDice) notes.push(`shrunk right now: physical attacks against this character get ${f.pass.shrunkDice} dice fewer (take them off the attacker's roll yourself)`);
  if (f.pass?.strike && f.pass?.windup) notes.push(`Strike: ${f.pass.strike} of the slugfest damage counts only after a Windup Strike (quick action); without it the damage is lower`);
  return notes;
}

/** With plus-ultra's stunts on the card, the system's stunt window does not open. */
const inlineStunts = () => { try { return !!plusModule() && game.settings.get(PLUS, "inlineStunts") === true; } catch { return false; } };

/* ---------- taking the system's dialog ---------- */

// the patches below are global: one at a time, and only for the length of one call
let lock = Promise.resolve();
const exclusive = (fn) => {
  const run = lock.then(fn);
  lock = run.catch(() => {});
  return run;
};

function patch(object, key, descriptor) {
  const own = Object.getOwnPropertyDescriptor(object, key);
  Object.defineProperty(object, key, { configurable: true, ...descriptor });
  return () => (own ? Object.defineProperty(object, key, own) : delete object[key]);
}
const method = (value) => ({ value, writable: true });

const controlling = (tokens) => {
  if (!game.canvas?.tokens) throw new Error("the Gamemaster's tab has no canvas (scene not drawn): the system needs it here");
  return patch(game.canvas.tokens, "controlled", { get: () => tokens });
};

/** Run system code with its questions answered. Returns the roll dialog it built (never shown), if any,
 *  and the optional modifiers it offered. */
function answered({ attribute, button, modifiers = [], controlled }, run) {
  return exclusive(async () => {
    const Dialog = globalThis.invincible.utils.InvincibleRollDialog;
    const V2 = foundry.applications.api.DialogV2;
    const seen = { dialog: null, offered: [] };
    // the system's own windows only: anybody else's (a confirmation of the bridge) opens as usual
    const { input, wait } = V2;
    const ofSystem = (config, name) => !!config.classes?.includes(name);
    const restore = controlled ? [controlling(controlled)] : [];
    restore.push(
      // returning nothing also keeps the automation from running its macro or using up its item
      patch(Dialog.prototype, "wait", method(async function () { seen.dialog = this; })),
      patch(V2, "input", method(async function (config) {
        if (!ofSystem(config, "roll-application")) return input.call(this, config);
        seen.offered = [...String(config.content).matchAll(/name="([^"]*)"/g)].map((m) => m[1]);
        return Object.fromEntries(seen.offered.filter((n) => modifiers.includes(n)).map((n) => [n, true]));
      })),
      patch(V2, "wait", method(async function (config) {
        if (!ofSystem(config, "choices-dialog")) return wait.call(this, config);
        const wanted = button ?? attribute;
        const found = (config.buttons ?? []).find((b) => b.action === wanted);
        if (!found) throw new Error(`choose an attribute: ${(config.buttons ?? []).map((b) => b.action).join(", ")}`);
        return found.callback();
      })),
    );
    try {
      seen.value = await run();
    } finally {
      for (const undo of restore) undo();
    }
    return seen;
  });
}

/* ---------- what can be rolled ---------- */

const attributesOf = (actor) => Object.keys(actor.system?.attributes ?? {});
const sheet = () => globalThis.invincible.applications.InvincibleActorSheet;
const click = () => ({ preventDefault() {}, shiftKey: false });

function builtins(actor) {
  const Sheet = sheet();
  if (!attributesOf(actor).length) return [];
  const self = { actor };
  const of = (id, name, run, more = {}) => ({ id, name, type: "sheet", run, ...more });
  return [
    ...attributesOf(actor).map((a) => of(`attribute:${a}`, a, () => Sheet._onRoll.call(self, click(), { dataset: { rollType: "attribute", attribute: a } }))),
    of("block", "block", () => Sheet.prototype._block.call(self, click())),
    of("dodge", "dodge", () => Sheet.prototype._dodge.call(self, click())),
    ...Object.entries(SLUGFEST).map(([id, button]) => of(id, id, () => Sheet.prototype._slugfest.call(self, click()), { button })),
  ];
}

function automations(actor) {
  const out = [];
  for (const item of list(actor.items)) {
    for (const [key, automation] of Object.entries(item.system?.automations ?? {})) {
      if (!automation.showAsSelection || !(ROLLS.includes(automation.type) || automation.type === "usePower")) continue;
      const power = item.system.power ? actor.items.get(item.system.power)?.name : undefined;
      const source = power ? `${power} / ${item.name}` : item.name;
      out.push({ id: `item:${item.id}:${key}`, name: `${source}: ${automation.name}`, type: automation.type, item, automation });
    }
  }
  return out;
}

const rollables = (actor) => [...builtins(actor), ...automations(actor)];

function findRollable(actor, ref) {
  const all = rollables(actor);
  const key = fold(ref);
  if (!key) throw new Error("give what to roll (see sheet_rolls)");
  for (const test of [(e) => e.id === ref, (e) => fold(e.name) === key, (e) => fold(e.name).includes(key)]) {
    const hits = all.filter(test);
    if (hits.length === 1) return hits[0];
    if (hits.length) throw new Error(`"${ref}" matches several rolls, use an id: ${hits.slice(0, 15).map((e) => `${e.name} [${e.id}]`).join("; ")}`);
  }
  throw new Error(`"${actor.name}" has no roll "${ref}" (see sheet_rolls)`);
}

/** The system's own dialog (or, for a power without a roll, its execution values) for one rollable. */
async function prepare(actor, entry, data) {
  const attack = entry.type !== "sheet";
  const { automation, item } = entry;
  let offered = [];
  let stress = 0;
  let attributes;
  if (attack) {
    const refused = item.system.canRunAutomation?.();
    if (refused instanceof foundry.data.validation.DataModelValidationFailure) throw new Error(refused.message);
    let execution = automation.toObject();
    if (MODS[entry.type]) {
      const merged = await answered({ modifiers: data.modifiers }, () => automation.applyBoostsAndLimits(MODS[entry.type]));
      offered = merged.offered;
      execution = merged.value;
    }
    const unknown = (data.modifiers ?? []).filter((m) => !offered.includes(m));
    if (unknown.length) throw new Error(`no optional modifier ${unknown.join(", ")} here (offered: ${offered.join(", ") || "none"})`);
    stress = execution.stressCost ?? 0;
    if (stress && actor.system.derived?.resolve && actor.system.derived.resolve.value < stress) {
      throw new Error(`not enough resolve: this costs ${stress}, "${actor.name}" has ${actor.system.derived.resolve.value}`);
    }
    if (entry.type === "usePower") return { offered, stress };
    attributes = [...(execution.attribute ?? [])];
    if (!attributes.length) throw new Error(`"${entry.name}" has no attribute set in its automation: the system cannot roll it`);
    if (data.attribute && !attributes.includes(data.attribute)) throw new Error(`"${entry.name}" rolls with: ${attributes.join(", ")}`);
  } else if (data.modifiers?.length) {
    throw new Error("optional modifiers only exist for item and power rolls");
  }

  const choice = { attribute: data.attribute ?? (data.anyAttribute ? attributes?.[0] : undefined), button: entry.button, modifiers: data.modifiers };
  if (entry.type === "rollAttackWithActor") {
    if (!data.by) throw new Error(`"${entry.name}" is rolled by another character: give by (actor id or name)`);
    assertReadArea("actors");
    const by = one(list(game.actors), data.by, "actor");
    const own = game.user.character;
    if (own && own.id !== by.id) throw new Error(`the system takes the Gamemaster's assigned character (${own.name}) for this roll`);
    if (!own) choice.controlled = [{ actor: by }];
  }
  const built = await answered(choice, () => (attack ? automation.execute(click()) : entry.run()));
  if (!built.dialog) throw new Error(`the system did not offer a roll for "${entry.name}"`);
  if (data.bonus) built.dialog.bonus = data.bonus;
  return { dialog: built.dialog, offered, stress, attributes };
}

const pick = (object, keys) => Object.fromEntries(keys.filter((k) => object?.[k] !== undefined && object[k] !== null).map((k) => [k, object[k]]));

function describe(entry, { dialog, offered, stress, attributes }) {
  const out = { roll: entry.id, name: entry.name, type: entry.type };
  if (dialog) {
    const { breakdown, dice } = dialog.getBreakdown();
    Object.assign(out, { pool: dice, breakdown: Object.fromEntries(breakdown.map((b) => [b.name, b.value])) });
    Object.assign(out, pick(dialog.attackInfo, ["damage", "minRange", "maxRange", "bypassArmor", "actualDamage", "conditionToApply"]));
    // the system's merge of "additional damage" modifiers can end in not-a-number: say so instead of "no damage"
    if (Number.isNaN(dialog.attackInfo?.damage)) out.damageProblem = "the system computes no number for this damage (an additional-damage modifier): check the card";
    if (!out.damage) for (const key of ["damage", "minRange", "maxRange", "bypassArmor", "actualDamage"]) delete out[key];
  }
  if (stress) out.stressCost = stress;
  if (attributes?.length > 1) out.attributes = attributes;
  if (offered.length) out.optionalModifiers = offered;
  if (entry.automation?.postExecution) out.macroNotRun = "this automation runs a macro after the roll; it is not run from here";
  if (entry.type === "useGear" && entry.item.system.singleUse) out.singleUse = "the item is deleted after the roll";
  return out;
}

reads.actorSheetList = async (data) => {
  checkWorld();
  const { actor, token } = who(data);
  const rolls = [];
  const entries = rollables(actor);
  for (const entry of entries) {
    try {
      rolls.push(describe(entry, await prepare(actor, entry, { anyAttribute: true, by: data.by })));
    } catch (e) {
      rolls.push({ roll: entry.id, name: entry.name, type: entry.type, unavailable: e.message });
    }
  }
  const notes = sizeNotes(actor);
  return {
    actor: { id: actor.id, name: actor.name, type: actor.type, ...(token ? { token: token.id, unlinked: !token.actorLink } : {}) },
    ...vitals(actor),
    ...(notes.length ? { notes } : {}),
    ...(inFight(actor, token) ? { tacticalFight: `in a running tactical fight: act through the actions ${PLUS}.tactics.*, not sheet_roll` } : {}),
    rolls,
    ...sheetInfo(actor, entries.filter((e) => e.item)),
  };
};

/* ---------- messages ---------- */

const gmIds = () => list(game.users).filter((u) => u.isGM).map((u) => u.id);
const audienceOf = (mode) => ({ whisper: mode === "public" ? [] : gmIds(), blind: mode === "blind" });
const gmOnlyMessage = (message) => !!message.whisper?.length && message.whisper.every((u) => game.users.get(u.id ?? u)?.isGM);

/** Give the next message the system creates the audience that was asked for, and mark it as ours.
 *  Returns { made: Promise<message>, stop() }. */
function nextMessage(audience) {
  let resolve;
  const made = new Promise((r) => { resolve = r; });
  let mine = null;
  const before = Hooks.on("preCreateChatMessage", (doc) => {
    if (mine || (doc.author?.id ?? doc.author) !== game.user.id) return;
    mine = doc;
    doc.updateSource({ ...audience, [`flags.${ID}.sent`]: true });
  });
  const after = Hooks.on("createChatMessage", (message, _options, userId) => {
    if (userId === game.user.id && message.flags?.[ID]?.sent) resolve(message);
  });
  return { made, stop: () => { Hooks.off("preCreateChatMessage", before); Hooks.off("createChatMessage", after); } };
}

const warn = (e) => {
  console.error(`${ID} | sheet roll`, e);
  ui.notifications?.warn(`Moinens MCP: ${e.message}`);
};

/** Wait for the first of these; system code that goes on to wait for a person runs on by itself. */
async function until(first, run) {
  run.catch(warn);
  // system code that ends without a card must not leave the request hanging
  const late = () => Promise.race([first, new Promise((resolve) => setTimeout(resolve, 2000, null))]);
  return Promise.race([first, run.then(late)]);
}

async function outcome(message) {
  const roll = message.rolls?.[0];
  const { STUNTS } = await system.load();
  const o = roll.options;
  const stunts = roll.stunts ?? 0;
  const out = {
    messageId: message.id,
    successes: roll.successCount,
    dice: (roll.dice ?? []).flatMap((d) => d.results.filter((r) => r.active !== false).map((r) => r.result)),
    pushable: roll.pushable,
    stunts,
    ...(o.damage ? { baseDamage: o.damage } : {}),
    ...(o.stuntsList?.length ? { chosenStunts: o.stuntsList } : {}),
    ...(stunts > 0 && !o.stuntsList?.length ? { stuntChoices: STUNTS[o.attackType] ?? [] } : {}),
    canApplyDamage: !!roll.canApplyDamage,
  };
  if (roll.pushable) out.next = "sheet_followup: push or accept (stress and stunts are settled then)";
  else if (stunts > 0 && !o.stuntsList?.length) {
    out.next = `${inlineStunts() ? "the stunts are picked on the chat card (by the Gamemaster or the owner), no window opens" : "the Gamemaster's screen shows the stunt window"}; or choose with sheet_followup stunts (all of them)`;
  }
  return out;
}

async function approve(ctx, title, rows, replan, meta) {
  const before = JSON.stringify(await replan());
  if (!await ctx.confirm(title, rows, undefined, meta)) throw new Error("not confirmed by the Gamemaster, nothing was done");
  ctx.inTime();
  if (JSON.stringify(await replan()) !== before) throw new Error("something changed while the dialog was open, nothing was done");
}

const seenBy = (mode) => (mode === "public" ? t("everyone (public)", "wszyscy (publicznie)") : mode === "blind" ? t("Gamemasters, blind", "MG, w ciemno") : t("Gamemasters", "MG"));

/* ---------- rolling ---------- */

writes.chatSheetRoll = async (data, ctx) => {
  checkWorld();
  const mode = data.mode ?? "public";
  if (!MODES.includes(mode)) throw new Error(`mode: ${MODES.join(", ")}`);
  if (data.bonus !== undefined && !(Number.isInteger(data.bonus) && Math.abs(data.bonus) <= 50)) throw new Error("bonus: a whole number of dice, at most 50");

  const plan = async () => {
    const { actor, token } = who(data);
    if (!data.force && inFight(actor, token)) throw outsideFight(`"${token?.name ?? actor.name}"`);
    const entry = findRollable(actor, data.roll);
    // a vehicle weapon is rolled by somebody else: that character's fight counts too
    if (!data.force && data.by && entry.type === "rollAttackWithActor") {
      const by = one(list(game.actors), data.by, "actor");
      if (inFight(by)) throw outsideFight(`"${by.name}"`);
    }
    const built = await prepare(actor, entry, data);
    const d = actor.system.derived ?? {};
    const broken = ["health", "resolve"].filter((k) => d[k]?.max > 0 && d[k].value === 0);
    if (broken.length && !data.force) throw new Error(`"${actor.name}" is broken (${broken.join(" and ")} 0): the system asks before rolling; pass force: true if the user wants it anyway`);
    const preview = { actor: actor.name, mode, ...describe(entry, built), needsConfirmation: mode === "public" || !!(entry.type === "useGear" && entry.item.system.singleUse) };
    return { actor, entry, built, preview };
  };
  const first = await plan();
  const { preview } = first;
  // what the roll spends or deletes is a change to the actor
  if (preview.stressCost || preview.singleUse) assertArea("actors");
  if (data.dryRun) return preview;

  let current = first;
  if (preview.needsConfirmation) {
    await approve(ctx, t("Claude wants to roll from a character sheet", "Claude chce rzucić z karty postaci"), [
      row(t("Character", "Postać"), preview.actor),
      row(t("Roll", "Rzut"), preview.name),
      ...(preview.pool ? [row(t("Dice", "Kości"), `${preview.pool} (${Object.entries(preview.breakdown).map(([k, v]) => `${k} ${v}`).join(", ")})`)] : []),
      ...(preview.stressCost ? [row(t("Stress cost", "Koszt stresu"), preview.stressCost)] : []),
      ...(preview.singleUse ? [row(t("Item", "Przedmiot"), t("is deleted after the roll", "zostanie usunięty po rzucie"))] : []),
      row(t("Seen by", "Widzą"), seenBy(mode)),
    ], async () => (current = await plan()).preview, { players: mode === "public", undo: false, danger: !!preview.singleUse });
    if (preview.stressCost || preview.singleUse) assertArea("actors");
  }
  ctx.inTime();

  const { actor, entry, built } = current;
  const next = nextMessage(audienceOf(mode));
  let message;
  try {
    if (entry.type === "usePower") {
      // shift-click: the system posts its card without asking who sees it (the audience is set above)
      await answered({ modifiers: data.modifiers }, () => entry.automation.execute({ ...click(), shiftKey: true }));
      // the system may end without a card (a refusal of its own): never wait for one forever
      message = await until(next.made, Promise.resolve());
    } else {
      const { dialog } = built;
      const closed = new Promise((resolve) => { dialog.close = async () => resolve(dialog.result); });
      message = await until(closed, dialog._roll({ submitter: { dataset: { action: mode } } }, undefined, undefined));
    }
  } finally {
    next.stop();
  }
  if (!message) throw new Error("the system did not post a chat card");

  const { pool, breakdown, damage, damageProblem, minRange, maxRange, stressCost, macroNotRun } = preview;
  const result = { actor: actor.name, roll: entry.id, name: entry.name, mode, pool, breakdown, damage, damageProblem, minRange, maxRange, stressCost, macroNotRun };
  Object.assign(result, entry.type === "usePower" ? { messageId: message.id } : await outcome(message));
  if (entry.type === "useGear" && entry.item.system.singleUse) {
    await entry.item.delete();
    result.itemDeleted = entry.item.name;
  }
  return { result, undo: { kind: "chatDelete", id: message.id } };
};

/* ---------- push, accept, stunts ---------- */

function rollMessage(id) {
  const message = game.messages.get(uuidTail(id));
  if (!message) throw new Error(`no chat message "${id}"`);
  const roll = message.rolls?.[0];
  if (!roll || roll.successCount === undefined) throw new Error("this message is not a dice roll of the system");
  return { message, roll };
}

const chatAction = (name) => {
  const action = ui.chat?.options?.actions?.[name];
  const handler = action?.handler ?? action;
  if (typeof handler !== "function") throw new Error(`the system's chat log has no "${name}" button`);
  return handler;
};

async function stuntDialog(message, chosen) {
  const { StuntsDialog, STUNTS } = await system.load();
  const roll = message.rolls[0];
  if (!STUNTS[roll.options.attackType] || !(roll.stunts > 0)) throw new Error("this roll has no stunts to spend");
  const dialog = new StuntsDialog(message, 0);
  const options = dialog.stuntOptions;
  let spent = 0;
  for (const [name, value] of Object.entries(chosen ?? {})) {
    if (!options[name]) throw new Error(`no stunt "${name}" for this roll (${Object.keys(options).join(", ")})`);
    if (!Number.isInteger(value) || value < 1 || value > options[name].max) throw new Error(`stunt "${name}": 1 to ${options[name].max}`);
    options[name] = { ...options[name], value };
    spent += value;
  }
  // the system's window can only be confirmed once every stunt is spent
  if (spent !== dialog.stuntsMax) throw new Error(`spend exactly ${dialog.stuntsMax} stunts (given ${spent})`);
  return { dialog, StuntsDialog };
}

// the system's update ends by waiting for the 3D dice, which may never finish for a message without a new roll
const chooseStunts = (dialog) => Promise.race([dialog._updateMessage(), new Promise((resolve) => setTimeout(resolve, 5000))]);

writes.chatSheetFollow = async (data, ctx) => {
  checkWorld();
  const { action } = data;
  const plan = async () => {
    const { message, roll } = rollMessage(data.message);
    if ((action === "stunts" || data.stunts) && engineStunts(roll)) {
      throw new Error(`this roll belongs to a running tactical fight, which asks for its stunts itself: answer them with ${PLUS}.tactics.answer (tactics.state shows the prompt)`);
    }
    if (action === "push" || action === "accept") {
      if (!roll.pushable) throw new Error("this roll cannot be pushed or accepted any more");
      if (data.stunts && action === "push") throw new Error("stunts are chosen after the push");
      if (data.stunts) await stuntDialog(message, data.stunts); // refuse before anything is accepted
    } else if (action !== "stunts") throw new Error("action: push, accept or stunts");
    else {
      if (roll.pushable) throw new Error("accept or push the roll first");
      if (roll.options.stuntsList?.length) throw new Error("stunts were already chosen for this roll");
      await stuntDialog(message, data.stunts);
    }
    return {
      action, message: message.id, speaker: message.speaker?.alias, flavor: message.flavor,
      successes: roll.successCount, stressCost: roll.options.stressCost || undefined, stunts: data.stunts,
      // another one's card is deleted or changed: ask even when only Gamemasters see it
      needsConfirmation: !gmOnlyMessage(message) || !message.flags?.[ID]?.sent || !!data.stunts?.DeadlyHit,
    };
  };
  const preview = await plan();
  // stress and trauma are taken from the character
  if (action !== "stunts") assertArea("actors");
  if (data.dryRun) return preview;
  if (preview.needsConfirmation) {
    const names = { push: t("push the roll", "przepchnąć rzut"), accept: t("accept the roll", "zaakceptować rzut"), stunts: t("spend stunts", "wydać sztuczki") };
    await approve(ctx, t(`Claude wants to ${names[action]}`, `Claude chce ${names[action]}`), [
      row(t("Character", "Postać"), preview.speaker ?? "-"),
      row(t("Roll", "Rzut"), `${preview.flavor ?? ""} (${t("successes", "sukcesy")}: ${preview.successes})`),
      ...(data.stunts ? [row(t("Stunts", "Sztuczki"), Object.entries(data.stunts).map(([k, v]) => `${k} ×${v}`).join(", "))] : []),
    ], plan, { players: !gmOnlyMessage(rollMessage(data.message).message), undo: false });
    if (action !== "stunts") assertArea("actors");
  }
  ctx.inTime();

  const { message, roll } = rollMessage(data.message);
  const { applyStress, applyStunts } = await system.load();
  if (action === "push") {
    const next = nextMessage({ whisper: (message.whisper ?? []).map((u) => u.id ?? u), blind: !!message.blind });
    let made;
    try {
      const target = { closest: () => ({ dataset: { messageId: message.id } }) };
      made = await until(next.made, chatAction("pushRoll").call(ui.chat, { target }));
    } finally {
      next.stop();
    }
    if (!made) throw new Error("the system did not post the pushed roll");
    return { result: await outcome(made), undo: null };
  }
  if (action === "accept") {
    // the statements of the system's accept button; its stunt window comes last, so that it keeps what is chosen
    const chosen = data.stunts;
    const accepted = roll.duplicate();
    accepted.maxPush = 0;
    await applyStress(message, accepted, accepted.pushCount, true);
    const updated = (await message.update({ rolls: [accepted.toJSON()] })) ?? message;
    if (chosen) await chooseStunts((await stuntDialog(updated, chosen)).dialog);
    else applyStunts(updated).catch(warn);
    return { result: await outcome(updated), undo: null };
  }
  const { dialog, StuntsDialog } = await stuntDialog(message, data.stunts);
  // the window the system opened for this roll would choose them a second time
  for (const app of foundry.applications.instances?.values() ?? []) {
    if (app instanceof StuntsDialog && app.message?.id === message.id) await app.close();
  }
  await chooseStunts(dialog);
  return { result: await outcome(game.messages.get(message.id) ?? message), undo: null };
};

/* ---------- damage ---------- */

const health = (actor) => actor.system.derived?.health?.value;

writes.actorSheetDamage = async (data, ctx) => {
  checkWorld();
  assertArea("chat"); // the system reports damage and injuries in the chat
  if (!Array.isArray(data.targets) || !data.targets.length) throw new Error("give targets");
  const plan = () => {
    const { message, roll } = rollMessage(data.message);
    if (!roll.canApplyDamage) throw new Error("the card offers no Apply Damage button: it needs an attack with successes, pushed or accepted, and with its stunts chosen");
    const given = data.targets.map((ref) => {
      const byActor = String(ref).startsWith("Actor.");
      const token = byActor ? null : findToken(ref, data.scene);
      const actor = byActor ? one(list(game.actors), uuidTail(ref), "actor") : token.actor;
      if (!actor || health(actor) === undefined) throw new Error(`"${ref}" has no health the system could lower`);
      return { actor, token, name: token?.name ?? actor.name, key: actor.uuid ?? token?.uuid ?? token?.id ?? actor.id };
    });
    // one actor named twice (or by two linked tokens) is hurt once
    const targets = [...new Map(given.map((x) => [x.actor, x])).values()];
    const fighting = data.force ? [] : targets.filter((x) => inFight(x.actor, x.token));
    if (fighting.length) throw outsideFight(fighting.map((x) => `"${x.name}"`).join(", "));
    const armor = (actor) => (roll.options.bypassArmor ? 0 : Math.max(0, ...Object.values(actor.system.bonuses?.armorProtection ?? {})));
    const done = message.flags?.[ID]?.damaged ?? [];
    const again = targets.filter((x) => done.includes(x.key));
    if (again.length && !data.force) throw new Error(`damage of this roll was already applied to ${again.map((x) => x.name).join(", ")}; pass force: true to apply it again`);
    const preview = {
      message: message.id, damage: roll.attackDamage,
      ...(roll.options.actualDamage ? {} : { note: "this attack does no actual damage: only its condition is applied" }),
      ...(roll.options.conditionToApply ? { condition: roll.options.conditionToApply } : {}),
      targets: targets.map((x) => ({ name: x.name, health: health(x.actor), armor: armor(x.actor), damageAfterArmor: Math.max(0, roll.attackDamage - armor(x.actor)) })),
      needsConfirmation: true,
    };
    return { message, roll, targets, preview };
  };
  if (data.dryRun) return plan().preview;
  const { preview } = plan();
  await approve(ctx, t("Claude wants to apply damage", "Claude chce zadać obrażenia"), [
    row(t("Damage", "Obrażenia"), preview.damage),
    ...preview.targets.map((x) => row(x.name, `${t("health", "zdrowie")} ${x.health}, ${t("after armor", "po pancerzu")} ${x.damageAfterArmor}`)),
    ...(preview.condition ? [row(t("Condition added", "Dodawany stan"), globalThis.fromUuidSync?.(preview.condition)?.name ?? preview.condition)] : []),
    ...(preview.note ? [view.warning(t("This attack does no actual damage: health is not lowered, only the condition is applied.", "Ten atak nie zadaje faktycznych obrażeń: zdrowie nie spadnie, nakładany jest tylko stan."))] : []),
    view.warning(plusModule()?.api?.openApplyWindow
      ? t("Players see the report; it can only be undone with the Undo button on the damage card.", "Gracze zobaczą raport; cofnąć można tylko przyciskiem „Cofnij” na karcie obrażeń.")
      : t("Players see the report; this cannot be undone.", "Gracze zobaczą raport; tego nie da się cofnąć.")),
  ], () => plan().preview, { players: true, undo: false, danger: true });
  assertArea("chat");
  const { message, roll, targets } = plan();
  const { applyTargetDamage } = await system.load();
  const before = targets.map((x) => ({ health: health(x.actor), items: new Set(list(x.actor.items).map((i) => i.id)) }));
  let undoable = false;
  await exclusive(async () => {
    const restore = controlling(targets.map((x) => ({ actor: x.actor, document: x.token ?? x.actor.token ?? null })));
    try {
      // noted first: after a failure halfway the same damage is not dealt again without force
      await message.update({ [`flags.${ID}.damaged`]: [...new Set([...(message.flags?.[ID]?.damaged ?? []), ...targets.map((x) => x.key)])] });
      // plus-ultra's damage undo listens for a click on the card's button, which this does not make: its window is opened here
      try { undoable = !!plusModule()?.api?.openApplyWindow?.(message.id); } catch (e) { console.warn(`${ID} | damage undo`, e); }
      await applyTargetDamage(message, roll);
    } finally {
      restore();
    }
  });
  // the system does not wait for the injuries and conditions it adds
  await new Promise((resolve) => setTimeout(resolve, 500));
  return {
    result: {
      damage: preview.damage,
      ...(undoable ? { undo: "the Gamemaster can take it back with the Undo button on the chat card" } : {}),
      targets: targets.map((x, i) => ({
        name: x.name, healthBefore: before[i].health, healthAfter: health(x.actor),
        added: list(x.actor.items).filter((item) => !before[i].items.has(item.id)).map((item) => item.name),
      })),
    },
    undo: null,
  };
};
