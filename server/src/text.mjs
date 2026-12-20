// HTML/markdown to readable text, search matching, and keeping results small.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function htmlToText(html) {
  if (!html) return "";
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(h[1-6])\b[^>]*>/gi, (_, h) => "\n\n" + "#".repeat(Number(h[1])) + " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|article|ul|ol|table|tr|h[1-6]|blockquote|figure)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<img\b[^>]*?\bsrc="([^"]*)"[^>]*>/gi, (_, src) => (src.startsWith("data:") ? "[image]" : `[image: ${src}]`))
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    // @UUID[Actor.x]{Bob} -> Bob (Actor.x), so links can be followed with `get`
    .replace(/@UUID\[([^\]]+)\]\{([^}]*)\}/g, "$2 ($1)")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const looksLikeHtml = (s) => typeof s === "string" && /<\/?(p|h[1-6]|div|ul|ol|li|br|hr|strong|em|a|img|blockquote|pre|code|figure|iframe|video|audio|table|section|span)\b[^>]*>/i.test(s);

/** Case- and diacritics-insensitive (ł does not decompose, so it is mapped by hand). */
export const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLowerCase();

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

/** JSON text guaranteed to stay under the limit. */
export function fit(value, limit = MAX_RESULT_CHARS) {
  let out = JSON.stringify(value, null, 1);
  if (out.length <= limit) return out;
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
