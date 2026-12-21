// In-memory copy of the world, kept current from socket broadcasts. Read-only: the only events this
// sends are "world", "getUserActivity" and modifyDocument with action "get".
import { login, request, FoundryError } from "./login.mjs";
import { createRedactor } from "../redact.mjs";
import { randomId, merge } from "../write/diff.mjs";

/** The bridge's own settings (areas, reads, moduleAccess, allowEdits...): what the Gamemaster allows. */
const WATCHED = /^moinens-mcp\./;

/** Document type -> key in the "world" dump. Setting and User are deliberately not here. */
export const COLLECTIONS = {
  Actor: "actors",
  Item: "items",
  JournalEntry: "journal",
  Scene: "scenes",
  RollTable: "tables",
  Playlist: "playlists",
  ChatMessage: "messages",
  Macro: "macros",
  Cards: "cards",
  Combat: "combats",
  Folder: "folders",
};

export class World {
  #config;
  #connect;
  #socket = null;
  #sessionId = null;
  #ready = null;
  #retry = null;
  #retryDelay = 1000;
  #closed = false;
  #dirty = new Map();       // type -> Set of ids to re-read
  #dirtyPacks = new Set();
  #dirtyPackFolders = new Set();
  #refreshing = Promise.resolve();
  #dumpRetryMs;
  #settingKeys = new Map(); // id -> key: the broadcast of a changed setting does not name it
  #watched = new Map();     // key -> value of the bridge's own settings (what the Gamemaster allows), kept current
  #settingsKnown = false;
  #listeners = new Set();
  /** What the bridge said about itself last (actionModules), or null when unknown; see capabilities.mjs. */
  bridgeInfo = null;

  constructor(config, { connect = login, log = () => {}, dumpRetryMs = 1000 } = {}) {
    this.#dumpRetryMs = dumpRetryMs;
    this.#config = config;
    this.config = config;
    this.#connect = connect;
    this.log = log;
    this.redactor = createRedactor([config.password, config.adminPassword, config.newWorldPassword]);
    this.docs = new Map(Object.keys(COLLECTIONS).map((t) => [t, new Map()]));
    this.packs = new Map();
    this.users = new Map();
    this.info = null;
    this.lastError = null;
  }

  get connected() {
    return !!this.#socket?.connected && !!this.info;
  }

  /** Has a world dump told us the bridge's settings yet? Until then nobody knows what is allowed. */
  get settingsKnown() {
    return this.#settingsKnown;
  }

  /** A bridge setting as last received (undefined: never saved). For showing only: checks read it fresh. */
  cachedSetting(key) {
    return this.#watched.get(key);
  }

  /** `listener()` runs when what the Gamemaster allows, the modules, the users or the connection change. */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  changed() {
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch (e) { this.log(`change listener failed: ${e.message}`); }
    }
  }

  /** Connect if needed, then bring changed documents up to date. Call before every read. */
  async sync() {
    if (!this.connected) await this.#start();
    await this.#refresh();
    return this;
  }

  #start() {
    if (this.#closed) return Promise.reject(new FoundryError("unreachable", "server is shutting down"));
    this.#ready ??= this.#load().finally(() => { this.#ready = null; });
    return this.#ready;
  }

  async #load() {
    clearTimeout(this.#retry);
    this.#drop();
    let socket;
    try {
      const session = await this.#connect(this.#config);
      socket = session.socket;
      if (this.#closed) throw new FoundryError("unreachable", "server is shutting down");
      this.#socket = socket;
      this.#sessionId = session.sessionId;
      this.#dirty.clear();
      this.#dirtyPacks.clear();
      this.#dirtyPackFolders.clear();
      this.#listen(socket); // before "world", so changes made during the dump are not lost
      const dump = await this.#dump(socket);
      this.#ingest(dump, session);
      socket.emit("getUserActivity");
      this.lastError = null;
      this.#retryDelay = 1000;
      this.log(`connected: world "${this.info.world.id}", Foundry ${this.info.version}`);
    } catch (e) {
      socket?.close();
      if (this.#socket === socket) this.#socket = null;
      this.info = null;
      this.lastError = e.message;
      // Never hammer the login with a bad password or an unsupported version: wait for the next request.
      if (e.code !== "auth" && e.code !== "version") this.#scheduleRetry();
      throw e;
    }
  }

  /** Right after a server start Foundry can fail to build the dump (it answers {}), so try a few times. */
  async #dump(socket) {
    for (let attempt = 1; ; attempt++) {
      const dump = await request(socket, "world");
      if (dump?.world) return dump;
      if (attempt >= 5) throw new FoundryError("protocol", "Foundry returned no world data for this user; try again shortly");
      await new Promise((r) => setTimeout(r, this.#dumpRetryMs * attempt));
    }
  }

  #scheduleRetry() {
    if (this.#closed) return;
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => { this.#start().catch(() => {}); }, this.#retryDelay);
    this.#retry.unref?.();
    this.#retryDelay = Math.min(this.#retryDelay * 2, 30_000);
  }

  #drop() {
    const socket = this.#socket;
    this.#socket = null;
    this.info = null;
    socket?.close();
  }

  #lost(socket, why) {
    if (this.#socket !== socket) return;
    this.log(`disconnected: ${why}`);
    this.lastError = `connection lost (${why})`;
    this.#drop();
    this.#scheduleRetry();
  }

  #ingest(dump, { userId, status }) {
    this.redactor.learnFromSettings(dump.settings);
    for (const s of dump.settings ?? []) this.#settingKeys.set(s._id, s.key);
    this.#watched.clear();
    this.#watch(dump.settings ?? []);
    this.#settingsKnown = true;
    this.worldId = dump.world.id; // stays known after a disconnect
    for (const [type, key] of Object.entries(COLLECTIONS)) {
      this.docs.set(type, new Map((dump[key] ?? []).map((d) => [d._id, this.redactor.data(d)])));
    }
    this.packs = new Map((dump.packs ?? []).map((p) => {
      const pack = this.#pack(p);
      return [pack.id, pack];
    }));
    const active = new Set(dump.activeUsers ?? []);
    this.users = new Map((dump.users ?? []).map((u) => [u._id, { id: u._id, name: u.name, role: u.role, hotbar: u.hotbar ?? {}, active: active.has(u._id) }]));
    const pkg = (p) => ({ id: p.id, title: p.title, version: p.version });
    this.installed = (dump.modules ?? []).map((m) => ({
      id: m.id, title: m.title, version: m.version, active: !!m.active,
      requires: [...(m.relationships?.requires ?? [])].filter((r) => (r.type ?? "module") === "module").map((r) => r.id),
    }));
    this.info = {
      connection: this.#config.name,
      userId,
      version: status?.version,
      world: { id: dump.world.id, title: dump.world.title },
      system: pkg(dump.system),
      modules: (dump.modules ?? []).filter((m) => m.active).map(pkg),
      paused: !!dump.paused,
    };
    this.changed();
  }

  /** Keep the bridge's own settings; says whether one of them was among these. */
  #watch(settings) {
    let hit = false;
    for (const s of settings) {
      if (!WATCHED.test(s?.key ?? "")) continue;
      let value = s.value;
      try { value = JSON.parse(value); } catch {}
      this.#watched.set(s.key, value);
      hit = true;
    }
    return hit;
  }

  /** A compendium as described by the world dump and by the answer to "create compendium". */
  #pack(p) {
    return {
      id: p.id ?? `${p.packageName}.${p.name}`, type: p.type, label: p.label, system: p.system,
      package: p.packageName, packageType: p.packageType, ownership: p.ownership,
      index: new Map((p.index ?? []).map((e) => [e._id, this.redactor.data(e)])),
      folders: this.redactor.data(p.folders ?? []),
    };
  }

  /** The broadcast of somebody creating or deleting a compendium (handled without reconnecting:
   *  a request to the Gamemaster's browser may be waiting for its answer on this socket). */
  #applyCompendium(response) {
    const { request: asked, result, error } = response ?? {};
    if (error) return true;
    if (asked?.action === "create" && result?.type) {
      const pack = this.#pack(result);
      this.packs.set(pack.id, pack);
    } else if (asked?.action === "delete" && typeof result === "string") this.packRemoved(result);
    else if (asked?.action !== "migrate") return false;
    return true;
  }

  /** Re-read the entries (and folders) of a compendium on the next read. */
  packChanged(id) {
    if (!this.packs.has(id)) return;
    this.#dirtyPacks.add(id);
    this.#dirtyPackFolders.add(id);
  }

  /** A compendium we know was made, in case its broadcast was missed. */
  packCreated(id, type, label) {
    if (!this.packs.has(id)) this.packs.set(id, this.#pack({ id, type, label, packageName: "world", packageType: "world" }));
    this.packChanged(id);
  }

  packRemoved(id) {
    this.packs.delete(id);
    this.#dirtyPacks.delete(id);
    this.#dirtyPackFolders.delete(id);
  }

  #listen(socket) {
    socket.on("disconnect", (reason) => this.#lost(socket, reason));
    socket.on("shutdown", () => this.#lost(socket, "world shut down"));
    socket.on("modifyDocument", (response) => this.apply(response));
    socket.on("modifyDocumentBatch", (batch) => batch?.results?.forEach((r) => this.apply(r)));
    // new or removed compendium, or modules changed: reload everything on the next read
    const reload = () => { if (this.#socket === socket && this.info) this.#drop(); };
    socket.on("manageCompendium", (response) => { if (!this.#applyCompendium(response)) reload(); });
    socket.on("reload", reload);
    socket.on("userActivity", (id, data = {}) => {
      const user = this.users.get(id);
      if (user) user.active = data.active ?? true;
    });
    socket.on("pause", (paused) => { if (this.info) this.info.paused = !!paused; });
  }

  /** Apply one broadcast. Diffs are not merged locally: the touched document is read again. */
  apply(response) {
    const { type, action, operation = {}, result, error } = response ?? {};
    // A dry run sent without broadcast:false reaches other clients but changes nothing.
    if (error || operation.dryRun || !Array.isArray(result)) return;
    if (type === "User") return this.#applyUsers(action, result, operation);
    // a key saved after we connected must be recognised too
    if (type === "Setting") {
      if (action === "delete") {
        // a setting put back to its default
        const keys = result.map((s) => this.#settingKeys.get(typeof s === "string" ? s : s?._id)).filter((k) => WATCHED.test(k ?? ""));
        for (const key of keys) this.#watched.delete(key);
        if (keys.length) this.changed();
        return;
      }
      const settings = result.map((s) => ({ ...s, key: s?.key ?? this.#settingKeys.get(s?._id) })).filter((s) => s.key);
      for (const s of settings) this.#settingKeys.set(s._id, s.key);
      this.redactor.learnFromSettings(settings);
      const watched = this.#watch(settings.filter((s) => s.value !== undefined));
      const switched = this.#applyModuleSwitches(settings);
      if (watched || switched) this.changed();
      return;
    }
    if (operation.pack) {
      this.#dirtyPacks.add(operation.pack);
      if (type === "Folder") this.#dirtyPackFolders.add(operation.pack);
      return;
    }
    if (operation.parentUuid) { // embedded: re-read the top-level document
      const [rootType, rootId] = operation.parentUuid.split(".");
      if (this.docs.has(rootType)) this.#mark(rootType, rootId);
      return;
    }
    if (!this.docs.has(type)) return;
    for (const entry of result) {
      const id = typeof entry === "string" ? entry : entry?._id;
      if (!id) continue;
      if (action === "delete") {
        this.docs.get(type).delete(id);
        // while the world dump is still on its way it may contain this document: check again afterwards
        if (this.info) this.#dirty.get(type)?.delete(id);
        else this.#mark(type, id);
      } else this.#mark(type, id);
    }
  }

  #applyModuleSwitches(settings) {
    let switched = false;
    for (const s of settings) {
      if (s?.key !== "core.moduleConfiguration") continue;
      let config;
      try { config = JSON.parse(s.value); } catch { continue; }
      for (const m of this.installed ?? []) m.active = !!config[m.id];
      if (this.info) this.info.modules = this.installed.filter((m) => m.active).map(({ id, title, version }) => ({ id, title, version }));
      // which modules offer actions is known again once the Gamemaster's tab has reloaded and is asked
      this.bridgeInfo = null;
      switched = true;
    }
    return switched;
  }

  #applyUsers(action, result, operation) {
    for (const entry of result) {
      if (action === "delete") {
        this.users.delete(typeof entry === "string" ? entry : entry._id);
        continue;
      }
      const old = this.users.get(entry._id);
      // Foundry sends a whole hotbar with recursive: false, otherwise only the slots that changed
      const hotbar = !entry.hotbar ? old?.hotbar ?? {}
        : operation.recursive === false ? entry.hotbar : merge(old?.hotbar ?? {}, entry.hotbar);
      for (const key of Object.keys(hotbar).filter((k) => k.startsWith("-="))) {
        delete hotbar[key.slice(2)];
        delete hotbar[key];
      }
      this.users.set(entry._id, { id: entry._id, name: entry.name ?? old?.name, role: entry.role ?? old?.role, hotbar, active: old?.active ?? false });
    }
    this.changed(); // the role of the MCP account decides whether it may change anything
  }

  #mark(type, id) {
    if (!this.#dirty.has(type)) this.#dirty.set(type, new Set());
    this.#dirty.get(type).add(id);
  }

  async #get(type, operation) {
    if (!this.#socket) throw new FoundryError("unreachable", "not connected to Foundry");
    const response = await request(this.#socket, "modifyDocument", { type, action: "get", operation });
    if (response?.error) throw new FoundryError("protocol", `Foundry refused to read ${type}: ${this.redactor.text(String(response.error.message))}`);
    return response?.result ?? [];
  }

  /** Runs after any refresh already in flight, so a caller never misses changes received before its call. */
  #refresh() {
    const next = this.#refreshing.catch(() => {}).then(() => this.#doRefresh());
    this.#refreshing = next;
    return next;
  }

  async #doRefresh() {
    for (const [type, set] of [...this.#dirty]) {
      this.#dirty.delete(type);
      const ids = [...set];
      if (!ids.length) continue;
      let docs;
      try {
        docs = await this.#get(type, { query: { _id__in: ids } });
      } catch (e) {
        ids.forEach((id) => this.#mark(type, id));
        throw e;
      }
      const map = this.docs.get(type);
      const found = new Set();
      for (const d of docs) {
        map.set(d._id, this.redactor.data(d));
        found.add(d._id);
      }
      for (const id of ids) if (!found.has(id)) map.delete(id);
    }
    for (const packId of [...this.#dirtyPacks]) {
      this.#dirtyPacks.delete(packId);
      const pack = this.packs.get(packId);
      if (!pack) continue;
      let index;
      try {
        index = await this.#get(pack.type, { pack: packId, index: true, query: {} });
      } catch (e) {
        this.#dirtyPacks.add(packId);
        throw e;
      }
      pack.index = new Map(index.map((e) => [e._id, this.redactor.data(e)]));
    }
    for (const packId of [...this.#dirtyPackFolders]) {
      this.#dirtyPackFolders.delete(packId);
      const pack = this.packs.get(packId);
      if (!pack) continue;
      try {
        pack.folders = this.redactor.data(await this.#get("Folder", { pack: packId, query: {} }));
      } catch (e) {
        this.#dirtyPackFolders.add(packId);
        throw e;
      }
    }
  }

  /* ---------- writing (stage 2) ---------- */

  /** Unfiltered source of world documents, for the undo journal. Never return this to the model. */
  async raw(type, ids) {
    return ids.length ? this.#get(type, { query: { _id__in: ids } }) : [];
  }

  /** A world setting's stored value (undefined when never changed from the default). */
  async setting(key) {
    const [found] = await this.#get("Setting", { query: { key } });
    if (!found) return undefined;
    try { return JSON.parse(found.value); } catch { return found.value; }
  }

  async modify(type, action, operation) {
    if (!this.#socket) throw new FoundryError("unreachable", "not connected to Foundry");
    const response = await request(this.#socket, "modifyDocument", { type, action, operation });
    const all = response?.results ?? [response];
    const failed = all.find((r) => r?.error);
    if (failed) throw new FoundryError("protocol", `Foundry refused to ${action} ${type}: ${this.redactor.text(String(failed.error.message))}`);
    // Foundry does not broadcast to the sender: mark our own change ourselves
    for (const r of all) this.apply(r);
    return all.at(-1)?.result ?? [];
  }

  /** CONFIG.queries handler in another user's browser. Foundry never answers for a user with no tab, hence our timer. */
  query(userId, name, data, timeout) {
    const socket = this.#socket;
    if (!socket) return Promise.reject(new FoundryError("unreachable", "not connected to Foundry"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new FoundryError("no-answer", "no reply from the Gamemaster's browser")), timeout + 2000);
      socket.emit("userQuery", userId, randomId(), name, data, { timeout }, (response) => {
        clearTimeout(timer);
        if (response?.status === "fulfilled") resolve(response.value);
        else {
          const reason = String(response?.reason ?? "no reply");
          const code = /timed out|disconnected|not active/i.test(reason) ? "no-answer" : "rejected";
          reject(new FoundryError(code, this.redactor.text(reason)));
        }
      });
    });
  }

  /** A full compendium document (never cached). */
  async packDocument(packId, id) {
    const pack = this.packs.get(packId);
    if (!pack) return null;
    const [doc] = await this.#get(pack.type, { pack: packId, query: { _id: id } });
    return doc ? this.redactor.data(doc) : null;
  }

  /** The logged in socket and HTTP session, for file transfers and whole-world reads. */
  connection() {
    if (!this.#socket) throw new FoundryError("unreachable", "not connected to Foundry");
    return { socket: this.#socket, sessionId: this.#sessionId, url: this.#config.url };
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#drop();
  }
}
