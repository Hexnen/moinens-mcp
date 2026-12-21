// field_help: the full key lists that the change tool descriptions only point to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { callTool } from "../src/server.mjs";
import { areasOfTool } from "../src/permissions.mjs";
import { HELP_TOOLS, TOPICS, TOPIC_NAMES, withHelp, pointer } from "../src/help-tools.mjs";
import { TOKEN_HELP } from "../../scripts/token-fields.mjs";
import { EFFECT_HELP } from "../../scripts/effect-fields.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "src");
const serverSource = readFileSync(join(src, "server.mjs"), "utf8");
const groups = [...serverSource.matchAll(/\.\.\.([A-Z_]+_TOOLS|TOOLS)\b/g)].map((m) => m[1]);
const exported = {};
for (const f of readdirSync(src).filter((f) => /tools\.mjs$/.test(f))) Object.assign(exported, await import(`../src/${f}`));
const EVERY = groups.flatMap((n) => exported[n] ?? []);
const help = HELP_TOOLS.find((t) => t.name === "field_help");
// no sync, no permissions, no bridge: a world that only filters secrets is enough
const world = { redactor: { text: (s) => s, data: (v) => v }, sync: () => assert.fail("field_help must not sync") };
const run = async (args) => {
  const r = await callTool(world, help, args);
  assert.equal(r.isError, undefined, r.content[0].text);
  return JSON.parse(r.content[0].text);
};
const descriptions = (o, out = []) => {
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) (k === "description" && typeof v === "string" ? out.push(v) : descriptions(v, out));
  return out;
};
const pointed = (text) => [...text.matchAll(/field_help \{topic: ([^}]*)\}/g)].flatMap((m) => [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1]));

test("field_help is registered once, read-only, offline, with no area", () => {
  assert.equal(EVERY.filter((t) => t.name === "field_help").length, 1);
  assert.equal(EVERY.length, 148);
  assert.ok(!help.write && !help.destructive);
  assert.equal(help.offline, true);
  assert.deepEqual(areasOfTool("field_help"), []);
  assert.deepEqual(help.input.properties.topic.enum, TOPIC_NAMES);
});

test("every topic returns its full, non-empty text; no topic lists them all", async () => {
  const list = await run({});
  assert.deepEqual(Object.keys(list.topics), TOPIC_NAMES);
  for (const t of TOPIC_NAMES) {
    const out = await run({ topic: t });
    assert.equal(out.topic, t);
    assert.ok(out.keys.length > 50, t);
    assert.equal(out.keys, TOPICS[t].text);
    assert.ok(list.topics[t].length > 10, t);
  }
  // the existing help strings, unchanged
  assert.ok((await run({ topic: "token" })).keys.endsWith(TOKEN_HELP));
  assert.ok((await run({ topic: "prototype_token" })).keys.startsWith(TOKEN_HELP));
  assert.equal((await run({ topic: "effect" })).keys, EFFECT_HELP);
});

test("pointers in descriptions and schemas name existing topics; tools with help point to field_help", () => {
  let pointers = 0;
  for (const t of EVERY) {
    const texts = [t.description, ...descriptions(t.input)];
    for (const text of texts) for (const topic of pointed(text)) { pointers++; assert.ok(TOPIC_NAMES.includes(topic), `${t.name}: unknown topic ${topic}`); }
    if (t.help) assert.ok(texts.some((x) => pointed(x).length), `${t.name} has help but no pointer`);
  }
  assert.ok(pointers >= 9);
  // every topic is pointed to by a tool it names
  for (const [topic, { tools }] of Object.entries(TOPICS)) {
    for (const name of tools) {
      const t = EVERY.find((x) => x.name === name);
      assert.ok(t, `${topic}: no tool ${name}`);
      assert.ok([t.description, ...descriptions(t.input)].some((x) => pointed(x).includes(topic)), `${name} does not point to ${topic}`);
    }
  }
});

test("key and value errors get the pointer, other errors do not", () => {
  const change = EVERY.find((t) => t.name === "scene_change");
  assert.equal(withHelp(change, { type: "wall" }, '"x" cannot be set on a wall (known: c)'), `"x" cannot be set on a wall (known: c). ${pointer("wall")}`);
  assert.match(withHelp(change, {}, "light.alpha must be between 0 and 1"), /field_help \{topic: "token" \| "tile"/);
  assert.equal(withHelp(change, { type: "token" }, "no token \"Bob\" on scene \"Docks\""), "no token \"Bob\" on scene \"Docks\"");
  assert.equal(withHelp(change, { type: "token" }, "the Gamemaster has switched off reading in this area: scenes"), "the Gamemaster has switched off reading in this area: scenes");
  const plain = EVERY.find((t) => t.name === "actor_get");
  assert.equal(withHelp(plain, {}, '"x" cannot be set'), '"x" cannot be set');
});

test("the instructions mention field_help", () => {
  assert.match(serverSource.match(/const INSTRUCTIONS = `([\s\S]*?)`;/)[1], /field_help/);
});
