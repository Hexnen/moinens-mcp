// A fake Foundry for the batch A3 tools (cards, roll requests, scene moves, targets), around the real tools and bridge handlers.
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { PLAY_TOOLS } from "../src/play-tools.mjs";
import { reads, writes } from "../../scripts/play.mjs";
import * as rollRequest from "../../scripts/roll-request.mjs";
import * as chat from "../../scripts/chat.mjs";

const list = (items) => Object.defineProperties(items, {
  get: { value: (id) => items.find((d) => d.id === id), configurable: true, writable: true },
  size: { get: () => items.length },
});

export async function make() {
  const h = await setup();
  const state = { dialogs: [], answer: true, onDialog: null, pulls: [], preloads: [], queries: [], messages: [], areas: {}, notices: [] };
  const user = (id, name, role, more = {}) => ({ id, name, role, active: true, isGM: role >= 3, viewedScene: "s1", ...more });
  const users = list([
    user("gm", "MG", 4),
    user("p1", "Ola", 1, { async query(name, data) { state.queries.push({ name, data }); return { targeted: data.tokens }; } }),
    user("p2", "Jan", 1, { viewedScene: "s2" }),
    user("p3", "Ela", 1, { active: false }),
  ]);

  // card stacks: a deck of 4 cards, two hands, a pile
  const stacks = list([]);
  const makeStack = (id, name, type, perms = []) => {
    const cards = list([]);
    const s = {
      id, name, type, cards, perms,
      testUserPermission: (u) => u.isGM || perms.includes(u.id),
    };
    stacks.push(s);
    return s;
  };
  const deck = makeStack("deck", "Tarot", "deck");
  const hand1 = makeStack("h1", "Ręka Oli", "hand", ["p1"]);
  const hand2 = makeStack("h2", "Ręka Jana", "hand");
  const pile = makeStack("pile", "Odrzucone", "pile", ["p1", "p2"]);
  for (const [i, n] of ["A", "B", "C", "D"].entries()) {
    const c = { id: `c${i}`, name: n, drawn: false, sort: i, parent: deck, get isHome() { return this.parent === deck; }, get origin() { return deck; } };
    deck.cards.push(c);
  }
  let seq = 0;
  /** Moving cards as Foundry does: a copy appears in the destination, the home card is marked drawn. */
  const moveTo = (from, to, ids) => {
    for (const id of ids) {
      const card = from.cards.get(id);
      if (!card) throw new Error(`no card ${id}`);
      if (card.origin === to && card.origin.cards.get(id)) { card.origin.cards.get(id).drawn = false; from.cards.splice(from.cards.indexOf(card), 1); continue; }
      if (card.isHome) card.drawn = true; else from.cards.splice(from.cards.indexOf(card), 1);
      const copy = { ...card, parent: to, drawn: true, sort: ++seq, get isHome() { return false; }, origin: card.origin };
      Object.defineProperty(copy, "origin", { value: card.origin, enumerable: true });
      to.cards.push(copy);
    }
  };
  const log = [];
  for (const s of stacks) {
    s.shuffle = async ({ chatNotification }) => { log.push(["shuffle", s.name, chatNotification]); [...s.cards].reverse().forEach((c, i) => { c.sort = 10 + i; }); };
    s.updateEmbeddedDocuments = async (_n, updates) => { for (const u of updates) s.cards.get(u._id).sort = u.sort; };
    s.deal = async (to, number, o) => { log.push(["deal", s.name, o.chatNotification]); const free = s.cards.filter((c) => !c.drawn); to.forEach((d, i) => moveTo(s, d, free.slice(i * number, (i + 1) * number).map((c) => c.id))); };
    s.draw = async (from, number, o) => { log.push(["draw", s.name, o.chatNotification]); moveTo(from, s, from.cards.filter((c) => !c.drawn).slice(0, number).map((c) => c.id)); };
    s.pass = async (to, ids, o) => { log.push([o?.action ?? "pass", s.name, o?.chatNotification]); moveTo(s, to, ids); };
    s.recall = async () => { log.push(["recall", s.name]); for (const c of [...stacks].flatMap((x) => x.cards.filter((k) => !k.isHome))) c.parent.cards.splice(c.parent.cards.indexOf(c), 1); for (const c of deck.cards) c.drawn = false; };
  }

  const scenes = list([{ id: "s1", name: "Dock", active: true, pullUsers(ids) { state.pulls.push({ scene: "s1", ids }); } }, { id: "s2", name: "Cellar", active: false, pullUsers(ids) { state.pulls.push({ scene: "s2", ids }); }, tokens: list([{ id: "tk", name: "Ninja", hidden: false }]) }]);
  scenes[0].tokens = list([{ id: "tk1", name: "Guard", hidden: true }, { id: "tk2", name: "Ola", hidden: false }]);

  const actor = { id: "a1", name: "Bohater", testUserPermission: (u) => u.id === "p1" || u.isGM };
  const actor2 = { id: "a2", name: "Cień", testUserPermission: (u) => u.isGM };

  globalThis.CONST = { CHAT_MESSAGE_STYLES: { OTHER: 0 } };
  globalThis.foundry = {
    utils: { escapeHTML: (s) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"), randomID: () => `req${++seq}` },
    dice: { Roll: class { constructor(f) { this.f = f; } static validate() { return true; } } },
  };
  globalThis.getDocumentClass = () => ({
    async create(data) { const m = { id: `m${state.messages.length + 1}`, ...data, delete: async () => { state.messages.splice(state.messages.indexOf(m), 1); } }; state.messages.push(m); return m; },
  });
  globalThis.game = {
    i18n: { lang: "en" }, user: users[0], users, cards: stacks, scenes, actors: list([actor, actor2]),
    messages: Object.assign(state.messages, { get: (id) => state.messages.find((m) => m.id === id) }),
    settings: { get: () => state.areas },
  };
  game.scenes.preload = async (id, push) => { state.preloads.push({ id, push }); };
  
  h.socket().gmTab = true;
  const handlers = { ...reads, ...writes, ...rollRequest.writes, chatDelete: chat.writes.chatDelete };
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = {
      user: { id: "gm", name: "MCP" }, inTime() {},
      confirm: async (title, rows, _ms, meta) => { state.dialogs.push({ title, rows: rows.join(""), meta }); state.onDialog?.(); return state.answer; },
    };
    try {
      return structuredClone(await handlers[data.kind](structuredClone(data), ctx));
    } catch (e) {
      throw Object.assign(e, { code: "rejected" });
    }
  };
  const call = async (name, args = {}) => {
    const tool = PLAY_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const out = await callTool(h.world, tool, args);
    const text = out.content[0].text;
    return out.isError ? { error: text } : JSON.parse(text);
  };
  return { state, call, deck, hand1, hand2, pile, stacks, log, users, scenes, actor };
}
