// Rich chat content: HTML, @UUID links and inline rolls, checked before anything is posted. Pure (no Foundry
// globals), so the bridge and the node tests use the same code.
// The rule is "refuse, never repair": what the Gamemaster reads in the dialog is exactly what is stored.
// No scripts, no event handlers, no styles, nothing that makes a browser call another server.
import { externalAddresses, unentity } from "./guard.mjs";
import { macroLinks } from "./macro-links.mjs";
import { IMAGE_FILE as IMAGE } from "./util.mjs";

export const MAX_HTML = 8000;
const MAX_TAGS = 200;
const MAX_ROLLS = 10;
const MAX_LINKS = 20;

const VOID = new Set(["br", "hr", "img"]);
const TAGS = {
  p: [], br: [], hr: [], strong: [], b: [], em: [], i: [], u: [], s: [], sub: [], sup: [], span: [], div: [], code: [], pre: [],
  blockquote: [], ul: [], ol: [], li: [], h1: [], h2: [], h3: [], h4: [], table: [], thead: [], tbody: [], tr: [],
  td: ["colspan", "rowspan"], th: ["colspan", "rowspan"], a: ["href", "title"], img: ["src", "alt", "width", "height", "title"],
};

const TAG = /^<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*(?:\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))?)*)\s*(\/?)>/i;
const ATTRIBUTE = /\s+([a-z][a-z0-9-]*)(?:\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'))?/gi;

/** Names of the document types a link may point at; a macro would be run by the click. */
const LINK_KINDS = new Set(["UUID", "Compendium", "Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Cards"]);
const UUID = /^[A-Za-z0-9_.-]+$/;
const COMPENDIUM_TYPES = new Set(["Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Cards", "Adventure"]);
const ROLL_COMMAND = /^\/(?:r|roll)\s+/i;

const clip = (s) => String(s).slice(0, 60).replace(/\s+/g, " ");

/** A written address read as a browser reads it: no scheme and no "//" means a path of this server. */
function local(value) {
  const url = unentity(String(value)).replace(/[\t\r\n\0]/g, "").replace(/^[\u0000-\u0020]+/, "").replace(/\\/g, "/");
  return !!url && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
}

function checkAttributes(tag, source) {
  const allowed = TAGS[tag];
  const out = [];
  for (const m of source.matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? "";
    if (!allowed.includes(name)) throw new Error(`<${tag}>: the attribute "${name}" is not allowed (allowed: ${allowed.join(", ") || "none"})`);
    if (name === "href") {
      // "#..." stays on the page; anything else only as a path of this server
      if (!value.startsWith("#") && !local(value)) throw new Error(`<a>: "${clip(value)}" is not a link of this server (no web addresses, schemes or scripts)`);
    }
    if (name === "src") {
      if (!local(value)) throw new Error(`<img>: "${clip(value)}" is not a file of this server (no web addresses)`);
      if (!IMAGE.test(value.split(/[?#]/)[0])) throw new Error(`<img>: "${clip(value)}" is not an image file`);
      out.push(value);
    }
    if ((name === "colspan" || name === "rowspan") && !/^\d{1,2}$/.test(value)) throw new Error(`<${tag}>: ${name} is a small number`);
    if ((name === "width" || name === "height") && !/^\d{1,4}$/.test(value)) throw new Error(`<img>: ${name} is a number of pixels`);
  }
  return out;
}

/** Enrichers in one stretch of text (between tags). Returns what they will do. */
function checkEnrichers(text, { formula }, found) {
  // every "[[" must be a complete inline roll
  let rest = text;
  for (const m of text.matchAll(/\[\[([^\[\]]*)\]\](?:\{([^{}]*)\})?/g)) {
    const body = m[1].trim();
    if (body.startsWith("/") && !ROLL_COMMAND.test(body)) throw new Error(`"[[${clip(body)}]]": only dice rolls are allowed (/r or /roll, or plain dice)`);
    const [expression, ...label] = body.replace(ROLL_COMMAND, "").split("#");
    found.rolls.push({ formula: formula(expression.trim()), ...(label.length ? { label: label.join("#").trim() } : {}), ...(m[2] ? { text: m[2] } : {}) });
    rest = rest.replace(m[0], "");
  }
  if (/\[\[|\]\]/.test(rest)) throw new Error(`a "[[" or "]]" is not a complete inline roll such as [[/r 1d20]]: ${clip(rest.slice(Math.max(0, rest.search(/\[\[|\]\]/) - 10)))}`);

  // @Name[reference]{label}
  for (const m of text.matchAll(/@([A-Za-z]+)\[([^\[\]]*)\](?:\{([^{}]*)\})?/g)) {
    const [, kind, reference, label] = m;
    if (!LINK_KINDS.has(kind)) throw new Error(`@${kind}[...] is not allowed (links: @UUID[Actor.id]{name}; macros, embeds and system enrichers are not posted from here)`);
    const ref = reference.trim();
    if (!ref || !UUID.test(ref)) throw new Error(`@${kind}[${clip(reference)}]: not a reference such as Actor.abc123`);
    // the one detector journals use too; chat posts no macro link at all
    if (macroLinks(`@${kind}[${ref}]`).some((l) => !l.legacy)) throw new Error(`@${kind}[${clip(ref)}]: a link to a macro would run it when clicked, so it is not posted`);
    // a legacy compendium reference has no document type (Compendium.world.macros.<id>): it could be a macro
    const full = kind === "Compendium" ? `Compendium.${ref}` : ref;
    if (/^Compendium\./.test(full) && !full.split(".").slice(2).some((p) => COMPENDIUM_TYPES.has(p))) {
      throw new Error(`@${kind}[${clip(ref)}]: name the document type (Compendium.<scope>.<pack>.<Type>.<id>) so that it can be checked`);
    }
    found.links.push({ kind, reference: ref, ...(label ? { label } : {}), uuid: kind === "UUID" || kind === "Compendium" ? (kind === "Compendium" ? `Compendium.${ref}` : ref) : `${kind}.${ref}` });
  }
  // an @Word[ that did not match the full form above (missing "]")
  for (const m of text.matchAll(/@([A-Za-z]+)\[/g)) {
    if (!LINK_KINDS.has(m[1])) throw new Error(`@${m[1]}[...] is not allowed`);
  }
}

/** Check HTML for chat. `formula(text)` validates one dice formula and returns it (throws when unusable).
 *  Returns { html, text, links, rolls, images, tags }. */
export function checkRich(input, { formula = (f) => f } = {}) {
  if (typeof input !== "string" || !input.trim()) throw new Error("no HTML given");
  if (input.length > MAX_HTML) throw new Error(`the HTML is longer than ${MAX_HTML} characters`);
  const html = input.replace(/\r\n?/g, "\n").trim();
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(html)) throw new Error("the HTML holds control characters");
  const found = { links: [], rolls: [], images: [] };
  const stack = [];
  let tags = 0;
  let plain = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    const chunk = html.slice(i, lt === -1 ? html.length : lt);
    if (chunk) { checkEnrichers(chunk, { formula }, found); plain += chunk; }
    if (lt === -1) break;
    const m = TAG.exec(html.slice(lt));
    if (!m) throw new Error(`markup that is not allowed or not well formed near "${clip(html.slice(lt, lt + 40))}" (comments, scripts and unquoted attributes are refused)`);
    const [whole, closing, rawName, attributes, selfClose] = m;
    const tag = rawName.toLowerCase();
    if (!Object.hasOwn(TAGS, tag)) throw new Error(`<${tag}> is not allowed (allowed: ${Object.keys(TAGS).join(", ")})`);
    if (++tags > MAX_TAGS) throw new Error(`more than ${MAX_TAGS} tags`);
    if (closing) {
      if (attributes.trim() || VOID.has(tag)) throw new Error(`</${tag}> is not valid`);
      if (stack.pop() !== tag) throw new Error(`</${tag}> does not match the tag that is open${stack.length ? ` (<${stack.at(-1)}>)` : ""}`);
    } else {
      found.images.push(...checkAttributes(tag, attributes));
      if (tag === "br" || tag === "hr") plain += "\n";
      if (!VOID.has(tag)) {
        if (selfClose) throw new Error(`<${tag}/> is not valid HTML, write <${tag}></${tag}>`);
        stack.push(tag);
      }
    }
    i = lt + whole.length;
  }
  if (stack.length) throw new Error(`<${stack.at(-1)}> is not closed`);
  if (!plain.trim() && !found.images.length) throw new Error("the HTML holds no text");
  if (found.rolls.length > MAX_ROLLS) throw new Error(`more than ${MAX_ROLLS} inline rolls`);
  if (found.links.length > MAX_LINKS) throw new Error(`more than ${MAX_LINKS} links`);
  // a link written with entities (&#64;UUID[Macro...]) is still enriched once the browser has read them
  const hidden = macroLinks(html).find((l) => !l.legacy || !html.includes(l.match));
  if (hidden) throw new Error(`"${clip(hidden.match)}": a link to a macro would run it when clicked, so it is not posted`);
  // the last word: nothing that makes a browser fetch from another address
  const external = externalAddresses(html);
  if (external.length) throw new Error(`addresses of other servers are not allowed: ${external.slice(0, 3).join(", ")}`);
  return { html, text: plain.replace(/\n{3,}/g, "\n\n").trim(), ...found, tags };
}

/** Markup as plain text, for showing what a message says (stored chat content, or a preview). */
export function plainText(html) {
  return unentity(String(html ?? "")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">"))
    .replace(/\n{3,}/g, "\n\n").trim();
}
