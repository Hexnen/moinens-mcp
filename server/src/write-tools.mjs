// Tools that change actors and journals. They only describe the change; write/engine.mjs carries it out.
import { resolve, folderPath, ToolError } from "./tools.mjs";
import { randomId, expand } from "./write/diff.mjs";
import { fold, looksLikeHtml } from "./text.mjs";
import { REDACTED } from "./redact.mjs";

const LEVELS = { inherit: -1, none: 0, limited: 1, observer: 2, owner: 3 };
const PAGE_TYPES = ["text", "image", "pdf", "video"];
const STEP = 100000;

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const list = (items, description) => ({ type: "array", items, description });
const dryRun = { type: "boolean", description: "Preview the differences without writing" };
const folder = str('Folder name, path ("A/B") or id; "" for the root');
const createFolder = { type: "boolean", description: "Create the folder if it does not exist" };
const level = { enum: Object.keys(LEVELS) };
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
  const exact = mine.filter((f) => f._id === wanted);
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
    const user = users.find((u) => u.id === who) ?? users.find((u) => fold(u.name) === fold(who));
    if (!user) throw new ToolError(`no user "${who}" (users: ${users.map((u) => u.name).join(", ")})`);
    out[user.id] = LEVELS[value];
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

function newPage(page, sort) {
  const type = page.type ?? "text";
  const data = { name: page.name, type, sort };
  if (type === "text") data.text = { content: toHtml(page.content), format: 1 };
  else {
    if (!page.src) throw new ToolError(`a ${type} page needs "src"`);
    data.src = page.src;
  }
  return data;
}

function editPage(world, page, edit) {
  const data = {};
  if (edit.name !== undefined) data.name = edit.name;
  if (edit.src !== undefined) data.src = edit.src;
  const changesText = edit.content !== undefined || edit.append !== undefined || edit.find !== undefined;
  if (changesText) {
    if (page.type !== "text") throw new ToolError(`page "${page.name}" is not a text page`);
    const markdown = page.text?.format === 2;
    let html = page.text?.content ?? "";
    if (edit.content !== undefined) {
      const current = markdown ? page.text.markdown ?? "" : html;
      if (world.redactor.text(current) !== current) {
        throw new ToolError(`page "${page.name}" holds something that looks like a credential and is hidden from you; replacing the whole page would lose it. Use find/replace or append.`);
      }
      html = toHtml(edit.content);
    } else if (markdown) throw new ToolError(`page "${page.name}" is written in Markdown: only a full "content" (HTML) replacement is supported`);
    if (edit.find !== undefined) {
      // whether a fragment is found must not depend on text the model may not see: that would spell it out
      if (world.redactor.text(html) !== html) {
        throw new ToolError(`page "${page.name}" holds something that looks like a credential; find/replace is off for it. Use append, or ask the user to edit it.`);
      }
      const parts = html.split(edit.find);
      if (!edit.find || parts.length !== 2) {
        throw new ToolError(`"find" must occur exactly once in page "${page.name}" (found ${edit.find ? parts.length - 1 : 0}); read it with journal_get html: true`);
      }
      html = parts.join(edit.replace ?? "");
    }
    if (edit.append !== undefined) html += toHtml(edit.append);
    data.text = { content: html, format: 1, ...(markdown ? { markdown: "" } : {}) };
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

export function writeTool(name, title, description, input, plan, more = {}) {
  return {
    name, title, description, input, write: true, ...more,
    async run(world, a) {
      noRedacted(a);
      // watch: whatever players would notice at once is confirmed by the Gamemaster
      return world.writer.run(async () => ({ tool: name, watch: true, ...(await plan(world, a)), dryRun: !!a.dryRun }));
    },
  };
}

export const WRITE_TOOLS = [
  writeTool("journal_create", "Create journal", "Create a journal entry with pages. Page content is HTML or plain text.",
    object({
      name: str("Journal name"),
      pages: list(object({ name: str("Page name"), content: str("HTML or plain text"), type: { enum: PAGE_TYPES }, src: str("File path for image/pdf/video pages") }, ["name"]), "Pages in order"),
      folder, createFolder, default: level, users: { type: "object", additionalProperties: level, description: "Ownership per user name" }, dryRun,
    }, ["name"]),
    (world, a) => {
      const target = folderTarget(world, "JournalEntry", a.folder, a.createFolder);
      const pages = (a.pages ?? []).map((p, i) => ({ _id: randomId(), ...newPage(p, (i + 1) * STEP) }));
      const op = create("JournalEntry", { name: a.name, folder: target.id, pages, ...(a.default || a.users ? { ownership: ownership(world, a) } : {}) });
      return { ops: [...target.ops, op], extra: { uuid: `JournalEntry.${op.id}` } };
    }),

  writeTool("journal_update", "Edit journal",
    "Rename a journal; add, edit, remove or reorder its pages. To change a fragment use find/replace on the stored HTML (journal_get html: true). Removing pages needs the Gamemaster's confirmation.",
    object({
      journal: str("Journal id or name"), name: str("New name"),
      addPages: list(object({ name: str("Page name"), content: str("HTML or plain text"), type: { enum: PAGE_TYPES }, src: str("File path") }, ["name"]), "Appended pages"),
      editPages: list(object({
        page: str("Page id or name"), name: str("New name"), content: str("Replace the whole text"), append: str("Add at the end"),
        find: str("Exact fragment of the stored HTML, occurring once"), replace: str("Its replacement"), src: str("File path"),
      }, ["page"]), "Changes to existing pages"),
      removePages: list(str("Page id or name")), pageOrder: list(str("Page id or name"), "These pages first, in this order"), dryRun,
    }, ["journal"]),
    async (world, a) => {
      const journal = await rawJournal(world, a.journal);
      const parent = { type: "JournalEntry", id: journal._id };
      const pages = [...(journal.pages ?? [])].sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0));
      const page = (ref) => resolve(pages, ref, "page");
      const changes = new Map(); // one op per page
      const change = (id, data) => changes.set(id, { ...changes.get(id), ...data });
      for (const edit of a.editPages ?? []) {
        const old = page(edit.page);
        const current = { ...old, ...changes.get(old._id), type: old.type };
        change(old._id, editPage(world, current, edit));
      }
      const removed = (a.removePages ?? []).map((ref) => page(ref)._id);
      let last = pages.at(-1)?.sort ?? 0;
      const added = (a.addPages ?? []).map((p) => create("JournalEntryPage", newPage(p, (last += STEP)), parent));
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
        ...[...changes].filter(([id, data]) => !removed.includes(id) && Object.keys(data).length).map(([id, data]) => update("JournalEntryPage", id, data, parent)),
        ...added,
        ...removed.map((id) => remove("JournalEntryPage", id, parent)),
      ];
      return { ops, extra: { uuid: `JournalEntry.${journal._id}` } };
    }, { destructive: true }),

  writeTool("journal_move", "Move journal", "Put a journal into a folder.",
    object({ journal: str("Journal id or name"), folder, createFolder, dryRun }, ["journal", "folder"]),
    (world, a) => {
      const journal = journalRef(world, a.journal);
      const target = folderTarget(world, "JournalEntry", a.folder, a.createFolder);
      return { ops: [...target.ops, update("JournalEntry", journal._id, { folder: target.id })] };
    }),

  writeTool("journal_ownership", "Journal permissions", "Who may see or edit a journal. Levels: inherit, none, limited, observer, owner.",
    object({ journal: str("Journal id or name"), default: level, users: { type: "object", additionalProperties: level }, dryRun }, ["journal"]),
    (world, a) => ({ ops: [update("JournalEntry", journalRef(world, a.journal)._id, { ownership: ownership(world, a) })] }),
    { destructive: true }),

  writeTool("journal_delete", "Delete journal", "Delete a journal with its pages. Needs a Gamemaster tab: the Gamemaster confirms in Foundry. Can be undone.",
    object({ journal: str("Journal id or name"), dryRun }, ["journal"]),
    (world, a) => ({ ops: [remove("JournalEntry", journalRef(world, a.journal)._id)] }), { destructive: true }),

  writeTool("actor_create", "Create actor",
    'Create an actor (NPC, character...) with its items and powers. Check "schema" for the system fields and take existing items from compendiums with "from" where possible. Needs a Gamemaster tab.',
    object({ name: str("Actor name"), type: str("Actor subtype"), img: str("Image path"), system, items: list(newItem, "Items and powers"), folder, createFolder, dryRun }, ["name", "type"]),
    (world, a) => {
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      const op = create("Actor", { name: a.name, type: a.type, folder: target.id, ...(a.img ? { img: a.img } : {}), ...(a.system ? { system: expand(a.system) } : {}) });
      return { ops: [...target.ops, op, ...(a.items ?? []).map((i) => itemOp(op.id, i))], extra: { uuid: `Actor.${op.id}` } };
    }),

  writeTool("actor_update", "Edit actor", "Change an actor's name, image or system data (only the fields given). Needs a Gamemaster tab.",
    object({ actor: str("Actor id or name"), name: str("New name"), img: str("Image path"), system, dryRun }, ["actor"]),
    (world, a) => {
      const data = { ...(a.name !== undefined ? { name: a.name } : {}), ...(a.img !== undefined ? { img: a.img } : {}), ...(a.system ? { system: expand(a.system) } : {}) };
      if (!Object.keys(data).length) throw new ToolError("give name, img or system");
      return { ops: [update("Actor", actorRef(world, a.actor)._id, data)] };
    }, { destructive: true }),

  writeTool("actor_items", "Edit actor items",
    "Add, change or remove an actor's items and powers. Needs a Gamemaster tab; removing also needs the Gamemaster's confirmation.",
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

  writeTool("actor_import", "Import actor", "Copy an actor from a compendium (uuid from search/list_packs) into the world. Needs a Gamemaster tab.",
    object({ from: str("Compendium.pkg.pack.Actor.id"), name: str("New name"), folder, createFolder, dryRun }, ["from"]),
    (world, a) => {
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      const op = create("Actor", { ...(a.name ? { name: a.name } : {}), folder: target.id }, null, { from: a.from });
      return { ops: [...target.ops, op], extra: { uuid: `Actor.${op.id}` } };
    }),

  writeTool("actor_move", "Move actor", "Put an actor into a folder. Needs a Gamemaster tab.",
    object({ actor: str("Actor id or name"), folder, createFolder, dryRun }, ["actor", "folder"]),
    (world, a) => {
      const actor = actorRef(world, a.actor);
      const target = folderTarget(world, "Actor", a.folder, a.createFolder);
      return { ops: [...target.ops, update("Actor", actor._id, { folder: target.id })] };
    }),

  writeTool("actor_ownership", "Actor permissions", "Who may see or control an actor. Needs a Gamemaster tab.",
    object({ actor: str("Actor id or name"), default: level, users: { type: "object", additionalProperties: level }, dryRun }, ["actor"]),
    (world, a) => ({ ops: [update("Actor", actorRef(world, a.actor)._id, { ownership: ownership(world, a) })] }),
    { destructive: true }),

  writeTool("actor_delete", "Delete actor", "Delete an actor with its items. Needs a Gamemaster tab: the Gamemaster confirms in Foundry. Can be undone.",
    object({ actor: str("Actor id or name"), dryRun }, ["actor"]),
    (world, a) => ({ ops: [remove("Actor", actorRef(world, a.actor)._id)] }), { destructive: true }),

  {
    name: "schema",
    title: "Field schema",
    description: "The real fields of a document type (Actor, Item, JournalEntry, RollTable, Playlist, Scene... and their embedded documents) from the data models of Foundry and the game system. Without subtype lists the subtypes. Needs a Gamemaster tab.",
    input: object({ type: { enum: ["Actor", "Item", "JournalEntry", "JournalEntryPage", "RollTable", "TableResult", "Playlist", "PlaylistSound", "Cards", "Card", "Scene", "Folder"] }, subtype: str("e.g. npc, power") }, ["type"]),
    run: (world, a) => world.writer.schema(a.type, a.subtype),
  },
  {
    name: "undo",
    title: "Undo a change",
    description: "Take back a change made through this server (default: the latest one not yet undone). Undoing a creation deletes, so it needs the Gamemaster's confirmation.",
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
