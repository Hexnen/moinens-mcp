// A roll request: a chat card that asks one player to roll, with a button only that player can use.
// Bridge side (Gamemaster tab): writes.chat_roll_request posts the card. Player side: installRollButtons() makes the
// button work in every browser (the player's own roll is made by the player, so the system and Dice So Nice see a normal roll).
import * as view from "./dialog-view.mjs";
import { checkFormula, html } from "./chat.mjs";
import { matchDocs } from "./match.mjs";

export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
const t = (en, pl) => (game.i18n.lang === "pl" ? pl : en);
const row = view.field;

function checkLabel(value, what, max) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > max) throw new Error(`${what}: text of at most ${max} characters`);
  return value.trim();
}

/** The one player who is asked: by user, by actor, or both (then the user must own the actor). */
function asked(data) {
  const users = [...game.users].filter((u) => !u.isGM);
  const actor = data.actor ? matchOne([...game.actors], data.actor, "actor") : null;
  let user = data.to ? matchOne(users, data.to, "player") : null;
  if (actor && !user) {
    const owners = users.filter((u) => actor.testUserPermission(u, "OWNER"));
    const online = owners.filter((u) => u.active);
    const pick = online.length === 1 ? online : owners;
    if (pick.length !== 1) throw new Error(pick.length ? `several players own "${actor.name}" (${pick.map((u) => u.name).join(", ")}): name the player in "to"` : `no player owns "${actor.name}": name the player in "to"`);
    user = pick[0];
  }
  if (!user) throw new Error("name the player (to) or the character (actor)");
  if (actor && !actor.testUserPermission(user, "OWNER")) throw new Error(`${user.name} does not own "${actor.name}"`);
  return { user, actor };
}

function matchOne(docs, ref, what) {
  const hits = matchDocs(docs, ref);
  if (hits.length !== 1) throw new Error(hits.length ? `several ${what}s match "${ref}", use an id: ${hits.slice(0, 8).map((d) => `${d.name} [${d.id}]`).join("; ")}` : `no ${what} "${ref}"`);
  return hits[0];
}

function plan(data, author) {
  const { user, actor } = asked(data);
  const button = data.button ?? "roll";
  if (!["roll", "sheet"].includes(button)) throw new Error('button is "roll" (the player rolls the formula) or "sheet" (opens the character sheet to roll with the system)');
  const formula = button === "roll" ? checkFormula(data.formula) : undefined;
  if (button === "sheet" && !actor) throw new Error("button sheet needs the actor whose sheet opens");
  if (button === "sheet" && data.formula !== undefined) throw new Error("button sheet takes no formula: the roll is made on the sheet");
  const label = checkLabel(data.label, "label", 300);
  if (!label && !formula) throw new Error("say what the roll is for (label)");
  const visibility = data.visibility ?? "player";
  if (!["player", "everyone"].includes(visibility)) throw new Error('visibility is "player" (only that player and Gamemasters) or "everyone"');
  const gms = [...game.users].filter((u) => u.isGM).map((u) => u.id);
  const whisper = visibility === "everyone" ? [] : [...new Set([user.id, ...gms])];
  return { user, actor, button, formula, label, visibility, whisper, author };
}

const requestHtml = (p, id) => {
  const head = p.label ? `<p class="mm-request-text">${html(p.label)}</p>` : "";
  const what = p.button === "roll"
    ? `<p><em>${html(t(`Roll: ${p.formula}`, `Rzut: ${p.formula}`))}</em></p>`
    : `<p><em>${html(t(`Roll on the sheet of ${p.actor.name}`, `Rzut z karty postaci ${p.actor.name}`))}</em></p>`;
  const name = html(p.user.name);
  const go = p.button === "roll" ? t("Roll", "Rzuć") : t("Open the sheet", "Otwórz kartę");
  return `<div class="mm-roll-request" data-mm-request="${id}">${head}${what}<p><button type="button" data-mm-roll><i class="fa-solid fa-dice-d20"></i> ${html(go)}</button> <span class="mm-for">${html(t("for", "dla"))} ${name}</span></p></div>`;
};

writes.chat_roll_request = async (data, ctx) => {
  const p = plan(data, ctx.user);
  const summary = {
    askedPlayer: p.user.name, ...(p.actor ? { character: p.actor.name } : {}), ...(p.label ? { label: p.label } : {}),
    ...(p.formula ? { formula: p.formula } : { button: "opens the character sheet" }),
    seenBy: p.visibility === "everyone" ? "everyone" : `${p.user.name} and Gamemasters`,
  };
  if (data.dryRun) return { ...summary, needsConfirmation: true };
  const rows = [
    row(t("Asks", "Prosi"), p.user.name),
    ...(p.actor ? [row(t("Character", "Postać"), p.actor.name)] : []),
    ...(p.label ? [view.whole(t("Text", "Treść"), p.label)] : []),
    row(t("Roll", "Rzut"), p.formula ?? t("the player opens the sheet and rolls with the system", "gracz otwiera kartę i rzuca zgodnie z systemem")),
    row(t("Who sees the card", "Kto zobaczy kartę"), p.visibility === "everyone" ? t("everyone (public)", "wszyscy (publicznie)") : t(`${p.user.name} and the Gamemasters`, `${p.user.name} i MG`)),
    view.note(t("The player rolls by clicking the button; nothing is rolled for them.", "Gracz rzuca sam, klikając przycisk; nic nie jest rzucane za niego.")),
  ];
  if (!await ctx.confirm(t("Claude wants to ask a player for a roll", "Claude chce poprosić gracza o rzut"), rows, undefined, { players: true, undo: true })) {
    throw new Error("not confirmed by the Gamemaster, nothing was done");
  }
  ctx.inTime();
  if (JSON.stringify(summaryOf(plan(data, ctx.user))) !== JSON.stringify(summaryOf(p))) throw new Error("something changed while the dialog was open, nothing was done");
  const id = foundry.utils.randomID();
  const made = await getDocumentClass("ChatMessage").create({
    author: ctx.user.id ?? game.user.id, whisper: p.whisper, blind: false, speaker: { alias: "Claude" },
    style: CONST.CHAT_MESSAGE_STYLES.OTHER, content: requestHtml(p, id),
    flags: { [ID]: { sent: true, rollRequest: { id, user: p.user.id, actor: p.actor?.id ?? null, formula: p.formula ?? null, label: p.label, button: p.button } } },
  });
  if (!made) throw new Error("Foundry refused to create the message");
  return { result: { messageId: made.id, requestId: id, ...summary }, undo: { kind: "chatDelete", id: made.id } };
};

const summaryOf = (p) => [p.user.id, p.actor?.id, p.button, p.formula, p.label, p.visibility];

/* ---------- the player's side ---------- */

function enable(message, element) {
  const request = message.flags?.[ID]?.rollRequest;
  const box = element.querySelector?.("[data-mm-request]");
  if (!request || !box) return;
  const button = box.querySelector("[data-mm-roll]");
  if (!button) return;
  const mine = request.user === game.user.id;
  const done = request.button === "roll" && game.messages.some((m) => m.flags?.[ID]?.rollOf === request.id);
  button.disabled = !mine || done;
  if (!mine) { button.hidden = true; return; }
  if (done) { button.title = t("Already rolled", "Już rzucone"); return; }
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    button.disabled = true;
    try {
      const actor = request.actor ? game.actors.get(request.actor) : null;
      if (request.button === "sheet") {
        if (!actor) throw new Error(t("The character is not available.", "Postać jest niedostępna."));
        actor.sheet.render(true);
        button.disabled = false;
        return;
      }
      const formula = checkFormula(request.formula);
      const roll = new foundry.dice.Roll(formula);
      await roll.toMessage({
        speaker: getDocumentClass("ChatMessage").getSpeaker({ actor: actor ?? undefined }),
        flavor: request.label ? foundry.utils.escapeHTML(request.label) : undefined,
        flags: { [ID]: { rollOf: request.id } },
      });
    } catch (e) {
      button.disabled = false;
      ui.notifications.error(e.message);
    }
  });
}

export function installRollButtons() {
  Hooks.on("renderChatMessageHTML", (message, element) => enable(message, element));
}
