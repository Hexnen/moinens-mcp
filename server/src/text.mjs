// HTML/markdown to readable text, search matching, and keeping results small.

import { fold } from "../../scripts/match.mjs";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

/** Entities as text: &amp;, &lt;, &#261;, &#x105; ... */
export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

/** The value of an attribute in the text of an opening tag ("<img src=... alt=...>"), or undefined. */
export function attribute(tag, name) {
  const m = new RegExp(`[\\s/]${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3]) : undefined;
}

/** Media as a marker in plain text, so that a reader sees what a page plays or shows. */
function media(kind, tag, inner = "") {
  const src = attribute(tag, "src") ?? attribute(/<source\b[^>]*>/i.exec(inner)?.[0] ?? "", "src");
  if (kind === "image") {
    const alt = attribute(tag, "alt");
    return src?.startsWith("data:") ? "[image]" : `[image${src ? `: ${src}` : ""}${alt ? ` "${alt}"` : ""}]`;
  }
  return `[${kind}${src ? `: ${src}` : ""}]`;
}

export function htmlToText(html) {
  if (!html) return "";
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/(<(audio|video)\b[^>]*>)([\s\S]*?)<\/\2\s*>/gi, (_, tag, kind, inner) => `\n${media(kind.toLowerCase(), tag, inner)}\n`)
    .replace(/<(audio|video|iframe)\b[^>]*>/gi, (tag, kind) => `\n${media(kind.toLowerCase(), tag)}\n`)
    .replace(/<\/iframe\s*>/gi, "")
    .replace(/<(h[1-6])\b[^>]*>/gi, (_, h) => "\n\n" + "#".repeat(Number(h[1])) + " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|article|ul|ol|table|tr|h[1-6]|blockquote|figure)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<img\b[^>]*>/gi, (tag) => media("image", tag))
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m) => decodeEntities(m))
    // @UUID[Actor.x]{Bob} -> Bob (Actor.x), so links can be followed with `get`
    .replace(/@UUID\[([^\]]+)\]\{([^}]*)\}/g, "$2 ($1)")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const looksLikeHtml = (s) => typeof s === "string" && /<\/?(p|h[1-6]|div|ul|ol|li|br|hr|strong|em|a|img|blockquote|pre|code|figure|iframe|video|audio|table|section|span)\b[^>]*>/i.test(s);

export { fold };

/** All words of the query must occur. An empty query matches everything. */
export function matcher(query) {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  const test = (...fields) => {
    const hay = fields.map(fold).join("\n");
    return terms.every((t) => hay.includes(t));
  };
  test.terms = terms;
  return test;
}

export function snippet(text, terms, size = 200) {
  const hay = fold(text);
  let at = -1;
  for (const t of terms) {
    at = hay.indexOf(t);
    if (at >= 0) break;
  }
  const start = Math.max(0, at - size / 3);
  const cut = text.slice(start, start + size).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + cut + (start + size < text.length ? "…" : "");
}

export function paginate(list, { limit = 25, offset = 0 } = {}) {
  const page = list.slice(offset, offset + limit);
  const next = offset + page.length;
  return { total: list.length, offset, items: page, ...(next < list.length ? { nextOffset: next } : {}) };
}

export function sliceText(text, offset = 0, maxChars = 12000) {
  const part = text.slice(offset, offset + maxChars);
  const next = offset + part.length;
  return { text: part, length: text.length, ...(offset ? { offset } : {}), ...(next < text.length ? { nextOffset: next } : {}) };
}

/** Shrink a value: long strings, long arrays/objects and deep nesting are replaced by markers. */
export function prune(value, { maxString = 2000, maxArray = 50, maxDepth = 8 } = {}, depth = 0) {
  if (typeof value === "string") {
    return value.length > maxString ? `${value.slice(0, maxString)}… [${value.length} chars total]` : value;
  }
  if (!value || typeof value !== "object") return value;
  const isArray = Array.isArray(value);
  const entries = isArray ? value : Object.entries(value);
  if (depth >= maxDepth) return isArray ? `[array of ${entries.length}]` : `{object with ${entries.length} keys}`;
  const opts = { maxString, maxArray, maxDepth };
  const max = isArray ? maxArray : maxArray * 4;
  const kept = entries.slice(0, max);
  const more = entries.length - kept.length;
  if (isArray) {
    const out = kept.map((v) => prune(v, opts, depth + 1));
    if (more) out.push(`[${more} more]`);
    return out;
  }
  const out = Object.fromEntries(kept.map(([k, v]) => [k, prune(v, opts, depth + 1)]));
  if (more) out["…"] = `${more} more keys`;
  return out;
}

export const MAX_RESULT_CHARS = 40_000;

/** Fields holding one page of a longer list, next to "offset" and/or "nextOffset". */
const PAGED = ["items", "messages", "settings", "files", "macros"];
const size = (value) => JSON.stringify(value, null, 1).length;

/** Every object inside the value (itself included) that passes the test. */
function holders(value, test, out = []) {
  if (!value || typeof value !== "object") return out;
  if (test(value)) out.push(value);
  for (const v of Object.values(value)) holders(v, test, out);
  return out;
}

const pagedKey = (o) => (typeof o.offset === "number" || typeof o.nextOffset === "number"
  ? PAGED.find((k) => Array.isArray(o[k]) && o[k].length > 1) : undefined);
const isSlice = (o) => typeof o.text === "string" && typeof o.length === "number" && o.text.length > 200;
const isToc = (o) => Array.isArray(o.pages) && Array.isArray(o.content) && o.content.length > 1;

/** Make a page smaller and move its "next" marker back accordingly: cutting it without that would make
 *  the caller skip whatever was cut. Changes `value`. */
function shortenPages(value, limit) {
  // whole entries first (list items, then journal pages), text only when a single one is still too long
  for (let list; size(value) > limit && (list = holders(value, pagedKey).sort((a, b) => size(b) - size(a))[0]);) {
    const key = pagedKey(list);
    const all = list[key];
    const offset = list.offset ?? list.nextOffset - all.length;
    const keep = Math.max(1, Math.floor(all.length * 0.8));
    // chat pages are in time order while offsets count from the newest: the oldest go
    list[key] = key === "messages" ? all.slice(-keep) : all.slice(0, keep);
    list.nextOffset = offset + keep;
  }
  for (const journal of holders(value, isToc)) {
    while (size(value) > limit && journal.content.length > 1) journal.nextPage = journal.content.pop().n;
  }
  for (let slice; size(value) > limit && (slice = holders(value, isSlice).sort((a, b) => b.text.length - a.text.length)[0]);) {
    const keep = Math.max(200, Math.min(slice.text.length - (size(value) - limit) - 100, Math.floor(slice.text.length * 0.9)));
    slice.text = slice.text.slice(0, keep);
    slice.nextOffset = (slice.offset ?? 0) + keep;
  }
}

/** JSON text guaranteed to stay under the limit. */
export function fit(value, limit = MAX_RESULT_CHARS) {
  let out = JSON.stringify(value ?? null, null, 1);
  if (out.length <= limit) return out;
  const paged = JSON.parse(out);
  shortenPages(paged, limit);
  out = JSON.stringify(paged, null, 1);
  if (out.length <= limit) return out;
  value = paged;
  for (const opts of [
    { maxString: 16000, maxArray: 100, maxDepth: 10 },
    { maxString: 4000, maxArray: 50, maxDepth: 8 },
    { maxString: 800, maxArray: 30, maxDepth: 6 },
    { maxString: 200, maxArray: 15, maxDepth: 4 },
  ]) {
    out = JSON.stringify(prune(value, opts), null, 1);
    if (out.length <= limit) return `${out}\n[shortened to fit: narrow the request with path, limit or offset]`;
  }
  return `${out.slice(0, limit)}\n[cut off: narrow the request with path, limit or offset]`;
}
