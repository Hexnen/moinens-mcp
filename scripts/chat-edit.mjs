// Changing the chat log: edit, delete, clear. Same contract as chat.mjs: writes[kind](data, ctx) returns
// { result, undo } (undo = data of a later write, or null); with dryRun the plan only.
// Everything here is shown to the Gamemaster first; clearing the whole log cannot be taken back.
import * as view from "./dialog-view.mjs";
import { plainText } from "./chat-rich.mjs";
import { html, richContent, richSummary, richRows } from "./chat.mjs";

export const reads = {};
export const writes = {};

const ID = "moinens-mcp";
export const MAX_DELETE = 50;
/** Above this many characters of message data a deletion is not kept for undo. */
const UNDO_CAP = 2_000_000;

const t = (en, pl) => (game.i18n.lang === "pl" ? pl : en);
const messages = () => game.messages;
const get = (id) => messages().get(id) ?? null;
const list = () => [...(messages().contents ?? messages().values?.() ?? messages())];
const cls = () => getDocumentClass("ChatMessage");
const allowed = () => {
  if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
};

const who = (m) => m.speaker?.alias || m.author?.name || m._source?.author || "?";
const when = (m) => (m.timestamp ? new Date(m.timestamp).toLocaleString(game.i18n.lang) : "?");
const label = (m) => `${who(m)} · ${when(m)}`;
const nobodyButGms = (m) => m.blind || ((m.whisper ?? []).length > 0 && m.whisper.every((id) => game.users.get(id)?.isGM));
/** Would players notice a change of this message? */
const playersSee = (ms) => ms.some((m) => !nobodyButGms(m));

const MAX_FLAVOR = 300;

function one(id) {
  if (typeof id !== "string" || !id) throw new Error("no message id given");
  const message = get(id);
  if (!message) throw new Error(`no chat message "${id}"`);
  return message;
}

const stored = (m) => ({ content: m.content ?? "", flavor: m.flavor ?? "" });
const same = (a, b) => a.content === b.content && a.flavor === b.flavor;

/** Read and checked: what the message will say after the edit. */
function nextOf(message, data) {
  const out = stored(message);
  let rich = null;
  if (data.html !== undefined && data.text !== undefined) throw new Error("give text or html, not both");
  if (data.html !== undefined) {
    rich = richContent(data.html);
    out.content = rich.html;
  } else if (data.text !== undefined) {
    if (typeof data.text !== "string" || !data.text.trim()) throw new Error("no text given");
    if (data.text.length > 4000) throw new Error("text is longer than 4000 characters");
    out.content = `<p>${html(data.text.trim())}</p>`;
  }
  if (data.flavor !== undefined) {
    if (typeof data.flavor !== "string" || data.flavor.length > MAX_FLAVOR) throw new Error(`flavor is text of at most ${MAX_FLAVOR} characters`);
    out.flavor = data.flavor.trim() ? html(data.flavor.trim()) : "";
  }
  if (data.html === undefined && data.text === undefined && data.flavor === undefined) throw new Error("give text, html or flavor");
  return { next: out, rich };
}

async function approve(ctx, title, rows, meta) {
  if (!await ctx.confirm(title, rows, undefined, meta)) throw new Error("the change was not confirmed by the Gamemaster");
  ctx.inTime();
  allowed();
}

/* ---------- edit ---------- */

writes.chatEdit = async (data, ctx) => {
  const message = one(data.id);
  const before = stored(message);
  const { next, rich } = nextOf(message, data);
  const preview = {
    id: message.id, from: label(message),
    ...(next.content !== before.content ? { content: { before: plainText(before.content), after: plainText(next.content) } } : {}),
    ...(next.flavor !== before.flavor ? { flavor: { before: plainText(before.flavor), after: plainText(next.flavor) } } : {}),
    ...(rich ? { rich: richSummary(rich) } : {}),
    ...(message.rolls?.length ? { note: "this message holds a dice roll: Foundry shows the roll, and the text only when it is more than the result" } : {}),
    needsConfirmation: true,
  };
  if (same(before, next)) return data.dryRun ? { ...preview, nothingToChange: true } : { result: { note: "nothing needed to change", ...preview }, undo: null };
  if (data.dryRun) return preview;
  const rows = [view.group({
    kind: "edit", type: "ChatMessage", name: label(message), seen: playersSee([message]), tech: [message.id],
    rows: [
      ...(next.content !== before.content ? [view.change(t("Text", "Treść"), plainText(before.content), plainText(next.content)), view.change("HTML", before.content, next.content)] : []),
      ...(next.flavor !== before.flavor ? [view.change(t("Description", "Opis"), plainText(before.flavor), plainText(next.flavor))] : []),
      ...(rich ? richRows(richSummary(rich)).slice(0, -1) : []),
    ],
  })];
  await approve(ctx, t("Claude wants to edit a chat message", "Claude chce zmienić wiadomość na czacie"), rows, { players: playersSee([message]), undo: true });
  const now = get(message.id);
  if (!now || !same(stored(now), before)) throw new Error("the message changed while the dialog was open, nothing was done");
  await now.update({ content: next.content, flavor: next.flavor });
  if (!same(stored(get(message.id) ?? {}), next)) throw new Error("Foundry or a module refused the change, nothing was changed");
  return {
    result: { ...preview, needsConfirmation: undefined },
    undo: { kind: "chatRestore", step: "edit", id: message.id, content: before.content, flavor: before.flavor, expect: next, confirm: true },
  };
};

/* ---------- delete ---------- */

const messageGroup = (m, kind) => view.group({
  kind, type: "ChatMessage", name: label(m), seen: playersSee([m]), tech: [m.id],
  rows: [view.field(t("Text", "Treść"), plainText(m.content) || t("(only a roll)", "(sam rzut)")), ...(m.flavor ? [view.field(t("Description", "Opis"), plainText(m.flavor))] : []),
    ...(m.whisper?.length ? [view.field(t("Whisper to", "Szept do"), m.whisper.map((id) => game.users.get(id)?.name ?? id).join(", "))] : [])],
});

writes.chatRemove = async (data, ctx) => {
  const ids = [...new Set(data.ids ?? [])];
  if (!ids.length || ids.length > MAX_DELETE) throw new Error(`give 1 to ${MAX_DELETE} message ids`);
  const found = ids.map(one);
  const stash = found.map((m) => m.toObject());
  const keep = JSON.stringify(stash).length <= UNDO_CAP;
  const preview = { delete: found.map((m) => ({ id: m.id, from: label(m), text: plainText(m.content).slice(0, 200) })), canUndo: keep, needsConfirmation: true };
  if (data.dryRun) return preview;
  await approve(ctx, t("Claude wants to delete chat messages", "Claude chce usunąć wiadomości z czatu"),
    [...(keep ? [] : [view.warning(t("Too big to keep for undo: this cannot be undone.", "Za duże, żeby je zachować do cofnięcia: tego nie da się cofnąć."))]), ...found.map((m) => messageGroup(m, "delete"))],
    { players: playersSee(found), undo: keep, danger: true });
  const now = ids.map((id) => get(id));
  if (now.some((m, i) => !m || m.content !== found[i].content)) throw new Error("a message changed while the dialog was open, nothing was done");
  await cls().deleteDocuments(ids);
  const left = ids.filter((id) => get(id));
  if (left.length === ids.length) throw new Error("Foundry or a module refused the deletion, nothing was deleted");
  return {
    result: { deleted: ids.length - left.length, ...(left.length ? { ok: false, warning: `${left.length} were not deleted` } : {}) },
    undo: keep ? { kind: "chatRestore", step: "recreate", messages: stash.filter((m) => !left.includes(m._id)), confirm: true } : null,
  };
};

/* ---------- clear ---------- */

writes.chatClear = async (data, ctx) => {
  let before = null;
  if (data.before !== undefined) {
    before = Number(data.before);
    if (!Number.isFinite(before) || before <= 0) throw new Error("before is a time");
  }
  const all = before === null;
  const targets = () => (all ? list() : list().filter((m) => (m.timestamp ?? 0) < before));
  const count = targets().length;
  const preview = {
    messages: count, scope: all ? "the whole chat log" : `older than ${new Date(before).toISOString()}`,
    cannotBeUndone: true, needsConfirmation: count > 0,
  };
  if (data.dryRun) return preview;
  if (!count) return { result: { note: "there is nothing to clear", ...preview, needsConfirmation: undefined }, undo: null };
  const players = playersSee(targets());
  await approve(ctx, all ? t("Claude wants to clear the whole chat", "Claude chce wyczyścić cały czat") : t("Claude wants to clear old chat messages", "Claude chce wyczyścić stare wiadomości z czatu"), [
    view.warning(t(`This deletes ${count} message${count === 1 ? "" : "s"} for good. It cannot be undone.`, `To usunie ${count} ${count === 1 ? "wiadomość" : "wiadomości"} na zawsze. Tego nie da się cofnąć.`)),
    view.field(t("Messages", "Wiadomości"), count),
    view.field(t("Scope", "Zakres"), all ? t("the whole chat log", "cały czat") : t(`older than ${new Date(before).toLocaleString(game.i18n.lang)}`, `starsze niż ${new Date(before).toLocaleString(game.i18n.lang)}`)),
    view.note(t("Players lose their chat history too.", "Gracze też tracą historię czatu.")),
  ], { players, undo: false, danger: true });
  const nowCount = targets().length;
  if (nowCount !== count) throw new Error(`the chat changed while the dialog was open (${count} messages shown, ${nowCount} now), nothing was deleted`);
  if (all) await cls().deleteDocuments([], { deleteAll: true });
  else await cls().deleteDocuments(targets().map((m) => m.id));
  const left = targets().length;
  if (left === count) throw new Error("Foundry or a module refused the deletion, nothing was deleted");
  return { result: { deleted: count - left, ...(left ? { ok: false, warning: `${left} messages are still there` } : {}) }, undo: null };
};

/* ---------- undo ---------- */

/** Reached only through "undo", with what this server recorded. */
writes.chatRestore = async (data, ctx) => {
  const title = t("UNDO: Claude wants to restore chat messages", "COFNIĘCIE: Claude chce przywrócić wiadomości na czacie");
  if (data.step === "edit") {
    const message = one(data.id);
    const now = stored(message);
    if (!data.force && !same(now, data.expect)) throw new Error("not undone, somebody changed the message since. Pass force: true to overwrite.");
    const back = { content: data.content, flavor: data.flavor };
    if (data.dryRun) return { restore: label(message), content: plainText(back.content) };
    await approve(ctx, title, [view.group({ kind: "edit", type: "ChatMessage", name: label(message), seen: playersSee([message]), rows: [view.change(t("Text", "Treść"), plainText(now.content), plainText(back.content))] })], { players: playersSee([message]), undo: false });
    await message.update(back);
    return { result: { restored: message.id }, undo: null };
  }
  if (data.step === "recreate") {
    const wanted = (data.messages ?? []).filter((m) => m?._id);
    if (!wanted.length || wanted.length > MAX_DELETE) throw new Error("nothing to restore");
    const back = wanted.filter((m) => !get(m._id));
    if (data.dryRun) return { restore: back.map((m) => m._id), alreadyThere: wanted.length - back.length };
    if (!back.length) return { result: { note: "the messages are already there" }, undo: null };
    const fakes = back.map((m) => ({ ...m, id: m._id, author: game.users.get(m.author), toObject: () => m }));
    await approve(ctx, title, fakes.map((m) => messageGroup(m, "new")), { players: playersSee(fakes), undo: false });
    // no sound for old rolls
    await cls().createDocuments(back.map((m) => ({ ...m, sound: null })), { keepId: true });
    const made = back.filter((m) => get(m._id));
    return { result: { restored: made.length, ...(made.length !== back.length ? { ok: false, warning: `${back.length - made.length} could not be restored` } : {}) }, undo: null };
  }
  throw new Error(`unknown undo step "${data.step}"`);
};
