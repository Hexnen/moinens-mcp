// Markdown journal pages. The server sends the Markdown source (text.markdown, format 2); the HTML that
// the page shows to everybody (text.content) is made here, in the Gamemaster's browser, with the same
// converter and options as Foundry's own page editor, so a page looks as if it had been saved from the sheet.

import { activeMarkup } from "./guard.mjs";

const MARKDOWN = 2;

/** HTML of a Markdown source, as the journal sheet makes it. */
export function markdownToHtml(source) {
  const showdown = globalThis.showdown;
  if (!showdown?.Converter) throw new Error("Markdown cannot be converted in this Foundry (no showdown): write the page as HTML");
  const options = globalThis.CONST?.SHOWDOWN_OPTIONS ?? {};
  const html = new showdown.Converter({ ...options }).makeHtml(String(source ?? ""));
  // a Markdown link can carry a script address without any "<" in the source: look at what it became
  const active = activeMarkup(html);
  if (active) throw new Error(`the Markdown becomes HTML that holds ${active}: scripts and event handlers are not written into pages`);
  return html;
}

const fresh = (text) => text && typeof text === "object" && text.format === MARKDOWN && typeof text.markdown === "string";

/** The op with the HTML of every Markdown page it writes filled in (pages of a new journal too). */
export function withMarkdown(op) {
  if (op.restore || !op.data) return op;
  const convert = (page) => (fresh(page?.text) ? { ...page, text: { ...page.text, content: markdownToHtml(page.text.markdown) } } : page);
  if (op.type === "JournalEntryPage") return op.data.text === undefined ? op : { ...op, data: convert(op.data) };
  if (op.type === "JournalEntry" && Array.isArray(op.data.pages)) return { ...op, data: { ...op.data, pages: op.data.pages.map(convert) } };
  return op;
}
