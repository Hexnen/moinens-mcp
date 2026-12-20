// Chat in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.
export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
const MAX_TEXT = 4000;
const MAX_DICE = 100;
/** Dice, numbers, operators, pools and functions. No [flavor], @data or anything that could be markup. */
const FORMULA = /^[0-9a-z+\-*/(){},<>=!. ]+$/i;

const pl = () => game.i18n.lang === "pl";
const esc = (s) => foundry.utils.escapeHTML(String(s));

/** Break everything an enricher (or the inline roll pass before saving) could react to: @UUID[..],
 *  [[/r ..]], @Embed, &Reference, links. The word joiner is invisible. */
const inert = (s) => String(s).replace(/[@[{&]|:(?=\/\/)/g, "$&\u2060");

/** Plain text to chat HTML. */
const html = (s) => esc(inert(s)).replace(/\r?\n/g, "<br>");

function checkText(value, what, max = MAX_TEXT) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`no ${what} given`);
  if (value.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return value.trim();
}

export function checkFormula(formula) {
  const text = checkText(formula, "formula", 100);
  const Roll = foundry.dice.Roll;
  // a computed count, as in (999)d6 or max(999,1)d6, cannot be checked before rolling: refused
  const tooMany = /\)\s*d(?![hl])/i.test(text) || [...text.matchAll(/(\d+(?:\.\d+)?)\s*d/gi)].some((m) => Number(m[1]) > MAX_DICE);
  if (!FORMULA.test(text) || tooMany || !Roll.validate(text)) {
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

  const text = checkText(data.text, "text");
  const mode = data.mode ?? "ooc";
  if (!["ic", "ooc", "emote"].includes(mode)) throw new Error(`unknown mode "${mode}"`);
  if (mode === "ic" && !data.actor) throw new Error("speaking in character needs an actor");
  const speaker = speakerFor(mode === "ooc" ? null : data.actor, "Claude");
  const shown = mode === "emote" ? `${speaker.alias} ${text}` : text;
  const style = { ic: styles.IC, ooc: styles.OOC, emote: styles.EMOTE }[mode];
  return {
    roll: false, mode, names, gmOnly, shown, alias: speaker.alias, blind: false,
    data: { ...base, speaker, style, content: `<p>${html(shown)}</p>` },
  };
}

function preview(plan) {
  return {
    recipients: plan.names ?? "everyone",
    speaker: plan.alias,
    ...(plan.roll ? { formula: plan.formula, flavor: plan.shown || undefined, blind: plan.blind } : { mode: plan.mode, text: plan.shown }),
    needsConfirmation: !plan.gmOnly,
  };
}

function rows(plan, user) {
  const t = (en, polish) => (pl() ? polish : en);
  const row = (label, value) => `<li><strong>${label}:</strong> <span style="white-space:pre-wrap">${esc(value)}</span></li>`;
  return [
    row(t("Asked by", "Prosi"), user.name),
    row(t("Recipients", "Odbiorcy"), plan.names ? plan.names.join(", ") : t("everyone (public)", "wszyscy (publicznie)")),
    row(t("Speaker", "Mówi"), plan.alias),
    ...(plan.roll
      ? [row(t("Dice roll", "Rzut"), plan.formula), ...(plan.shown ? [row(t("Description", "Opis"), plan.shown)] : [])]
      : [row(t("Text", "Treść"), plan.shown)]),
    `<li>${t("Players will see this; it cannot be unseen.", "Gracze to zobaczą; nie da się tego cofnąć z ich pamięci.")}</li>`,
  ];
}

writes.chatSend = async (data, ctx) => {
  const plan = planMessage(data, ctx.user);
  if (data.dryRun) return preview(plan);

  if (!plan.gmOnly) {
    const title = pl() ? "Claude chce napisać na czacie" : "Claude wants to post in chat";
    if (!await ctx.confirm(title, rows(plan, ctx.user))) throw new Error("the message was not confirmed by the Gamemaster");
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
