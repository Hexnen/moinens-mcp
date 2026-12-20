// Holes in the fixes of the earlier hunts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBridge } from "../../scripts/bridge.mjs";
import { externalAddresses } from "../../scripts/guard.mjs";

const GM = { id: "u1", name: "MCP", role: 3 };

test("deleting several folders is not cut off by an unrelated area that is off", async () => {
  const settings = { allowEdits: true, allowedAccounts: "MCP", areas: { documents: false } };
  const folders = new Map();
  for (const id of ["inner", "outer"]) {
    folders.set(id, { id, name: id, type: "Actor", delete: async () => { folders.delete(id); } });
  }
  globalThis.foundry = {
    utils: { deepClone: structuredClone, escapeHTML: String },
    applications: { instances: new Map(), api: { DialogV2: { wait: async () => "yes" } } },
  };
  globalThis.game = {
    user: { isGM: true }, users: [], folders, actors: [], i18n: { lang: "en", localize: (k) => k, format: (k) => k },
    settings: { get: (_m, k) => settings[k] },
  };
  const call = createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
  const ops = ["inner", "outer"].map((id) => ({ action: "delete", type: "Folder", id }));
  await call({ kind: "confirm", requestId: "r1", ops }, { user: GM });
  assert.deepEqual(await call({ kind: "write", requestId: "r1", ops }, { user: GM }), { done: 2 });
  assert.equal(folders.size, 0);
});

test("addresses in image-set() and behind leading control characters are found", () => {
  assert.deepEqual(externalAddresses(`<p style="background-image:image-set('https://a.example/1.png' 1x, 'b.png' 2x)">x</p>`), ["https://a.example/1.png"]);
  assert.deepEqual(externalAddresses(`<div style="background:-webkit-image-set(&quot;//b.example/2.png&quot; 1x)">x</div>`), ["//b.example/2.png"]);
  assert.deepEqual(externalAddresses(`<img src="&#1; https://c.example/3.png">`), ["https://c.example/3.png"]);
});

test("ordinary links and local files are not other servers' addresses", () => {
  const html = `<a href="https://example.com">site</a> @UUID[Actor.a1]{https://x} <img src="worlds/w/a.png"> <img src="/icons/b.webp"> <p style="background:image-set('a.png' 1x)">https://plain.example</p>`;
  assert.deepEqual(externalAddresses({ text: { content: html }, img: "modules/m/c.webp" }), []);
});
