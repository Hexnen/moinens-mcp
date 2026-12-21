// Tools that change actors and journals. They only describe the change; write/engine.mjs carries it out.
import { resolve, folderPath, usedIn, ToolError } from "./tools.mjs";
import { matchDocs, uuidTail } from "../../scripts/match.mjs";
import { pointer } from "./help-tools.mjs";
import { randomId, expand, applyOps } from "./write/diff.mjs";
import { fold, looksLikeHtml } from "./text.mjs";
import { REDACTED } from "./redact.mjs";
import { PAGE_OPTIONS, CATEGORY_INPUT, TEXT_EDIT_INPUT, categoryOf, pageOptions, needsSource, editText, newText } from "./journal-pages.mjs";
import { bool, list, object, str } from "./schema.mjs";
import { checkLinks, pageList, resolvePlaceholders, resolveMacroPlaceholders, sourceOf } from "./journal-links.mjs";

const LEVELS = { inherit: -1, none: 0, limited: 1, observer: 2, owner: 3 };
const STEP = 100000;

const dryRun = bool("Preview the differences without writing");
const folder = str('Folder name, path ("A/B") or id; "" for the root');
const createFolder = { type: "boolean", description: "Create the folder if it does not exist" };
const level = { enum: Object.keys(LEVELS) };
const users = { type: "object", additionalProperties: level, description: "Ownership per user name" };
const token = { type: "object", description: `Default (prototype) token settings, key -> value (prototype_token_change keys). ${pointer("prototype_token")}` };
const system = { type: "object", description: 'System data, nested or with dot paths, e.g. {"attributes.might": 3}. See "schema".' };

const all = (world, type) => [...world.docs.get(type).values()];
const create = (type, data, parent = null, more = {}) => ({ action: "create", type, id: randomId(), parent, data, ...more });
const update = (type, id, data, parent = null) => ({ action: "update", type, id, parent, data });
const remove = (type, id, parent = null) => ({ action: "delete", type, id, parent });

function toHtml(text) {
  if (looksLikeHtml(text) || !text) return text ?? "";
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/** Id of the target folder (null = root), with the ops that create missing ones. */
export function folderTarget(world, type, wanted, make) {
  if (!wanted || wanted === "root" || wanted === "(root)") return { id: null, ops: [] };
  const folders = world.docs.get("Folder");
  const mine = all(world, "Folder").filter((f) => f.type === type);
  const byPath = (path) => mine.filter((f) => fold(folderPath(folders, f._id)) === fold(path));
  const exact = mine.filter((f) => f._id === uuidTail(wanted));
  let hits = exact.length ? exact : byPath(wanted);
  if (!hits.length) hits = mine.filter((f) => fold(f.name) === fold(wanted));
  if (hits.length === 1) return { id: hits[0]._id, ops: [] };
  if (hits.length > 1) throw new ToolError(`several ${type} folders match "${wanted}", use an id: ${hits.map((f) => `${folderPath(folders, f._id)} [${f._id}]`).join("; ")}`);
  if (!make) throw new ToolError(`no ${type} folder "${wanted}" (pass createFolder: true to make it)`);
  const names = wanted.split("/").map((s) => s.trim()).filter(Boolean);
  const ops = [];
  let parent = null;
  for (let i = 0; i < names.length; i++) {
    const found = !ops.length && byPath(names.slice(0, i + 1).join("/"))[0];
    if (found) { parent = found._id; continue; }
    const op = create("Folder", { name: names[i], type, folder: parent });
    ops.push(op);
    parent = op.id;
  }
  return { id: parent, ops };
}

export function ownership(world, a) {
  const out = {};
  if (a.default) out.default = LEVELS[a.default];
  for (const [who, value] of Object.entries(a.users ?? {})) {
    const users = [...world.users.values()];
    const hits = matchDocs(users, who);
    if (hits.length !== 1) throw new ToolError(hits.length ? `several users match "${who}": ${hits.map((u) => u.name).join(", ")}` : `no user "${who}" (users: ${users.map((u) => u.name).join(", ")})`);
    out[hits[0].id] = LEVELS[value];
  }
  if (!Object.keys(out).length) throw new ToolError("give default and/or users");
  return out;
}

const journalRef = (world, ref) => resolve(all(world, "JournalEntry"), ref, "journal");
const actorRef = (world, ref) => resolve(all(world, "Actor"), ref, "actor");

/** The journal as stored, without the secret filter: needed to edit its text safely. */
async function rawJournal(world, ref) {
  const [doc] = await world.raw("JournalEntry", [journalRef(world, ref)._id]);
  if (!doc) throw new ToolError(`no journal "${ref}"`);
  return doc;
}

function newPage(page, sort, categories = []) {
  const type = page.type ?? "text";
  const data = { name: page.name, type, sort, ...pageOptions(page, categories) };
  if (type === "text") data.text = newText(page, toHtml);
  else {
    if (needsSource(type) && !page.src) throw new ToolError(`a ${type} page needs "src"`);
    if (page.src !== undefined) data.src = page.src;
  }
  if (page.format === "markdown" && type !== "text") throw new ToolError("format markdown is for text pages");
  return data;
}

function editPage(world, page, edit, categories = []) {
  const data = { ...pageOptions(edit, categories) };
  if (edit.type !== undefined && edit.type !== page.type) throw new ToolError(`the type of page "${page.name}" (${page.type}) cannot be changed`);
  if (edit.name !== undefined) data.name = edit.name;
  if (edit.src !== undefined) data.src = edit.src;
  const changesText = ["content", "markdown", "append", "prepend", "insert", "find"].some((k) => edit[k] !== undefined);
  if (changesText) {
    if (page.type !== "text") throw new ToolError(`page "${page.name}" is not a text page`);
    data.text = editText(page, edit, { html: toHtml, hidden: (text) => world.redactor.text(text) !== text });
  }
  return data;
}

function itemOp(actorId, item) {
  const parent = { type: "Actor", id: actorId };
  const data = {
    ...(item.name ? { name: item.name } : {}), ...(item.type ? { type: item.type } : {}),
    ...(item.img ? { img: item.img } : {}), ...(item.system ? { system: expand(item.system) } : {}),
  };
  if (item.from) return create("Item", data, parent, { from: item.from });
  if (!item.name || !item.type) throw new ToolError('every new item needs "name" and "type", or "from" (a compendium uuid)');
  return create("Item", data, parent);
}

const newItem = object({
  name: str("Item name"), type: str("Item subtype"), img: str("Image path"), system,
  from: str("Copy this item (compendium or world uuid); other fields override it"),
});

export const noRedacted = (a) => {
  const text = JSON.stringify(a);
  if (text.includes(REDACTED)) throw new ToolError(`the text "${REDACTED}" hides a secret you have not seen; writing it back would destroy the original`);
  if (/… \[\d+ chars total\]/.test(text)) throw new ToolError('the text ends in a "chars total" marker: it was shortened when you read it, writing it back would cut the original. Read the whole value first.');
};

/** more.after(world, args, result): adds to the result of a change that was made (not of a dry run). */
export function writeTool(name, title, description, input, plan, { after, ...more } = {}) {
  return {
    name, title, description, input, write: true, ...more,
    async run(world, a) {
      noRedacted(a);
      // watch: whatever players would notice at once is confirmed by the Gamemaster
      const value = await world.writer.run(async () => ({ tool: name, watch: true, ...(await plan(world, a)), dryRun: !!a.dryRun }));
      return after && !a.dryRun ? after(world, a, value) : value;
    },
  };
}

/** What the result of a creation says about undoing it. */
export const undoCreate = (world) => `undo of this creation deletes it: that needs a Gamemaster tab and the GM's click in Foundry (the dialog waits ${world.writer?.config?.confirmSeconds ?? 45} s)`;

/* ---------- links and headings of journal pages (journal_create, journal_update) ---------- */

const JOURNAL_HELP = 'Rich journals (links, page and heading anchors, table of contents, sound, video, macro buttons): field_help {topic: "journal"}.';
const MAX_LISTED_PAGES = 50;

/** The text fields of a page's data that hold links. */
const textFields = (data) => (data?.text ? ["content", "markdown"].filter((k) => typeof data.text[k] === "string") : []);

/**
 * Links of a journal change: @UUID[page:...] placeholders become the pages' uuids (in the ops), every new link
 * is checked against the world and the journal as it will be. `before` = the stored journal (null when new).
 * Returns what goes into the result: pages with their headings, warnings, links not checked.
 */
function journalLinks(world, journalId, before, ops, { touched = null } = {}) {
  const key = `JournalEntry.${journalId}`;
  const plannedJournal = () => applyOps(new Map([[key, before]]), ops).get(key);
  const pages = plannedJournal()?.pages ?? [];
  const pageOps = ops.flatMap((op) => (op.type === "JournalEntryPage" ? [op.data] : op.type === "JournalEntry" ? op.data?.pages ?? [] : []));
  for (const data of pageOps) for (const k of textFields(data)) data.text[k] = resolvePlaceholders(resolveMacroPlaceholders(data.text[k], world), journalId, pages);
  const journal = plannedJournal();
  const planned = new Map([[key, journal]]);
  const old = new Map((before?.pages ?? []).map((p) => [p._id, p]));
  const texts = ops.flatMap((op) => (op.type === "JournalEntryPage" ? [{ ...op.data, _id: op.id }] : op.type === "JournalEntry" ? op.data?.pages ?? [] : []))
    .filter((d) => textFields(d).length)
    .map((d) => ({ where: `page "${d.name ?? old.get(d._id)?.name ?? d._id}"`, text: sourceOf(d), old: sourceOf(old.get(d._id)) }));
  const { warnings, notChecked } = checkLinks(world, texts, planned);
  return {
    ...journalPages(world, journal, touched, planned),
    ...(warnings.length ? { warnings } : {}),
    ...(notChecked.length ? { linksNotChecked: notChecked } : {}),
  };
}

/** The pages of the journal for the result: all of them, or with many pages only those the change touched. */
function journalPages(world, journal, touched, planned = new Map()) {
  let pages = pageList(journal, world, planned);
  if (!touched || pages.length <= MAX_LISTED_PAGES) return { pages };
  pages = pages.filter((p) => touched.has(p.id));
  return { pages, pagesShown: `only the pages this change touched (the journal has ${journal.pages.length}); journal_get lists all` };
}

/** After the change: the pages as stored (Foundry may have changed the HTML; Markdown pages got theirs in the GM's tab). */
async function storedPages(world, value, touched = null) {
  const id = value?.uuid?.split(".")[1];
  if (!value?.ok || !id) return value;
  try {
    const [doc] = await world.raw("JournalEntry", [id]);
    if (doc) return { ...value, ...journalPages(world, world.redactor.data(doc), touched) };
  } catch { /* the pages as planned stay */ }
  return value;
}

/** Ids of the pages a journal_update touches. */
const touchedPages = (ops) => new Set(ops.filter((op) => op.type === "JournalEntryPage" && op.action !== "delete").map((op) => op.id));

/** Does a change write Markdown pages? Their HTML is made in the Gamemaster's browser. */
const usesMarkdown = (ops) => ops.some((op) => [op.data, ...(op.data?.pages ?? [])].some((d) => d?.text?.format === 2 && typeof d.text.markdown === "string"));

const owned = (world, a) => (a.default || a.users ? { ownership: ownership(world, a) } : {});
const prototype = (a) => (a.token && Object.keys(a.token).length ? { token: a.token } : {});

/** Name, portrait and system data are document changes; the token picture goes through the Gamemaster's
 *  tab, which can also change the tokens already on scenes, all in one dialog. */
function actorUpdate() {
  const plain = writeTool("actor_update", "Edit actor",
    "Change an actor's name, portrait (img: sheet and sidebar), token picture (tokenImg: what new tokens show on the map) or system data; only the fields given. Tokens already on scenes keep their picture unless updatePlaced: true. tokenImg goes with name and img only, not with system. Needs GM tab.",
    object({ actor: str("Actor id or name"), name: str("New name"), img: str("Portrait image path"), tokenImg: str("Default token image path"), updatePlaced: { type: "boolean", description: "Also set tokenImg on this actor's tokens on all scenes" }, system, dryRun }, ["actor"]),
    (world, a) => {
      const data = { ...(a.name !== undefined ? { name: a.name } : {}), ...(a.img !== undefined ? { img: a.img } : {}), ...(a.system ? { system: expand(a.system) } : {}) };
      if (!Object.keys(data).length) throw new ToolError("give name, img, tokenImg or system");
      return { ops: [update("Actor", actorRef(world, a.actor)._id, data)] };
    }, { destructive: true });
  const run = plain.run;
  plain.run = (world, a) => {
    if (a.tokenImg === undefined) {
      if (a.updatePlaced) throw new ToolError("updatePlaced goes with tokenImg");
      return run(world, a);
    }
    noRedacted(a);
    if (a.system) throw new ToolError("change system data in a separate call from tokenImg");
    const actor = actorRef(world, a.actor);
    return world.writer.act({
      tool: "actor_update", title: `token image of "${actor.name}"`, confirm: true,
      data: { kind: "actor_token_image", actor: actor._id, name: a.name, img: a.img, tokenImg: a.tokenImg, updatePlaced: !!a.updatePlaced, dryRun: !!a.dryRun },
    });
  };
  return plain;
}

export const WRITE_TOOLS = [
  writeTool("journal_create", "Create journal", `Create a journal entry with pages. Page content is HTML or plain text; format: "markdown" makes a Markdown page. Pages can have a category (categories lists them first), a caption (image), heading options, video options, or a system-defined type with its system data. Links to pages of this journal: @UUID[page:<page name>#slug]{label}. The result lists every page with its uuid and heading slugs, and warns about broken links and anchors. ${JOURNAL_HELP}`,
    object({
      name: str("Journal name"),
      categories: list(CATEGORY_INPUT, "Categories of the journal, in order"),
      pages: list(object({
        name: str("Page name"), content: str("HTML or plain text (Markdown with format markdown)"), format: { enum: ["html", "markdown"], description: "Text format (default html)" },
        src: str("File path for image/pdf/video pages"), ...PAGE_OPTIONS,
      }, ["name"]), "Pages in order"),
      folder, createFolder, default: level, users: { type: "object", additionalProperties: level, description: "Ownership per user name" }, dryRun,
    }, ["name"]),
    (world, a) => {
      const target = folderTarget(world, "JournalEntry", a.folder, a.createFolder);
      const categories = (a.categories ?? []).map((c, i) => ({ _id: randomId(), name: c.name, sort: (i + 1) * STEP }));
      const pages = (a.pages ?? []).map((p, i) => ({ _id: randomId(), ...newPage(p, (i + 1) * STEP, categories) }));
      const op = create("JournalEntry", { name: a.name, folder: target.id, pages, ...(categories.length ? { categories } : {}), ...(a.default || a.users ? { ownership: ownership(world, a) } : {}) });
      const links = journalLinks(world, op.id, null, [op]);
      return { ops: [...target.ops, op], ...(usesMarkdown([op]) ? { tab: true } : {}), extra: { uuid: `JournalEntry.${op.id}`, ...links, undo: undoCreate(world) } };
    }, { after: (world, a, value) => storedPages(world, value) }),

  writeTool("journal_update", "Edit journal",
    "Rename a journal; add, edit, remove or reorder its pages and categories. Page text: content (whole), markdown (whole, as Markdown), append, prepend, insert {text, before|after}, find/replace (all: true = every occurrence); Markdown pages (journal_get shows format) are edited as Markdown source, which needs GM tab (it makes the HTML). Page options: type of a new page (system-defined ones with system data), category, caption (image), showTitle/headingLevel, video {controls, loop, autoplay, volume, timestamp, width, height}. Categories: addCategories, editCategories, removeCategories (their pages become uncategorized), categoryOrder. To change a fragment use find/replace on the stored text (journal_get html: true). Removing pages needs GM confirmation. Links to pages of this journal (new ones too): @UUID[page:<page name>#slug]{label}. The result lists the pages with uuids and heading slugs and warns about broken links and anchors. " + JOURNAL_HELP,
    object({
      journal: str("Journal id or name"), name: str("New name"),
      addPages: list(object({ name: str("Page name"), content: str("HTML or plain text (Markdown with format markdown)"), format: { enum: ["html", "markdown"], description: "Text format of a new page (default html)" }, src: str("File path"), ...PAGE_OPTIONS }, ["name"]), "Appended pages"),
      editPages: list(object({ page: str("Page id or name"), name: str("New name"), src: str("File path"), ...TEXT_EDIT_INPUT, ...PAGE_OPTIONS }, ["page"]), "Changes to existing pages"),
      removePages: list(str("Page id or name")), pageOrder: list(str("Page id or name"), "These pages first, in this order"),
      addCategories: list(CATEGORY_INPUT, "New categories, after the existing ones"),
      editCategories: list(object({ category: str("Category id or name"), name: str("New name") }, ["category", "name"]), "Renamed categories"),
      removeCategories: list(str("Category id or name")), categoryOrder: list(str("Category id or name"), "These categories first, in this order"), dryRun,
    }, ["journal"]),
    async (world, a) => {
      const journal = await rawJournal(world, a.journal);
      const parent = { type: "JournalEntry", id: journal._id };
      const pages = [...(journal.pages ?? [])].sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0));
      const page = (ref) => resolve(pages, ref, "page");
      // categories: existing ones, then the new ones, so that pages can name either
      const own = [...(journal.categories ?? [])].sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0));
      let lastCategory = own.at(-1)?.sort ?? 0;
      const newCategories = (a.addCategories ?? []).map((c) => create("JournalEntryCategory", { name: c.name, sort: (lastCategory += STEP) }, parent));
      const categories = [...own, ...newCategories.map((o) => ({ _id: o.id, ...o.data }))];
      const categoryChanges = new Map();
      for (const edit of a.editCategories ?? []) categoryChanges.set(categoryOf(categories, edit.category), { name: edit.name });
      const goneCategories = (a.removeCategories ?? []).map((ref) => categoryOf(categories, ref));
      if (a.categoryOrder?.length) {
        const known = categories.filter((c) => !goneCategories.includes(c._id));
        const first = a.categoryOrder.map((ref) => resolve(known, ref, "category"));
        [...new Set([...first, ...known])].forEach((c, i) => {
          const sort = (i + 1) * STEP;
          const fresh = newCategories.find((o) => o.id === c._id);
          if (fresh) fresh.data.sort = sort;
          else if (c.sort !== sort) categoryChanges.set(c._id, { ...categoryChanges.get(c._id), sort });
        });
      }
      const pageCategories = categories.filter((c) => !goneCategories.includes(c._id));
      const changes = new Map(); // one op per page
      const change = (id, data) => changes.set(id, { ...changes.get(id), ...data });
      for (const edit of a.editPages ?? []) {
        const old = page(edit.page);
        const current = { ...old, ...changes.get(old._id), type: old.type };
        change(old._id, editPage(world, current, edit, pageCategories));
      }
      const removed = (a.removePages ?? []).map((ref) => page(ref)._id);
      // pages of a removed category stay, without it
      for (const p of pages) if (goneCategories.includes(p.category) && !removed.includes(p._id) && changes.get(p._id)?.category === undefined) change(p._id, { category: null });
      let last = pages.at(-1)?.sort ?? 0;
      const added = (a.addPages ?? []).map((p) => create("JournalEntryPage", newPage(p, (last += STEP), pageCategories), parent));
      if (a.pageOrder?.length) {
        const known = [...pages.filter((p) => !removed.includes(p._id)), ...added.map((o) => ({ _id: o.id, ...o.data }))];
        const first = a.pageOrder.map((ref) => resolve(known, ref, "page"));
        const order = [...new Set([...first, ...known])];
        order.forEach((p, i) => {
          const sort = (i + 1) * STEP;
          const fresh = added.find((o) => o.id === p._id);
          if (fresh) fresh.data.sort = sort;
          else if (p.sort !== sort) change(p._id, { sort });
        });
      }
      const ops = [
        ...(a.name !== undefined ? [update("JournalEntry", journal._id, { name: a.name })] : []),
        ...newCategories,
        ...[...categoryChanges].filter(([id]) => !goneCategories.includes(id) && own.some((c) => c._id === id)).map(([id, data]) => update("JournalEntryCategory", id, data, parent)),
        ...[...changes].filter(([id, data]) => !removed.includes(id) && Object.keys(data).length).map(([id, data]) => update("JournalEntryPage", id, data, parent)),
        ...added,
        ...removed.map((id) => remove("JournalEntryPage", id, parent)),
        ...goneCategories.filter((id) => own.some((c) => c._id === id)).map((id) => remove("JournalEntryCategory", id, parent)),
      ];
      const links = journalLinks(world, journal._id, journal, ops, { touched: touchedPages(ops) });
      return { ops, ...(usesMarkdown(ops) ? { tab: true } : {}), extra: { uuid: `JournalEntry.${journal._id}`, ...links } };
    }, { destructive: true, after: (world, a, value) => storedPages(world, value, value?.pagesShown ? new Set(value.pages.map((p) => p.id)) : null) }),

  writeTool("journal_move", "Move journal", "Put a journal entry into a sidebar journal folder: folder by name, path (\"A/B\") or id, \"\" = root. createFolder: true creates a missing folder and its missing parents. Only the folder changes; undo with undo.",
    object({ journal: str("Journal id or name"), folder, createFolder, dryRun }, ["journal", "folder"]),
    (world, a) => {
      const journal = journalRef(world, a.journal);
      const target = folderTarget(world, "JournalEntry", a.folder, a.createFolder);
      return { ops: [...target.ops, update("JournalEntry", journal._id, { folder: target.id })] };
    }),

  writeTool("journal_ownership", "Journal permissions", "Who may see or edit a journal, or with `page` one page of it. Levels: inherit, none, limited, observer, owner.",
    object({ journal: str("Journal id or name"), page: str("Page id or name"), default: level, users, dryRun }, ["journal"]),
    (world, a) => {
      const journal = journalRef(world, a.journal);
      const data = { ownership: ownership(world, a) };
      if (!a.page) return { ops: [update("JournalEntry", journal._id, data)] };
      const page = resolve(journal.pages ?? [], a.page, "page");
      return { ops: [update("JournalEntryPage", page._id, data, { type: "JournalEntry", id: journal._id })] };
    },
    { destructive: true }),

  writeTool("journal_delete", "Delete journal", "Delete a journal with its pages. Needs GM tab; GM confirms. Can be undone.",
    object({ journal: str("Journal id or name"), dryRun }, ["journal"]),
    (world, a) => {
      const id = journalRef(world, a.journal)._id;
      const used = usedIn(world, "JournalEntry", id);
      return { ops: [remove("JournalEntry", id)], ...(Object.keys(used).length ? { extra: { usedIn: used } } : {}) };
    }, { destructive: true }),

  writeTool("actor_create", "Create actor",
    'Create an actor (NPC, character...) with its items and powers, permissions and default token, in one call. Check "schema" for the system fields and take existing items from compendiums with "from" where possible. img is the portrait; token.src the picture on the map. Needs GM tab.',
    object({ name: str("Actor name"), type: str("Actor subtype"), img: str("Image path"), system, items: list(newItem, "Items and powers"), folder, createFolder, default: level, users, token, dryRun }, ["name", "type"]),
    (world, a) => {
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      const op = create("Actor", { name: a.name, type: a.type, folder: target.id, ...(a.img ? { img: a.img } : {}), ...(a.system ? { system: expand(a.system) } : {}), ...owned(world, a) }, null, prototype(a));
      return { ops: [...target.ops, op, ...(a.items ?? []).map((i) => itemOp(op.id, i))], extra: { uuid: `Actor.${op.id}`, undo: undoCreate(world) } };
    }, { help: (a) => (a.token ? ["prototype_token"] : []) }),

  actorUpdate(),

  writeTool("actor_items", "Edit actor items",
    "Add, change or remove an actor's items and powers. Needs GM tab; removing also needs GM confirmation.",
    object({
      actor: str("Actor id or name"),
      add: list(newItem, "New items"),
      update: list(object({ item: str("Item id or name"), name: str("New name"), img: str("Image path"), system }, ["item"])),
      remove: list(str("Item id or name")), dryRun,
    }, ["actor"]),
    (world, a) => {
      const actor = actorRef(world, a.actor);
      const parent = { type: "Actor", id: actor._id };
      const item = (ref) => resolve(actor.items ?? [], ref, "item")._id;
      return { ops: [
        ...(a.add ?? []).map((i) => itemOp(actor._id, i)),
        ...(a.update ?? []).map((u) => {
          const { item: ref, system: data, ...rest } = u;
          return update("Item", item(ref), { ...rest, ...(data ? { system: expand(data) } : {}) }, parent);
        }),
        ...(a.remove ?? []).map((ref) => remove("Item", item(ref), parent)),
      ] };
    }, { destructive: true }),

  writeTool("actor_import", "Import actor", "Copy an actor from a compendium (uuid from search/list_packs) into the world, optionally with permissions and default token settings. Needs GM tab.",
    object({ from: str("Compendium.pkg.pack.Actor.id"), name: str("New name"), folder, createFolder, default: level, users, token, dryRun }, ["from"]),
    (world, a) => {
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      const op = create("Actor", { ...(a.name ? { name: a.name } : {}), folder: target.id, ...owned(world, a) }, null, { from: a.from, ...prototype(a) });
      return { ops: [...target.ops, op], extra: { uuid: `Actor.${op.id}`, undo: undoCreate(world) } };
    }, { help: (a) => (a.token ? ["prototype_token"] : []) }),

  writeTool("actor_move", "Move actor", "Put an actor into a folder. Needs GM tab.",
    object({ actor: str("Actor id or name"), folder, createFolder, dryRun }, ["actor", "folder"]),
    (world, a) => {
      const actor = actorRef(world, a.actor);
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      return { ops: [...target.ops, update("Actor", actor._id, { folder: target.id })] };
    }),

  writeTool("actor_ownership", "Actor permissions", "Who may see or control an actor. Needs GM tab.",
    object({ actor: str("Actor id or name"), default: level, users: { type: "object", additionalProperties: level }, dryRun }, ["actor"]),
    (world, a) => ({ ops: [update("Actor", actorRef(world, a.actor)._id, { ownership: ownership(world, a) })] }),
    { destructive: true }),

  writeTool("actor_delete", "Delete actor", "Delete an actor with its items. Needs GM tab; GM confirms. Can be undone.",
    object({ actor: str("Actor id or name"), dryRun }, ["actor"]),
    (world, a) => {
      const id = actorRef(world, a.actor)._id;
      const used = usedIn(world, "Actor", id);
      return { ops: [remove("Actor", id)], ...(Object.keys(used).length ? { extra: { usedIn: used } } : {}) };
    }, { destructive: true }),

  {
    name: "schema",
    title: "Field schema",
    description: "The real fields of a document type (Actor, Item, JournalEntry, RollTable, Playlist, Scene... and their embedded documents) from the data models of Foundry and the game system. Without subtype lists the subtypes. Needs GM tab.",
    input: object({ type: { enum: ["Actor", "Item", "JournalEntry", "JournalEntryPage", "RollTable", "TableResult", "Playlist", "PlaylistSound", "Cards", "Card", "Scene", "Folder"] }, subtype: str("e.g. npc, power") }, ["type"]),
    run: (world, a) => world.writer.schema(a.type, a.subtype),
  },
  {
    name: "undo",
    title: "Undo a change",
    description: "Take back a change made through this server (default: the latest one not yet undone). Undoing a creation deletes what was created: that needs a GM tab and the GM's click in Foundry (the dialog waits 45 s). A document changed again after the change is refused, naming the later change of this server to undo first (or force: true). dryRun says whether the GM will be asked (gamemasterAsked).",
    input: object({ id: str("undoId from a result or from history"), force: { type: "boolean", description: "Overwrite changes made since by somebody else; only when the user says so" }, dryRun }),
    write: true,
    destructive: true,
    run: (world, a) => world.writer.undo(a),
  },
  {
    name: "history",
    title: "Change history",
    description: "Changes made through this server in this world, newest first.",
    input: object({ limit: { type: "integer", minimum: 1, maximum: 100 } }),
    run: (world, a) => ({ changes: world.writer.summary(a.limit) }),
  },
];
