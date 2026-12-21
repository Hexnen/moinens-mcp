// The rule for text a change adds to the world (active markup refused; a link that RUNS a macro when clicked needs the
// macros area, an existing macro and the Gamemaster's confirmation) on every route: the contract of which change
// tools take which route, Writer.act (every extension request), the bridge's own re-check, imports and restores.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync, readFileSync } from "node:fs";
import { setup } from "./harness.mjs";
import { installed, make, ACTOR } from "./batchA1-fake.mjs";
import { callTool, ALL_TOOLS } from "../src/server.mjs";
import { CHECKED, EXEMPT, NO_TARGETS } from "../src/macro-link-routes.mjs";
import { WRITES } from "../src/stale-check.mjs";
import { contentReport } from "../src/transfer/push.mjs";
import { UNSCANNED, scanContent, resolveLinks, newMacroLinks, linkedResult } from "../../scripts/macro-links.mjs";
import { createBridge } from "../../scripts/bridge.mjs";
import { LINKS_IN_HANDLER_DIALOG } from "../../scripts/content-check.mjs";
import * as placeables from "../../scripts/placeables.mjs";

const MID = "zzMacroRouteTst1";
const LINK = `@UUID[Macro.${MID}]{▶ Alarm}`;

/* ---------- contract: every change tool is on a checked route or exempt with a reason ---------- */

function minimal(schema) {
  if (schema.enum) return schema.enum[0];
  const type = [schema.type].flat()[0];
  if (type === "string") return "x";
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  if (type === "boolean") return false;
  if (type === "array") return [];
  if (type === "object" || schema.properties) return Object.fromEntries((schema.required ?? []).map((k) => [k, minimal(schema.properties?.[k] ?? {})]));
  return "x";
}

test("contract: every change tool takes a checked route (Writer.run / Writer.act) or is exempt with a reason", async () => {
  const writes = ALL_TOOLS.filter((t) => t.write).map((t) => t.name);
  for (const name of writes) {
    assert.ok(!!CHECKED[name] !== !!EXEMPT[name], `${name}: in exactly one of CHECKED and EXEMPT (server/src/macro-link-routes.mjs)`);
    if (EXEMPT[name]) assert.ok(EXEMPT[name].length > 20, `${name}: a reason`);
    if (CHECKED[name]) assert.match(CHECKED[name], /^(run|act|run, act)$/, name);
  }
  for (const name of [...Object.keys(CHECKED), ...Object.keys(EXEMPT)]) assert.ok(writes.includes(name), `${name} is a change tool`);
  // what the tools really reach with the smallest arguments: a route not declared, or an exempt tool on a route, fails
  const h = await setup();
  const w = h.world.writer;
  const wrong = [];
  for (const t of ALL_TOOLS.filter((x) => x.write && !/^(files|world)_/.test(x.name))) {
    const hit = new Set();
    w.act = async () => { hit.add("act"); return { ok: true }; };
    w.run = async () => { hit.add("run"); return { ok: true }; };
    w.configure = async () => ({ ok: true });
    w.undo = async () => ({ ok: true });
    w.ask = async () => ({ actions: [], messages: [] });
    try { await t.run(h.world, minimal(t.input)); } catch { /* refusals of made-up arguments */ }
    for (const route of hit) if (!(CHECKED[t.name] ?? "").includes(route)) wrong.push(`${t.name} reached Writer.${route}`);
  }
  assert.deepEqual(wrong, []);
  rmSync(h.dir, { recursive: true, force: true });
});

test("contract: the kinds left to their own rules are real bridge requests, each with a reason", async () => {
  globalThis.game ??= {};
  const bridge = readFileSync(new URL("../../scripts/bridge.mjs", import.meta.url), "utf8");
  const imports = Object.fromEntries([...bridge.matchAll(/import \* as (\w+) from "\.\/([\w-]+\.mjs)"/g)].map((m) => [m[1], m[2]]));
  const kinds = new Set();
  for (const n of bridge.match(/const EXTENSIONS = \[(.*?)\]/)[1].split(",").map((s) => s.trim())) {
    for (const k of Object.keys((await import(`../../scripts/${imports[n]}`)).writes ?? {})) kinds.add(k);
  }
  for (const [kind, why] of Object.entries(UNSCANNED)) {
    assert.ok(kinds.has(kind), `${kind} is a bridge write`);
    assert.ok(why.length > 20, `${kind}: a reason`);
  }
  // the one choke point in the bridge: every extension request passes requestLinks before its handler
  assert.match(bridge, /run \?\? \(\(\) => extensionWrite\(data, user, deadline, extra\)\)/);
  assert.match(bridge, /async function extensionWrite\(data, user, deadline, handler\) \{\s*editsOn\(\);\s*const links = await requestLinks\(data\);/);
  // the kinds whose own dialog takes the links section are real bridge writes
  for (const kind of LINKS_IN_HANDLER_DIALOG) assert.ok(kinds.has(kind), `${kind} is a bridge write`);
});

test("contract: every Writer.act tool either names the documents it edits (stale-check WRITES) or is in NO_TARGETS with a reason", () => {
  for (const [name, route] of Object.entries(CHECKED)) {
    if (!route.includes("act")) continue;
    assert.ok(!!WRITES[name] !== !!NO_TARGETS[name], `${name}: in exactly one of stale-check WRITES and NO_TARGETS (server/src/macro-link-routes.mjs)`);
    if (NO_TARGETS[name]) assert.ok(NO_TARGETS[name].length > 20, `${name}: a reason`);
  }
  for (const name of Object.keys(NO_TARGETS)) assert.match(CHECKED[name] ?? "", /act/, `${name} is a Writer.act tool`);
});

/* ---------- the shared pieces ---------- */

test("scanContent: the first active markup names the document; links carry where they are; restores and world copies are not new", () => {
  const found = scanContent([{ type: "Actor", name: "Thug", data: { system: { bio: `<p>${LINK}</p>` } } }, { type: "Item", name: "Sword", data: { system: { d: "@Macro[Zz]{x}" } } }]);
  assert.equal(found.active, null);
  assert.deepEqual(found.links.map((l) => [l.in, l.label]), [['Actor "Thug"', "▶ Alarm"], ['Item "Sword"', "x"]]);
  const bad = scanContent([{ type: "JournalEntry", name: "Note", data: { pages: [{ text: { content: '<img src="a.webp" onerror="alert(1)">' } }] } }]);
  assert.deepEqual(bad.active, { type: "JournalEntry", name: "Note", what: "an event handler attribute" });
  const resolved = resolveLinks([...found.links, found.links[0]], (l) => (l.uuid ? { name: "Alarm", uuid: l.uuid, players: [] } : "no macro named \"Zz\" in this world"));
  assert.deepEqual(resolved.map((r) => r.macro?.name ?? r.problem), ["Alarm", 'no macro named "Zz" in this world']);
  assert.equal(linkedResult(resolved.slice(0, 1)).macroLinks[0].in, 'Actor "Thug"');
  // a compendium entry read in by the bridge is new; a restore and a world copy are not
  const op = { action: "create", type: "Actor", id: "a", restore: true, data: { name: LINK } };
  const resolve = () => ({ name: "Alarm" });
  assert.equal(newMacroLinks([op], { stored: () => null, resolve }).length, 0);
  assert.equal(newMacroLinks([{ ...op, imported: "Compendium.p.q.Actor.z" }], { stored: () => null, resolve }).length, 1);
});

/* ---------- the server: Writer.act checks every extension request ---------- */

async function server(t, { macros = true } = {}) {
  const h = await setup();
  t.after(() => { h.world.close(); rmSync(h.dir, { recursive: true, force: true }); });
  h.world.docs.get("Macro").set(MID, { _id: MID, name: "Alarm", type: "script", command: "1", ownership: { default: 0 } });
  h.world.docs.get("Scene").set("sceneRouteAAAAAA", { _id: "sceneRouteAAAAAA", name: "Docks", notes: [], tokens: [] });
  if (macros) h.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({ macros: true }) });
  h.socket().gmTab = true;
  h.sent = [];
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    h.sent.push(data);
    return data.dryRun ? { preview: true, gamemasterAsked: false } : { result: { done: true }, undo: { kind: "scene_place_restore", scene: data.scene, notes: [{ text: LINK }], confirm: true } };
  };
  h.tool = async (name, args) => {
    const r = await callTool(h.world, ALL_TOOLS.find((x) => x.name === name), args);
    return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
  };
  return h;
}

test("Writer.act: a scene note with a macro link needs the area and an existing macro, is confirmed and reported", async (t) => {
  const note = (text, more = {}) => ({ scene: "Docks", type: "note", objects: [{ square: [1, 1], text }], ...more });
  const off = await server(t, { macros: false });
  assert.match((await off.tool("scene_add", note(LINK))).error, /needs the "macros" area.*"▶ Alarm" -> Alarm/);
  assert.match((await off.tool("scene_add", note(LINK, { dryRun: true }))).error, /macros/);
  assert.equal(off.sent.length, 0, "refused before the bridge is asked");

  const h = await server(t);
  assert.match((await h.tool("scene_add", note("@Macro[Nope]{x}"))).error, /must name a macro that exists: @Macro\[Nope\]\{x\}: no macro named "Nope"/);
  assert.match((await h.tool("scene_add", note('<a href="#" onclick="x()">go</a>'))).error, /scene_add: the data holds an event handler attribute: scripts and event handlers are not written/);
  const dry = await h.tool("scene_add", note(LINK, { dryRun: true }));
  assert.deepEqual([dry.gamemasterAsked, dry.macroLinks?.[0]?.macro], [true, "Alarm"]);
  const done = await h.tool("scene_add", note(LINK));
  assert.ok(done.ok, JSON.stringify(done));
  assert.deepEqual(done.macroLinks.map((l) => [l.label, l.macro, l.players]), [["▶ Alarm", "Alarm", []]]);
  const sent = h.sent.at(-1);
  assert.equal(sent.restores, false);
  assert.ok(sent.confirmMs > 0, "sent as a confirmed request (the bridge asks)");
  // the tool's arguments cannot pose as a restore
  await h.tool("combat_turn", { action: "next", restores: true }).catch(() => {});
  for (const s of h.sent) assert.equal(s.restores, false);

  // undo restores what was there, also with the area switched off since: nothing new is written
  h.state.settings.find((s) => s.key === "moinens-mcp.areas").value = JSON.stringify({});
  const undone = await h.tool("undo", { id: done.undoId });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.deepEqual([h.sent.at(-1).kind, h.sent.at(-1).restores], ["scene_place_restore", true]);
});

test("Writer.act: chat and macro requests keep their own rules (not read as document text)", async (t) => {
  const h = await server(t, { macros: false });
  // chat_send: plain text is made inert in the bridge; its own check refuses a macro link in HTML
  assert.ok((await h.tool("chat_send", { text: `see ${LINK}` })).ok);
  assert.match((await h.tool("chat_send", { html: `<p>${LINK}</p>` })).error, /would run it when clicked/);
  assert.ok(Object.hasOwn(UNSCANNED, "chatSend") && Object.hasOwn(UNSCANNED, "macro_create"));
});

/* ---------- links already stored where an edit writes are not new ---------- */

const NOTE = "noteRouteAAAAAAA";
const OTHER_MID = "zzMacroRouteTst2";

/** A scene with a note that already holds LINK; the engine reads it back as Foundry stores it (world.raw). */
async function noted(t, { macros = false, readable = true } = {}) {
  const h = await server(t, { macros });
  h.world.docs.get("Macro").set(OTHER_MID, { _id: OTHER_MID, name: "Siren", type: "script", command: "2", ownership: { default: 0 } });
  const scene = { _id: "sceneRouteAAAAAA", name: "Docks", notes: [{ _id: NOTE, text: `<p>${LINK}</p>`, x: 100, y: 100 }], tokens: [] };
  h.world.docs.get("Scene").set(scene._id, scene);
  h.reads = [];
  h.world.raw = async (type, ids) => {
    h.reads.push(`${type}:${ids.join(",")}`);
    if (!readable) throw new Error("not readable now");
    return type === "Scene" && ids.includes(scene._id) ? [structuredClone(scene)] : [];
  };
  h.edit = (text, more = {}) => h.tool("scene_change", { scene: "Docks", type: "note", updates: [{ ref: NOTE, text }], ...more });
  return h;
}

test("Writer.act: re-sending a link the edited note already holds (same macro, same label) is not new: no macros area needed, nothing listed", async (t) => {
  const h = await noted(t); // the macros area is OFF: a new link would be refused
  const same = await h.edit(`<p>${LINK}</p><p>and more text</p>`);
  assert.ok(same.ok, JSON.stringify(same));
  assert.equal(same.macroLinks, undefined);
  assert.deepEqual(h.sent.at(-1).linkTargets, [`Scene.sceneRouteAAAAAA.Note.${NOTE}`], "the bridge is told where to read the stored text itself");
  assert.deepEqual(h.reads, ["Scene:sceneRouteAAAAAA"]);
  assert.equal((await h.edit(LINK, { dryRun: true })).macroLinks, undefined);
});

test("Writer.act: a link whose label or macro changed counts as new; an unreadable target or an unknown call asks (fail closed)", async (t) => {
  const off = await noted(t);
  assert.match((await off.edit(`<p>@UUID[Macro.${MID}]{▶ Alarm NOW}</p>`)).error, /needs the "macros" area.*"▶ Alarm NOW" -> Alarm/, "label changed");
  assert.match((await off.edit(`<p>@UUID[Macro.${OTHER_MID}]{▶ Alarm}</p>`)).error, /needs the "macros" area.*"▶ Alarm" -> Siren/, "macro changed");
  assert.equal(off.sent.length, 0);

  const on = await noted(t, { macros: true });
  const relabelled = await on.edit(`<p>${LINK}</p><p>@UUID[Macro.${MID}]{▶ Alarm NOW}</p>`);
  assert.ok(relabelled.ok, JSON.stringify(relabelled));
  assert.deepEqual(relabelled.macroLinks.map((l) => [l.label, l.macro]), [["▶ Alarm NOW", "Alarm"]], "only the changed one is listed");
  assert.ok(on.sent.at(-1).confirmMs > 0);

  // the stored note cannot be read: every link counts as new
  const blind = await noted(t, { readable: false });
  assert.match((await blind.edit(`<p>${LINK}</p>`)).error, /needs the "macros" area/);
  // the note is not on the scene the engine reads: new
  const gone = await noted(t);
  gone.world.raw = async () => [{ _id: "sceneRouteAAAAAA", name: "Docks", notes: [], tokens: [] }];
  assert.match((await gone.edit(`<p>${LINK}</p>`)).error, /needs the "macros" area/);
  // a request outside a tool call (no arguments that name a target): new
  const direct = await noted(t);
  await assert.rejects(direct.world.writer.act({ tool: "scene_change", title: "x", data: { kind: "scene_place_update", scene: "sceneRouteAAAAAA", type: "note", updates: [{ ref: NOTE, text: LINK }] } }), /needs the "macros" area/);
  // a tool on a route with nothing stored to compare (NO_TARGETS): new
  assert.ok(NO_TARGETS.scene_add);
  assert.match((await direct.tool("scene_add", { scene: "Docks", type: "note", objects: [{ square: [1, 1], text: LINK }] })).error, /needs the "macros" area/);
});

test("Writer.act: linkTargets are set by the server only, never taken from a tool's arguments", async (t) => {
  const h = await noted(t, { macros: true });
  await h.tool("combat_turn", { action: "next", linkTargets: [`Scene.sceneRouteAAAAAA.Note.${NOTE}`] }).catch(() => {});
  assert.ok(h.sent.length);
  for (const s of h.sent) assert.deepEqual(s.linkTargets, []);
});

/* ---------- compendium sources inside an entry (Compendium.p.q.Actor.a.Item.i) are read in ---------- */

test("Writer.run: an item inside a compendium actor is read in and checked; one that cannot be read is refused with a clear message", async (t) => {
  const h = await server(t, { macros: false });
  h.world.docs.get("Actor").set("actorRouteAAAAAA", { _id: "actorRouteAAAAAA", name: "Hero", type: "character", items: [] });
  h.world.packs.set("p.heroes", { id: "p.heroes", type: "Actor", label: "Heroes", index: new Map([["a1", { _id: "a1", name: "Villain" }]]), folders: [] });
  const entry = { _id: "a1", name: "Villain", type: "npc", items: [
    { _id: "i1", name: "Trap", type: "gear", system: { description: `<p>${LINK}</p>` } },
    { _id: "i2", name: "Bomb", type: "gear", system: { description: "<img src=x onerror=alert(1)>" } },
  ] };
  h.world.packDocument = async (pack, id) => (pack === "p.heroes" && id === "a1" ? structuredClone(entry) : null);
  const add = (from, more = {}) => h.tool("actor_items", { actor: "Hero", add: [{ from }], ...more });
  assert.match((await add("Compendium.p.heroes.Actor.a1.Item.i1")).error, /needs the "macros" area.*"▶ Alarm" -> Alarm/);
  assert.match((await add("Compendium.p.heroes.Actor.a1.Item.i2")).error, /Item "Bomb" from Compendium\.p\.heroes\.Actor\.a1\.Item\.i2: the data holds an event handler attribute/);
  for (const bad of ["Compendium.p.heroes.Actor.a1.Item.nope", "Compendium.p.heroes.Actor.zz.Item.i1", "Compendium.p.heroes.Actor.a1.Item", "Compendium.p.gone.Actor.a1.Item.i1", "Compendium.p.heroes.Item.a1.Item.i1"]) {
    assert.match((await add(bad)).error, /cannot be read: no such document in a compendium of this world/, bad);
  }
  h.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify({ macros: true }) });
  const query = h.world.query;
  h.world.query = async (user, name, data, timeout) => (data.kind === "write" && data.dryRun ? { ops: data.ops } : query(user, name, data, timeout));
  const dry = await add("Compendium.p.heroes.Actor.a1.Item.i1", { dryRun: true });
  assert.deepEqual([dry.gamemasterAsked, dry.macroLinks?.map((l) => [l.label, l.macro, l.in])], [true, [["▶ Alarm", "Alarm", undefined]]], JSON.stringify(dry));
});

/* ---------- the bridge: the same check again, and its own dialog ---------- */

const GM = { id: "u1", name: "MCP", role: 3 };
const BASE = globalThis.foundry ?? {}; // Foundry's own classes, loaded by batchA1-fake.mjs where installed
let settings, shown;
beforeEach(() => {
  settings = { allowEdits: true, allowedAccounts: "MCP", areas: { macros: true } };
  shown = [];
  const macros = [{ _id: MID, name: "Alarm", type: "script", ownership: { default: 0, p1: 1 } }].map((m) => ({ ...m, toObject: () => m }));
  globalThis.foundry = {
    ...BASE,
    utils: { ...BASE.utils, deepClone: structuredClone, escapeHTML: (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") },
    applications: { instances: new Map(), api: { DialogV2: { wait: async ({ content }) => { shown.push(content); return "yes"; } } } },
  };
  globalThis.game = {
    user: { isGM: true }, i18n: { lang: "en", localize: (k) => k, has: () => false },
    users: [{ id: "u1", name: "MCP", role: 3, isGM: true }, { id: "p1", name: "Ala", role: 1, isGM: false }],
    packs: new Map(), scenes: new Map(), folders: new Map(), journal: new Map(),
    macros: { contents: macros, get: (id) => macros.find((m) => m._id === id) },
    settings: { get: (_m, k) => settings[k] },
  };
});
const bridge = () => createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
const place = (requestId, text, more = {}) => ({ kind: "scene_place_create", requestId, confirmMs: 1000, scene: "none", type: "note", objects: [{ square: [1, 1], text }], restores: false, ...more });

test("bridge: a kind whose handler is not known to ask first gets its own links dialog before the handler runs", async () => {
  const call = bridge();
  assert.ok(!LINKS_IN_HANDLER_DIALOG.has("scene_place_delete"));
  // the handler then fails on the empty test world: the dialog came first
  await assert.rejects(call(place("r1", `<p>${LINK}</p>`, { kind: "scene_place_delete" }), { user: GM }), /scene/);
  assert.equal(shown.length, 1);
  assert.match(shown[0], /Links that RUN a macro when clicked/);
  assert.match(shown[0], /▶ Alarm.*macro <strong>Alarm<\/strong>.*can run it: Ala/);
  assert.match(shown[0], /objects\.0\.text/);
  assert.doesNotMatch(shown[0], /scene_place_delete &quot;&quot;|scene_place_delete ""/, "a request's own text names no document");
  // a dry run asks nothing
  shown.length = 0;
  await assert.rejects(call(place("r2", LINK, { dryRun: true, kind: "scene_place_delete" }), { user: GM }), /scene/);
  assert.equal(shown.length, 0);
  // not confirmed: nothing runs
  globalThis.foundry.applications.api.DialogV2.wait = async () => "no";
  await assert.rejects(call(place("r3", LINK, { kind: "scene_place_delete" }), { user: GM }), /not confirmed by the Gamemaster/);
});

/* ---------- one dialog: the links section goes into the handler's own dialog ---------- */

/** Runs `fn` with a fake handler in place of scene_place_create (a kind in LINKS_IN_HANDLER_DIALOG) or of
 *  scene_place_delete (not in it). `written` lists the requests the handler wrote. */
async function withHandler(kind, handler, fn) {
  const real = placeables.writes[kind];
  placeables.writes[kind] = handler;
  try { return await fn(); } finally { placeables.writes[kind] = real; }
}
const answers = (...list) => { globalThis.foundry.applications.api.DialogV2.wait = async ({ content }) => { shown.push(content); return list.shift() ?? "no"; }; };
const section = (html) => (html.match(/Links that RUN a macro when clicked/g) ?? []).length;

test("bridge: a handler that asks gets the links section in its own dialog: one window; refused there, nothing is written", async () => {
  const written = [];
  const asking = async (data, ctx) => {
    if (!await ctx.confirm("Claude wants to change what is on the scene", ['<li class="mm-field">a note</li>'])) throw new Error("the change was not confirmed by the Gamemaster");
    ctx.inTime();
    written.push(data.requestId);
    return { result: { done: true }, undo: null };
  };
  await withHandler("scene_place_create", asking, async () => {
    answers("yes");
    const out = await bridge()(place("one", `<p>${LINK}</p>`), { user: GM });
    assert.deepEqual(out.result, { done: true });
    assert.equal(shown.length, 1, "one dialog");
    assert.equal(section(shown[0]), 1);
    assert.match(shown[0], /a note/);
    assert.deepEqual(written, ["one"]);
    // refused in the handler's dialog: nothing written, no second dialog
    shown.length = 0;
    answers("no");
    await assert.rejects(bridge()(place("two", LINK), { user: GM }), /not confirmed/);
    assert.equal(shown.length, 1);
    assert.deepEqual(written, ["one"]);
    // without macro links the handler's dialog has no section
    shown.length = 0;
    answers("yes");
    await bridge()(place("three", "plain text"), { user: GM });
    assert.equal(section(shown[0]), 0);
  });
});

test("bridge: a handler that skips its own dialog never writes a link unconfirmed: it stops at inTime, the links dialog comes, then it runs", async () => {
  const written = [];
  let runs = 0;
  const silent = async (data, ctx) => {
    runs++;
    ctx.inTime(); // what every handler of LINKS_IN_HANDLER_DIALOG passes before writing
    written.push(data.requestId);
    return { result: { done: true }, undo: null };
  };
  await withHandler("scene_place_create", silent, async () => {
    answers("no");
    await assert.rejects(bridge()(place("s1", LINK), { user: GM }), /not confirmed by the Gamemaster/);
    assert.deepEqual([written, shown.length, section(shown[0])], [[], 1, 1], "refused: nothing written");
    shown.length = 0;
    runs = 0;
    answers("yes");
    await bridge()(place("s2", LINK), { user: GM });
    assert.deepEqual([written, shown.length, runs], [["s2"], 1, 2], "written once, after the one links dialog");
    // no links: no dialog, one run
    shown.length = 0;
    runs = 0;
    await bridge()(place("s3", "plain"), { user: GM });
    assert.deepEqual([written.at(-1), shown.length, runs], ["s3", 0, 1]);
  });
  // a handler outside the list that writes without asking or passing inTime: the links dialog comes before it runs
  const rogue = async (data) => { written.push(data.requestId); return { result: {}, undo: null }; };
  await withHandler("scene_place_delete", rogue, async () => {
    shown.length = 0;
    answers("no");
    await assert.rejects(bridge()(place("r1", LINK, { kind: "scene_place_delete" }), { user: GM }), /not confirmed/);
    assert.ok(!written.includes("r1"));
    answers("yes");
    await bridge()(place("r2", LINK, { kind: "scene_place_delete" }), { user: GM });
    assert.ok(written.includes("r2"));
  });
});

/** A world compendium with one Item entry, enough for the real pack_update handler (scripts/packs.mjs). */
function gearPack() {
  const merge = (to, from) => {
    for (const [k, v] of Object.entries(from)) to[k] = v && typeof v === "object" && !Array.isArray(v) ? merge(to[k] ?? {}, v) : v;
    return to;
  };
  class Entry {
    constructor(src) { this.src = src; }
    get id() { return this.src._id; }
    get name() { return this.src.name; }
    get type() { return this.src.type; }
    get img() { return this.src.img; }
    toObject() { return structuredClone(this.src); }
    clone() { return new Entry(structuredClone(this.src)); }
    updateSource(data) { merge(this.src, structuredClone(data)); }
  }
  const store = new Map([["entryRouteAAAAAA", { _id: "entryRouteAAAAAA", name: "Rope", type: "gear", img: "rope.webp", system: { description: "old" } }]]);
  const written = [];
  const pack = {
    collection: "world.gear", documentName: "Item", locked: false, ownership: { PLAYER: "NONE", ASSISTANT: "OWNER" }, folders: [],
    metadata: { name: "gear", label: "Gear", packageType: "world", packageName: "w" },
    getDocuments: async ({ _id__in } = {}) => [...store.values()].filter((d) => !_id__in || _id__in.includes(d._id)).map((d) => new Entry(structuredClone(d))),
  };
  globalThis.game.packs = new Map([[pack.collection, pack]]);
  globalThis.foundry.utils.getProperty = (o, path) => path.split(".").reduce((x, k) => x?.[k], o);
  const saved = { CONFIG: globalThis.CONFIG, getDocumentClass: globalThis.getDocumentClass };
  globalThis.CONFIG = { ...saved.CONFIG, Item: { ...saved.CONFIG?.Item, dataModels: { gear: {} } } }; // a data model: the template check is the system's
  globalThis.getDocumentClass = () => ({ updateDocuments: async (updates) => { for (const u of updates) { written.push(u._id); merge(store.get(u._id), structuredClone(u)); } return updates; } });
  const restore = () => Object.assign(globalThis, saved);
  return { store, written, restore };
}

test("bridge: pack_update (the real handler) puts the links section into its change dialog: one window; refused there, nothing is written", async () => {
  assert.ok(LINKS_IN_HANDLER_DIALOG.has("pack_update"));
  const { store, written, restore } = gearPack();
  const change = (requestId, text) => ({ kind: "pack_update", requestId, confirmMs: 1000, restores: false, pack: "world.gear", updates: [{ entry: "entryRouteAAAAAA", changes: { "system.description": text } }] });
  try {
    answers("yes");
    const out = await bridge()(change("p1", `<p>${LINK}</p>`), { user: GM });
    assert.equal(out.result.changes[0].name, "Rope", JSON.stringify(out));
    assert.equal(shown.length, 1, "one dialog");
    assert.equal(section(shown[0]), 1);
    assert.match(shown[0], /Claude wants to change compendium entries/);
    assert.match(shown[0], /▶ Alarm.*macro <strong>Alarm<\/strong>/);
    assert.deepEqual(written, ["entryRouteAAAAAA"]);
    assert.equal(store.get("entryRouteAAAAAA").system.description, `<p>${LINK}</p>`);
    // refused in that dialog: nothing written, no second dialog
    shown.length = 0;
    answers("no");
    await assert.rejects(bridge()(change("p2", `<p>${LINK}</p> again`), { user: GM }), /not confirmed/);
    assert.equal(shown.length, 1);
    assert.deepEqual(written, ["entryRouteAAAAAA"]);
    // without macro links the change dialog has no section
    shown.length = 0;
    answers("yes");
    await bridge()(change("p3", "plain"), { user: GM });
    assert.deepEqual([shown.length, section(shown[0])], [1, 0]);
  } finally {
    restore();
  }
});

test("bridge: a link already stored in the targets the server names (read here with fromUuid) is not asked again; a changed one is; an unreadable target asks", async () => {
  const written = [];
  const silent = async (data, ctx) => { ctx.inTime(); written.push(data.requestId); return { result: {}, undo: null }; };
  const note = { toObject: () => ({ _id: "n1", text: `<p>${LINK}</p>` }) };
  globalThis.fromUuid = async (uuid) => (uuid === "Scene.s.Note.n1" ? note : null);
  settings.areas = {}; // a link already there needs no macros area: nothing new is written
  const edit = (id, text, linkTargets = ["Scene.s.Note.n1"]) => place(id, text, { kind: "scene_place_update", linkTargets });
  try {
    await withHandler("scene_place_update", silent, async () => {
      answers();
      await bridge()(edit("same", `<p>${LINK}</p> more`), { user: GM });
      assert.deepEqual([written, shown.length], [["same"], 0]);
      // changed label, other macro, an unreadable target, no targets at all: new, so the area and the dialog apply
      for (const [id, text, targets] of [["label", `@UUID[Macro.${MID}]{▶ Other}`], ["unreadable", LINK, ["Scene.s.Note.gone"]], ["partly", LINK, ["Scene.s.Note.n1", "Scene.s.Note.gone"]], ["none", LINK, []]]) {
        await assert.rejects(bridge()(edit(id, text, targets), { user: GM }), /needs the "macros" area/, id);
      }
      settings.areas = { macros: true };
      answers("yes");
      await bridge()(edit("label2", `${LINK} @UUID[Macro.${MID}]{▶ Other}`), { user: GM });
      assert.equal(shown.length, 1);
      assert.match(shown[0], /▶ Other/);
      assert.doesNotMatch(shown[0], /<strong>▶ Alarm<\/strong>/, "the stored one is not listed");
      assert.deepEqual(written, ["same", "label2"]);
    });
  } finally {
    delete globalThis.fromUuid;
  }
});

test("bridge: area off, a missing macro and active markup are refused before any dialog; restores and own-rule kinds pass", async () => {
  const call = bridge();
  settings.areas = {};
  await assert.rejects(call(place("r1", LINK), { user: GM }), /needs the "macros" area/);
  // a dry run only checks that the macro exists
  await assert.rejects(call(place("r2", LINK, { dryRun: true }), { user: GM }), /scene/);
  await assert.rejects(call(place("r3", "@Macro[Nope]{x}", { dryRun: true }), { user: GM }), /must name a macro that exists/);
  await assert.rejects(call(place("r4", "<svg onload=alert(1)>"), { user: GM }), /scene_place_create: the data holds an event handler attribute/);
  assert.equal(shown.length, 0);
  // a restore (undo) puts back what was there: no check, no extra dialog, the handler runs
  await assert.rejects(call(place("r5", LINK, { restores: true }), { user: GM }), /scene/);
  assert.equal(shown.length, 0);
});

test("bridge: an entry copied from a compendium (actor_items, actor_import) is read in and checked like written text", async () => {
  const entry = { name: "Trap", type: "gear", system: { note: "<script>alert(1)</script>" } };
  globalThis.fromUuid = async () => ({ documentName: "Item", pack: "p.q", type: "gear" });
  game.items = { fromCompendium: () => structuredClone(entry) };
  const op = { action: "create", type: "Item", id: "iiiiiiiiiiiiiiii", parent: { type: "Actor", id: "aaaaaaaaaaaaaaaa" }, from: "Compendium.p.q.Item.x", data: {} };
  await assert.rejects(bridge()({ kind: "write", requestId: "w1", ops: [op] }, { user: GM }), /Item "Trap" from Compendium\.p\.q\.Item\.x: the data holds a <script> tag/);
  // a copy of a world document is not imported: its content already is in the world
  globalThis.fromUuid = async () => ({ documentName: "Item", pack: null, type: "gear" });
  await assert.rejects(bridge()({ kind: "write", requestId: "w2", ops: [op] }, { user: GM }), (e) => !/script/.test(e.message));
  delete globalThis.fromUuid;
});

/* ---------- end to end with a real handler: an Active Effect description ---------- */

const run = (name, fn) => test(name, { skip: installed ? false : "Foundry is not installed" }, fn);

/** The effect fixture with the real bridge between Writer.act and the real handlers; every dialog says yes. */
async function throughBridge() {
  const { h, call, actor } = await make();
  const areas = { macros: false };
  const macro = { _id: MID, name: "Alarm", type: "script", ownership: { default: 0 } };
  h.world.docs.get("Macro").set(MID, macro);
  h.state.settings.push({ key: "moinens-mcp.areas", value: JSON.stringify(areas) });
  const setAreas = (on) => { h.state.settings.find((s) => s.key === "moinens-mcp.areas").value = JSON.stringify({ macros: on }); areas.macros = on; };
  const dialogs = [];
  Object.assign(game, {
    user: { isGM: true }, users: Object.assign([{ id: "gm", name: "MCP", role: 3, isGM: true }], { get: () => null }),
    macros: { contents: [{ ...macro, toObject: () => macro }], get: () => null }, packs: new Map(), modules: { get: () => ({ version: "1" }) },
    settings: { get: (_m, k) => ({ allowEdits: true, allowedAccounts: "MCP", areas })[k] ?? {} },
  });
  globalThis.foundry.applications = { ...globalThis.foundry.applications, instances: new Map(), api: { DialogV2: { wait: async ({ content }) => { dialogs.push(content); return "yes"; } } } };
  globalThis.foundry.utils = { ...globalThis.foundry.utils, escapeHTML: (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  const real = createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
  h.world.query = async (_u, _n, data, timeout) => {
    if (data.kind === "ping") return { allowEdits: true };
    try { return structuredClone(await real(structuredClone(data), { user: { id: "gm", name: "MCP", role: 3 }, timeout })); } catch (e) { throw Object.assign(e, { code: "rejected" }); }
  };
  return { h, call, actor, dialogs, setAreas };
}

run("effect_create: the description's macro link, through Writer.act and the real bridge; undo restores it with the area off", async () => {
  const { call, actor, dialogs, setAreas } = await throughBridge();
  const effect = { name: "Marked", description: `<p>Press ${LINK}</p>` };
  assert.match((await call("effect_create", { actor: "Warden", effects: [effect] })).error, /needs the "macros" area/);
  setAreas(true);
  const done = await call("effect_create", { actor: "Warden", effects: [effect] });
  assert.ok(done.ok, done.error);
  assert.deepEqual(done.macroLinks.map((l) => l.macro), ["Alarm"]);
  assert.match(dialogs.join("\n"), /Links that RUN a macro when clicked/);
  const [made] = [...actor.effects.values()];
  assert.equal(made.description, effect.description);
  // delete it, switch the area off, undo: the description comes back as it was, nothing new is asked about links
  const gone = await call("effect_delete", { actor: "Warden", effects: ["Marked"] });
  assert.ok(gone.ok, gone.error);
  setAreas(false);
  const before = dialogs.length;
  const undone = await call("undo", { id: gone.undoId });
  assert.ok(undone.ok, undone.error);
  assert.equal([...actor.effects.values()][0].description, effect.description);
  assert.ok(!dialogs.slice(before).some((d) => /Links that RUN a macro/.test(d)), "a restore is not a new link");
});

run("effects end to end: one dialog when the handler asks; a stored link is not asked again (server and bridge); a changed one is; unreadable = asked", async () => {
  const { h, call, actor, dialogs, setAreas } = await throughBridge();
  setAreas(true);
  // several effects at once: the effects handler asks, and its own window carries the links section
  const effect = { name: "Marked", description: `<p>Press ${LINK}</p>` };
  const made = await call("effect_create", { actor: "Warden", effects: [effect, { name: "Plain" }] });
  assert.ok(made.ok, made.error);
  assert.equal(dialogs.length, 1, "one window");
  assert.equal((dialogs[0].match(/Links that RUN a macro when clicked/g) ?? []).length, 1);
  assert.match(dialogs[0], /Several are changed at once/);
  assert.match(dialogs[0], /Plain/);
  // both sides read the actor as it is stored now
  h.world.raw = async (type, ids) => (type === "Actor" && ids.includes(ACTOR) ? [actor.toObject()] : []);
  globalThis.fromUuid = async (uuid) => (uuid === `Actor.${ACTOR}` ? actor : null);
  try {
    setAreas(false); // a link already there needs no area: nothing new is written
    dialogs.length = 0;
    const same = await call("effect_update", { actor: "Warden", effects: [{ effect: "Marked", set: { description: `<p>Press ${LINK} now</p>` } }] });
    assert.ok(same.ok, same.error);
    assert.deepEqual([same.macroLinks, dialogs.length], [undefined, 0]);
    assert.equal([...actor.effects.values()][0].description, `<p>Press ${LINK} now</p>`);
    // a changed label is a new link
    const relabel = { effect: "Marked", set: { description: `<p>@UUID[Macro.${MID}]{▶ Fire}</p>` } };
    assert.match((await call("effect_update", { actor: "Warden", effects: [relabel] })).error, /needs the "macros" area/);
    setAreas(true);
    const changed = await call("effect_update", { actor: "Warden", effects: [relabel] });
    assert.ok(changed.ok, changed.error);
    assert.deepEqual(changed.macroLinks.map((l) => l.label), ["▶ Fire"]);
    assert.equal(dialogs.length, 1, "the handler had no reason to ask: the links dialog of its own, once");
    // the server reads it as stored, but the bridge cannot read the target: the bridge asks (fail closed)
    globalThis.fromUuid = async () => null;
    dialogs.length = 0;
    const blind = await call("effect_update", { actor: "Warden", effects: [{ effect: "Marked", set: { description: `<p>@UUID[Macro.${MID}]{▶ Fire}</p><p>x</p>` } }] });
    assert.ok(blind.ok, blind.error);
    assert.equal(blind.macroLinks, undefined, "the server saw it stored");
    assert.equal(dialogs.length, 1, "the bridge asked all the same");
    assert.match(dialogs[0], /▶ Fire/);
  } finally {
    delete globalThis.fromUuid;
  }
});

/* ---------- world_push: the content goes as it is, what it holds is reported ---------- */

test("world_push plan: macro links and active markup of the world are listed, not refused; macros are code and not read", () => {
  const local = {
    docs: { settings: [{ key: "x", value: LINK }], users: [], macros: [{ name: "M", command: "<script>" }],
      journal: [{ name: "Guide", pages: [{ text: { content: `<p>${LINK}</p>` } }] }, { name: "Bad", pages: [{ text: { content: "<img src=x onerror=1>" } }] }], actors: [] },
    packs: [{ pack: { name: "lore", type: "JournalEntry" }, docs: [{ name: "Old", pages: [{ text: { content: "@Macro[Zz]{z}" } }] }] }, { pack: { name: "m", type: "Macro" }, docs: [{ name: "C", command: LINK }] }],
  };
  const report = contentReport(local);
  assert.match(report.contentNotChecked, /as it is/);
  assert.deepEqual(report.macroLinks, ['journal "Guide": ▶ Alarm', 'packs/lore "Old": z']);
  assert.deepEqual(report.activeMarkup, ['journal: "Bad" holds an event handler attribute']);
  assert.equal(contentReport({ docs: { journal: [] }, packs: [] }).macroLinks, undefined);
});

test("world_push plan: a document with active markup still has its macro links listed", () => {
  const report = contentReport({ docs: { settings: [], users: [], journal: [{ name: "Both", pages: [{ text: { content: `<p>${LINK}</p><iframe srcdoc="x"></iframe>` } }] }] }, packs: [] });
  assert.deepEqual(report.macroLinks, ['journal "Both": ▶ Alarm']);
  assert.equal(report.activeMarkupFound, 1);
});
