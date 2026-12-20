import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as view from "../../scripts/dialog-view.mjs";

globalThis.foundry ??= { utils: {} };
foundry.utils.escapeHTML = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
globalThis.game = { i18n: { lang: "en" } };

test("dialog pieces escape world text, also in names, pictures and the headline", () => {
  const evil = '"><img src=x onerror=1>';
  const html = view.view({
    headline: evil, by: evil,
    rows: [view.group({ type: "Actor", name: evil, img: `a/${evil}.webp`, rows: [view.change(evil, evil, [{ name: evil }]), view.warning(evil), view.line(`+ ${evil}`)], tech: [evil] })],
  });
  assert.ok(!html.includes("<img src=x"), html);
});

test("a long value folds but is there in full; another server's picture is not loaded", () => {
  const long = `${"a".repeat(2000)}END`;
  const folded = view.value(long);
  assert.match(folded, /<details/);
  assert.ok(folded.includes(long));
  assert.ok(view.whole("Text", long).includes(long) && !view.whole("Text", long).includes("<details"));
  for (const src of ["https://example.org/x.png", "//example.org/x.png"]) {
    assert.ok(!view.value(src).includes("<img"), src);
    assert.ok(!view.picture("Actor", src).includes("<img"), src);
  }
});

test("the header says whether players see it and whether it can be undone", () => {
  assert.match(view.view({ headline: "h", rows: [], players: true, undo: false }), /Cannot be undone[\s\S]*Players will see it/);
  assert.match(view.view({ headline: "h", rows: [], undo: true }), /Can be undone/);
  assert.doesNotMatch(view.view({ headline: "h", rows: [] }), /mm-chip/);
});

test("every file of the manifest exists and the release packs its folder", () => {
  const root = new URL("../../", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("module.json", root), "utf8"));
  const release = readFileSync(new URL(".github/workflows/release.yml", root), "utf8").match(/ZIP_INCLUDE: "([^"]*)"/)[1].split(" ");
  for (const file of [...manifest.esmodules, ...manifest.styles]) {
    assert.ok(existsSync(new URL(file, root)), file);
    assert.ok(release.includes(file.split("/")[0]), file);
  }
});
