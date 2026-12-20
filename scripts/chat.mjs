// Chat in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.
export const reads = {};
export const writes = {};

import * as view from "./dialog-view.mjs";
import { checkRich } from "./chat-rich.mjs";
import { esc, ID, t, pl } from "./util.mjs";

const MAX_TEXT = 4000;
const MAX_DICE = 100;
/** All dice of one formula together, and with a re-rolling or exploding modifier (each such die may roll up to a thousand times). */
const MAX_DICE_TOTAL = 300;
const MAX_DICE_REROLLING = 20;
/** Dice, numbers, operators, pools and functions. No [flavor], @data or anything that could be markup. */
const FORMULA = /^[0-9a-z+\-*/(){},<>=!. ]+$/i;


/** Break everything an enricher (or the inline roll pass before saving) could react to: @UUID[..],
 *  [[/r ..]], @Embed, &Reference, links. The word joiner is invisible. */
const inert = (s) => String(s).replace(/[@[{&]|:(?=\/\/)/g, "$&\u2060");

/** Plain text to chat HTML. */
export const html = (s) => esc(inert(s)).replace(/\r?\n/g, "<br>");

function checkText(value, what, max = MAX_TEXT) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`no ${what} given`);
  if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return value.trim();
}

/** Too many dice, or too many that roll again and again: the formula would freeze the browser. Pure. */
export function heavyFormula(text) {
  const dice = [...String(text).matchAll(/(\d+(?:\.\d+)?)\s*d(?![hl])/gi)].map((m) => Number(m[1]));
  const total = dice.reduce((sum, n) => sum + n, 0);
  const rerolling = /[\d)]\s*(?:xo?|rr?|ra)(?![a-z])/i.test(text);
  return /\)\s*d(?![hl])/i.test(text) || dice.some((n) => n > MAX_DICE) || total > MAX_DICE_TOTAL || (rerolling && total > MAX_DICE_REROLLING);
}

export function checkFormula(formula) {
  const text = checkText(formula, "formula", 100);
  const Roll = foundry.dice.Roll;
  // a computed count, as in (999)d6 or max(999,1)d6, cannot be checked before rolling: refused
  if (!FORMULA.test(text) || heavyFormula(text) || !Roll.validate(text)) {
    throw new Error(`not a usable dice formula: "${text}" (plain dice such as 2d6+3 or 4d6cs=6, at most ${MAX_DICE} dice per term, the number of dice written out)`);
  }
  return text;
}

/** Who gets it. null recipients = everybody. */
function audience(to) {
  if (!to) return { whisper: [], names: null, gmOnly: false };
  if (!Array.isArray(to) || !to.length) throw new Error("no whisper recipients");
  const users = to.map((id) => {
    const user = game.users.get(id);
    if (!user) throw new Error(`no user "${id}"`);
    return user;
  });
  return { whisper: users.map((u) => u.id), names: users.map((u) => u.name), gmOnly: users.every((u) => u.isGM) };
}

function speakerFor(actorId, fallback) {
  if (!actorId) return { alias: fallback };
  const actor = game.actors.get(actorId);
  if (!actor) throw new Error(`no actor "${actorId}"`);
  return getDocumentClass("ChatMessage").getSpeaker({ actor });
}

/** Everything that will be posted, except a roll's result. Nothing is written here. */
function planMessage(data, user) {
  const { whisper, names, gmOnly } = audience(data.to);
  const styles = CONST.CHAT_MESSAGE_STYLES;
  const flags = { [ID]: { sent: true } };
  const base = { author: user.id, whisper, blind: false, flags };

  if (data.formula !== undefined) {
    const formula = checkFormula(data.formula);
    const flavor = data.flavor ? checkText(data.flavor, "flavor", 300) : "";
    const blind = !!data.blind;
    if (blind && !(whisper.length && gmOnly)) throw new Error("a blind roll goes to Gamemasters only");
    const speaker = speakerFor(data.actor, "Claude");
    return {
      roll: true, formula, names, gmOnly, shown: flavor, alias: speaker.alias, blind,
      data: { ...base, blind, speaker, style: styles.OTHER, ...(flavor ? { flavor: html(flavor) } : {}) },
    };
  }

  const rich = data.html !== undefined ? richContent(data.html) : null;
  if (rich && data.text !== undefined) throw new Error("give text or html, not both");
  const text = rich ? rich.text : checkText(data.text, "text");
  const mode = data.mode ?? "ooc";
  if (!["ic", "ooc", "emote"].includes(mode)) throw new Error(`unknown mode "${mode}"`);
  if (mode === "ic" && !data.actor) throw new Error("speaking in character needs an actor");
  const speaker = speakerFor(mode === "ooc" ? null : data.actor, "Claude");
  const shown = mode === "emote" ? `${speaker.alias} ${text}` : text;
  const style = { ic: styles.IC, ooc: styles.OOC, emote: styles.EMOTE }[mode];
  return {
    roll: false, mode, names, gmOnly, shown, alias: speaker.alias, blind: false, ...(rich ? { rich: richSummary(rich) } : {}),
    data: { ...base, speaker, style, content: rich ? (mode === "emote" ? `<p>${esc(speaker.alias)} </p>${rich.html}` : rich.html) : `<p>${html(shown)}</p>` },
  };
}

/** HTML for the chat, checked (see chat-rich.mjs). */
export const richContent = (source) => checkRich(source, { formula: checkFormula });

/** The name of the document a link points at (null when it cannot be found here). */
function nameOf(uuid) {
  try { return globalThis.fromUuidSync?.(uuid)?.name ?? null; } catch { return null; }
}

/** What the Gamemaster is shown besides the text: where the links lead and what will be rolled. */
export function richSummary(rich) {
  return {
    html: rich.html,
    ...(rich.links.length ? { links: rich.links.map((l) => ({ uuid: l.uuid, ...(l.label ? { label: l.label } : {}), name: nameOf(l.uuid) })) } : {}),
    ...(rich.rolls.length ? { rolls: rich.rolls.map((r) => r.formula) } : {}),
    ...(rich.images.length ? { images: rich.images } : {}),
  };
}

/** The lines of the dialog for rich content. */
export function richRows(rich) {
  return [
    ...(rich.links ?? []).map((l) => view.field(t("Link", "Odnośnik"), `${l.label ?? l.uuid} → ${l.name ?? t("not found in this world (compendium or missing)", "brak w tym świecie (kompendium albo nie istnieje)")} (${l.uuid})`)),
    ...(rich.rolls ?? []).map((r) => view.field(t("Inline roll", "Rzut w treści"), r)),
    ...(rich.images ?? []).map((src) => view.field(t("Image", "Obraz"), src)),
    view.field("HTML", rich.html),
  ];
}

function preview(plan) {
  return {
    recipients: plan.names ?? "everyone",
    speaker: plan.alias,
    ...(plan.roll ? { formula: plan.formula, flavor: plan.shown || undefined, blind: plan.blind } : { mode: plan.mode, text: plan.shown, ...(plan.rich ? { rich: plan.rich } : {}) }),
    needsConfirmation: !plan.gmOnly,
  };
}

function rows(plan) {
  return [
    view.field(t("Recipients", "Odbiorcy"), plan.names ? plan.names.join(", ") : t("everyone (public)", "wszyscy (publicznie)")),
    view.field(t("Speaker", "Mówi"), plan.alias),
    ...(plan.roll
      ? [view.field(t("Dice roll", "Rzut"), plan.formula), ...(plan.shown ? [view.whole(t("Description", "Opis"), plan.shown)] : [])]
      : [view.whole(t("Text", "Treść"), plan.shown), ...(plan.rich ? richRows(plan.rich) : [])]),
    view.note(t("Players will see this; it cannot be unseen.", "Gracze to zobaczą; nie da się tego cofnąć z ich pamięci.")),
  ];
}

writes.chatSend = async (data, ctx) => {
  const plan = planMessage(data, ctx.user);
  if (data.dryRun) return preview(plan);

  if (!plan.gmOnly) {
    const title = pl() ? "Claude chce napisać na czacie" : "Claude wants to post in chat";
    if (!await ctx.confirm(title, rows(plan), undefined, { players: true, undo: false })) throw new Error("the message was not confirmed by the Gamemaster");
    if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
    // the world may have moved while the dialog was open: send only what was shown
    if (JSON.stringify(planMessage(data, ctx.user)) !== JSON.stringify(plan)) {
      throw new Error("speaker or recipients changed while the dialog was open, nothing was sent");
    }
  }
  ctx.inTime();

  const message = { ...plan.data };
  let roll = null;
  if (plan.roll) {
    roll = await new foundry.dice.Roll(plan.formula).evaluate({ allowInteractive: false });
    ctx.inTime();
    // a whispered roll still shows up for players as "rolled privately": at least make no sound for them
    Object.assign(message, { rolls: [roll], content: String(roll.total), sound: plan.gmOnly ? null : CONFIG.sounds.dice });
  }
  const made = await getDocumentClass("ChatMessage").create(message);
  if (!made) throw new Error("Foundry or the system refused to create the message");
  return {
    result: {
      messageId: made.id,
      ...preview(plan),
      needsConfirmation: undefined,
      ...(roll ? { total: roll.total, dice: roll.dice.map((d) => ({ faces: d.faces, results: d.results.filter((r) => r.active !== false).map((r) => r.result) })) } : {}),
    },
    undo: { kind: "chatDelete", id: made.id },
  };
};

/** Only the undo of chatSend: removes a message this bridge posted, never anything else. */
writes.chatDelete = async (data, ctx) => {
  const message = game.messages.get(data.id);
  if (message && !message.flags?.[ID]?.sent) throw new Error("only messages posted through the bridge can be removed");
  if (data.dryRun) return { wouldDelete: message ? data.id : null };
  ctx.inTime();
  if (!message) return { result: { note: "the message is already gone" }, undo: null };
  await message.delete();
  return { result: { deleted: data.id }, undo: null };
};
