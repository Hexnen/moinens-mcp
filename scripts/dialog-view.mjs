// How an approval dialog looks: one window for every request, and the pieces its list is built from.
// Every piece is one <li> (or part of one) with all world text escaped; nothing is ever cut, long values only fold.

import { say, esc as escape, IMAGE_FILE as IMAGE } from "./util.mjs";

// What a person reads in a dialog must be what is stored: characters that are not seen, or that reorder
// what is seen (bidi controls, zero-width characters), are shown as their code point instead.
const HIDDEN = /(?<![\p{Extended_Pictographic}#*0-9])\uFE0F|(?<![\p{Extended_Pictographic}\uFE0F])\u200D|(?!\u200D|\uFE0F)(?![\t\n])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|\u200D(?![\p{Extended_Pictographic}])/gu;
export const reveal = (v) => String(v).replace(HIDDEN, (c) => `\u2039U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}\u203A`);
/** One line of at most `max` characters (names, titles): line breaks are shown, the rest is cut with its length said. */
export const oneLine = (v, max = 200) => {
  const s = reveal(v).replace(/\r?\n/g, "\u21B5");
  return s.length > max ? `${s.slice(0, max)}\u2026 (${s.length})` : s;
};
export const esc = (v) => escape(reveal(v));
export const escOpt = (v) => esc(v ?? "");
export { say };

const json = (v) => JSON.stringify(v, null, 1) ?? "";
const LONG = 240;
const LINES = 4;
const PREVIEW = 100;

/** A text in full; a long one behind "show all". */
export function text(s) {
  s = String(s);
  if (s.length <= LONG && s.split("\n").length <= LINES) return esc(s);
  return `<details class="mm-long"><summary><span>${esc(s.slice(0, PREVIEW))}…</span> <em>${say(`pokaż całość (${s.length} znaków)`, `show all (${s.length} characters)`)}</em></summary><div class="mm-full">${esc(s)}</div></details>`;
}

const none = (label) => `<em class="mm-none">${label}</em>`;

/** A stored value as a person reads it. */
export function value(v) {
  if (v === undefined || v === null) return none(say("brak", "none"));
  if (v === "") return none(say("puste", "empty"));
  if (typeof v === "boolean") return v ? say("tak", "yes") : say("nie", "no");
  if (Array.isArray(v) && !v.length) return none(say("pusta lista", "empty list"));
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== "object")) return text(v.join(", "));
  // embedded documents: each by name, its data behind it
  if (Array.isArray(v) && v.every((x) => x?.name)) {
    return `<ul>${v.map((x) => `<li><strong>${esc(x.name)}</strong> <details class="mm-long"><summary><em>${say("szczegóły", "details")}</em></summary><div class="mm-full">${esc(json(x))}</div></details></li>`).join("")}</ul>`;
  }
  if (typeof v === "object") return Object.keys(v).length ? text(json(v)) : none(say("puste", "empty"));
  if (typeof v === "string" && IMAGE.test(v) && local(v)) return `<img class="mm-thumb" src="${esc(v)}" alt=""> ${text(v)}`;
  return text(v);
}

/** A text players will read: never folded. */
export const whole = (label, v) => `<li class="mm-field"><strong class="mm-label">${esc(label)}:</strong> <span class="mm-v">${esc(v)}</span></li>`;

/** "label: value" */
export const field = (label, v) => `<li class="mm-field"><strong class="mm-label">${esc(label)}:</strong> <span class="mm-v">${value(v)}</span></li>`;

/** "label: before → after"; before/after are HTML already (see value). No before: something new. */
export const changeHtml = (label, before, after) => `<li class="mm-change"><span class="mm-label">${esc(label)}: </span>${before === null ? "" : `<span class="mm-before">${before}</span> → `}<span class="mm-after">${after}</span></li>`;
export const change = (label, before, after) => changeHtml(label, value(before), value(after));

export const note = (content) => `<li class="mm-note">${esc(content)}</li>`;
export const warning = (content) => `<li class="mm-warn"><i class="fa-solid fa-triangle-exclamation" inert></i> <strong>${esc(content)}</strong></li>`;
const tagged = (kind, tag, content) => `<li class="mm-${kind}"><span class="mm-tag">${tag}</span> ${content}</li>`;
export const added = (content) => tagged("add", say("Dodane", "Added"), esc(content));
export const removed = (content) => tagged("remove", say("Usuwane", "Removed"), esc(content));

/** A plain line of a list; "+ x" and "- x" are shown as additions and removals. */
export function line(content) {
  const s = String(content);
  if (s.startsWith("+ ")) return added(s.slice(2));
  if (s.startsWith("- ")) return removed(s.slice(2));
  return `<li class="mm-field">${text(s)}</li>`;
}

const ICONS = {
  Actor: "fa-user", Item: "fa-suitcase", JournalEntry: "fa-book-open", JournalEntryPage: "fa-file-lines", Scene: "fa-map",
  RollTable: "fa-table-list", TableResult: "fa-dice", Playlist: "fa-music", PlaylistSound: "fa-volume-high", Cards: "fa-clone",
  Card: "fa-clone", Folder: "fa-folder", Macro: "fa-code", Combat: "fa-swords", Token: "fa-circle-user", ActiveEffect: "fa-bolt",
  Compendium: "fa-box-archive", Module: "fa-puzzle-piece", Setting: "fa-gear", Level: "fa-layer-group",
};

export const typeName = (type) => {
  const key = `DOCUMENT.${type}`;
  return globalThis.game?.i18n?.has?.(key) ? game.i18n.localize(key) : String(type);
};

/** Only pictures of this server: showing another server's address would already call it. */
function local(src) {
  if (typeof src !== "string") return false;
  // read as a browser reads an address: line breaks and leading spaces are dropped, "\" is "/"
  const url = src.replace(/[\t\r\n]/g, "").replace(/^[\u0000-\u0020]+/, "").replace(/\\/g, "/");
  return !!url && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url) && !/\.(?:webm|mp4|m4v|ogv)$/i.test(url);
}

export const picture = (type, img) => (local(img)
  ? `<img class="mm-img" src="${esc(img)}" alt="">`
  : `<i class="mm-img fa-solid ${ICONS[type] ?? "fa-file"}" inert></i>`);

/** One document with what happens to it. kind: "new" | "edit" | "delete". `name`, `head`, `rows`, `tech` are HTML
 *  apart from `name`. */
export function group({ kind = "edit", type, name, img, head = "", rows = [], tech = [], seen = false, quiet = false, badge }) {
  badge ??= { new: say("Nowe", "New"), edit: say("Zmiana", "Change"), delete: say("Usunięcie", "Deletion") }[kind];
  const marker = seen ? `<span class="mm-seen${quiet ? " mm-quiet" : ""}"><i class="fa-solid fa-eye" inert></i> ${say("gracze to widzą", "players see this")}</span>` : "";
  const ids = tech.length
    ? `<details class="mm-tech"><summary title="${say("Szczegóły techniczne", "Technical details")}">${say("techn.", "tech")}</summary><ul>${tech.map((t) => `<li><code>${esc(t)}</code></li>`).join("")}</ul></details>` : "";
  return `<li class="mm-doc mm-doc-${kind}"><div class="mm-head">${picture(type, img)}<span class="mm-name"><strong>${esc(oneLine(name))}</strong> <small>${esc(typeName(type))}</small></span>${marker}<span class="mm-badge">${badge}</span>${ids}</div>${head}${rows.length ? `<ul>${rows.join("")}</ul>` : ""}</li>`;
}

/** The separate section of a change that adds links which RUN a macro when clicked: label -> macro, its type and who
 *  may run it. The code is not repeated here: the macro itself is what was approved when it was made. */
export function macroLinks(links) {
  if (!links?.length) return "";
  const type = (t) => (t === "chat" ? say("czat", "chat") : t === "script" ? say("skrypt", "script") : String(t));
  const who = (p) => (Array.isArray(p) ? (p.length ? p.join(", ") : say("tylko MG (gracze dostaną odmowę)", "only GMs (players are refused)")) : say("wg uprawnień kompendium", "as the compendium allows"));
  const rows = links.map((l) => `<li class="mm-field"><strong>${esc(oneLine(l.label))}</strong>${l.in ? ` <small>(${esc(oneLine(l.in))})</small>` : ""} → ${say("makro", "macro")} <strong>${esc(oneLine(l.macro.name))}</strong> <small>(${l.macro.type ? `${esc(type(l.macro.type))}; ` : ""}${say("uruchomią", "can run it")}: ${esc(who(l.macro.players))})</small></li>`);
  const note = say("Klik uruchamia makro z uprawnieniami klikającego. Kodu nie pokazano: to istniejące makro (napisane przez MG albo zatwierdzone przy tworzeniu); przeczytasz go w Foundry albo przez macro_get.",
    "A click runs the macro with the permissions of whoever clicks. Its code is not shown here: it is an existing macro (written by a GM or approved when it was made); read it in Foundry or with macro_get.");
  return `<li class="mm-doc mm-macro-links"><div class="mm-head"><i class="mm-img fa-solid fa-code" inert></i><span class="mm-name"><strong>${say("Linki, które URUCHAMIAJĄ makro po kliknięciu", "Links that RUN a macro when clicked")}</strong></span></div><ul>${rows.join("")}<li class="mm-note">${esc(note)}</li></ul></li>`;
}

/* ---------- names of fields ---------- */

const COMMON = {
  name: ["Name", "Nazwa"], img: ["Picture", "Obraz"], folder: ["Folder", "Folder"], sort: ["Order", "Kolejność"],
  type: ["Type", "Typ"], description: ["Description", "Opis"], biography: ["Biography", "Biografia"], value: ["value", "wartość"],
  max: ["maximum", "maksimum"], min: ["minimum", "minimum"], bonus: ["bonus", "premia"], text: ["Text", "Tekst"],
  content: ["content", "treść"], pages: ["Pages", "Strony"], items: ["Items", "Przedmioty"], ownership: ["Permissions", "Uprawnienia"],
  flags: ["Module data", "Dane modułów"], active: ["Active", "Aktywne"], navigation: ["In the navigation", "Na pasku nawigacji"],
  width: ["Width", "Szerokość"], height: ["Height", "Wysokość"], x: ["X", "X"], y: ["Y", "Y"], hidden: ["Hidden", "Ukryte"],
  prototypeToken: ["Default token", "Domyślny token"], disposition: ["Disposition", "Nastawienie"], volume: ["Volume", "Głośność"],
  quantity: ["Quantity", "Ilość"], effects: ["Effects", "Efekty"], sounds: ["Sounds", "Utwory"], results: ["Results", "Wyniki"],
};
const humanise = (s) => (COMMON[s] ? say(COMMON[s][1], COMMON[s][0]) : s.replace(/([a-z])([A-Z])/g, "$1 $2"));

/** The label a schema gives each step of the path, else a readable form of its name. */
export function fieldLabel(path, type, subtype) {
  const parts = String(path).split(".");
  const system = parts[0] === "system" && parts.length > 1;
  let fields = system
    ? globalThis.CONFIG?.[type]?.dataModels?.[subtype]?.schema?.fields
    : globalThis.CONFIG?.[type]?.documentClass?.schema?.fields;
  const out = [];
  for (const part of system ? parts.slice(1) : parts) {
    const schema = fields && Object.hasOwn(fields, part) ? fields[part] : null;
    const label = (schema?.label ? game.i18n.localize?.(schema.label) ?? schema.label : "") || humanise(part);
    // "derived" only says how the system stores it, and "health › Health" says one thing twice
    if (part !== "derived") {
      if (out.length && label.toLowerCase().startsWith(out.at(-1).toLowerCase())) out.pop();
      out.push(label);
    }
    fields = schema?.fields ?? schema?.model?.schema?.fields ?? null;
  }
  return out.join(" › ");
}

/* ---------- the window ---------- */

const chip = (kind, icon, label) => `<span class="mm-chip mm-chip-${kind}"><i class="fa-solid ${icon}" inert></i> ${label}</span>`;

/** The content of the window. `undo`: true it can be taken back, false it cannot, undefined unknown. */
export function view({ headline, rows, danger, players, undo, by, ms }) {
  const chips = [
    ...(undo === false ? [chip("bad", "fa-ban", say("Nie da się cofnąć", "Cannot be undone"))] : []),
    ...(players ? [chip("eye", "fa-eye", say("Gracze to zobaczą", "Players will see it"))] : []),
    ...(undo === true ? [chip("ok", "fa-rotate-left", say("Można cofnąć", "Can be undone"))] : []),
  ];
  const foot = [
    ...(by ? [`${say("Prosi", "Asked by")}: ${esc(by)}`] : []),
    ...(ms ? [`<span class="mm-left">${say(`po ${Math.round(ms / 1000)} s: odmowa`, `no after ${Math.round(ms / 1000)} s`)}</span>`] : []),
  ].join(" · ");
  return `<div class="mm-view${danger ? " mm-danger" : ""}"><header><h3>${esc(oneLine(headline, 400))}</h3>${chips.length ? `<div class="mm-chips">${chips.join("")}</div>` : ""}</header><div class="mm-body" tabindex="0"><ul class="mm-rows">${rows.join("")}</ul></div>${foot ? `<p class="mm-foot">${foot}</p>` : ""}</div>`;
}

/** Show it and wait. Closing, "no" and the time running out all mean no. `yes`: "delete" for a pure deletion. */
export async function ask({ title, yes, noLabel, yesLabel, ms, ...content }) {
  let dialog, timer, ticker;
  const deleting = yes === "delete";
  const answer = await foundry.applications.api.DialogV2.wait({
    window: { title: title ?? say("Claude prosi o zgodę", "Claude asks for approval"), resizable: true },
    classes: ["moinens-mcp-dialog"],
    position: { width: 720 },
    content: view({ ms, danger: deleting, ...content }),
    buttons: [
      { action: "yes", label: yesLabel ?? (deleting ? say("Usuń", "Delete") : say("Zatwierdź", "Approve")), icon: deleting ? "fa-solid fa-trash" : "fa-solid fa-check", class: content.danger || deleting ? "mm-yes mm-yes-danger" : "mm-yes" },
      { action: "no", label: noLabel ?? say("Odmów", "Refuse"), icon: "fa-solid fa-xmark", default: true, class: "mm-no" },
    ],
    rejectClose: false,
    render: (_event, app) => {
      dialog = app;
      // who asks and the time limit stand beside the buttons
      const foot = app?.element?.querySelector(".mm-foot");
      if (foot) app.element.querySelector(".form-footer")?.prepend(foot);
      if (timer === undefined) {
        timer = setTimeout(() => dialog.close(), ms);
        // the time left counts down where the limit is written, so nobody finds the window gone without warning
        const end = Date.now() + ms;
        ticker = setInterval(() => {
          const left = app?.element?.querySelector(".mm-left");
          const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
          if (left) left.textContent = say(`odmowa za ${s} s`, `no in ${s} s`);
        }, 1000);
      }
    },
  });
  clearTimeout(timer);
  clearInterval(ticker);
  return answer === "yes";
}
