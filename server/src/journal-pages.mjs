// Journal pages beyond plain HTML text: categories, page options (heading, caption, video), system-defined
// page types and Markdown. Pure planning; write-tools.mjs turns the result into document operations.
import { ToolError, resolve } from "./tools.mjs";
import { expand } from "./write/diff.mjs";

const str = (description) => ({ type: "string", description });
const bool = (description) => ({ type: "boolean", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

export const CORE_TYPES = ["text", "image", "pdf", "video"];
const MEDIA = ["image", "pdf", "video"];
const VIDEO_KEYS = ["controls", "loop", "autoplay", "volume", "timestamp", "width", "height"];

/** Page settings shared by new and edited pages. */
export const PAGE_OPTIONS = {
  type: { type: "string", description: `Page type: ${CORE_TYPES.join(", ")}, or one the game system defines (see schema JournalEntryPage); fixed once the page exists` },
  caption: str("Caption under an image page"),
  showTitle: bool("Show the page title in the journal"),
  headingLevel: { type: "integer", minimum: 1, maximum: 6, description: "Heading level of the title (1 = largest)" },
  video: object({
    controls: bool("Show player controls"), loop: bool("Loop"), autoplay: bool("Start by itself"),
    volume: { type: "number", minimum: 0, maximum: 1 }, timestamp: { type: "number", minimum: 0, description: "Start at this second" },
    width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 },
  }),
  system: { type: "object", description: 'Data of a system-defined page type, nested or with dot paths; see "schema" JournalEntryPage with the subtype' },
  category: { type: ["string", "null"], description: "Category id or name of this journal (new ones from addCategories / categories work); null or \"\" = none" },
};

export const CATEGORY_INPUT = object({ name: str("Category name") }, ["name"]);

/** The category a reference means: by id or exact name (ignoring case), among `categories`. */
export function categoryOf(categories, ref) {
  if (ref === null || ref === "") return null;
  if (typeof ref !== "string") throw new ToolError("a category is an id or a name");
  const own = resolve(categories, ref, "category");
  return own._id;
}

function integer(value, what, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new ToolError(`${what} is a whole number from ${min} to ${max}`);
  return value;
}

/** The data fields these options set (only those given). */
export function pageOptions(input, categories) {
  const data = {};
  if (input.caption !== undefined) data.image = { caption: input.caption };
  const title = {};
  if (input.showTitle !== undefined) title.show = !!input.showTitle;
  if (input.headingLevel !== undefined) title.level = integer(input.headingLevel, "headingLevel", 1, 6);
  if (Object.keys(title).length) data.title = title;
  if (input.video !== undefined) {
    const video = {};
    for (const [key, value] of Object.entries(input.video ?? {})) {
      if (!VIDEO_KEYS.includes(key)) throw new ToolError(`video has no "${key}" (${VIDEO_KEYS.join(", ")})`);
      if (["controls", "loop", "autoplay"].includes(key)) video[key] = !!value;
      else if (key === "volume") {
        if (typeof value !== "number" || value < 0 || value > 1) throw new ToolError("video volume is a number from 0 to 1");
        video[key] = value;
      } else if (key === "timestamp") {
        if (typeof value !== "number" || value < 0) throw new ToolError("video timestamp is seconds, 0 or more");
        video[key] = value;
      } else video[key] = integer(value, `video ${key}`, 1, 100000);
    }
    if (Object.keys(video).length) data.video = video;
  }
  if (input.system !== undefined) {
    if (!input.system || typeof input.system !== "object" || Array.isArray(input.system)) throw new ToolError("system is an object");
    data.system = expand(input.system);
  }
  if (input.category !== undefined) data.category = categoryOf(categories, input.category);
  return data;
}

/** Is it text with its own media options, or a type of the game system? */
export const needsSource = (type) => MEDIA.includes(type);

/* ---------- text of a page ---------- */

const countIn = (text, part) => (part ? text.split(part).length - 1 : 0);

/**
 * The new source of a text page after the edit, and the format it is in. HTML pages are edited as HTML,
 * Markdown pages (format 2) as their Markdown source. Whatever is replaced or inserted must be found once
 * (or everywhere, all: true). `html(text)` turns plain text into HTML; `hidden(text)` is whether a secret
 * filter would change that text (then nothing positional may be done to it: that would spell the secret out).
 */
export function editText(page, edit, { html, hidden }) {
  const was = page.text?.format === 2;
  if (edit.markdown !== undefined && edit.content !== undefined) throw new ToolError(`page "${page.name}": give either content (HTML) or markdown, not both`);
  const markdown = was || edit.markdown !== undefined;
  const current = was ? page.text.markdown ?? "" : page.text?.content ?? "";
  const positional = edit.find !== undefined || edit.insert !== undefined;
  const replacing = edit.content !== undefined || edit.markdown !== undefined;
  if (positional && hidden(current)) {
    throw new ToolError(`page "${page.name}" holds something that looks like a credential; replacing a part of it is off. Use append, or ask the user to edit it.`);
  }
  let source = current;
  if (replacing) {
    if (hidden(current)) {
      throw new ToolError(`page "${page.name}" holds something that looks like a credential and is hidden from you; replacing the whole page would lose it. Use find/replace or append.`);
    }
    source = edit.markdown !== undefined ? edit.markdown : markdown ? edit.content : html(edit.content);
  }
  if (edit.find !== undefined) {
    const found = countIn(source, edit.find);
    if (!edit.find || (edit.all ? found < 1 : found !== 1)) {
      throw new ToolError(`"find" must occur exactly once in page "${page.name}" (found ${edit.find ? found : 0}; all: true replaces every one); read it with journal_get html: true`);
    }
    source = source.split(edit.find).join(edit.replace ?? "");
  }
  if (edit.insert !== undefined) {
    const { text: added, before, after } = edit.insert ?? {};
    if (typeof added !== "string" || (before === undefined) === (after === undefined)) throw new ToolError("insert is {text, before} or {text, after}: the text goes before or after a fragment of the page");
    const anchor = before ?? after;
    const found = countIn(source, anchor);
    if (!anchor || found !== 1) throw new ToolError(`the fragment given to insert must occur exactly once in page "${page.name}" (found ${anchor ? found : 0}); read it with journal_get html: true`);
    const at = source.indexOf(anchor);
    source = before !== undefined ? source.slice(0, at) + added + source.slice(at) : source.slice(0, at + anchor.length) + added + source.slice(at + anchor.length);
  }
  if (edit.prepend !== undefined) source = markdown ? `${edit.prepend}${source ? `\n\n${source}` : ""}` : html(edit.prepend) + source;
  if (edit.append !== undefined) source = markdown ? `${source.replace(/\n+$/, "")}${source ? "\n\n" : ""}${edit.append}` : source + html(edit.append);
  return markdown ? { markdown: source, format: 2 } : { content: source, format: 1 };
}

/** The text of a new page. */
export function newText(page, html) {
  if (page.format === "markdown") return { markdown: page.content ?? "", format: 2 };
  return { content: html(page.content), format: 1 };
}

export const TEXT_EDIT_INPUT = {
  content: str("Replace the whole text (HTML or plain text; Markdown for a Markdown page)"),
  markdown: str("Replace the whole text with Markdown (the page becomes a Markdown page)"),
  append: str("Add at the end"),
  prepend: str("Add at the start"),
  insert: object({ text: str("What to insert, as it is (an HTML fragment; Markdown in a Markdown page)"), before: str("Insert before this fragment (occurs once)"), after: str("Insert after this fragment (occurs once)") }, ["text"]),
  find: str("Exact fragment of the stored text (HTML, or the Markdown source), occurring once"),
  replace: str("Its replacement"),
  all: bool("find/replace: replace every occurrence"),
};
