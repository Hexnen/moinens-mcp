// Read-only tools. Each handler is a pure function of the world cache (plus compendium reads).
import { visibleMessage } from "./chat-visibility.mjs";
import { htmlToText, looksLikeHtml, fold, matcher, snippet, paginate, sliceText, prune } from "./text.mjs";
import { matchDocs, uuidTail } from "../../scripts/match.mjs";
import { str, object } from "./schema.mjs";

export class ToolError extends Error {}

export const ROLES = ["NONE", "PLAYER", "TRUSTED", "ASSISTANT", "GAMEMASTER"];
const FOLDER_TYPES = ["Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Macro", "Cards"];
const SEARCH_TYPES = [...FOLDER_TYPES, "ChatMessage", "Combat"];
/** embedded document name (as in a uuid) -> field holding the collection */
const EMBEDDED = {
  Item: "items", ActiveEffect: "effects", JournalEntryPage: "pages", JournalEntryCategory: "categories",
  Token: "tokens", ActorDelta: "delta", Tile: "tiles", Drawing: "drawings", AmbientLight: "lights",
  AmbientSound: "sounds", Note: "notes", Wall: "walls", Region: "regions", RegionBehavior: "behaviors",
  MeasuredTemplate: "templates", Level: "levels", TableResult: "results", PlaylistSound: "sounds",
  Combatant: "combatants", CombatantGroup: "groups", Card: "cards",
};

/* ---------- helpers ---------- */

const all = (world, type) => {
  const docs = [...(world.docs.get(type)?.values() ?? [])];
  return type === "ChatMessage" ? docs.map((m) => visibleMessage(world, m)).filter(Boolean) : docs;
};

export function folderPath(folders, id) {
  const names = [];
  for (let f = folders.get(id), i = 0; f && i < 20; f = folders.get(f.folder), i++) names.unshift(f.name);
  return names.join("/");
}

/** The sidebar folder of every compendium (id -> folder id or null), as the world's settings have it. */
export async function packSidebar(world) {
  const config = (await world.setting("core.compendiumConfiguration")) ?? {};
  return new Map([...world.packs.keys()].map((id) => [id, config[id]?.folder ?? null]));
}

/** What folders of a type hold: documents, or for "Compendium" the compendiums themselves. */
export async function folderDocs(world, type) {
  if (type !== "Compendium") return all(world, type);
  const where = await packSidebar(world);
  return [...world.packs.values()].map((p) => ({ _id: p.id, name: p.label, type: p.type, folder: where.get(p.id) }));
}

const CHILD_SEARCH = { Playlist: ["PlaylistSound", "sounds"], RollTable: ["TableResult", "results"], Cards: ["Card", "cards"] };

/** Ids of the folders matching a name, path or id, including their subfolders. */
export function folderSet(world, type, wanted) {
  const folders = world.docs.get("Folder");
  const mine = all(world, "Folder").filter((f) => f.type === type);
  const key = fold(wanted);
  let hit = mine.filter((f) => f._id === uuidTail(wanted) || fold(f.name) === key || fold(folderPath(folders, f._id)) === key);
  if (!hit.length) throw new ToolError(`no ${type} folder "${wanted}" (see list_folder)`);
  const ids = new Set(hit.map((f) => f._id));
  for (let grew = true; grew;) {
    grew = false;
    for (const f of mine) if (!ids.has(f._id) && ids.has(f.folder)) { ids.add(f._id); grew = true; }
  }
  return ids;
}

/** Find by id or uuid, exact name, then partial name. Ambiguity is reported with the candidates. */
export function resolve(list, ref, what) {
  if (!fold(ref).trim()) throw new ToolError(`no ${what} given`);
  const hits = matchDocs(list, ref);
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new ToolError(`no ${what} matches "${ref}"`);
  const options = hits.slice(0, 15).map((d) => `${d.name} [${d._id}]`).join("; ");
  throw new ToolError(`${hits.length} ${what}s match "${ref}", use an id: ${options}`);
}

/** All documents of a world type, as an array. */
export const docs = (world, type) => [...world.docs.get(type).values()];
export const actorId = (world, ref) => resolve(docs(world, "Actor"), ref, "actor")._id;
export const sceneId = (world, ref) => resolve(docs(world, "Scene"), ref, "scene")._id;

const LEVEL_NAMES = { "-1": "inherit", 0: "none", 1: "limited", 2: "observer", 3: "owner" };

/** Ownership with user names and level words instead of ids and numbers. */
export const ownershipByName = (world, ownership) => Object.fromEntries(Object.entries(ownership ?? {})
  .map(([id, level]) => [id === "default" ? id : world.users.get(id)?.name ?? id, LEVEL_NAMES[level] ?? level]));

/** Where an actor, journal or playlist is used, as far as the world copy shows it (areas that may not
 *  be read are not there). */
export function usedIn(world, type, id) {
  const scenes = [...(world.docs.get("Scene")?.values() ?? [])];
  const at = (s, more) => ({ id: s._id, name: s.name, ...more });
  const some = (key, list) => (list.length ? { [key]: list.slice(0, 50), ...(list.length > 50 ? { [`${key}Total`]: list.length } : {}) } : {});
  const out = {};
  if (type === "Actor") {
    Object.assign(out, some("scenes", scenes.flatMap((s) => {
      const tokens = (s.tokens ?? []).filter((t) => t.actorId === id).map((t) => t._id);
      return tokens.length ? [at(s, { tokens })] : [];
    })));
    Object.assign(out, some("combats", [...(world.docs.get("Combat")?.values() ?? [])]
      .filter((c) => (c.combatants ?? []).some((x) => x.actorId === id))
      .map((c) => ({ id: c._id, ...(c.scene ? { scene: c.scene } : {}) }))));
  } else {
    const field = type === "Playlist" ? "playlist" : "journal";
    Object.assign(out, some("scenes", scenes.flatMap((s) => {
      const notes = type === "JournalEntry" ? (s.notes ?? []).filter((n) => n.entryId === id).map((n) => n._id) : [];
      const linked = s[field] === id;
      return linked || notes.length ? [at(s, { ...(linked ? { sceneLink: true } : {}), ...(notes.length ? { notes } : {}) })] : [];
    })));
  }
  return out;
}

/** Drop bookkeeping, turn HTML into text, so that documents read well and stay small. */
function clean(value) {
  if (typeof value === "string") {
    if (value.startsWith("data:") && value.length > 100) return `[inline data, ${value.length} chars]`;
    return looksLikeHtml(value) ? htmlToText(value) : value;
  }
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== "_stats").map(([k, v]) => [k, clean(v)]));
}

const PROSE_KEY = /biograph|bio$|description|notes?$|history|backstory|appearance|personality|background|details?$/i;

/** Long or marked-up text fields inside system data (biography, notes...), by dot path. */
function prose(obj, path = "system", out = {}, depth = 0) {
  if (depth > 6 || !obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = `${path}.${k}`;
    if (typeof v === "string") {
      if (v && (looksLikeHtml(v) || (PROSE_KEY.test(p) && v.length > 80))) out[p] = htmlToText(v);
    } else prose(v, p, out, depth + 1);
  }
  return out;
}

function without(obj, paths) {
  const copy = structuredClone(obj ?? {});
  for (const path of paths) {
    const keys = path.split(".").slice(1);
    let node = copy;
    for (const k of keys.slice(0, -1)) node = node?.[k];
    if (node) delete node[keys.at(-1)];
  }
  return copy;
}

function atPath(doc, path) {
  let node = doc;
  for (const key of path.split(".").filter(Boolean)) {
    if (Array.isArray(node)) node = node.find((e) => e?._id === key) ?? node[Number(key)];
    else if (node && typeof node === "object" && Object.hasOwn(node, key)) node = node[key];
    else node = undefined;
    if (node === undefined) throw new ToolError(`path "${path}" not found at "${key}"`);
  }
  return node;
}

function summary(world, type, d) {
  return {
    id: d._id,
    name: d.name ?? (type === "ChatMessage" ? snippet(htmlToText(d.flavor || d.content), [], 80) : undefined),
    ...(type === "Folder" || type === "ChatMessage" ? {} : { uuid: `${type}.${d._id}` }),
    ...(d.type && d.type !== "base" ? { type: d.type } : {}),
    ...(d.folder ? { folder: folderPath(world.docs.get("Folder"), d.folder) } : {}),
  };
}

function pageText(page, html = false) {
  if (html && page.type === "text") return page.text?.format === 2 ? page.text.markdown ?? "" : page.text?.content ?? "";
  if (page.type === "text") {
    const t = page.text ?? {};
    return t.format === 2 && t.markdown ? t.markdown : htmlToText(t.content);
  }
  const caption = page.image?.caption ? ` - ${page.image.caption}` : "";
  const extra = page.system && Object.keys(page.system).length ? "\n" + JSON.stringify(clean(page.system)) : "";
  return `[${page.type} page${page.src ? `: ${page.src}` : ""}${caption}]${extra}`;
}

const sortedPages = (j) => [...(j.pages ?? [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));

/** Searchable prose of a document. */
function docText(type, d) {
  if (type === "JournalEntry") return sortedPages(d).map((p) => `${p.name}\n${pageText(p)}`).join("\n");
  if (type === "ChatMessage") return htmlToText(`${d.flavor ?? ""}\n${d.content ?? ""}`);
  if (type === "Macro") return d.command ?? "";
  const parts = [htmlToText(d.description ?? "")];
  if (d.system) parts.push(...Object.values(prose(d.system)));
  return parts.filter(Boolean).join("\n");
}

async function byUuid(world, uuid) {
  const parts = uuid.split(".");
  let type, doc, rest;
  if (parts[0] === "Compendium") {
    const packId = `${parts[1]}.${parts[2]}`;
    const pack = world.packs.get(packId);
    if (!pack) throw new ToolError(`no compendium "${packId}"`);
    // "Compendium.pkg.pack.Type.id" and the older "Compendium.pkg.pack.id"
    const hasType = parts.length > 4;
    doc = await world.packDocument(packId, parts[hasType ? 4 : 3]);
    type = pack.type;
    rest = parts.slice(hasType ? 5 : 4);
  } else {
    type = parts[0];
    if (!world.docs.has(type)) throw new ToolError(`unsupported document type "${type}"`);
    doc = world.docs.get(type).get(parts[1]);
    if (type === "ChatMessage" && doc) doc = visibleMessage(world, doc);
    rest = parts.slice(2);
  }
  if (!doc) throw new ToolError(`no document "${uuid}"`);
  for (let i = 0; i < rest.length; i += 2) {
    const field = EMBEDDED[rest[i]];
    const value = field && doc[field];
    doc = Array.isArray(value) ? value.find((e) => e._id === rest[i + 1]) : value;
    if (!doc) throw new ToolError(`no document "${uuid}"`);
    type = rest[i];
  }
  return { type, doc };
}

async function findDocument(world, { uuid, type, id, name, pack }) {
  if (uuid) return byUuid(world, uuid);
  const ref = id ?? name;
  if (!ref) throw new ToolError("give a uuid, or an id/name");
  if (pack) {
    const p = world.packs.get(pack);
    if (!p) throw new ToolError(`no compendium "${pack}" (see list_packs)`);
    const entry = resolve([...p.index.values()], ref, `${pack} entry`);
    return byUuid(world, `Compendium.${pack}.${p.type}.${entry._id}`);
  }
  if (!type) throw new ToolError("give the document type with id/name");
  return { type, doc: resolve(all(world, type), ref, type) };
}

function packEntries(world, packs, match) {
  const hits = [];
  for (const p of packs) {
    const folders = new Map((p.folders ?? []).map((f) => [f._id, f]));
    for (const e of p.index.values()) {
      if (match(e.name)) hits.push({ name: e.name, uuid: `Compendium.${p.id}.${p.type}.${e._id}`, ...(e.type ? { type: e.type } : {}), ...(folders.has(e.folder) ? { folder: folderPath(folders, e.folder) } : {}), pack: p.id });
    }
  }
  return hits;
}

const byName = (a, b) => String(a.name).localeCompare(String(b.name));

/* ---------- schemas ---------- */

const limit = { type: "integer", minimum: 1, maximum: 100, description: "Results per page (default 25)" };
const offset = { type: "integer", minimum: 0, description: "Skip this many results / characters" };
const maxChars = { type: "integer", minimum: 200, maximum: 30000, description: "Text returned per call (default 12000)" };

/* ---------- tools ---------- */

export const TOOLS = [
  {
    name: "status",
    title: "World status",
    description: "Connected world, game system, Foundry version, active modules, who is online, document counts.",
    input: object({}),
    async run(world) {
      const me = world.users.get(world.info.userId);
      const warnings = [];
      if (me?.role >= 4) warnings.push("connected as a full Gamemaster; use an Assistant GM account so it never becomes the 'active GM'");
      if (me && me.role < 3) warnings.push("connected as a non-GM user: Foundry still sends the whole world to any account");
      return {
        ...world.info,
        userId: undefined,
        account: me && { name: me.name, role: ROLES[me.role] },
        online: [...world.users.values()].filter((u) => u.active).map((u) => ({ name: u.name, role: ROLES[u.role] })),
        users: [...world.users.values()].map((u) => ({ name: u.name, role: ROLES[u.role], online: !!u.active })),
        ...(world.config?.filesDir ? { filesFolder: world.config.filesDir } : {}),
        counts: Object.fromEntries([...world.docs].map(([t, m]) => [t, m.size])),
        compendiums: world.packs.size,
        ...(warnings.length ? { warnings } : {}),
      };
    },
  },
  {
    name: "actor_search",
    title: "Search actors",
    description: "Find actors (characters, NPCs, vehicles...) by name, type or folder. Set inText to also search biographies, notes and item names.",
    input: object({ query: str("Words that must all occur; omit to list"), type: str("Actor subtype"), folder: str("Folder name, path or id"), inText: { type: "boolean" }, limit, offset }),
    async run(world, a) {
      const match = matcher(a.query);
      const folders = a.folder ? folderSet(world, "Actor", a.folder) : null;
      const hits = all(world, "Actor")
        .filter((d) => (!a.type || d.type === a.type) && (!folders || folders.has(d.folder)))
        .filter((d) => match(d.name) || (a.inText && match(d.name, docText("Actor", d), ...(d.items ?? []).map((i) => i.name))))
        .sort(byName)
        .map((d) => ({ ...summary(world, "Actor", d), ...(d.img ? { img: d.img } : {}), items: d.items?.length ?? 0 }));
      return paginate(hits, a);
    },
  },
  {
    name: "actor_get",
    title: "Read actor",
    description: "One actor: stats (system data), biography and other text, items and powers, effects. These are the stored values; numbers the system derives in the browser are not included. Use itemId for one item in full.",
    input: object({
      actor: str("Actor id or name"),
      sections: { type: "array", items: { enum: ["stats", "text", "items", "effects"] }, description: "Default: all" },
      itemId: str("Return only this item (id or name), in full"),
      limit: { ...limit, description: "Items per page (default 50)" },
      offset,
      maxChars,
    }, ["actor"]),
    async run(world, a) {
      const d = resolve(all(world, "Actor"), a.actor, "actor");
      const head = summary(world, "Actor", d);
      if (a.itemId) return { actor: head, item: clean(resolve(d.items ?? [], a.itemId, "item")) };
      const want = new Set(a.sections?.length ? a.sections : ["stats", "text", "items", "effects"]);
      const text = prose(d.system);
      const used = usedIn(world, "Actor", d._id);
      const out = {
        ...head, img: d.img,
        ...(d.prototypeToken?.texture?.src ? { tokenImg: d.prototypeToken.texture.src } : {}),
        ...(d.ownership ? { ownership: ownershipByName(world, d.ownership) } : {}),
        ...(Object.keys(used).length ? { usedIn: used } : {}),
      };
      if (want.has("stats")) out.system = prune(clean(without(d.system, Object.keys(text))), { maxString: 500 });
      if (want.has("text")) {
        const share = Math.max(500, Math.floor((a.maxChars ?? 12000) / Math.max(1, Object.keys(text).length)));
        out.text = Object.fromEntries(Object.entries(text).map(([k, v]) => [k, prune(v, { maxString: share })]));
      }
      if (want.has("items")) {
        const items = [...(d.items ?? [])].sort((x, y) => x.type.localeCompare(y.type) || byName(x, y));
        out.items = paginate(items.map((i) => {
          const about = Object.values(prose(i.system)).join(" ");
          return { id: i._id, name: i.name, type: i.type, ...(i.img ? { img: i.img } : {}), ...(about ? { about: snippet(about, [], 200) } : {}) };
        }), { limit: a.limit ?? 50, offset: a.offset });
      }
      if (want.has("effects")) out.effects = (d.effects ?? []).map((e) => {
        const changes = e.system?.changes ?? e.changes;
        return { id: e._id, name: e.name, disabled: !!e.disabled, ...(changes?.length ? { changes } : {}), ...(e.origin ? { source: e.origin } : {}) };
      });
      return out;
    },
  },
  {
    name: "journal_search",
    title: "Search journals",
    description: "Find journal entries by name and by the text of their pages.",
    input: object({ query: str("Words that must all occur; omit to list"), folder: str("Folder name, path or id"), limit, offset }),
    async run(world, a) {
      const match = matcher(a.query);
      const folders = a.folder ? folderSet(world, "JournalEntry", a.folder) : null;
      const hits = [];
      for (const j of all(world, "JournalEntry")) {
        if (folders && !folders.has(j.folder)) continue;
        const inName = match(j.name);
        const pages = [];
        if (match.terms.length) {
          for (const p of sortedPages(j)) {
            const text = pageText(p);
            if (match(p.name, text)) pages.push({ id: p._id, name: p.name, snippet: snippet(text, match.terms) });
          }
        }
        const spread = !inName && !pages.length && match(j.name, docText("JournalEntry", j)); // words split across pages
        if (inName || pages.length || spread) {
          hits.push({ ...summary(world, "JournalEntry", j), pageCount: j.pages?.length ?? 0, ...(pages.length ? { matches: pages.slice(0, 3) } : {}), inName });
        }
      }
      hits.sort((x, y) => y.inName - x.inName || byName(x, y));
      for (const h of hits) delete h.inName;
      return paginate(hits, a);
    },
  },
  {
    name: "journal_get",
    title: "Read journal",
    description: "A journal entry: its page list and the text. Without `page`, pages are returned in order until maxChars is reached (continue with fromPage). With `page`, that page only; continue long pages with offset. As plain text, links read label (uuid) and media [audio: path], [video: path], [image: path], [iframe: src]. Rich journals (links, anchors, contents, sound): field_help {topic: \"journal\"}.",
    input: object({ journal: str("Journal id or name"), page: str("Page id or name"), fromPage: { type: "integer", minimum: 0, description: "Page number to start at" }, html: { type: "boolean", description: "Return the stored HTML (needed before editing with find/replace)" }, offset, maxChars }, ["journal"]),
    async run(world, a) {
      const j = resolve(all(world, "JournalEntry"), a.journal, "journal");
      const pages = sortedPages(j);
      const used = usedIn(world, "JournalEntry", j._id);
      const categories = [...(j.categories ?? [])].sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0));
      const head = {
        ...summary(world, "JournalEntry", j),
        ...(j.categories?.length ? { categories: categories.map((c) => ({ id: c._id, name: c.name })) } : {}),
        ...(j.ownership ? { ownership: ownershipByName(world, j.ownership) } : {}),
        ...(Object.keys(used).length ? { usedIn: used } : {}),
      };
      // category, text format and options of a page, only what is not the default
      const kind = (p) => ({
        ...(p.category && categories.some((c) => c._id === p.category) ? { category: categories.find((c) => c._id === p.category).name } : {}),
        ...(p.type === "text" ? { format: p.text?.format === 2 ? "markdown" : "html" } : {}),
      });
      const options = (p) => ({
        ...(p.title && (p.title.show === false || (p.title.level ?? 1) !== 1) ? { title: { show: p.title.show !== false, level: p.title.level ?? 1 } } : {}),
        ...(p.image?.caption ? { caption: p.image.caption } : {}),
        ...(p.type === "video" && p.video && Object.keys(p.video).length ? { video: p.video } : {}),
        ...(p.type !== "text" && !["image", "pdf", "video"].includes(p.type) && p.system && Object.keys(p.system).length ? { system: clean(p.system) } : {}),
      });
      // only pages with permissions of their own
      const own = (p) => (Object.entries(p.ownership ?? {}).some(([k, v]) => k !== "default" || v !== -1) ? { ownership: ownershipByName(world, p.ownership) } : {});
      const max = a.maxChars ?? 12000;
      if (a.page) {
        const p = resolve(pages, a.page, "page");
        return { journal: head, page: { id: p._id, name: p.name, type: p.type, ...kind(p), ...options(p), ...own(p), ...sliceText(pageText(p, a.html), a.offset, max) } };
      }
      const toc = pages.map((p, n) => ({ n, id: p._id, name: p.name, type: p.type, ...kind(p), ...own(p) }));
      const content = [];
      let left = max;
      let n = a.fromPage ?? 0;
      for (; n < pages.length && left > 0; n++) {
        const text = pageText(pages[n], a.html);
        if (content.length && text.length > left) break;
        const part = sliceText(text, 0, left);
        content.push({ n, id: pages[n]._id, name: pages[n].name, ...part });
        left -= part.text.length;
      }
      return { ...head, pages: prune(toc, { maxArray: 200 }), content, ...(n < pages.length ? { nextPage: n } : {}) };
    },
  },
  {
    name: "search",
    title: "Search the world",
    description: "Search any documents (items, scenes, roll tables, playlists, macros, chat, combats...) by name and text, including the sounds, table results and cards inside (returned with their ids in matches). Compendiums are searched by entry name when `pack` or `includePacks` is given.",
    input: object({
      query: str("Words that must all occur; omit to list"),
      types: { type: "array", items: { enum: SEARCH_TYPES }, description: "Default: all" },
      subtype: str("Document subtype, e.g. an item type"),
      folder: str("Folder (needs exactly one type)"),
      pack: str("Search only this compendium (id from list_packs)"),
      includePacks: { type: "boolean" },
      limit, offset,
    }),
    async run(world, a) {
      const match = matcher(a.query);
      if (a.pack) {
        const p = world.packs.get(a.pack);
        if (!p) throw new ToolError(`no compendium "${a.pack}" (see list_packs)`);
        return paginate(packEntries(world, [p], match).filter((e) => !a.subtype || e.type === a.subtype).sort(byName), a);
      }
      const types = a.types?.length ? a.types : SEARCH_TYPES;
      if (a.folder && types.length !== 1) throw new ToolError("folder needs exactly one entry in types");
      const folders = a.folder ? folderSet(world, types[0], a.folder) : null;
      const hits = [];
      for (const type of types) {
        let docs = all(world, type);
        if (type === "ChatMessage") docs = docs.sort((x, y) => (y.timestamp ?? 0) - (x.timestamp ?? 0)); // newest first
        else docs.sort(byName);
        for (const d of docs) {
          if (folders && !folders.has(d.folder)) continue;
          if (a.subtype && d.type !== a.subtype) continue;
          const text = match.terms.length ? docText(type, d) : "";
          const inName = match(d.name);
          const [child, field] = match.terms.length ? CHILD_SEARCH[type] ?? [] : [];
          const matches = child ? (d[field] ?? []).flatMap((c) => {
            const name = c.name || htmlToText(c.description ?? "") || c.text || "";
            return match(name, htmlToText(c.description ?? "")) ? [{ id: c._id, name: snippet(name, match.terms, 80), uuid: `${type}.${d._id}.${child}.${c._id}` }] : [];
          }) : [];
          const inText = !inName && !!match.terms.length && match(d.name, text);
          if (!inName && !inText && !matches.length) continue;
          hits.push({
            document: type, ...summary(world, type, d), ...(d.img ? { img: d.img } : {}),
            ...(inText && text ? { snippet: snippet(text, match.terms) } : {}),
            ...(matches.length ? { matches: matches.slice(0, 10), ...(matches.length > 10 ? { matchCount: matches.length } : {}) } : {}),
          });
        }
      }
      if (a.includePacks && !a.folder) { // a sidebar folder holds no compendium entries
        const packs = [...world.packs.values()].filter((p) => types.includes(p.type));
        hits.push(...packEntries(world, packs, match).filter((e) => !a.subtype || e.type === a.subtype));
      }
      return paginate(hits, a);
    },
  },
  {
    name: "get",
    title: "Read any document",
    description: "Read one document (world, embedded or compendium) by uuid, or by type + id/name, or pack + id/name. Use `path` (dot path, e.g. system.abilities or tokens.<id>) to drill into large documents.",
    input: object({
      uuid: str("e.g. Item.abc, Actor.a.Item.b, Compendium.pkg.pack.Item.c"),
      type: { enum: [...SEARCH_TYPES, "Folder"] },
      id: str("Document id"),
      name: str("Document name"),
      pack: str("Compendium id"),
      path: str("Dot path inside the document"),
      raw: { type: "boolean", description: "Keep HTML as stored" },
      offset, maxChars,
    }),
    async run(world, a) {
      const { type, doc } = await findDocument(world, a);
      const packId = a.pack ?? (a.uuid?.startsWith("Compendium.") ? a.uuid.split(".").slice(1, 3).join(".") : null);
      const folders = packId ? new Map((world.packs.get(packId)?.folders ?? []).map((f) => [f._id, f])) : world.docs.get("Folder");
      const head = { document: type, id: doc._id, name: doc.name, ...(folders.has(doc.folder) ? { folder: folderPath(folders, doc.folder) } : {}) };
      if (!a.path) return { ...head, data: prune(clean(doc), { maxString: 1500, maxArray: 40, maxDepth: 7 }) };
      const value = a.raw ? atPath(doc, a.path) : clean(atPath(doc, a.path));
      if (typeof value === "string") return { ...head, path: a.path, ...sliceText(value, a.offset, a.maxChars) };
      if (Array.isArray(value)) return { ...head, path: a.path, ...paginate(prune(value, { maxArray: Infinity, maxString: 500, maxDepth: 5 }), { limit: 40, offset: a.offset }) };
      return { ...head, path: a.path, value };
    },
  },
  {
    name: "list_packs",
    title: "List compendiums",
    description: "Compendium packs of the world with their type, source package and size. With `pack`, lists its entries.",
    input: object({ type: str("Document type, e.g. Item"), package: str("Package id (module or system)"), pack: str("Compendium id"), limit, offset }),
    async run(world, a) {
      if (a.pack) {
        const p = world.packs.get(a.pack);
        if (!p) throw new ToolError(`no compendium "${a.pack}"`);
        return { pack: p.id, type: p.type, label: p.label, ...paginate(packEntries(world, [p], () => true).sort(byName).map(({ pack, ...e }) => e), a) };
      }
      const where = await packSidebar(world);
      const folders = world.docs.get("Folder");
      const list = [...world.packs.values()]
        .filter((p) => (!a.type || p.type === a.type) && (!a.package || p.package === a.package))
        .map((p) => ({ id: p.id, label: p.label, type: p.type, entries: p.index.size, ...(folders.has(where.get(p.id)) ? { folder: folderPath(folders, where.get(p.id)) } : {}) }))
        .sort((x, y) => x.id.localeCompare(y.id));
      return paginate(list, { limit: a.limit ?? 100, offset: a.offset });
    },
  },
  {
    name: "list_folder",
    title: "List folder",
    description: "Contents of a sidebar folder: subfolders and documents directly inside. Without `folder`, the root of that document type.",
    input: object({ type: { enum: [...FOLDER_TYPES, "Compendium"] }, folder: str("Folder name, path or id"), limit, offset }, ["type"]),
    async run(world, a) {
      const folders = world.docs.get("Folder");
      const mine = all(world, "Folder").filter((f) => f.type === a.type);
      const current = a.folder ? mine.find((f) => fold(folderPath(folders, f._id)) === fold(a.folder)) ?? resolve(mine, a.folder, "folder") : null;
      const id = current?._id ?? null;
      const held = await folderDocs(world, a.type);
      const count = (fid) => held.filter((d) => d.folder === fid).length;
      const entries = [
        ...mine.filter((f) => (f.folder ?? null) === id).sort(byName).map((f) => ({ kind: "folder", id: f._id, name: f.name, documents: count(f._id) })),
        ...held.filter((d) => (d.folder && folders.has(d.folder) ? d.folder : null) === id).sort(byName).map(({ _id, name, type }) => ({ kind: a.type, id: _id, name, ...(type && type !== "base" ? { type } : {}) })),
      ];
      return { type: a.type, folder: id ? folderPath(folders, id) : "(root)", ...paginate(entries, { limit: a.limit ?? 100, offset: a.offset }) };
    },
  },
  {
    name: "describe",
    title: "Describe fields",
    description: "Which fields documents of a type actually have, inferred from the data in this world (not the full schema). Without `subtype`, lists the subtypes.",
    input: object({ type: { enum: [...SEARCH_TYPES, "JournalEntryPage"] }, subtype: str("e.g. character, weapon, text"), limit, offset }, ["type"]),
    async run(world, a) {
      let docs;
      if (a.type === "JournalEntryPage") docs = all(world, "JournalEntry").flatMap((j) => j.pages ?? []);
      else docs = all(world, a.type);
      if (a.type === "Item") docs = docs.concat(all(world, "Actor").flatMap((x) => x.items ?? []));
      const subtypes = {};
      for (const d of docs) subtypes[d.type ?? "base"] = (subtypes[d.type ?? "base"] ?? 0) + 1;
      if (!a.subtype && Object.keys(subtypes).length > 1) return { type: a.type, sampled: docs.length, subtypes, hint: "pass subtype to see fields" };
      if (a.subtype) docs = docs.filter((d) => (d.type ?? "base") === a.subtype);
      if (!docs.length) throw new ToolError(`no ${a.type} documents${a.subtype ? ` of subtype "${a.subtype}"` : ""} in this world`);

      const fields = new Map();
      const walk = (value, path, depth) => {
        const kind = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
        if (kind === "object" && depth < 6 && Object.keys(value).length) {
          for (const [k, v] of Object.entries(value)) walk(v, path ? `${path}.${k}` : k, depth + 1);
          return;
        }
        const f = fields.get(path) ?? { types: new Set(), count: 0 };
        f.types.add(kind);
        f.count++;
        if (f.example === undefined && value !== "" && value !== null && kind !== "object" && kind !== "array") {
          f.example = prune(clean(value), { maxString: 60 });
        }
        fields.set(path, f);
      };
      for (const d of docs.slice(0, 500)) {
        const { _stats, items, effects, pages, flags, ownership, ...rest } = d;
        walk(rest, "", 0);
      }
      const rows = [...fields].map(([path, f]) => ({ path, type: [...f.types].join("|"), in: f.count, ...(f.example !== undefined ? { example: f.example } : {}) }));
      rows.sort((x, y) => x.path.localeCompare(y.path));
      return { type: a.type, subtype: a.subtype, sampled: Math.min(docs.length, 500), ...paginate(rows, { limit: a.limit ?? 100, offset: a.offset }) };
    },
  },
];
