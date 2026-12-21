// Rich journals: heading slugs as Foundry makes them, page headings, link checks and the page placeholder,
// pages in the results of journal_create/journal_update, media in plain-text reads, undo refusals that name
// the later own change, and the field_help topic "journal".
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setup } from "./harness.mjs";
import { slugify, slugifyHeading, pageHeadings, linksIn, checkLinks, resolvePlaceholders } from "../src/journal-links.mjs";
import { htmlToText } from "../src/text.mjs";
import { TOPICS, JOURNAL_HELP } from "../src/help-tools.mjs";
import { WRITE_TOOLS } from "../src/write-tools.mjs";
import { TOOLS } from "../src/tools.mjs";

async function start(t, opts) {
  const made = await setup(opts);
  t.after(() => { made.world.close(); rmSync(made.dir, { recursive: true, force: true }); });
  return made;
}

test("heading slugs follow Foundry's slugifyHeading", () => {
  const cases = {
    "Cele i plany": "cele-i-plany",
    "Żółć: część 2": "zolc:-czesc-2",
    "ĄĆĘŁŃÓŚŹŻ ąćęłńóśźż": "acelnoszz-acelnoszz",
    "  A -- b  ": "a-b",
    "Kim jest?": "kim-jest?",
    "Rock & Roll": "rock-and-roll",
    "O’Brien's \"x\"": "obriens-x",
    "Taktyka — walka": "taktyka-—-walka",
  };
  for (const [text, slug] of Object.entries(cases)) assert.equal(slugifyHeading(text), slug, text);
  assert.equal(slugifyHeading("x".repeat(80)).length, 64);
  assert.equal(slugify("Ь"), "ь"); // an empty entry of the table keeps the character, as in Foundry
});

test("page headings: the shown title takes its slug first, ids win, data-no-toc is skipped, Markdown is read", () => {
  const page = (content, more = {}) => ({ name: "Pochodzenie", type: "text", text: { format: 1, content }, ...more });
  const html = '<h2>Pochodzenie</h2><p>x</p><h3 id="own">Inne &amp; dalej</h3><h2 data-no-toc>Ukryty</h2><h2>Cele</h2><h3>Cele</h3><h4>@UUID[Actor.a1]{Łucja}</h4>';
  assert.deepEqual(pageHeadings(page(html)), [
    { level: 2, text: "Pochodzenie", slug: "pochodzenie$1" },
    { level: 3, text: "Inne & dalej", slug: "own" },
    { level: 2, text: "Cele", slug: "cele" },
    { level: 3, text: "Cele", slug: "cele$1" },
    { level: 4, text: "Łucja", slug: "lucja" },
  ]);
  assert.equal(pageHeadings(page(html, { title: { show: false } }))[0].slug, "pochodzenie");
  const md = { name: "M", type: "text", text: { format: 2, markdown: "# Wstęp\n\ntext\n```\n# not a heading\n```\n## [Linked](x) **bold** ##" } };
  assert.deepEqual(pageHeadings(md).map((h) => [h.level, h.text, h.slug]), [[1, "Wstęp", "wstep"], [2, "Linked bold", "linked-bold"]]);
  assert.deepEqual(pageHeadings({ type: "image", name: "I" }), []);
});

test("links are found as Foundry finds them; placeholders resolve by id or exact name", () => {
  assert.deepEqual(linksIn("a @UUID[Actor.a1]{Ł} b @UUID[JournalEntry.j.JournalEntryPage.p#cele] @Actor[x]{y}").map((l) => [l.kind, l.target, l.hash, l.label]),
    [["UUID", "Actor.a1", undefined, "Ł"], ["UUID", "JournalEntry.j.JournalEntryPage.p", "cele", undefined], ["Actor", "x", undefined, "y"]]);
  const pages = [{ _id: "P1", name: "Kim jest" }, { _id: "P2", name: "Twin" }, { _id: "P3", name: "twin" }];
  assert.equal(resolvePlaceholders("@UUID[page:kim jest#cele]{C} @UUID[page:P2] @UUID[page:Twin] @UUID[page:none]", "J", pages),
    "@UUID[JournalEntry.J.JournalEntryPage.P1#cele]{C} @UUID[JournalEntry.J.JournalEntryPage.P2] @UUID[page:Twin] @UUID[page:none]");
  assert.equal(resolvePlaceholders("no links", "J", pages), "no links");
});

test("link checks: world documents, embedded ones, compendium index, anchors; never thrown", async (t) => {
  const { world } = await start(t);
  const { warnings, notChecked } = checkLinks(world, [{
    where: "page \"X\"",
    text: [
      "@UUID[Actor.a1]{ok} @UUID[Actor.a1.Item.i1] @UUID[Actor.nope]{gone} @UUID[Actor.a1.Item.zz]",
      "@UUID[Compendium.on.things.Item.c1] @UUID[Compendium.on.things.Item.zz] @UUID[Compendium.no.pack.Item.c1]",
      "@UUID[JournalEntry.j1.JournalEntryPage.p2#docks] @UUID[JournalEntry.j1.JournalEntryPage.p2#Docks] @UUID[JournalEntry.j1#docks]",
      "@UUID[.relative] @UUID[User.u1] @Actor[a1]{old} @UUID[Actor.a1]{ok}",
    ].join(" "),
    old: "@UUID[Actor.nope]{gone}",
  }]);
  assert.equal(warnings.length, 5, warnings.join("\n"));
  assert.match(warnings.join("\n"), /broken link @UUID\[Actor\.a1\.Item\.zz\].*has no Item "zz"/);
  assert.match(warnings.join("\n"), /no entry "zz" in compendium "on\.things"/);
  assert.match(warnings.join("\n"), /no compendium "no\.pack"/);
  assert.match(warnings.join("\n"), /bad anchor .*#Docks.*did you mean "#docks"/);
  assert.match(warnings.join("\n"), /only works on a link to a page/);
  assert.doesNotMatch(warnings.join("\n"), /Actor\.nope/); // it was there before: not reported again
  assert.equal(notChecked.length, 3, notChecked.join("\n"));
  assert.match(notChecked.join("\n"), /relative/);
  assert.match(notChecked.join("\n"), /User documents are not checked/);
  assert.match(notChecked.join("\n"), /old link form/);
});

test("journal_create: pages with uuids and slugs, placeholders, warnings that do not block, the undo note", async (t) => {
  const { call, state } = await start(t);
  const args = {
    name: "Teczka",
    pages: [
      { name: "Spis", content: "<ul><li>@UUID[page:Kim jest]{Kim}</li><li>@UUID[page:Kim jest#cele]{Cele}</li><li>@UUID[page:Kim jest#plany]{Zły}</li><li>@UUID[page:Brak]{?}</li></ul>" },
      { name: "Kim jest", content: "<h2>Pochodzenie</h2><p>@UUID[Actor.a1]{Łucja} @UUID[Actor.missing]{X}</p><h2>Cele</h2>" },
      { name: "Muzyka", content: '<audio controls src="sounds/a.ogg"></audio>' },
    ],
  };
  const dry = await call("journal_create", { ...args, dryRun: true });
  assert.equal(dry.nothingWritten, true);
  assert.equal(dry.warnings.length, 3, JSON.stringify(dry.warnings));
  const out = await call("journal_create", args);
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(out.warnings.length, 3);
  assert.match(out.warnings.join("\n"), /Actor "missing"/);
  assert.match(out.warnings.join("\n"), /bad anchor .*#plany.*page "Kim jest".*pochodzenie, cele/);
  assert.match(out.warnings.join("\n"), /no page "Brak"/);
  assert.match(out.undo, /deletes it.*Gamemaster tab.*click/);
  const made = state.journal.find((j) => j.name === "Teczka");
  assert.ok(made, "written despite the warnings");
  const [spis, kim, muzyka] = out.pages;
  assert.deepEqual(out.pages.map((p) => p.name), ["Spis", "Kim jest", "Muzyka"]);
  assert.equal(kim.uuid, `JournalEntry.${made._id}.JournalEntryPage.${kim.id}`);
  assert.deepEqual(kim.headings, [{ level: 2, text: "Pochodzenie", slug: "pochodzenie" }, { level: 2, text: "Cele", slug: "cele" }]);
  assert.equal(spis.headings, undefined);
  assert.equal(muzyka.type, "text");
  const stored = made.pages.find((p) => p._id === spis.id).text.content;
  assert.ok(stored.includes(`@UUID[${kim.uuid}#cele]{Cele}`), stored);
  assert.ok(stored.includes("@UUID[page:Brak]{?}"));
  // read back as plain text: the audio is shown, links keep their uuid
  const read = await call("journal_get", { journal: made._id, page: "Muzyka" });
  assert.equal(read.page.text, "[audio: sounds/a.ogg]");
});

test("journal_update: only new links are checked, anchors into pages of the same call, touched pages listed", async (t) => {
  const { call } = await start(t);
  const out = await call("journal_update", {
    journal: "j1",
    addPages: [{ name: "Nowa", content: "<h2>Żółć</h2>" }],
    editPages: [{ page: "Later", append: "<p>@UUID[page:Nowa#zolc]{ok} @UUID[page:Nowa#zolc$1]{bad}</p>" }],
    dryRun: true,
  });
  assert.equal(out.nothingWritten, true);
  assert.equal(out.warnings.length, 1, JSON.stringify(out.warnings)); // the old link to the guard is not reported
  assert.match(out.warnings[0], /zolc\$1/);
  assert.deepEqual(out.pages.map((p) => p.name), ["First", "Later", "Nowa"]);
  assert.deepEqual(out.pages.find((p) => p.name === "Nowa").headings, [{ level: 2, text: "Żółć", slug: "zolc" }]);
  const done = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: "<p>@UUID[Actor.a2]{again}</p>" }] });
  assert.ok(done.ok);
  assert.equal(done.warnings, undefined);
  assert.deepEqual(done.pages.find((p) => p.name === "Later").headings, [{ level: 1 + 1, text: "Docks", slug: "docks" }]);
});

test("htmlToText shows media instead of dropping it", () => {
  assert.equal(htmlToText('<p>A</p><audio controls src="a b.ogg"></audio><video controls><source src="v.webm"></video><iframe src="https://x/e"></iframe><img src="m.webp" alt="The &amp; docks"><img src="data:image/png;base64,x">'),
    'A\n\n[audio: a b.ogg]\n\n[video: v.webm]\n\n[iframe: https://x/e]\n[image: m.webp "The & docks"][image]');
  assert.equal(htmlToText('<img src="x.png">'), "[image: x.png]");
});

test("undo of a creation that this server changed again names that change, never 'somebody'", async (t) => {
  const { call, socket } = await start(t);
  const made = await call("journal_create", { name: "Undo me", pages: [{ name: "P", content: "a" }] });
  const edit = await call("journal_update", { journal: made.uuid, editPages: [{ page: "P", content: "b" }] });
  const refused = await call("undo", { id: made.undoId });
  assert.match(refused.error, new RegExp(`later change made through this server, undoId ${edit.undoId}`));
  assert.match(refused.error, new RegExp(`Undo "${edit.undoId}" first`));
  assert.doesNotMatch(refused.error, /somebody/i);
  socket().gmTab = true;
  assert.ok((await call("undo", { id: edit.undoId })).ok);
  const dry = await call("undo", { id: made.undoId, dryRun: true });
  assert.equal(dry.gamemasterAsked, true);
  assert.equal(dry.changes[0].change, "deleted");
  assert.ok((await call("undo", { id: made.undoId })).ok);
});

test("field_help journal: the topic, its pointers, and the instructions' pointer", () => {
  assert.equal(TOPICS.journal.text, JOURNAL_HELP);
  for (const word of ["@UUID[", "#slug", "JournalEntryPage", "slugifyHeading", "ą ć ę ł ń ó ś ź ż", "$1", "TABLE OF CONTENTS", "<audio controls", "showTitle", "headingLevel", "warnings", "[audio: path]", "REFUSED"]) {
    assert.ok(JOURNAL_HELP.includes(word), word);
  }
  const all = [...TOOLS, ...WRITE_TOOLS];
  for (const name of ["journal_create", "journal_update", "journal_get"]) assert.match(all.find((x) => x.name === name).description, /field_help \{topic: "journal"\}/);
  const server = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "server.mjs"), "utf8");
  const instructions = server.match(/const INSTRUCTIONS = `([\s\S]*?)`;/)[1];
  assert.match(instructions, /field_help \{topic: "journal"\}/);
  assert.match(instructions, /Plain HTML is fine: links, images, audio, video/);
  const undo = WRITE_TOOLS.find((x) => x.name === "undo").description;
  assert.match(undo, /deletes what was created.*GM tab.*click/);
  assert.match(undo, /gamemasterAsked/);
});

test("active markup in a journal is refused also when no GM tab writes it (direct write), dry run too", async (t) => {
  const { call, state } = await start(t);
  for (const bad of ['<p onclick="x()">a</p>', "<p>a</p><script>1</script>", '<embed src="a.pdf">', '<a href="javascript:alert(1)">j</a>', '<iframe srcdoc="<b>x</b>"></iframe>']) {
    for (const dryRun of [true, false]) {
      const out = await call("journal_create", { name: "Bad", pages: [{ name: "P", content: `<p>a</p>${bad}` }], dryRun });
      assert.match(out.error ?? "", /not written into documents/, `${bad} ${dryRun}`);
    }
    assert.match((await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: `<p>a</p>${bad}` }] })).error ?? "", /not written/);
  }
  assert.equal(state.journal.filter((j) => j.name === "Bad").length, 0);
  const fine = await call("journal_create", { name: "Fine", pages: [{ name: "P", content: '<audio controls src="a.ogg"></audio><iframe src="x.html"></iframe><video controls src="v.webm"></video>' }] });
  assert.ok(fine.ok, JSON.stringify(fine));
});
