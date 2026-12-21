// Links that RUN a macro when clicked: one detector for chat, journals and the bridge; in documents only with the
// macros area on, a macro that exists and the Gamemaster's confirmation (its dialog lists them apart).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { setup } from "./harness.mjs";
import { macroLinks, newMacroLinks, findMacro, macroPlayers } from "../../scripts/macro-links.mjs";
import { checkRich } from "../../scripts/chat-rich.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import * as view from "../../scripts/dialog-view.mjs";
import { JOURNAL_HELP } from "../src/help-tools.mjs";
import { DOCUMENT_TOOLS } from "../src/documents-tools.mjs";

const MID = "zzMacroLinkTst01";
const OTHER = "zzMacroLinkTst02";

/* ---------- the detector ---------- */

test("every form a click runs as a macro is found; other links are not", () => {
  const packType = (id) => ({ "world.mac": "Macro", "on.things": "Item" })[id];
  const found = (text) => macroLinks(text, packType).map((l) => [l.label ?? null, l.uuid ?? null, l.name ?? null]);
  assert.deepEqual(found(`@UUID[Macro.${MID}]{▶ Go}`), [["▶ Go", `Macro.${MID}`, null]]);
  assert.deepEqual(found("@Macro[Zz test]{B}"), [["B", null, "Zz test"]]);
  assert.deepEqual(found(`@Macro[${MID}]`), [[null, `Macro.${MID}`, null]]);
  assert.deepEqual(found("@UUID[Compendium.world.mac.Macro.c1]{P}"), [["P", "Compendium.world.mac.Macro.c1", null]]);
  assert.deepEqual(found("@Compendium[world.mac.c1]{L}"), [["L", "Compendium.world.mac.Macro.c1", "c1"]]);
  assert.deepEqual(found("@UUID[Compendium.world.mac.abcdefghij123456]"), [[null, "Compendium.world.mac.Macro.abcdefghij123456", null]]);
  assert.deepEqual(found(`<a class="content-link" data-link data-uuid="Macro.${MID}">D</a>`), [["(HTML link)", `Macro.${MID}`, null]]);
  assert.deepEqual(found(`<document-embed uuid='Macro.${MID}'></document-embed>`).length, 1);
  assert.deepEqual(found(`@Embed[Macro.${MID} inline]`).length, 1);
  // entities and Markdown escapes are read as the browser and the converter read them
  assert.equal(found(`&#64;UUID&lsqb;Macro.${MID}&rsqb;{x}`).length, 1);
  assert.equal(found(`&commat;Macro[Zz test]`).length, 1);
  assert.equal(found(`@Macro\\[Zz test\\]`).length, 1);
  assert.equal(found(`<a data-link data-uuid="Macro&#46;${MID}">x</a>`).length, 1);
  // not macros: other documents, a typed reference into an item pack, an old-form reference into an item pack
  assert.deepEqual(found("@UUID[Actor.a1]{A} @UUID[Compendium.on.things.Item.c1] @Compendium[on.things.c1] @UUID[JournalEntry.j1.JournalEntryPage.p1#x] <a href=\"x\">y</a>"), []);
  // an unknown pack: a typed Macro reference counts, an old-form one is marked
  assert.deepEqual(found("@UUID[Compendium.gone.pack.Macro.q]").length, 1);
  assert.equal(macroLinks("@UUID[Compendium.gone.pack.q]")[0].unknownPack, true);
});

test("new links only: links already stored (same macro, same label) are not new, a new label is; copies and restores are not new; names resolve uniquely", () => {
  const macros = [{ _id: MID, name: "Zz test", type: "chat", ownership: { default: 0, p1: 1 } }, { _id: OTHER, name: "Twin" }, { _id: "zzMacroLinkTst03", name: "Twin" }];
  const users = [{ id: "gm", name: "GM", role: 4 }, { id: "p1", name: "Ala", role: 1 }, { id: "p2", name: "Olek", role: 1 }];
  const stored = { _id: "j", pages: [{ _id: "p", text: { content: `@UUID[Macro.${MID}]{old}` } }] };
  const resolve = (l) => { const m = findMacro(macros, l); return typeof m === "string" ? m : { name: m.name, players: macroPlayers(users, m.ownership) }; };
  const ops = [
    { action: "update", type: "JournalEntryPage", id: "p", parent: { type: "JournalEntry", id: "j" }, data: { text: { content: `@UUID[Macro.${MID}]{old} @UUID[Macro.${MID}]{again}` } } },
    { action: "create", type: "JournalEntryPage", id: "q", parent: { type: "JournalEntry", id: "j" }, data: { text: { content: "@Macro[Twin]{t} @Macro[Nope]{n}" } } },
    { action: "create", type: "Actor", id: "a", from: "Compendium.x.y.Actor.z", data: { name: `@UUID[Macro.${MID}]` } },
    { action: "update", type: "JournalEntry", id: "j", restore: true, data: { pages: [{ text: { content: `@UUID[Macro.${OTHER}]` } }] } },
  ];
  const out = newMacroLinks(ops, { stored: (op) => ((op.parent?.id ?? op.id) === "j" ? stored : null), resolve });
  assert.deepEqual(out.map((o) => [o.label, o.macro?.name ?? o.problem]), [
    ["again", "Zz test"], // the stored link to the same macro is labelled "old": a new label is a new button
    ["t", 'several macros are named "Twin": link one by id, @UUID[Macro.<id>]'],
    ["n", 'no macro named "Nope" in this world'],
  ]);
  assert.deepEqual(macroPlayers(users, macros[0].ownership), ["Ala"]);
  assert.deepEqual(macroPlayers(users, { default: 1 }), ["Ala", "Olek"]);
});

test("chat keeps refusing every macro link, also one written with entities", () => {
  for (const html of [`<p>@UUID[Macro.${MID}]{x}</p>`, `<p>&#64;UUID[Macro.${MID}]{x}</p>`, "<p>&commat;Macro[Zz]</p>", "<p>@UUID[Compendium.a.b.Macro.c]</p>"]) {
    assert.throws(() => checkRich(html), /macro|not allowed/, html);
  }
  assert.throws(() => checkRich("<p>&#64;Compendium[world.macros.abc]</p>"), /macro/);
  assert.ok(checkRich("<p>@UUID[Actor.a1]{A} and @UUID[Compendium.on.things.Item.c1]</p>").links.length === 2);
});

/* ---------- through the tools, with the real engine ---------- */

async function start(t, { macros = true, gm = true } = {}) {
  const made = await setup();
  t.after(() => { made.world.close(); rmSync(made.dir, { recursive: true, force: true }); });
  for (const m of [{ _id: MID, name: "Zz test", type: "chat", command: "zz", ownership: { default: 0 } }, { _id: OTHER, name: "Zz script", type: "script", command: "1", ownership: { default: 1 } }]) {
    made.world.docs.get("Macro").set(m._id, m);
  }
  made.world.packs.set("world.mac", { id: "world.mac", type: "Macro", label: "Mac", index: new Map([["c1", { _id: "c1", name: "Packed", type: "script" }]]), folders: [] });
  if (macros) made.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({ macros: true }) });
  made.socket().gmTab = gm;
  made.asked = 0;
  made.socket().onConfirm = () => { made.asked++; };
  return made;
}
const page = (state, journal, name) => state.journal.find((j) => j.name === journal || j._id === journal).pages.find((p) => p.name === name).text;

test("journal_create: a macro link needs the macros area, an existing macro and the Gamemaster's confirmation", async (t) => {
  const off = await start(t, { macros: false });
  const refused = await off.call("journal_create", { name: "Btn", pages: [{ name: "P", content: `<p>@UUID[Macro.${MID}]{▶ Go}</p>` }] });
  assert.match(refused.error, /needs the "macros" area.*switched off changes in this area: macros.*"▶ Go" -> Zz test/);
  assert.match((await off.call("journal_create", { name: "Btn", pages: [{ name: "P", content: `<p>@UUID[Macro.${MID}]{x}</p>` }], dryRun: true })).error, /macros/);
  assert.equal(off.state.journal.filter((j) => j.name === "Btn").length, 0);

  const noTab = await start(t, { gm: false });
  assert.match((await noTab.call("journal_create", { name: "Btn", pages: [{ name: "P", content: `@UUID[Macro.${MID}]{x}` }] })).error, /confirmed by a Gamemaster/);

  const h = await start(t);
  const { call } = h;
  for (const bad of ["@UUID[Macro.zzzzzzzzzzzzzzzz]{x}", "@Macro[Nope]{x}", "@UUID[Compendium.world.mac.Macro.zz]{x}", "@UUID[Compendium.none.pack.Macro.zz]"]) {
    assert.match((await call("journal_create", { name: "Bad", pages: [{ name: "P", content: bad }], dryRun: true })).error, /must name a macro that exists/, bad);
  }
  const dry = await call("journal_create", { name: "Btn", default: "none", pages: [{ name: "P", content: `<p>@UUID[Macro.${MID}]{▶ Go}</p>` }], dryRun: true });
  assert.equal(dry.gamemasterAsked, true);
  assert.deepEqual(dry.macroLinks, [{ label: "▶ Go", macro: "Zz test", uuid: `Macro.${MID}`, type: "chat", players: [] }]);
  const out = await call("journal_create", { name: "Btn", pages: [{ name: "P", content: `<p>@UUID[Macro.${MID}]{▶ Go}</p><p>@UUID[Compendium.world.mac.Macro.c1]{Pack}</p>` }] });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(h.asked, 1, "confirmed although no player sees the journal");
  assert.deepEqual(out.macroLinks.map((l) => [l.label, l.macro, l.players]), [["▶ Go", "Zz test", []], ["Pack", "Packed", "as the compendium's permissions allow"]]);
  assert.match(out.macroLinkNote, /permissions of whoever clicks/);
});

test("the macro placeholder: @UUID[macro:<name or id>] becomes the macro's uuid; an unknown one is refused", async (t) => {
  const { call, state } = await start(t);
  const out = await call("journal_create", { name: "Ph", pages: [{ name: "P", content: "<p>@UUID[macro:zz TEST]{▶ A} @UUID[macro:Zz script]{▶ B}</p>" }] });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(page(state, "Ph", "P").content, `<p>@UUID[Macro.${MID}]{▶ A} @UUID[Macro.${OTHER}]{▶ B}</p>`);
  assert.deepEqual(out.macroLinks.map((l) => [l.macro, l.type]), [["Zz test", "chat"], ["Zz script", "script"]]);
  assert.match((await call("journal_create", { name: "Ph2", pages: [{ name: "P", content: "@UUID[macro:Nope]{x}" }] })).error, /@UUID\[macro:Nope\]: no macro named "Nope".*macro_list/);
  // the page placeholder cannot make one: it only ever writes a page's uuid
  const p = await call("journal_create", { name: "Ph3", pages: [{ name: "Macro", content: "@UUID[page:Macro]{x}" }] });
  assert.ok(p.ok && !p.macroLinks, JSON.stringify(p));
});

test("journal_update: every way of writing text is checked; links already there are not asked again; undo restores freely", async (t) => {
  const made = await start(t);
  const { call, state } = made;
  const link = `@UUID[Macro.${MID}]{▶ Go}`;
  const edits = [
    { editPages: [{ page: "Later", append: `<p>${link}</p>` }] },
    { editPages: [{ page: "Later", prepend: `<p>${link}</p>` }] },
    { editPages: [{ page: "Later", content: `<p>${link}</p>` }] },
    { editPages: [{ page: "Later", find: "Docks", replace: `Docks ${link}` }] },
    { editPages: [{ page: "Later", insert: { text: link, after: "Docks" } }] },
    { editPages: [{ page: "Later", markdown: `# T\n\n${link}` }] },
    { addPages: [{ name: "New", content: `<a data-link data-uuid="Macro.${MID}">x</a>` }] },
    { addPages: [{ name: "Md", format: "markdown", content: "@Macro\\[Zz test\\]{x}" }] },
  ];
  for (const edit of edits) {
    const dry = await call("journal_update", { journal: "j1", ...edit, dryRun: true });
    assert.equal(dry.macroLinks?.length, 1, `${JSON.stringify(edit)} ${JSON.stringify(dry)}`);
    assert.equal(dry.gamemasterAsked, true);
  }
  const first = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: `<p>${link}</p>` }] });
  assert.ok(first.ok);
  const asked = made.asked;
  const again = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: "<p>more</p>" }] });
  assert.ok(again.ok && !again.macroLinks, JSON.stringify(again));
  assert.equal(made.asked, asked, "an append beside a link that is already there is not a new macro link");
  // remove it, switch the area off, undo: the restore puts back what was stored, no new link
  const removed = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", find: link, replace: "" }] });
  assert.ok(removed.ok);
  state.settings.find((s) => s.key === "moinens-mcp.areas").value = JSON.stringify({});
  const undone = await call("undo", { id: removed.undoId });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.ok(page(state, "j1", "Later").content.includes(link));
});

test("other document text (doc_* routes, bulk) obeys the same rule: the engine checks every write", async (t) => {
  const { world } = await start(t, { macros: false });
  const op = { action: "create", type: "Item", id: "tttttttttttttttt", parent: null, data: { name: "T", type: "gear", system: { description: `<p>@UUID[Macro.${MID}]{x}</p>` } } };
  await assert.rejects(world.writer.run({ tool: "doc_create", ops: [op] }), /switched off changes in this area: macros/);
  await assert.rejects(world.writer.run({ tool: "bulk_update", ops: [{ ...op, data: { name: "T", type: "gear", system: { description: "@Macro[Nope]" } } }] }), /must name a macro that exists/);
  assert.ok(DOCUMENT_TOOLS.some((x) => x.name === "doc_create"));
});

/* ---------- the bridge: its own check and the dialog section ---------- */

const GM = { id: "u1", name: "MCP", role: 3 };
let settings, journal, shown;
beforeEach(() => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: { macros: true } };
  journal = new Map();
  shown = null;
  class Doc {
    constructor(data) { Object.assign(this, data); }
    toObject() { return structuredClone({ ...this }); }
    static async create(data) { journal.set(data._id, new Doc(data)); return data; }
  }
  const macros = [{ _id: MID, name: "Zz test", type: "chat", ownership: { default: 0, p1: 1 } }].map((m) => ({ ...m, toObject: () => m }));
  globalThis.getDocumentClass = () => Doc;
  globalThis.foundry = {
    utils: { deepClone: structuredClone, escapeHTML: (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), mergeObject: (a, b) => ({ ...a, ...b }), getProperty: () => undefined },
    applications: { instances: new Map(), api: { DialogV2: { wait: async ({ content }) => { shown = content; return "yes"; } } } },
  };
  globalThis.game = {
    user: { isGM: true }, i18n: { lang: "en", localize: (k) => k, has: () => false },
    users: [{ id: "u1", name: "MCP", role: 3, isGM: true }, { id: "p1", name: "Ala", role: 1, isGM: false }],
    journal, folders: new Map(), packs: new Map(),
    macros: { contents: macros, get: (id) => macros.find((m) => m._id === id) },
    settings: { get: (_m, k) => settings[k] },
  };
});
const bridge = () => createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
const create = (requestId, kind, content) => ({
  kind, requestId, confirmMs: 1000,
  ops: [{ action: "create", type: "JournalEntry", id: "jjjjjjjjjjjjjjjj", data: { name: "Btn", pages: [{ _id: "pppppppppppppppp", name: "P", type: "text", text: { format: 1, content } }] } }],
});

test("bridge: the dialog lists the macro links apart; a write with one is never done unconfirmed", async () => {
  const call = bridge();
  const content = `<p>@UUID[Macro.${MID}]{▶ <b>Go</b>}</p>`;
  await assert.rejects(call(create("r1", "write", content), { user: GM }), /not confirmed/);
  assert.equal(journal.size, 0);
  assert.deepEqual(await call(create("r2", "confirm", content), { user: GM }), { confirmed: true });
  assert.match(shown, /Links that RUN a macro when clicked/);
  assert.match(shown, /▶ &lt;b&gt;Go&lt;\/b&gt;.*macro <strong>Zz test<\/strong> <small>\(chat; can run it: Ala\)/);
  assert.match(shown, /macro_get/);
  assert.doesNotMatch(shown, /<b>Go/);
  await call(create("r2", "write", content), { user: GM });
  assert.equal(journal.size, 1);
});

test("bridge: macros area off or a missing macro refuse before any dialog", async () => {
  const call = bridge();
  settings.areas = {};
  await assert.rejects(call(create("r1", "confirm", `@UUID[Macro.${MID}]{x}`), { user: GM }), /switched off changes in this area: macros/);
  settings.areas = { macros: true };
  await assert.rejects(call(create("r2", "confirm", "@Macro[Nope]{x}"), { user: GM }), /must name a macro that exists/);
  assert.equal(shown, null);
});

test("dialog section: only GMs when no player may run it, compendium permissions otherwise", () => {
  const html = view.macroLinks([{ label: "a", macro: { name: "M", type: "script", players: [] } }, { label: "b", macro: { name: "P", type: "script", players: null } }]);
  assert.match(html, /only GMs \(players are refused\)/);
  assert.match(html, /as the compendium allows/);
  assert.match(html, /\(script; can run it/);
  assert.doesNotMatch(view.macroLinks([{ label: "c", macro: { name: "P", players: null } }]), /\?|undefined/);
  assert.equal(view.macroLinks([]), "");
});

test("field_help journal explains the macro button", () => {
  for (const word of ["@UUID[Macro.<id>]{▶", "@UUID[macro:<name or id>]", '"macros" area', "clicker", "confirms", "macro_get"]) assert.ok(JOURNAL_HELP.includes(word), word);
});
