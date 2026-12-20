// A fake Foundry for the effect and token-actor tools: real Foundry data models (ActiveEffect, Item, Actor)
// inside small stand-ins for the client documents. Skipped where Foundry is not installed.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { EFFECT_TOOLS } from "../src/effects-tools.mjs";

const app = process.env.FOUNDRY_APP ?? "C:/Program Files/Foundry Virtual Tabletop/resources/app";
export const installed = existsSync(join(app, "common/server.mjs"));

export const SCENE = "sceneAAAAAAAAAAA";
export const ACTOR = "actorAAAAAAAAAAA";
export const LINKED = "tokenLinkedAAAAA";
export const FREE = "tokenFreeAAAAAAA";
export const ITEM = "itemAAAAAAAAAAAA";

let base, bridge;
if (installed) {
  await import(pathToFileURL(join(app, "common/server.mjs")).href);
  base = globalThis.foundry;
  const f = base.data.fields;
  class ActorModel extends base.abstract.TypeDataModel {
    static defineSchema() {
      return { hp: new f.SchemaField({ value: new f.NumberField({ integer: true, initial: 10, min: 0 }), max: new f.NumberField({ integer: true, initial: 10 }) }), notes: new f.StringField() };
    }
  }
  class ItemModel extends base.abstract.TypeDataModel {
    static defineSchema() { return { quantity: new f.NumberField({ integer: true, initial: 1, min: 0 }) }; }
  }
  globalThis.foundry = { ...base, applications: { apps: { FilePicker: { implementation: { browse: async (_s, dir) => ({ files: [`${dir}/a.webp`] }) } } } } };
  globalThis.logger ??= console;
  globalThis.CONFIG = {
    Actor: { documentClass: base.documents.BaseActor, dataModels: { base: ActorModel } },
    Item: { documentClass: base.documents.BaseItem, dataModels: { base: ItemModel } },
    ActiveEffect: { documentClass: base.documents.BaseActiveEffect, dataModels: { base: base.data.ActiveEffectTypeDataModel } },
    Token: { movement: { actions: { walk: {} } } },
    statusEffects: [{ id: "sleep", name: "EFFECT.StatusAsleep", img: "icons/svg/sleep.svg" }],
  };
  globalThis.getDocumentClass = (name) => CONFIG[name].documentClass;
  bridge = {
    effects: await import("../../scripts/effects.mjs"),
    unlinked: await import("../../scripts/token-actor.mjs"),
  };
}

/** A document with the client's update() and a collection of embedded documents, around a real data model. */
function embed(Base, data) {
  const real = new Base(structuredClone(data), {});
  if (Base !== base.documents.BaseItem) {
    real.update = async (changes) => { real.updateSource(structuredClone(changes), { fallback: false }); };
    Object.defineProperty(real, "isSuppressed", { value: false });
    Object.defineProperty(real, "active", { get: () => !real.disabled });
    return real;
  }
  // an item has effects of its own, which the real data model keeps in a collection; here a plain map
  const effects = new Map();
  const doc = {
    id: real.id, uuid: `Item.${real.id}`, effects,
    get name() { return real.name; }, get img() { return real.img; }, get type() { return real.type; }, get system() { return real.system; },
    toObject: () => ({ ...real.toObject(), effects: [...effects.values()].map((e) => e.toObject()) }),
    clone: () => real.clone({}, { keepId: true }),
    update: async (changes) => { real.updateSource(structuredClone(changes), { fallback: false }); },
    async createEmbeddedDocuments(_type, list) { for (const d of list) effects.set(d._id, embed(base.documents.BaseActiveEffect, d)); return list; },
    async deleteEmbeddedDocuments(_type, ids) { for (const id of ids) effects.delete(id); },
  };
  return doc;
}

function holder(Base, data, { parentOf } = {}) {
  const effects = new Map();
  const items = new Map();
  const classes = { ActiveEffect: [base.documents.BaseActiveEffect, effects], Item: [base.documents.BaseItem, items] };
  const src = { _id: data._id, name: data.name, type: "base", img: data.img ?? "icons/svg/mystery-man.svg", system: structuredClone(data.system ?? {}) };
  const self = {
    id: data._id, uuid: `${Base.metadata.name}.${data._id}`, effects, items, ownership: { default: 0 },
    get name() { return src.name; }, get img() { return src.img; }, get type() { return src.type; }, get system() { return src.system; },
    toObject() {
      return { ...structuredClone(src), ...(Base === base.documents.BaseActor ? { items: [...items.values()].map((d) => d.toObject()) } : {}), effects: [...effects.values()].map((d) => d.toObject()) };
    },
    clone() {
      const probe = new Base(self.toObject(), {});
      return probe;
    },
    async update(changes) {
      const probe = new Base(self.toObject(), {});
      probe.updateSource(structuredClone(changes), { fallback: false });
      const o = probe.toObject();
      Object.assign(src, { name: o.name, img: o.img, system: o.system });
    },
    async createEmbeddedDocuments(type, list) {
      const [Cls, map] = classes[type];
      for (const d of list) {
        const doc = embed(Cls, d);
        map.set(doc.id, doc);
      }
      return list;
    },
    async deleteEmbeddedDocuments(type, ids) { for (const id of ids) classes[type][1].delete(id); },
    add(type, d) { return self.createEmbeddedDocuments(type, [d]); },
  };
  // an item has effects of its own, created through the same call
  self.createEmbeddedDocuments = self.createEmbeddedDocuments.bind(self);
  return self;
}

/** The world: one actor with an item; a linked and an unlinked token on a scene. */
export async function make({ active = false } = {}) {
  const h = await setup();
  const state = { answer: true, dialogs: [] };
  globalThis.game = {
    release: { version: "14.363" }, system: { id: "sys", grid: { type: 1, distance: 5, units: "ft" } },
    model: { Actor: { base: {} }, Item: { base: {} }, ActiveEffect: { base: {} } }, documentTypes: { Actor: ["base"], Item: ["base"], ActiveEffect: ["base"] },
    i18n: { lang: "en", localize: (s) => s, has: () => false },
    settings: { get: () => ({ base: {} }) }, modules: new Map(), journal: new Map(), combats: new Map(), folders: new Map(), playlists: new Map(),
    users: new Map([["p1", { id: "p1", active: true, isGM: false, viewedScene: null }]]),
  };
  const actor = holder(base.documents.BaseActor, { _id: ACTOR, name: "Warden", system: { hp: { value: 8, max: 10 } } });
  await actor.createEmbeddedDocuments("Item", [{ _id: ITEM, name: "Sword", type: "base", system: { quantity: 1 } }]);
  // the synthetic actor of the unlinked token: a copy of the world actor
  const own = holder(base.documents.BaseActor, { _id: ACTOR, name: "Warden", system: { hp: { value: 8, max: 10 } } });
  await own.createEmbeddedDocuments("Item", [{ _id: ITEM, name: "Sword", type: "base", system: { quantity: 1 } }]);

  const scene = new base.documents.BaseScene({
    _id: SCENE, name: "Docks", active, levels: [{ _id: "defaultLevel0000", name: "Ground" }],
    tokens: [{ _id: LINKED, name: "Guard A", actorId: ACTOR, actorLink: true }, { _id: FREE, name: "Guard B", actorId: ACTOR, actorLink: false }],
  });
  Object.defineProperty(scene, "dimensions", { value: { size: 100, sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000, width: 1000, height: 1000 } });
  Object.defineProperty(scene.tokens.get(LINKED), "actor", { value: actor, configurable: true });
  Object.defineProperty(scene.tokens.get(FREE), "actor", { value: own, configurable: true });
  Object.defineProperty(scene.tokens.get(FREE), "delta", { value: { toObject: () => ({ name: null, system: { hp: { value: 8 } }, items: [], effects: [] }) }, configurable: true });
  game.scenes = new Map([[SCENE, scene]]);
  game.actors = new Map([[ACTOR, actor]]);
  h.world.docs.get("Scene").set(SCENE, scene.toObject());
  h.world.docs.get("Actor").set(ACTOR, { _id: ACTOR, name: "Warden", items: [], effects: [] });
  const handlers = { reads: { ...bridge.effects.reads, ...bridge.unlinked.reads }, writes: { ...bridge.effects.writes, ...bridge.unlinked.writes } };
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { name: "MCP" }, inTime: () => {}, confirm: async (title, rows) => { state.dialogs.push(rows.join("\n")); state.during?.(); return state.answer; } };
    try {
      return structuredClone(await (handlers.reads[data.kind] ?? handlers.writes[data.kind])(data, ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = EFFECT_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { h, state, call, actor, own, scene };
}
