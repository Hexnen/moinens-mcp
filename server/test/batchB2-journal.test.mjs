// Batch B2 journals: categories, page options, system page types, Markdown pages edited as Markdown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { setup } from "./harness.mjs";
import { withMarkdown, markdownToHtml } from "../../scripts/journal-markdown.mjs";
import { checkOp } from "../../scripts/guard.mjs";

async function start(t, { tab = false } = {}) {
  const made = await setup();
  t.after(() => { made.world.close(); rmSync(made.dir, { recursive: true, force: true }); });
  made.socket().gmTab = tab;
  return made;
}
const page = (journal, id) => journal().pages.find((p) => p._id === id);

test("categories are added, used by pages, renamed, ordered and removed, and undo brings them back", async (t) => {
  const { call, journal, socket } = await start(t);
  const out = await call("journal_update", {
    journal: "j1",
    addCategories: [{ name: "Places" }, { name: "People" }],
    editPages: [{ page: "First", category: "places" }, { page: "Later", category: "People" }],
    addPages: [{ name: "Map", type: "image", src: "maps/a.webp", caption: "The docks", category: "Places", showTitle: false, headingLevel: 3 }],
  });
  assert.ok(out.ok, JSON.stringify(out));
  const [places, people] = journal().categories;
  assert.deepEqual([places.name, people.name], ["Places", "People"]);
  assert.equal(page(journal, "p1").category, places._id);
  assert.equal(page(journal, "p2").category, people._id);
  const map = journal().pages.find((p) => p.name === "Map");
  assert.deepEqual([map.image.caption, map.title, map.category], ["The docks", { show: false, level: 3 }, places._id]);

  await call("journal_update", { journal: "j1", editCategories: [{ category: "People", name: "NPCs" }], categoryOrder: ["People"] });
  assert.deepEqual(journal().categories.map((c) => c.name).sort(), ["NPCs", "Places"]);
  assert.ok(journal().categories.find((c) => c.name === "NPCs").sort < journal().categories.find((c) => c.name === "Places").sort);

  socket().gmTab = true; // deleting is confirmed in Foundry
  const removed = await call("journal_update", { journal: "j1", removeCategories: ["Places"] });
  assert.equal(journal().categories.length, 1);
  assert.equal(page(journal, "p1").category, null);
  assert.equal(journal().pages.find((p) => p.name === "Map").category, null);
  const undone = await call("undo", { id: removed.undoId });
  assert.ok(undone.ok !== false, JSON.stringify(undone));
  assert.equal(journal().categories.length, 2);
  assert.equal(page(journal, "p1").category, places._id);
});

test("journal_get shows categories, the format of text pages and page options", async (t) => {
  const { call, journal, socket } = await start(t);
  journal().categories = [{ _id: "cat1", name: "Places", sort: 1 }];
  Object.assign(page(journal, "p1"), { category: "cat1", title: { show: false, level: 2 }, text: { format: 2, markdown: "# M", content: "<h1>M</h1>" } });
  socket().receive("modifyDocument", { type: "JournalEntry", action: "update", operation: {}, result: [{ _id: "j1" }] }); // the world copy re-reads it
  const read = await call("journal_get", { journal: "j1", maxChars: 200 });
  assert.deepEqual(read.categories, [{ id: "cat1", name: "Places" }]);
  const first = read.pages.find((p) => p.id === "p1");
  assert.deepEqual([first.category, first.format], ["Places", "markdown"]);
  const one = await call("journal_get", { journal: "j1", page: "First", html: true });
  assert.deepEqual([one.page.title, one.page.text], [{ show: false, level: 2 }, "# M"]);
  assert.equal((await call("journal_get", { journal: "j1", page: "Later" })).page.format, "html");
});

test("a new journal gets categories and pages that name them", async (t) => {
  const { call, state } = await start(t);
  const out = await call("journal_create", {
    name: "Campaign", categories: [{ name: "Acts" }],
    pages: [{ name: "Act 1", content: "Start", category: "Acts" }, { name: "Loose", content: "x", category: "" }],
  });
  assert.ok(out.ok, JSON.stringify(out));
  const made = state.journal.find((j) => j.name === "Campaign");
  assert.equal(made.categories.length, 1);
  assert.equal(made.pages[0].category, made.categories[0]._id);
  assert.equal(made.pages[1].category, null);
  assert.match((await call("journal_create", { name: "Bad", pages: [{ name: "P", category: "none such" }] })).error, /no category/);
});

test("page options are checked", async (t) => {
  const { call, journal } = await start(t);
  const edit = (page) => call("journal_update", { journal: "j1", editPages: [page] });
  assert.match((await edit({ page: "First", headingLevel: 9 })).error, /headingLevel/);
  assert.match((await edit({ page: "First", video: { volume: 3 } })).error, /volume/);
  assert.match((await edit({ page: "First", video: { speed: 2 } })).error, /no "speed"/);
  assert.match((await edit({ page: "First", type: "image" })).error, /cannot be changed/);
  assert.match((await call("journal_update", { journal: "j1", addPages: [{ name: "V", type: "video" }] })).error, /needs "src"/);
  const ok = await call("journal_update", { journal: "j1", addPages: [{ name: "Clip", type: "video", src: "v/a.webm", video: { loop: true, autoplay: false, volume: 0.25, timestamp: 12, width: 640 } }] });
  assert.ok(ok.ok);
  assert.deepEqual(journal().pages.find((p) => p.name === "Clip").video, { loop: true, autoplay: false, volume: 0.25, timestamp: 12, width: 640 });
  const read = await call("journal_get", { journal: "j1", page: "Clip" });
  assert.equal(read.page.video.loop, true);
});

test("a page of a system-defined type takes its system data", async (t) => {
  const { call, journal } = await start(t);
  const out = await call("journal_update", { journal: "j1", addPages: [{ name: "Faction", type: "faction", system: { "reputation.value": 3, motto: "Onward" } }] });
  assert.ok(out.ok, JSON.stringify(out));
  const made = journal().pages.find((p) => p.name === "Faction");
  assert.deepEqual([made.type, made.system, made.src], ["faction", { reputation: { value: 3 }, motto: "Onward" }, undefined]);
  assert.equal((await call("journal_get", { journal: "j1", page: "Faction" })).page.system.motto, "Onward");
  const more = await call("journal_update", { journal: "j1", editPages: [{ page: "Faction", system: { "reputation.value": 5 } }] });
  assert.ok(more.ok);
  assert.deepEqual(journal().pages.find((p) => p.name === "Faction").system, { reputation: { value: 5 }, motto: "Onward" });
  assert.match((await call("journal_update", { journal: "j1", editPages: [{ page: "Faction", content: "text" }] })).error, /not a text page/);
});

test("parts of an HTML page: insert, prepend and replace everywhere", async (t) => {
  const { call, journal } = await start(t);
  journal().pages.find((p) => p._id === "p2").text.content = "<p>a cat</p><p>a cat again</p>";
  const run = (edit) => call("journal_update", { journal: "j1", editPages: [{ page: "Later", ...edit }] });
  assert.match((await run({ find: "cat", replace: "dog" })).error, /exactly once in page "Later" \(found 2; all: true/);
  assert.ok((await run({ find: "cat", replace: "dog", all: true })).ok);
  assert.equal(page(journal, "p2").text.content, "<p>a dog</p><p>a dog again</p>");
  assert.ok((await run({ insert: { text: "<b>big</b> ", before: "dog again" } })).ok);
  assert.ok((await run({ insert: { text: "<hr>", after: "<p>a dog</p>" } })).ok);
  assert.ok((await run({ prepend: "Intro" })).ok);
  assert.equal(page(journal, "p2").text.content, "<p>Intro</p><p>a dog</p><hr><p>a <b>big</b> dog again</p>");
  assert.match((await run({ insert: { text: "x", before: "dog" } })).error, /exactly once/);
  assert.match((await run({ insert: { text: "x" } })).error, /before or after/);
  assert.match((await run({ content: "a", markdown: "b" })).error, /either content/);
});

test("Markdown pages are edited as Markdown and need the Gamemaster tab", async (t) => {
  const made = await start(t);
  const { call, journal, socket } = made;
  const body = "# Docks\n\nThe *old* docks.\n\n- rope\n- nets";
  Object.assign(page(journal, "p2"), { text: { format: 2, markdown: body, content: "<h1>Docks</h1>" } });
  const dry = await call("journal_update", { journal: "j1", editPages: [{ page: "Later", append: "More." }], dryRun: true });
  assert.match(dry.error, /Gamemaster/);

  socket().gmTab = true;
  const run = (edit) => call("journal_update", { journal: "j1", editPages: [{ page: "Later", ...edit }] });
  assert.ok((await run({ append: "More." })).ok);
  assert.deepEqual(page(journal, "p2").text, { format: 2, markdown: `${body}\n\nMore.`, content: "<h1>Docks</h1>" });
  assert.ok((await run({ prepend: "> Note" })).ok);
  assert.ok((await run({ find: "*old*", replace: "**ancient**" })).ok);
  assert.ok((await run({ insert: { text: "\n- ropes", after: "- rope" } })).ok);
  assert.equal(page(journal, "p2").text.markdown, `> Note\n\n# Docks\n\nThe **ancient** docks.\n\n- rope\n- ropes\n- nets\n\nMore.`.replace("- rope\n- ropes\n- nets", "- rope\n- ropes\n- nets"));
  assert.equal(page(journal, "p2").text.format, 2);
  // the whole page, and an HTML page turned into Markdown
  assert.ok((await run({ markdown: "# New" })).ok);
  assert.equal(page(journal, "p2").text.markdown, "# New");
  assert.ok((await call("journal_update", { journal: "j1", editPages: [{ page: "First", markdown: "## Hello" }] })).ok);
  assert.deepEqual([page(journal, "p1").text.format, page(journal, "p1").text.markdown], [2, "## Hello"]);
});

test("a new Markdown page", async (t) => {
  const { call, journal } = await start(t, { tab: true });
  const out = await call("journal_update", { journal: "j1", addPages: [{ name: "Notes", format: "markdown", content: "# T\n\ntext" }] });
  assert.ok(out.ok, JSON.stringify(out));
  assert.deepEqual(journal().pages.find((p) => p.name === "Notes").text, { markdown: "# T\n\ntext", format: 2 });
  assert.match((await call("journal_update", { journal: "j1", addPages: [{ name: "Pic", type: "image", src: "a.webp", format: "markdown" }] })).error, /text pages/);
});

test("the bridge makes the HTML of Markdown pages, also in a new journal, and guards the new documents", () => {
  const converted = [];
  globalThis.showdown = { Converter: class { constructor(options) { this.options = options; } makeHtml(md) { converted.push(this.options); return `<html>${md}</html>`; } } };
  globalThis.CONST = { SHOWDOWN_OPTIONS: { tables: true } };
  const page = withMarkdown({ type: "JournalEntryPage", action: "update", id: "p", data: { text: { format: 2, markdown: "# A" } } });
  assert.equal(page.data.text.content, "<html># A</html>");
  assert.deepEqual(converted[0], { tables: true });
  const entry = withMarkdown({ type: "JournalEntry", action: "create", id: "j", data: { name: "J", pages: [{ name: "x", text: { format: 2, markdown: "m" } }, { name: "y", text: { format: 1, content: "<p>h</p>" } }] } });
  assert.equal(entry.data.pages[0].text.content, "<html>m</html>");
  assert.equal(entry.data.pages[1].text.content, "<p>h</p>");
  const restore = { type: "JournalEntryPage", action: "create", restore: true, data: { text: { format: 2, markdown: "z", content: "kept" } } };
  assert.equal(withMarkdown(restore), restore);
  assert.equal(markdownToHtml("q"), "<html>q</html>");
  delete globalThis.showdown;
  assert.throws(() => markdownToHtml("q"), /no showdown/);
  delete globalThis.CONST;
  // categories and the new page keys are accepted by the guard, other keys are not
  const parent = { type: "JournalEntry", id: "j" };
  checkOp({ action: "create", type: "JournalEntryCategory", id: "c", parent, data: { _id: "c", name: "A", sort: 1 } });
  checkOp({ action: "update", type: "JournalEntryPage", id: "p", parent, data: { category: "c", system: { a: 1 }, image: { caption: "x" }, title: { level: 2 }, video: { loop: true } } });
  assert.throws(() => checkOp({ action: "update", type: "JournalEntryCategory", id: "c", parent, data: { flags: {} } }), /cannot be written/);
});
