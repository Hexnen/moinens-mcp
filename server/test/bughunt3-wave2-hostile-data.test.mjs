// Bughunt 3, wave 2 (adversarial): scripts in document HTML, dialog spoofing, resource exhaustion, local file names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeMarkup, checkOp } from "../../scripts/guard.mjs";
import { changeInput, effectInput } from "../../scripts/effect-fields.mjs";
import { heavyFormula } from "../../scripts/chat.mjs";
import { assertBounded } from "../src/server.mjs";
import { checkLocalName } from "../src/transfer/paths.mjs";

globalThis.foundry ??= { utils: { escapeHTML: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" })[c]) } };
const view = await import("../../scripts/dialog-view.mjs");

test("HTML that runs code is found, however it is written", () => {
  for (const bad of [
    "<img src=x onerror=alert(1)>", "<img/src=x/onerror=alert(1)>", "<svg onload=alert(1)>", "<SCRIPT>1</SCRIPT>",
    '<a href="javascript:alert(1)">x</a>', '<a href="java&#9;script:alert(1)">x</a>', '<a href="&#106;avascript:1">x</a>',
    '<iframe srcdoc="<script>1</script>"></iframe>', '<a href="data:text/html,<b>">x</a>', "<object data=x></object>", "<form action=x><button formaction=y>",
    "[x](javascript:alert(1))", "[x]( java&#9;script:1)", "javascript:alert(1)",
  ]) assert.ok(activeMarkup(bad), bad);
  assert.ok(activeMarkup({ system: { biography: { value: [{ deep: "<img onerror=1 src=x>" }] } } }));
  for (const fine of [
    "<p>Hello <strong>world</strong></p>", '<a class="content-link" data-uuid="Actor.x" data-action="x">A</a>', '<img src="a/b.png" alt="x">',
    "&lt;script&gt;alert(1)&lt;/script&gt;", "Use javascript: in a sentence", "a < b and c > d", "[a](/path/x.png) and [b](#top)", "@UUID[Actor.abc]{Bob}",
  ]) assert.equal(activeMarkup(fine), null, fine);
});

test("deeply nested or huge data is refused instead of walked for ever", () => {
  let deep = "x";
  for (let i = 0; i < 100; i++) deep = { a: deep };
  assert.match(activeMarkup(deep), /too deeply/);
  assert.throws(() => assertBounded(deep), /nested/);
  assert.throws(() => assertBounded({ a: Array.from({ length: 250_000 }, () => 1) }), /values/);
  assert.throws(() => assertBounded({ a: "x".repeat(2_100_000) }), /characters/);
  assert.deepEqual(assertBounded({ a: [1, "b", { c: null }] }), { a: [1, "b", { c: null }] });
});

test("a document write with a script in its text is refused, a restore is not", () => {
  const op = (data, more = {}) => ({ type: "Actor", action: "update", id: "a1", data, ...more });
  assert.throws(() => checkOp(op({ system: { biography: '<img src=x onerror="fetch(1)">' } })), /event handler/);
  assert.throws(() => checkOp({ type: "JournalEntryPage", action: "create", id: "p1", parent: { type: "JournalEntry", id: "j1" }, data: { name: "x", text: { content: "<script>1</script>" } } }), /<script>/);
  assert.throws(() => checkOp({ type: "TableResult", action: "create", id: "r1", parent: { type: "RollTable", id: "t1" }, data: { description: '<a href="javascript:1">x</a>' } }), /javascript/);
  assert.doesNotThrow(() => checkOp(op({ name: "Bob", system: { biography: "<p>fine</p>" } })));
  assert.doesNotThrow(() => checkOp(op({ system: { biography: "<img src=x onerror=1>" } }, { restore: true })));
});

test("an effect description with a script, an endless description and a flood of statuses are refused", () => {
  assert.throws(() => effectInput({ description: "<img src=x onerror=alert(1)>" }), /event handler/);
  assert.throws(() => effectInput({ description: "x".repeat(20_001) }), /at most/);
  assert.throws(() => effectInput({ statuses: Array.from({ length: 51 }, (_, i) => `s${i}`) }), /at most 50/);
  assert.equal(effectInput({ description: "<p>fine</p>" }).description, "<p>fine</p>");
  assert.throws(() => changeInput({ key: "flags.dae.onUpdate", value: "1" }), /macro|script|not allowed/);
});

test("formulas that would freeze the browser are heavy: many dice, many rerolling dice", () => {
  for (const f of ["100d1x+100d1x+100d1x+100d1x", "50d6x", "21d6rr<3", "21d6xo", "(2)d6", "101d6", "100d6+100d6+100d6+100d6", "30d6ra1"]) assert.ok(heavyFormula(f), f);
  for (const f of ["2d6+3", "4d6cs=6", "20d6x", "4d6kh3", "4d6dl1", "1d20+1d4+5", "100d6", "{4d6,3d8}kh", "max(1d4,1d6)", "5d10r1"]) assert.ok(!heavyFormula(f), f);
});

test("dialog text shows invisible and reordering characters as code points, and names stay on one line", () => {
  assert.equal(view.reveal("a\u202Eb\u200Bc"), "a\u2039U+202E\u203Ab\u2039U+200B\u203Ac");
  assert.equal(view.reveal("fine\ttext\nline"), "fine\ttext\nline");
  assert.equal(view.reveal("👨‍👩 ❤️"), "👨‍👩 ❤️");
  assert.match(view.field("Name", "evil\u202Etxt.exe"), /U\+202E/);
  assert.match(view.whole("Text", "x\u2066y"), /U\+2066/);
  const group = view.group({ type: "Actor", name: `Bob\nDELETE ALL ${"x".repeat(500)}`, rows: [] });
  assert.ok(!/Bob\nDELETE/.test(group));
  assert.match(group, /\u21B5/);
  assert.match(group, /\(\d+\)/);
  assert.match(view.view({ headline: "x".repeat(900), rows: [] }), /\(900\)/);
  assert.match(view.escOpt("\u200Fx"), /U\+200F/);
});

test("local names that Windows reads as something else are refused", () => {
  for (const bad of ["a.txt:stream", "CON.txt", "nul", "x.", "dir/aux.md", "a|b.txt", "x\u0001.txt"]) assert.throws(() => checkLocalName(bad), /plain file name/, bad);
  for (const fine of ["a.txt", "sub/b.md", "chat log 2026.txt", "notes.v2.log"]) assert.equal(checkLocalName(fine), fine);
});
