// World macros in the Gamemaster's browser. A macro is code that runs with the rights of whoever clicks it,
// so: the area is off by default, every change is shown to the Gamemaster with the whole code, a new macro
// is owned by no player, and nothing here runs a macro. A hotbar is changed only for the Gamemaster whose
// tab executes the request, never for another user.
// Same contract as combat.mjs: writes[kind](data, ctx) -> { result, undo }.
import * as view from "./dialog-view.mjs";
import { MACRO_TYPES, codeProblem, nameProblem, normalizeCode } from "./guard.mjs";
import { file, IMAGE } from "./token-fields.mjs";

export const reads = {};
export const writes = {};

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const fail = (why) => { if (why) throw new Error(why); };

const find = (id) => game.macros.get(id) ?? null;
// a live document, or the plain source an undo recreates it from
const folderOf = (doc) => (doc.toObject ? doc.toObject() : doc).folder ?? null;
const content = (doc) => ({ name: doc.name, type: doc.type, command: normalizeCode(doc.command ?? ""), img: doc.img ?? null, folder: folderOf(doc) });
// a record without img (made by an earlier version) says nothing about the icon, one without folder
// (the macro was not moved) nothing about the folder
const same = (a, b) => a.name === b.name && a.type === b.type && a.command === b.command && (b.img === undefined || a.img === b.img)
  && (b.folder === undefined || a.folder === b.folder);

/** An icon asked for: an image file of this Foundry server (its own icons included), never an address. */
async function icon(path) {
  const clean = await file(path, "img");
  if (!IMAGE.test(clean)) throw new Error(`img: "${path}" is not an image file`);
  return clean;
}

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

/* ---------- folders ---------- */

const parentOf = (folder) => folder.folder?.id ?? folder.folder ?? null;
const macroFolder = (id) => {
  const folder = id ? game.folders.get(id) : null;
  return folder?.type === "Macro" ? folder : null;
};
const stillThere = (id) => (macroFolder(id) ? id : null);

/** "a/b" of a folder, "" for the root; `planned` are the folders not made yet. */
function pathOf(id, planned = []) {
  const names = [];
  for (let next = id; next && names.length < 20;) {
    const folder = planned.find((f) => f.id === next) ?? game.folders.get(next);
    if (!folder) break;
    names.unshift(folder.name);
    next = parentOf(folder);
  }
  return names.join("/");
}

const shownPath = (path) => (path ? esc(path) : say("(katalog główny)", "(root)"));

/** The target folder and the missing ones to make (parents first), checked against the world as it is now. */
function planFolders(folder = null, newFolders = []) {
  const planned = [];
  for (const { id, name, folder: parent = null } of newFolders) {
    fail(nameProblem(name));
    if (!/^[A-Za-z0-9]{16}$/.test(id) || game.folders.get(id)) throw new Error(`Folder.${id} cannot be created`);
    if (parent && !planned.some((f) => f.id === parent) && !macroFolder(parent)) throw new Error(`there is no macro folder ${parent}`);
    if ([...game.folders].some((f) => f.type === "Macro" && f.name === name && parentOf(f) === parent)) {
      throw new Error(`the folder "${name}" exists by now, nothing was done: try again`);
    }
    planned.push({ id, name, folder: parent });
  }
  if (folder && !planned.some((f) => f.id === folder) && !macroFolder(folder)) throw new Error(`there is no macro folder ${folder}`);
  const max = globalThis.CONST?.FOLDER_MAX_DEPTH ?? 4;
  if (planned.length && pathOf(planned.at(-1).id, planned).split("/").length > max) throw new Error(`folders go at most ${max} deep`);
  return { id: folder, planned };
}

const createFolders = (plan) => (plan.planned.length ? { createFolders: plan.planned.map((f) => pathOf(f.id, plan.planned)) } : {});
const newNote = (plan) => (plan.planned.length
  ? `<p>${say("Nowe foldery makr", "New macro folders")}: <strong>${plan.planned.map((f) => esc(pathOf(f.id, plan.planned))).join(", ")}</strong></p>` : "");
const folderRow = (plan, from) => `<p>${say("Folder", "Folder")}: ${from === undefined ? "" : `${shownPath(pathOf(from))} → `}<strong>${shownPath(pathOf(plan.id, plan.planned))}</strong></p>${newNote(plan)}`;
const removalNote = (ids) => {
  const paths = ids.filter(macroFolder).map((id) => esc(pathOf(id)));
  return paths.length ? `<p>${say("Utworzone wtedy foldery zostaną usunięte, jeśli będą puste", "The folders made then are deleted if empty")}: ${paths.join(", ")}</p>` : "";
};

/** Deletes those of the folders that hold nothing, the innermost first. */
async function dropFolders(ids) {
  for (const id of [...ids].reverse()) {
    const folder = macroFolder(id);
    if (!folder || [...game.macros].some((d) => folderOf(d) === id) || [...game.folders].some((f) => parentOf(f) === id)) continue;
    await folder.delete();
  }
}

/** Makes the planned folders, all or none; returns their ids. */
async function makeFolders({ planned }) {
  const made = [];
  try {
    for (const { id, name, folder } of planned) {
      if (!await getDocumentClass("Folder").create({ _id: id, name, type: "Macro", folder }, { keepId: true })) {
        throw new Error(`Foundry or a module refused to create the folder "${name}"`);
      }
      made.push(id);
    }
  } catch (e) {
    await dropFolders(made);
    throw e;
  }
  return made;
}

/* ---------- the dialog ---------- */

// the newline after <pre> is eaten by the HTML parser, so a leading one of the code survives
const box = (code) => `<pre style="max-height:40vh;overflow:auto" class="mm-code">\n${esc(code)}</pre>`;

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

async function agree(ctx, verb, next, source, previous, note = "", meta = {}) {
  const title = meta.title ?? (meta.kind === "delete" ? say("Claude chce usunąć makro", "Claude wants to delete a macro")
    : previous ? say("Claude chce zmienić makro (kod)", "Claude wants to change a macro (code)")
      : say("Claude chce utworzyć makro (kod)", "Claude wants to create a macro (code)"));
  const warning = next.type === "script"
    ? say("To skrypt: po uruchomieniu może zrobić w Foundry wszystko, co może klikający. Przeczytaj cały kod.", "This is a script: when run it can do in Foundry anything the person clicking can. Read all of the code.")
    : say("Makro czatu: po uruchomieniu wysyła ten tekst jako polecenie czatu.", "A chat macro: when run it sends this text as a chat command.");
  let row = `<p>${verb} <strong>${esc(next.name)}</strong> (${esc(next.type)}), ${size(next.command)}</p>`;
  if (previous && previous.name !== next.name) row += `<p>${say("Poprzednia nazwa", "Previous name")}: ${esc(previous.name)}</p>`;
  if (previous && previous.type !== next.type) row += `<p>${say("Poprzedni typ", "Previous type")}: ${esc(previous.type)}</p>`;
  if (next.img !== undefined && next.img !== (previous ? previous.img : null)) {
    row += `<p>${say("Ikona", "Icon")}: ${esc(next.img)}${previous ? ` (${say("poprzednio", "previously")}: ${esc(previous.img)})` : ""}</p>`;
  }
  row += `${note}<p class="mm-warn"><strong>${warning}</strong></p>${reach(source)}${box(next.command)}`;
  if (previous && previous.command !== next.command) row += `<details><summary>${say("Poprzedni kod", "Previous code")} (${size(previous.command)})</summary>${box(previous.command)}</details>`;
  const block = view.group({ kind: meta.kind ?? (previous ? "edit" : "new"), type: "Macro", name: next.name, head: row });
  const players = [...game.users].some((u) => !u.isGM && ((source?.ownership?.[u.id] ?? source?.ownership?.default ?? 0) >= 1));
  if (!await ctx.confirm(title, [block], undefined, { players, undo: true, danger: meta.kind === "delete" })) throw new Error("the change of the macro was not confirmed by the Gamemaster");
  ctx.inTime();
}

/** The dialog was about this state of the macro: refuse if it moved while the Gamemaster was reading. */
async function agreeAbout(ctx, doc, verb, next, previous, note, meta) {
  const shown = JSON.stringify(doc.toObject());
  await agree(ctx, verb, next, doc.toObject(), previous, note, meta);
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

const hotbarTitle = () => say("Claude chce dodać makro na twój pasek", "Claude wants to put a macro on your hotbar");

/** One dialog for the macro and the hotbar slots that go with it; the caller then assigns the slots. */
async function change(ctx, id, next, verb, slots = [], note = "", folders = null) {
  const doc = existing(id);
  const before = content(doc);
  const now = await agreeAbout(ctx, doc, verb, next, before, note + slots.map(slotRow).join(""), same(before, next) ? { title: hotbarTitle() } : undefined);
  unmoved(slots);
  if (!same(before, next)) {
    const img = next.img !== undefined && next.img !== before.img ? { img: next.img } : {};
    const folder = next.folder !== undefined && next.folder !== before.folder ? { folder: next.folder } : {};
    const made = folders ? await makeFolders(planFolders(folders.id, folders.planned)) : [];
    try {
      await now.update({ name: next.name, type: next.type, command: next.command, ...img, ...folder });
    } catch (e) {
      await dropFolders(made);
      throw e;
    }
  }
  return before;
}

/* ---------- the hotbar of this Gamemaster ---------- */

const SLOTS = 50;
const held = (slot) => game.user.hotbar?.[slot] ?? null;
const occupant = (id) => ({ id, name: find(id)?.name ?? null });
const called = (id) => (find(id) ? `"${find(id).name}" (Macro.${id})` : `a macro that no longer exists (Macro.${id})`);
const slotsWith = (id) => Array.from({ length: SLOTS }, (_, i) => i + 1).filter((s) => held(s) === id);
const checkSlot = (slot) => {
  if (slot !== undefined && !(Number.isInteger(slot) && slot >= 1 && slot <= SLOTS)) throw new Error(`a hotbar slot is a whole number from 1 to ${SLOTS}`);
};

/** Where a macro would go: {slot, before} ; before === id means it is there already. */
function place(id, slot, replace) {
  checkSlot(slot);
  if (slot === undefined) {
    const there = slotsWith(id)[0];
    if (there) return { slot: there, before: id };
    for (let s = 1; s <= SLOTS; s++) if (!held(s)) return { slot: s, before: null };
    throw new Error("no free hotbar slot: give slot and replace: true");
  }
  const before = held(slot);
  if (before && before !== id && !replace) throw new Error(`hotbar slot ${slot} holds ${called(before)}; pass replace: true to overwrite it, or choose another slot`);
  return { slot, before };
}

const slotRow = ({ slot, before, after }) => {
  const label = (id) => (id ? esc(find(id)?.name ?? `Macro.${id}`) : say("pusto", "empty"));
  return `<p class="mm-change">${say("Pasek makr, slot", "Hotbar, slot")} <strong>${slot}</strong>: ${label(before)} → ${label(after)}</p>`;
};

async function agreeSlots(ctx, verb, changes) {
  const title = say("Claude chce zmienić twój pasek makr", "Claude wants to change your hotbar");
  if (!await ctx.confirm(title, [`<li><p>${verb}</p>${changes.map(slotRow).join("")}</li>`], undefined, { undo: true })) {
    throw new Error("the change of the hotbar was not confirmed by the Gamemaster");
  }
  ctx.inTime();
}

/** The slots must still hold what the dialog showed. */
function unmoved(changes) {
  if (changes.some((c) => held(c.slot) !== c.before)) throw new Error("the hotbar changed while the dialog was open, nothing was done");
}

/** Writes each slot; a macro that is gone cannot be put back, its slot is emptied. */
async function assign(changes) {
  for (const { slot, after } of changes) {
    const doc = after ? game.macros.get(after) ?? null : null;
    await game.user.assignHotbarMacro(doc, slot);
    if (held(slot) !== (doc ? after : null)) throw new Error(`Foundry or a module refused to change hotbar slot ${slot}`);
  }
}

const hotbarUndo = (id, changes) => undoStep("hotbar", id, { user: game.user.id, slots: changes });

/** What an undo has to write to give the recorded slots back; refuses another user's bar and later edits. */
function slotsBack(user, slots, force) {
  if (user !== game.user.id) throw new Error("not undone: that was the hotbar of another Gamemaster; only they can have it restored, from their own tab");
  const pending = slots.filter((c) => held(c.slot) !== c.before);
  const moved = pending.filter((c) => held(c.slot) !== c.after);
  if (!force && moved.length) throw new Error(`not undone, hotbar slot ${moved.map((c) => c.slot).join(", ")} changed since. Pass force: true to overwrite.`);
  return pending.map((c) => ({ slot: c.slot, before: held(c.slot), after: c.before && find(c.before) ? c.before : null }))
    .filter((c) => c.before !== c.after);
}

writes.macro_hotbar = async ({ id, action = "add", slot, replace, dryRun }, ctx) => {
  checkSlot(slot);
  const nothing = (note) => (dryRun ? { note } : { result: { note }, undo: null });
  if (action === "add") {
    const doc = existing(id);
    const plan = place(id, slot, replace);
    if (plan.before === id) return nothing(`the macro is already in hotbar slot ${plan.slot}`);
    const changes = [{ ...plan, after: id }];
    const replaced = plan.before ? { replaced: occupant(plan.before) } : {};
    if (dryRun) return { would: "add to hotbar", name: doc.name, slot: plan.slot, ...replaced };
    await agreeAbout(ctx, doc, say("Dodaj na pasek makro", "Put on the hotbar macro"), content(doc), content(doc), changes.map(slotRow).join(""), { title: hotbarTitle() });
    unmoved(changes);
    await assign(changes);
    return { result: { ...summary(id, doc.name), slot: plan.slot, hotbarOf: game.user.name, ...replaced }, undo: hotbarUndo(id, changes) };
  }
  if (action !== "remove") throw new Error(`unknown hotbar action "${action}"`);
  if (!id && slot === undefined) throw new Error("give macro or slot");
  let slots;
  if (slot === undefined) slots = slotsWith(id);
  else {
    if (id && held(slot) && held(slot) !== id) throw new Error(`hotbar slot ${slot} holds ${called(held(slot))}, not that macro`);
    slots = held(slot) && (!id || held(slot) === id) ? [slot] : [];
  }
  if (!slots.length) return nothing("it is not on the hotbar, nothing needed to change");
  const changes = slots.map((s) => ({ slot: s, before: held(s), after: null }));
  const removed = changes.map((c) => ({ slot: c.slot, ...occupant(c.before) }));
  if (dryRun) return { would: "remove from hotbar", removed };
  await agreeSlots(ctx, say("Usuń z paska makr", "Remove from the hotbar"), changes);
  unmoved(changes);
  await assign(changes);
  return { result: { removed, hotbarOf: game.user.name }, undo: hotbarUndo(id ?? changes[0].before, changes) };
};

async function undoHotbar({ user, slots, force, dryRun }, ctx) {
  const changes = slotsBack(user, slots, force);
  if (!changes.length) {
    const gone = { note: slots.every((c) => held(c.slot) === c.before) ? "the hotbar already looks as before" : "the macro that was in the slot no longer exists, nothing to restore" };
    return dryRun ? gone : { result: gone, undo: null };
  }
  if (dryRun) return { would: "restore hotbar", slots: changes };
  await agreeSlots(ctx, `${say("COFNIĘCIE:", "UNDO:")} ${say("przywróć pasek makr", "restore the hotbar")}`, changes);
  unmoved(changes);
  await assign(changes);
  return { result: { restored: changes.map((c) => c.slot) }, undo: null };
}

/* ---------- moving several macros ---------- */

const MAX_MOVE = 100;

function movable(id) {
  const doc = find(id);
  if (!doc) throw new Error(`Macro.${id} does not exist`);
  const why = nameProblem(doc.name);
  if (why) throw new Error(`macro "${doc.name}": ${why}. Change it by hand in Foundry.`);
  return doc;
}

/** One dialog for a list of moves: names and folders only, no code is changed. */
async function agreeMoves(ctx, verb, moves, note, planned = []) {
  const title = say("Claude chce przenieść makra", "Claude wants to move macros");
  const rows = moves.map(({ id, to }) => `<p class="mm-change"><strong>${esc(find(id).name)}</strong>: ${shownPath(pathOf(folderOf(find(id))))} → ${shownPath(pathOf(to, planned))}</p>`);
  const shown = () => JSON.stringify(moves.map(({ id }) => find(id)?.toObject() ?? null));
  const before = shown();
  if (!await ctx.confirm(title, [`<li><p>${verb}</p>${rows.join("")}${note}</li>`], undefined, { undo: true })) throw new Error("the move of the macros was not confirmed by the Gamemaster");
  ctx.inTime();
  if (shown() !== before) throw new Error("a macro changed while the dialog was open, nothing was done");
}

/** The moves done; a failure after the first is reported, so that the undo of the rest is not lost. */
async function shift(moves) {
  const done = [];
  for (const move of moves) {
    try {
      await find(move.id).update({ folder: move.to });
      done.push(move);
    } catch (e) {
      return { done, error: e.message };
    }
  }
  return { done };
}

async function moveMany({ ids, folder, newFolders, dryRun }, ctx) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_MOVE || folder === undefined) throw new Error(`give 1 to ${MAX_MOVE} macros and a folder`);
  const docs = [...new Set(ids)].map(movable);
  const plan = planFolders(folder, newFolders);
  const moves = docs.filter((d) => plan.planned.length || folderOf(d) !== plan.id).map((d) => ({ id: d.id, from: folderOf(d), to: plan.id }));
  const result = { folder: pathOf(plan.id, plan.planned), moved: moves.map((m) => find(m.id).name) };
  if (!moves.length) {
    const note = { note: "nothing needed to change, the macros are in that folder already" };
    return dryRun ? note : { result: note, undo: null };
  }
  if (dryRun) return { would: "move", ...result, ...createFolders(plan) };
  await agreeMoves(ctx, say("Przenieś makra", "Move macros"), moves, newNote(plan), plan.planned);
  const made = await makeFolders(planFolders(plan.id, plan.planned));
  const { done, error } = await shift(moves);
  if (!done.length) {
    await dropFolders(made);
    throw new Error(error);
  }
  return {
    result: { ...result, moved: done.map((m) => find(m.id).name), ...createFolders(plan), ...(error ? { moveError: error } : {}) },
    undo: undoStep("move", done[0].id, { moves: done, folders: made }),
  };
}

async function undoMoves({ moves, folders = [], force, dryRun }, ctx) {
  const pending = moves.filter((m) => find(m.id) && folderOf(find(m.id)) !== m.from);
  const changed = pending.filter((m) => folderOf(find(m.id)) !== m.to);
  if (!force && changed.length) throw new Error(`not undone, somebody moved ${changed.map((m) => `"${find(m.id).name}"`).join(", ")} since. Pass force: true to overwrite.`);
  const back = pending.map((m) => ({ id: movable(m.id).id, to: stillThere(m.from) })).filter((m) => m.to !== folderOf(find(m.id)));
  if (!back.length) {
    const note = { note: "nothing to move back" };
    return dryRun ? note : { result: note, undo: null };
  }
  const moved = back.map((m) => find(m.id).name);
  if (dryRun) return { would: "move back", moved };
  await agreeMoves(ctx, `${say("COFNIĘCIE:", "UNDO:")} ${say("przenieś makra z powrotem", "move the macros back")}`, back, removalNote(folders));
  const { error } = await shift(back);
  if (error) throw new Error(error);
  await dropFolders(folders);
  return { result: { moved }, undo: null };
}

/* ---------- requests ---------- */

writes.macro_create = async (data, ctx) => {
  const next = { name: data.name, type: data.type, command: typeof data.command === "string" ? normalizeCode(data.command) : data.command };
  check(next);
  if (!/^[A-Za-z0-9]{16}$/.test(data.id) || find(data.id)) throw new Error(`Macro.${data.id} cannot be created`);
  if (data.img !== undefined) next.img = await icon(data.img);
  const folders = data.folder === undefined ? null : planFolders(data.folder, data.newFolders);
  // the path is read before the folders are made: afterwards they are no longer "planned"
  const filed = folders ? { folder: pathOf(folders.id, folders.planned), ...createFolders(folders) } : {};
  const plan = data.hotbar ? place(data.id, data.slot, data.replace) : null;
  const changes = plan ? [{ ...plan, after: data.id }] : [];
  const replaced = plan?.before ? { replaced: occupant(plan.before) } : {};
  if (data.dryRun) return { ...preview("create", next), ...filed, ...(plan ? { slot: plan.slot, ...replaced } : {}) };
  const ownership = { default: 0 };
  // the new macro has no name in the world yet, so the row is built from what will be created
  const note = plan ? `<p>${say("Trafi na twój pasek makr, slot", "Goes on your hotbar, slot")} <strong>${plan.slot}</strong>${plan.before ? ` (${say("zastąpi", "replaces")}: ${esc(find(plan.before)?.name ?? `Macro.${plan.before}`)})` : ""}</p>` : "";
  const origin = data.fromPack ? `<p>${say("Z kompendium", "From the compendium")}: <strong>${esc(data.fromPack)}</strong></p>` : "";
  await agree(ctx, say("Utwórz makro", "Create macro"), next, { ownership }, undefined, (folders ? folderRow(folders) : "") + origin + note);
  unmoved(changes);
  const made = folders ? await makeFolders(planFolders(folders.id, folders.planned)) : [];
  try {
    await make(data.id, { ...next, ownership, ...(folders ? { folder: folders.id } : {}) });
  } catch (e) {
    await dropFolders(made);
    throw e;
  }
  const result = { ...summary(data.id, next.name), ...filed };
  const after = { ...next, img: find(data.id)?.img ?? next.img ?? null };
  if (plan) {
    // the macro exists by now: a failure here must not lose its undo
    try {
      await assign(changes);
      Object.assign(result, { slot: plan.slot, hotbarOf: game.user.name, ...replaced });
    } catch (e) {
      result.hotbarError = e.message;
    }
  }
  return { result, undo: undoStep("delete", data.id, { after, ...(made.length ? { folders: made } : {}), ...(plan ? { user: game.user.id, slots: changes } : {}) }) };
};

writes.macro_update = async (data, ctx) => {
  if (data.ids !== undefined) return moveMany(data, ctx);
  const { folder: from, ...before } = content(existing(data.id));
  const folders = data.folder === undefined ? null : planFolders(data.folder, data.newFolders);
  const moved = !!folders && (folders.planned.length > 0 || folders.id !== from);
  if (moved) before.folder = from;
  const next = {
    name: data.name ?? before.name,
    type: data.type ?? before.type,
    command: typeof data.command === "string" ? normalizeCode(data.command) : before.command,
    img: data.img !== undefined ? await icon(data.img) : before.img,
    ...(moved ? { folder: folders.id } : {}),
  };
  check(next);
  const plan = data.hotbar ? place(data.id, data.slot, data.replace) : null;
  const changes = plan && plan.before !== data.id ? [{ ...plan, after: data.id }] : [];
  const replaced = changes.length && plan.before ? { replaced: occupant(plan.before) } : {};
  const edited = !same(before, next);
  const filed = folders ? { folder: pathOf(folders.id, folders.planned), ...createFolders(folders) } : {};
  const shown = { img: { current: before.img, new: next.img }, ...filed, ...(plan ? { slot: plan.slot, ...replaced } : {}) };
  if (!edited && !changes.length) {
    const note = { note: `nothing needed to change${plan ? `, the macro is already in hotbar slot ${plan.slot}` : ""}` };
    return data.dryRun ? { ...note, ...shown } : { result: note, undo: null };
  }
  if (data.dryRun) return { ...preview("update", next), ...shown };
  await change(ctx, data.id, next, edited ? say("Zmień makro", "Change macro") : say("Dodaj na pasek makro", "Put on the hotbar macro"), changes,
    moved ? folderRow(folders, from) : "", moved ? folders : null);
  const made = moved ? folders.planned.map((f) => f.id) : [];
  const result = { ...summary(data.id, next.name), ...filed, ...(plan ? { slot: plan.slot, hotbarOf: game.user.name, ...replaced } : {}) };
  if (!edited) {
    await assign(changes);
    return { result, undo: hotbarUndo(data.id, changes) };
  }
  if (changes.length) {
    // the macro is changed by now: a failure here must not lose its undo
    try {
      await assign(changes);
    } catch (e) {
      delete result.slot;
      delete result.hotbarOf;
      delete result.replaced;
      result.hotbarError = e.message;
    }
  }
  return { result, undo: undoStep("restore", data.id, { data: before, after: next, ...(made.length ? { folders: made } : {}), ...(changes.length ? { user: game.user.id, slots: changes } : {}) }) };
};

writes.macro_delete = async (data, ctx) => {
  const doc = existing(data.id);
  const before = content(doc);
  if (data.dryRun) return preview("delete", before);
  const source = doc.toObject();
  const now = await agreeAbout(ctx, doc, say("USUŃ makro", "DELETE macro"), before, undefined, undefined, { kind: "delete" });
  await now.delete();
  return { result: summary(data.id, before.name), undo: undoStep("recreate", data.id, { data: source }) };
};

/** Reached only through "undo", with what this server recorded. */
writes.macro_undo = async ({ step, id, data, after, user, slots, moves, folders = [], force, dryRun }, ctx) => {
  if (step === "hotbar") return undoHotbar({ user, slots, force, dryRun }, ctx);
  if (step === "move") return undoMoves({ moves, folders, force, dryRun }, ctx);
  const verb = say("COFNIĘCIE:", "UNDO:");
  if (step === "recreate") {
    if (find(id)) throw new Error(`Macro.${id} exists again, nothing was restored`);
    const next = content(data);
    check(next);
    if (dryRun) return preview("create", next);
    const restored = { ...data, command: next.command, folder: game.folders.get(data.folder) ? data.folder : null };
    delete restored._stats;
    await agree(ctx, `${verb} ${say("przywróć usunięte makro", "restore the deleted macro")}`, next, restored, undefined,
      restored.folder ? folderRow({ id: restored.folder, planned: [] }) : "");
    if (find(id)) throw new Error(`Macro.${id} exists again, nothing was restored`);
    await make(id, restored);
    return { result: summary(id, next.name), undo: null };
  }
  if (step !== "delete" && step !== "restore") throw new Error(`unknown undo step "${step}"`);
  // a creation that used the hotbar: free every slot of this Gamemaster that holds the macro, and give a
  // replaced one back
  const was = (s) => slots.find((c) => c.slot === s)?.before;
  const taken = step === "delete" && slots && user === game.user.id
    ? slotsWith(id).map((s) => ({ slot: s, before: id, after: was(s) && find(was(s)) ? was(s) : null }))
    : [];
  if (step === "delete" && !find(id)) {
    const gone = { note: "the macro is already gone" };
    if (dryRun) return gone;
    if (taken.length) {
      await agreeSlots(ctx, `${say("COFNIĘCIE:", "UNDO:")} ${say("przywróć pasek makr", "restore the hotbar")}`, taken);
      unmoved(taken);
      await assign(taken);
    }
    return { result: gone, undo: null };
  }
  const doc = existing(id);
  const current = content(doc);
  if (!force && !same(current, after)) throw new Error(`not undone, somebody changed the macro "${doc.name}" since. Pass force: true to overwrite.`);
  if (step === "delete") {
    if (dryRun) return preview("delete", current);
    const now = await agreeAbout(ctx, doc, `${verb} ${say("usuń utworzone makro", "delete the created macro")}`, current, undefined, removalNote(folders) + taken.map(slotRow).join(""), { kind: "delete" });
    unmoved(taken);
    await assign(taken);
    await now.delete();
    await dropFolders(folders);
    return { result: summary(id, current.name), undo: null };
  }
  check(data);
  // an update that also used the hotbar: both go back, after one dialog
  const back = slots ? slotsBack(user, slots, force) : [];
  // the folder it came from may be gone by now: then the root
  const restored = data.folder === undefined ? data : { ...data, folder: stillThere(data.folder) };
  const filed = restored.folder === undefined ? {} : { folder: pathOf(restored.folder) };
  if (dryRun) return { ...preview("update", data), img: { current: current.img, new: data.img ?? current.img }, ...filed, ...(back.length ? { slots: back } : {}) };
  const note = restored.folder === undefined ? "" : folderRow({ id: restored.folder, planned: [] }, current.folder) + removalNote(folders);
  await change(ctx, id, restored, `${verb} ${say("przywróć poprzedni kod makra", "restore the previous code of macro")}`, back, note);
  await dropFolders(folders);
  await assign(back);
  return { result: summary(id, data.name), undo: null };
};

/** A macro of a compendium copied into the world: the same rules (and the same dialog with all of the code) as a new macro. */
writes.macro_import = async (data, ctx) => {
  const pack = game.packs.get(data.pack);
  if (!pack) throw new Error(`no compendium "${data.pack}"`);
  if (pack.documentName !== "Macro") throw new Error(`"${data.pack}" is a compendium of ${pack.documentName}, not of Macro`);
  const source = await pack.getDocument(data.entry);
  if (!source) throw new Error(`no macro "${data.entry}" in ${pack.collection}`);
  const made = { ...data, name: data.name ?? source.name, type: source.type, command: normalizeCode(source.command ?? ""), fromPack: `${pack.metadata?.label ?? pack.collection} (${pack.collection})` };
  delete made.pack; delete made.entry;
  // the compendium's icon may be a file this server does not have: then the default icon
  if (source.img && made.img === undefined) {
    try { made.img = await icon(source.img); } catch { /* default icon */ }
  }
  return writes.macro_create(made, ctx);
};
