// World macros in the Gamemaster's browser. A macro is code that runs with the rights of whoever clicks it,
// so: the area is off by default, every change is shown to the Gamemaster with the whole code, a new macro
// is owned by no player, and nothing here runs a macro or puts it on a hotbar.
// Same contract as combat.mjs: writes[kind](data, ctx) -> { result, undo }.
import { MACRO_TYPES, codeProblem, nameProblem, normalizeCode } from "./guard.mjs";

export const reads = {};
export const writes = {};

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const fail = (why) => { if (why) throw new Error(why); };

const find = (id) => game.macros.get(id) ?? null;
const content = (doc) => ({ name: doc.name, type: doc.type, command: normalizeCode(doc.command ?? "") });
const same = (a, b) => a.name === b.name && a.type === b.type && a.command === b.command;

function check({ name, type, command }) {
  fail(nameProblem(name));
  if (!MACRO_TYPES.includes(type)) throw new Error(`a macro is "script" or "chat", not "${type}"`);
  fail(codeProblem(command));
}

/** A macro that cannot be shown cannot be changed or deleted: it could not be agreed to, nor restored. */
function existing(id) {
  const doc = find(id);
  if (!doc) throw new Error(`Macro.${id} does not exist`);
  const why = codeProblem(content(doc).command) ?? nameProblem(doc.name);
  if (why) throw new Error(`macro "${doc.name}": ${why}. Change it by hand in Foundry.`);
  return doc;
}

/* ---------- the dialog ---------- */

// the newline after <pre> is eaten by the HTML parser, so a leading one of the code survives
const box = (code) => `<pre style="max-height:40vh;width:min(680px,80vw);overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;text-align:left;border:1px solid;padding:0.5em">\n${esc(code)}</pre>`;

const size = (code) => say(`wierszy: ${code.split("\n").length}, znaków: ${code.length}`, `${code.split("\n").length} lines, ${code.length} characters`);

/** Who besides Gamemasters can use it, and module flags that can change how it runs. */
function reach(source) {
  const ownership = source?.ownership ?? {};
  const players = [...game.users].filter((u) => !u.isGM && (ownership[u.id] ?? ownership.default ?? 0) >= 1).map((u) => u.name);
  const everyone = (ownership.default ?? 0) >= 1;
  const flags = Object.keys(source?.flags ?? {});
  return `<p>${say("Gracze z dostępem", "Players with access")}: <strong>${everyone ? say("wszyscy", "everyone") : esc(players.join(", ") || say("żaden", "none"))}</strong></p>`
    + (flags.length ? `<p>${say("Flagi modułów (mogą zmieniać sposób uruchamiania, np. jako MG)", "Module flags (they may change how it runs, e.g. as GM)")}: <strong>${esc(flags.join(", "))}</strong></p>` : "");
}

async function agree(ctx, verb, next, source, previous) {
  const title = say("Claude chce zmienić makro (kod)", "Claude wants to change a macro (code)");
  const warning = next.type === "script"
    ? say("To skrypt: po uruchomieniu może zrobić w Foundry wszystko, co może klikający. Przeczytaj cały kod.", "This is a script: when run it can do in Foundry anything the person clicking can. Read all of the code.")
    : say("Makro czatu: po uruchomieniu wysyła ten tekst jako polecenie czatu.", "A chat macro: when run it sends this text as a chat command.");
  let row = `<li><p>${verb} <strong>${esc(next.name)}</strong> (${esc(next.type)}), ${size(next.command)}</p>`;
  if (previous && previous.name !== next.name) row += `<p>${say("Poprzednia nazwa", "Previous name")}: ${esc(previous.name)}</p>`;
  if (previous && previous.type !== next.type) row += `<p>${say("Poprzedni typ", "Previous type")}: ${esc(previous.type)}</p>`;
  row += `<p><strong>${warning}</strong></p>${reach(source)}${box(next.command)}`;
  if (previous && previous.command !== next.command) row += `<p>${say("Poprzedni kod", "Previous code")} (${size(previous.command)}):</p>${box(previous.command)}`;
  if (!await ctx.confirm(title, [`${row}</li>`])) throw new Error("the change of the macro was not confirmed by the Gamemaster");
  ctx.inTime();
}

/** The dialog was about this state of the macro: refuse if it moved while the Gamemaster was reading. */
async function agreeAbout(ctx, doc, verb, next, previous) {
  const shown = JSON.stringify(doc.toObject());
  await agree(ctx, verb, next, doc.toObject(), previous);
  const now = find(doc.id);
  if (!now || JSON.stringify(now.toObject()) !== shown) throw new Error("the macro changed while the dialog was open, nothing was done");
  return now;
}

async function make(id, data) {
  const made = await getDocumentClass("Macro").create({ ...data, _id: id }, { keepId: true });
  if (!made) throw new Error(`Foundry or a module refused to create the macro "${data.name}"`);
}

const preview = (would, next) => ({ would, name: next.name, type: next.type, lines: next.command.split("\n").length, characters: next.command.length });
const summary = (id, name) => ({ id, uuid: `Macro.${id}`, name });
const undoStep = (step, id, more) => ({ kind: "macro_undo", step, id, confirm: true, ...more });

async function change(ctx, id, next, verb) {
  const doc = existing(id);
  const before = content(doc);
  const now = await agreeAbout(ctx, doc, verb, next, before);
  await now.update({ name: next.name, type: next.type, command: next.command });
  return before;
}

/* ---------- requests ---------- */

writes.macro_create = async (data, ctx) => {
  const next = { name: data.name, type: data.type, command: typeof data.command === "string" ? normalizeCode(data.command) : data.command };
  check(next);
  if (!/^[A-Za-z0-9]{16}$/.test(data.id) || find(data.id)) throw new Error(`Macro.${data.id} cannot be created`);
  if (data.dryRun) return preview("create", next);
  const ownership = { default: 0 };
  await agree(ctx, say("Utwórz makro", "Create macro"), next, { ownership });
  await make(data.id, { ...next, ownership });
  return { result: summary(data.id, next.name), undo: undoStep("delete", data.id, { after: next }) };
};

writes.macro_update = async (data, ctx) => {
  const before = content(existing(data.id));
  const next = {
    name: data.name ?? before.name,
    type: data.type ?? before.type,
    command: typeof data.command === "string" ? normalizeCode(data.command) : before.command,
  };
  check(next);
  if (same(before, next)) return data.dryRun ? { note: "nothing needed to change" } : { result: { note: "nothing needed to change" }, undo: null };
  if (data.dryRun) return preview("update", next);
  await change(ctx, data.id, next, say("Zmień makro", "Change macro"));
  return { result: summary(data.id, next.name), undo: undoStep("restore", data.id, { data: before, after: next }) };
};

writes.macro_delete = async (data, ctx) => {
  const doc = existing(data.id);
  const before = content(doc);
  if (data.dryRun) return preview("delete", before);
  const source = doc.toObject();
  const now = await agreeAbout(ctx, doc, say("USUŃ makro", "DELETE macro"), before);
  await now.delete();
  return { result: summary(data.id, before.name), undo: undoStep("recreate", data.id, { data: source }) };
};

/** Reached only through "undo", with what this server recorded. */
writes.macro_undo = async ({ step, id, data, after, force, dryRun }, ctx) => {
  const verb = say("COFNIĘCIE:", "UNDO:");
  if (step === "recreate") {
    if (find(id)) throw new Error(`Macro.${id} exists again, nothing was restored`);
    const next = content(data);
    check(next);
    if (dryRun) return preview("create", next);
    const restored = { ...data, command: next.command, folder: game.folders.get(data.folder) ? data.folder : null };
    delete restored._stats;
    await agree(ctx, `${verb} ${say("przywróć usunięte makro", "restore the deleted macro")}`, next, restored);
    if (find(id)) throw new Error(`Macro.${id} exists again, nothing was restored`);
    await make(id, restored);
    return { result: summary(id, next.name), undo: null };
  }
  if (step !== "delete" && step !== "restore") throw new Error(`unknown undo step "${step}"`);
  if (step === "delete" && !find(id)) return dryRun ? { note: "the macro is already gone" } : { result: { note: "the macro is already gone" }, undo: null };
  const doc = existing(id);
  const current = content(doc);
  if (!force && !same(current, after)) throw new Error(`not undone, somebody changed the macro "${doc.name}" since. Pass force: true to overwrite.`);
  if (step === "delete") {
    if (dryRun) return preview("delete", current);
    const now = await agreeAbout(ctx, doc, `${verb} ${say("usuń utworzone makro", "delete the created macro")}`, current);
    await now.delete();
    return { result: summary(id, current.name), undo: null };
  }
  check(data);
  if (dryRun) return preview("update", data);
  await change(ctx, id, data, `${verb} ${say("przywróć poprzedni kod makra", "restore the previous code of macro")}`);
  return { result: summary(id, data.name), undo: null };
};
