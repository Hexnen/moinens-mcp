import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeHtml } from "../src/text.mjs";

test("content made of one image, link or quote is HTML, not text to escape", () => {
  for (const s of ['<img src="a.png">', '<a href="x">link</a>', "<blockquote>q</blockquote>", "a<hr>b"]) assert.ok(looksLikeHtml(s), s);
  for (const s of ["2 < 3 and 5 > 4", "<name> of the hero", "a <= b"]) assert.ok(!looksLikeHtml(s), s);
});
