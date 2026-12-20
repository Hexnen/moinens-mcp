import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRich, plainText } from "../../scripts/chat-rich.mjs";
import { areasOf } from "../../scripts/admin.mjs";

const ok = (html, opts) => checkRich(html, opts);
const refused = (html, re) => assert.throws(() => checkRich(html), re);

test("simple markup, links and inline rolls pass and are described", () => {
  const out = ok('<p>See <strong>this</strong> @UUID[Actor.abc123]{Guard} and roll [[/r 1d20+3 # attack]]{an attack}.</p><ul><li>a</li><li>b</li></ul><img src="worlds/x/a.webp" alt="a">');
  assert.deepEqual(out.links.map((l) => [l.uuid, l.label]), [["Actor.abc123", "Guard"]]);
  assert.deepEqual(out.rolls.map((r) => [r.formula, r.label]), [["1d20+3", "attack"]]);
  assert.deepEqual(out.images, ["worlds/x/a.webp"]);
  assert.match(out.text, /See this/);
  assert.equal(ok("[[2d6]]").rolls[0].formula, "2d6");
  assert.equal(ok("<a href=\"#x\">x</a> <a href=\"modules/m/page.html\">y</a>").tags, 4);
});

test("the dice formula is validated by the caller", () => {
  assert.throws(() => checkRich("[[/r 1000d6]]", { formula: (f) => { throw new Error(`bad ${f}`); } }), /bad 1000d6/);
});

test("scripts, handlers, styles and unknown markup are refused, not repaired", () => {
  refused("<script>alert(1)</script>", /not allowed/);
  refused('<p onclick="x()">a</p>', /attribute "onclick"/);
  refused('<p style="background:url(http://x.y/a)">a</p>', /attribute "style"/);
  refused("<iframe src=x></iframe>", /not allowed/);
  refused("<!-- hi --><p>a</p>", /not well formed/);
  refused("<p>a</p><p", /not well formed/);
  refused("<p>unclosed", /not closed/);
  refused("<p><b>x</p></b>", /does not match/);
  assert.equal(ok("<p>a<br/>b</p>").text, "a\nb"); // br is void: fine
});

test("addresses of other servers are refused everywhere", () => {
  refused('<a href="https://evil.example/x">x</a>', /not a link of this server/);
  refused('<a href="javascript:alert(1)">x</a>', /not a link of this server/);
  refused('<a href="&#106;avascript:alert(1)">x</a>', /not a link of this server/);
  refused('<a href="//evil.example">x</a>', /not a link/);
  refused('<img src="http://evil.example/a.png">', /not a file of this server/);
  refused('<img src="data:image/png;base64,AAAA">', /not a file of this server/);
  refused('<img src="worlds/a.txt">', /not an image/);
});

test("enrichers: only links to documents (never macros) and dice", () => {
  refused("@Embed[JournalEntry.x]", /not allowed/);
  refused("@Macro[abc]", /not allowed/);
  refused("@UUID[Macro.abc]{run}", /macro/);
  refused("@UUID[Compendium.pack.Macro.abc]", /macro/);
  refused("@UUID[Compendium.world.macros.abc]", /document type/);
  refused("@Compendium[world.macros.abc]", /document type/);
  refused("@UUID[Actor.x y]", /not a reference/);
  refused("@Damage[1d6[fire]]", /./);
  refused("@Damage[1d6]", /not allowed/);
  refused("[[/act]]", /only dice rolls/);
  refused("[[/gmroll 1d6]]", /only dice rolls/);
  refused("[[1d6", /inline roll/);
  refused("1d6]]", /inline roll/);
  assert.equal(ok("@UUID[Compendium.pack.Actor.x]").links[0].uuid, "Compendium.pack.Actor.x");
  assert.equal(ok("@Actor[abc]{x}").links[0].uuid, "Actor.abc");
  assert.equal(ok("mail me @ home [and] done").links.length, 0);
});

test("limits", () => {
  refused("", /no HTML/);
  refused("<p></p>", /holds no text/);
  refused(`<p>${"x".repeat(8001)}</p>`, /longer than/);
  refused(`<p>${"[[1d6]]".repeat(11)}</p>`, /inline rolls/);
  refused(`${"<b>a</b>".repeat(101)}`, /more than 200 tags/);
  refused("<p>a\u0000b</p>", /control/);
});

test("plainText turns markup into readable text", () => {
  assert.equal(plainText("<p>a &amp; b</p><p>c<br>d</p>"), "a & b\nc\nd");
});

test("the new kinds belong to the areas they change", () => {
  assert.deepEqual(areasOf({ kind: "chatEdit" }), ["chat"]);
  assert.deepEqual(areasOf({ kind: "chatRemove" }), ["chat"]);
  assert.deepEqual(areasOf({ kind: "chatClear" }), ["chat"]);
  assert.deepEqual(areasOf({ kind: "chatRestore" }), ["chat"]);
  assert.deepEqual(areasOf({ kind: "table_time_set" }), ["table"]);
  assert.deepEqual(areasOf({ kind: "table_time_get" }), ["table"]);
  assert.deepEqual(areasOf({ kind: "pack_adventure" }), ["compendiums"]);
  assert.deepEqual(areasOf({ kind: "pack_adventure_undo" }), ["compendiums"]);
  assert.deepEqual(areasOf({ kind: "macro_import" }), ["macros"]);
});
