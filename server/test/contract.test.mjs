// Contract between the tool list, the permission table, the bridge handlers, the window labels and the docs.
// Every tool is also called once with the smallest arguments its schema allows, to catch a handler that
// trips over its own schema (TypeError and the like; "no such actor" is an honest answer and passes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setup } from "./harness.mjs";
import { areasOfTool } from "../src/permissions.mjs";
import { AREAS, PRESETS } from "../../scripts/areas.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const serverSource = read("server/src/server.mjs");
const groupNames = [...serverSource.matchAll(/\.\.\.([A-Z_]+)\b/g)].map((m) => m[1]).filter((n) => /TOOLS$/.test(n));
const exported = {};
for (const f of readdirSync(join(root, "server/src")).filter((f) => /tools\.mjs$/.test(f))) Object.assign(exported, await import(`../src/${f}`));
const TOOLS = groupNames.flatMap((n) => exported[n] ?? []);

test("every tool file's list is registered in server.mjs", () => {
  assert.ok(TOOLS.length > 100);
  for (const f of readdirSync(join(root, "server/src")).filter((f) => /tools\.mjs$/.test(f))) {
    const lists = Object.keys(exported).filter((k) => /_TOOLS$/.test(k));
    for (const l of lists) assert.ok(groupNames.includes(l), `${f}: ${l} is not registered in server.mjs`);
  }
  const names = TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "a tool name is used twice");
});


test("every tool has an area, and every area exists", () => {
  for (const t of TOOLS) {
    const spec = areasOfTool(t.name);
    assert.notEqual(spec, null, `${t.name} has no area in permissions.mjs`);
    if (Array.isArray(spec)) for (const a of spec) assert.ok(AREAS.includes(a), `${t.name}: unknown area ${a}`);
  }
});

test("window labels: every area, preset and status has text in both languages", () => {
  const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pl).sort(), "en.json and pl.json differ in keys");
  const need = [...AREAS.flatMap((a) => [`Area.${a}`, `About.${a}`]), ...Object.keys(PRESETS).flatMap((p) => [`Preset.${p}.Name`, `Preset.${p}.About`]),
    "Preset.custom.Name", "Preset.custom.About", "Status.ok", "Status.refused", "Status.error"];
  for (const k of need) for (const [name, lang] of [["en", en], ["pl", pl]]) assert.ok(lang[`MOINENSMCP.Admin.${k}`], `${name}: MOINENSMCP.Admin.${k} is missing`);
  // keys written out in the scripts
  for (const f of readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs"))) {
    const s = read(`scripts/${f}`);
    const prefix = f === "admin.mjs" ? "MOINENSMCP.Admin." : f === "settings.mjs" ? "MOINENSMCP.Configure." : null;
    const keys = [...s.matchAll(/MOINENSMCP\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*/g)].map((m) => m[0]);
    if (prefix) keys.push(...[...s.matchAll(/\bt\("([A-Za-z0-9_.]+)"\)/g)].map((m) => prefix + m[1]));
    for (const k of keys.filter((k) => k in en || !Object.keys(en).some((e) => e.startsWith(`${k}.`)))) for (const [name, lang] of [["en", en], ["pl", pl]]) assert.ok(k in lang, `${f}: ${k} is missing in ${name}.json`);
  }
});

test("the instructions and the README name only tools that exist", () => {
  const names = new Set(TOOLS.map((t) => t.name));
  const instructions = serverSource.match(/const INSTRUCTIONS = `([\s\S]*?)`;/)[1];
  const docs = [instructions, read("README.md"), read("docs/actions.md")].join("\n");
  const known = /^(actor|journal|doc|bulk|pack|files|combat|scene|token|region|table|chat|sheet|effect|macro|actions|devwatch|console|status|time|cards|roll|target|prototype|adventure|settings|modules|world|bridge|list|undo)_/;
  const loose = new Set(["moj_modul", "world_pull", "world_push"]);
  for (const m of docs.matchAll(/`([a-z]+_[a-z_]+)`/g)) {
    const n = m[1];
    if (!known.test(n) || loose.has(n) || n.endsWith("_")) continue;
    if (/^(actions_v1|doc_)$/.test(n)) continue;
    assert.ok(names.has(n) || ["scene_set level"].includes(n) || /^(settings_client|scene_level)$/.test(n), `docs mention \`${n}\`, which is not a tool`);
  }
});

// ---- minimal valid arguments, built from the schema ----
function minimal(schema, depth = 0) {
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const type = [schema.type].flat()[0];
  if (type === "string") return "x".padEnd(schema.minLength ?? 1, "x");
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  if (type === "boolean") return false;
  if (type === "array") return depth > 4 ? [] : Array.from({ length: schema.minItems ?? 0 }, () => minimal(schema.items ?? {}, depth + 1));
  if (type === "object" || schema.properties) {
    const out = {};
    for (const key of schema.required ?? []) out[key] = minimal(schema.properties?.[key] ?? {}, depth + 1);
    return out;
  }
  return "x";
}

test("every tool takes the smallest arguments its schema allows without a crash", async () => {
  const h = await setup();
  const sent = [];
  const answer = { actions: [], problems: [], messages: [], items: [], effects: [], rows: [] };
  h.world.config.filesDir = h.dir;
  h.world.writer.ask = async (data) => { sent.push(data.kind); return answer; };
  h.world.writer.act = async ({ data }) => { sent.push(data.kind); return { ok: true }; };
  const crashes = [];
  for (const tool of TOOLS) {
    if (/^(files|world)_/.test(tool.name)) continue; // they reach the real disk and network
    const args = minimal(tool.input); if (process.env.TRACE) console.error("run", tool.name);
    try {
      await tool.run(h.world, args);
    } catch (e) {
      const text = String(e?.message ?? e);
      // refusals are plain Errors; a TypeError means the handler tripped over its own arguments
      if (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError) crashes.push(`${tool.name} ${JSON.stringify(args)}: ${e.name}: ${text}`);
    }
  }
  assert.deepEqual(crashes, []);
  // every kind the tools send exists in the bridge
  const bridge = read("scripts/bridge.mjs");
  const imports = Object.fromEntries([...bridge.matchAll(/import \* as (\w+) from "\.\/([\w-]+\.mjs)"/g)].map((m) => [m[1], m[2]]));
  const list = bridge.match(/const EXTENSIONS = \[(.*?)\]/)[1].split(",").map((s) => s.trim());
  const handlers = new Set(["ping", "schema", "settings", "write", "confirm", "configure"]);
  globalThis.game ??= {};
  for (const n of list) {
    const m = await import(`../../scripts/${imports[n]}`);
    for (const k of [...Object.keys(m.reads ?? {}), ...Object.keys(m.writes ?? {})]) handlers.add(k);
  }
  for (const k of new Set(sent)) assert.ok(handlers.has(k), `a tool sends kind "${k}" that no bridge handler answers`);
});
