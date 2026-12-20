// A small fake world served through a fake socket: no Foundry, no content from any real world.
import { EventEmitter } from "node:events";

export const SECRET = "sk-" + "test-" + "k9".repeat(14);
export const PLAIN_SECRET = "very-private-value-123";
export const PASSWORD = "config-password-777";

export function makeDump() {
  return {
    world: { id: "w", title: "Test World" },
    system: { id: "sys", title: "Sys", version: "1.0" },
    modules: [{ id: "on", title: "On", version: "1", active: true }, { id: "off", title: "Off", version: "1", active: false }],
    users: [{ _id: "gm", name: "GM", role: 4, password: "hash-aaaa", passwordSalt: "salt-bbbb" }],
    activeUsers: ["gm"],
    settings: [{ key: "mod.apiKey", value: JSON.stringify(PLAIN_SECRET) }],
    folders: [
      { _id: "f1", name: "Villains", type: "Actor", folder: null },
      { _id: "f2", name: "Minions", type: "Actor", folder: "f1" },
    ],
    actors: [
      {
        _id: "a1", name: "Łucja Żar", type: "character", folder: "f2",
        system: { health: 10, biography: `<p>Born in a lighthouse. ${SECRET}</p>` },
        items: [{ _id: "i1", name: "Flight", type: "power", system: { description: "<p>Flies <b>fast</b>.</p>" } }],
        effects: [], flags: { mod: { apiKey: PLAIN_SECRET } }, _stats: {},
      },
      { _id: "a2", name: "Guard", type: "npc", folder: null, system: {}, items: [] },
      { _id: "a3", name: "Guard Captain", type: "npc", folder: null, system: {}, items: [] },
    ],
    journal: [{
      _id: "j1", name: "Session notes", folder: null,
      pages: [
        { _id: "p2", name: "Later", type: "text", sort: 2, text: { format: 1, content: "<h2>Docks</h2><p>See @UUID[Actor.a2]{the guard}.</p>" } },
        { _id: "p1", name: "First", type: "text", sort: 1, text: { format: 1, content: `<p>${"long text ".repeat(3000)}</p>` } },
      ],
    }],
    items: [], scenes: [], tables: [], playlists: [], macros: [{ _id: "m1", name: "Macro", command: `fetch(x, {key: "${PLAIN_SECRET}"})` }],
    messages: [], cards: [], combats: [],
    packs: [{ id: "on.things", name: "things", label: "Things", type: "Item", packageName: "on", index: [{ _id: "c1", name: "Rope", type: "gear" }], folders: [] }],
  };
}

export class FakeSocket extends EventEmitter {
  connected = true;
  sent = [];
  constructor(state) {
    super();
    this.state = state;
  }
  emit(event, ...args) {
    if (["disconnect", "shutdown", "modifyDocument", "modifyDocumentBatch", "userActivity"].includes(event) && typeof args.at(-1) !== "function") {
      return super.emit(event, ...args);
    }
    const ack = typeof args.at(-1) === "function" ? args.pop() : null;
    this.sent.push([event, ...args]);
    if (event === "world") ack(structuredClone(this.state));
    if (event === "modifyDocument") ack({ result: this.#get(args[0]) });
    return true;
  }
  /** a broadcast coming from Foundry */
  receive(event, ...args) {
    super.emit(event, ...args);
  }
  #get({ type, operation }) {
    const key = { Actor: "actors", JournalEntry: "journal", Item: "items", Macro: "macros" }[type];
    if (type === "Setting") return this.state.settings.filter((s) => s.key === operation.query.key);
    if (operation.pack) {
      return operation.index ? this.state.packs[0].index : [{ _id: "c1", name: "Rope", type: "gear", system: { apiKey: PLAIN_SECRET } }];
    }
    const ids = operation.query._id__in;
    return structuredClone(this.state[key].filter((d) => ids.includes(d._id)));
  }
  close() {
    this.connected = false;
  }
}
