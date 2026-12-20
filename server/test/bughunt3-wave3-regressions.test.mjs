// Bughunt 3, wave 3: the safety checks of wave 2 must not refuse ordinary content.
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeMarkup, checkOp, gmAccounts, nameProblem, codeProblem } from "../../scripts/guard.mjs";
import { heavyFormula } from "../../scripts/chat.mjs";
import { checkLocalName, remotePath } from "../src/transfer/paths.mjs";
import { ADMIN_TOOLS } from "../src/admin-tools.mjs";

test("ordinary rich HTML, Markdown and enrichers pass the markup check", () => {
  for (const fine of [
    '<p><img src="worlds/x/a.webp" width="200" style="float:right;border:0"> Zażółć gęślą jaźń 😀</p>',
    '<table class="t"><tr><td style="background-image: url(worlds/x/a.png)">1</td></tr></table>',
    '<a href="https://example.com/x?a=1&amp;b=2">w</a> <a href="docs/a.html">r</a> <a href="#top">t</a> <a href="mailto:a@b.c">m</a>',
    '<section class="secret" id="secret-abc"><p>GM only</p></section>',
    "<p>Roll [[/r 1d20+5]] [[/r 2d6 # fire]] @Embed[Actor.abc inline] @Check[dex|dc:15] @UUID[Actor.x]{Bob}</p>",
    '<p data-tooltip="Done online=1" data-online="x" title="onto=1">x</p>',
    '<span class="content-link" data-link data-uuid="Actor.x" data-id="x" data-type="Actor"><i class="fas fa-user"></i>Bob</span>',
    "<h2>JavaScript: the good parts</h2><p>javascript: is a language</p>",
    "# T\n\n[l](https://x.y/z) ![i](worlds/a.png)\n\n> <b>q</b>",
    "JavaScript: notes of the session", "a < template and one=2", "<td colspan=2 onlinecolor>a</td>",
    '<img src="data:image/png;base64,iVBORw0KGgo=">', '<iframe src="https://www.youtube.com/embed/x"></iframe>',
  ]) assert.equal(activeMarkup(fine), null, fine);
  // still refused where it is an address, however the neighbours look
  for (const bad of [
    "<img src=x onerror=alert(1)>", "<img/src=x/onerror=alert(1)>", '<p title="a"onclick=1>x</p>', "<svg\nonload = alert(1)>",
    '<a href=" javascript:1">x</a>', "<a href=javascript:1>x</a>", "[x]( javascript:1) <b>", "<b>x</b>\n[r]: javascript:1",
  ]) assert.ok(activeMarkup(bad), bad);
  assert.ok(activeMarkup({ system: { img: "javascript:alert(1)" } }));
  assert.ok(activeMarkup({ href: "javascript: alert(1)" }));
  assert.equal(activeMarkup({ name: "JavaScript: notes" }), null);
});

test("legit dice formulas are not heavy", () => {
  for (const f of ["4d6kh3", "2d20kl1", "10d6x", "1d20+5", "{1d6,1d8}kh", "{4d6,3d8}kh", "8d6", "1d20+1d4", "3d6r1", "4dF", "1d100", "10d100"]) assert.ok(!heavyFormula(f), f);
});

test("effect-like keys of the usual systems are not code keys", async () => {
  const { changeInput } = await import("../../scripts/effect-fields.mjs");
  for (const key of ["system.attributes.hp.max", "flags.dnd5e.initiativeAdv", "system.abilities.str.bonuses.check", "flags.pf2e.rollOptions.all.self:flat-footed", "system.bonuses.mwak.attack", "flags.invincible.bonus", "system.traits.dr.value"]) {
    assert.doesNotThrow(() => changeInput({ key, value: "1" }), key);
  }
});

test("names with accents, emoji sequences and Persian half-spaces are fine; reordering controls are not", () => {
  for (const ok of ["Żółć", "Rodzina 👨‍👩‍👧 ❤️", "می‌خواهم", "שלום", "مرحبا", "Wiedźmin 🐺"]) assert.equal(nameProblem(ok), null, ok);
  for (const bad of ["a\u202Eb", "a\u200Bb", "x\u200Fy", "a\u200Db"]) assert.match(nameProblem(bad), /invisible/, bad);
  assert.equal(codeProblem('const s = "👨‍👩‍👧";'), null);
});

test("file names with a tilde are plain names; real short names are not", () => {
  assert.equal(remotePath("worlds/moj świat/mapa~1 (kopia).webp"), "worlds/moj świat/mapa~1 (kopia).webp");
  assert.equal(remotePath("assets/Żółw~2024/a.png"), "assets/Żółw~2024/a.png");
  for (const bad of ["a/PROGRA~1/x.png", "a/MOINEN~1", "a/MOINEN~1.txt"]) assert.throws(() => remotePath(bad), /not a Data path/, bad);
  assert.equal(checkLocalName("Zażółć gęślą/plik~1.txt"), "Zażółć gęślą/plik~1.txt");
});

test("big scenes and many documents in the bridge limits are accepted by checkOp", () => {
  assert.doesNotThrow(() => checkOp({ type: "Scene", action: "create", id: "s1", data: { name: "Mapa", width: 8192, height: 8192, grid: { size: 150 } } }));
  assert.doesNotThrow(() => checkOp({ type: "Actor", action: "create", id: "a1", data: { name: "x".repeat(300), type: "npc", system: { biography: { value: "<p>ok</p>" } } } }));
});

test("accounts with the Gamemaster role are reported, assistants are not", async () => {
  const users = [{ id: "u1", name: "claude", role: 4 }, { id: "u2", name: "MCP", role: 3 }, { id: "u3", name: "Ola", role: 4 }];
  assert.deepEqual(gmAccounts(users, "MCP, claude"), ["claude"]);
  assert.deepEqual(gmAccounts(users, "u2"), []);
  assert.deepEqual(gmAccounts(users, "u3"), ["Ola"]);
  const tool = ADMIN_TOOLS[0];
  const ask = async (extra) => tool.run({ writer: { ask: async () => ({ version: "1", allowEdits: true, areas: {}, reads: {}, ...extra }) } });
  assert.match((await ask({ gmAccounts: ["claude"] })).warnings[0], /claude has the Gamemaster role.*Assistant/);
  assert.equal((await ask({})).warnings, undefined);
});
