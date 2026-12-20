// Approval dialogs name everything that is about to happen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBridge } from "../../scripts/bridge.mjs";
import { confirmConfiguration } from "../../scripts/settings.mjs";

const escapeHTML = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** A stand-in Foundry whose dialog only records its content and refuses. */
function stand(game) {
  const shown = [];
  globalThis.foundry = {
    utils: { deepClone: structuredClone, escapeHTML, getProperty: (o, p) => p.split(".").reduce((v, k) => v?.[k], o) },
    applications: { instances: new Map(), api: { DialogV2: { wait: async ({ content }) => { shown.push(content); return "no"; } } } },
  };
  globalThis.game = { i18n: { lang: "en", localize: (k) => k }, ...game };
  return shown;
}

test("deleting a scene names what is on it, not only its tokens", async () => {
  const data = {
    _id: "s", name: "Dock", tokens: [{ _id: "t", name: "Ninja" }], walls: [{ _id: "wallid1" }, { _id: "wallid2" }],
    lights: [{ _id: "l" }], tiles: [{ _id: "i" }], regions: [{ _id: "r", name: "Trap" }],
  };
  const scene = { id: "s", name: "Dock", toObject: () => structuredClone(data) };
  const settings = { allowEdits: true, allowedAccounts: "MCP", areas: {} };
  const shown = stand({ user: { isGM: true }, users: [], combats: [], scenes: new Map([["s", scene]]), settings: { get: (_m, k) => settings[k] } });
  globalThis.getDocumentClass = () => ({ database: { get: async () => [] } });
  const bridge = createBridge({ silentUnlessActing: async () => {}, confirm: async () => true });
  await assert.rejects(bridge({ kind: "confirm", requestId: "r", ops: [{ action: "delete", type: "Scene", id: "s" }] }, { user: { id: "u", name: "MCP", role: 3 } }), /not confirmed/);
  for (const want of [/walls \(2\)/i, /lights \(1\)/i, /tiles \(1\)/i, /regions \(1\): Trap/i, /tokens \(1\): Ninja/i]) assert.match(shown[0], want);
  assert.ok(!shown[0].includes("wallid1"));
});

test("switching a module off is not labelled a deletion; scope and reload are said", async () => {
  const shown = stand({ system: { id: "sys" }, modules: new Map([["m", { title: "Mod" }]]) });
  await confirmConfiguration({
    changes: [{ module: "m", key: "k", name: "K", scope: "client", requiresReload: true, before: 1, after: 2 }],
    enabled: [], disabled: ["m"],
  }, { name: "MCP" }, 1000);
  assert.match(shown[0], /Switch off/);
  assert.ok(!shown[0].includes(">Deletion<"));
  assert.match(shown[0], /this browser only/);
  assert.match(shown[0], /after a reload/);
});
