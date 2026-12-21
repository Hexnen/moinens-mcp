// The rule for text a change adds to the world (active markup refused; a link that RUNS a macro when clicked needs the
// macros area, an existing macro and the Gamemaster's confirmation) on every route: the contract of which change
// tools take which route, Writer.act (every extension request), the bridge's own re-check, imports and restores.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync, readFileSync } from "node:fs";
import { setup } from "./harness.mjs";
import { installed, make } from "./batchA1-fake.mjs";
import { callTool, ALL_TOOLS } from "../src/server.mjs";
import { CHECKED, EXEMPT } from "../src/macro-link-routes.mjs";
import { contentReport } from "../src/transfer/push.mjs";
import { UNSCANNED, scanContent, resolveLinks, newMacroLinks, linkedResult } from "../../scripts/macro-links.mjs";
import { createBridge } from "../../scripts/bridge.mjs";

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
  assert.match(bridge, /const links = requestLinks\(data\);[\s\S]{0,400}return extra\(data, ctx\);/);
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

test("bridge: an extension request with a macro link shows its own dialog with the section before the handler runs", async () => {
  const call = bridge();
  // the handler then fails on the empty test world: the dialog came first
  await assert.rejects(call(place("r1", `<p>${LINK}</p>`), { user: GM }), /scene/);
  assert.equal(shown.length, 1);
  assert.match(shown[0], /Links that RUN a macro when clicked/);
  assert.match(shown[0], /▶ Alarm.*macro <strong>Alarm<\/strong>.*can run it: Ala/);
  assert.match(shown[0], /objects\.0\.text/);
  assert.doesNotMatch(shown[0], /scene_place_create &quot;&quot;|scene_place_create ""/, "a request's own text names no document");
  // a dry run asks nothing
  shown.length = 0;
  await assert.rejects(call(place("r2", LINK, { dryRun: true }), { user: GM }), /scene/);
  assert.equal(shown.length, 0);
  // not confirmed: nothing runs
  globalThis.foundry.applications.api.DialogV2.wait = async () => "no";
  await assert.rejects(call(place("r3", LINK), { user: GM }), /not confirmed by the Gamemaster/);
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

run("effect_create: the description's macro link, through Writer.act and the real bridge; undo restores it with the area off", async () => {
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
