// Bridge settings window, areas, emergency switch and call log.
// Nothing here can be changed through MCP: settings.mjs refuses every setting of this module, and the log
// lives in this browser's localStorage, outside Foundry's settings.
import { isAllowed, gmAccounts } from "./guard.mjs";
import {
  AREAS, EDIT_AREAS, OPT_IN, PRESETS, areaOfType, editStates, readStates as readsFrom, presetStates, presetOf,
  MODULE_PRESETS, moduleState, modulePresetOf, withModuleBox,
} from "./areas.mjs";
import { collect as collectActions } from "./actions.mjs";
import { ID } from "./util.mjs";

export { AREAS };
export const LOG_LIMIT = 200;

/* ---------- areas ---------- */

/** Every editable area with its state; one never saved is on, except the opt-in ones. */
export const areaStates = () => editStates(game.settings.get(ID, "areas"));

/** Every area and whether Claude may read it (never saved: yes; editing implies reading). */
export const readStates = () => readsFrom(game.settings.get(ID, "reads"), game.settings.get(ID, "areas"));

// outside a running Foundry nothing is allowed
export const readAllowed = (area) => !!globalThis.game && readStates()[area] === true;

/** May the options of this module (its settings, switching it) be read ("read") or changed ("edit")? */
export const moduleAllowed = (id, what) => !!globalThis.game
  && moduleState(game.settings.get(ID, "moduleAccess"), id, readStates(), areaStates())[what] === true;

/** The modules a settings request reads or changes. */
const modulesOf = (data) => {
  if (data?.kind === "settings") return data.module === undefined ? [] : [data.module];
  if (data?.kind !== "configure") return [];
  const changes = Array.isArray(data.changes) ? data.changes.map((c) => c?.module) : [];
  const switched = ["enable", "disable"].flatMap((k) => (Array.isArray(data.modules?.[k]) ? data.modules[k] : []));
  // anything but text is refused by planConfiguration with its own message
  return [...new Set([...changes, ...switched].filter((id) => typeof id === "string"))];
};

function assertModules(data, what) {
  const off = modulesOf(data).filter((id) => !moduleAllowed(id, what));
  if (off.length) {
    throw new Refusal(`the Gamemaster has switched off ${what === "edit" ? "changing" : "reading"} the options of module: ${off.join(", ")} (Moinens MCP Bridge window in the module settings)`);
  }
}

/** For a write that also touches an area its request kind does not belong to. */
export function assertArea(area) {
  if (!areaStates()[area]) throw new Error(`the Gamemaster has switched off changes in this area: ${area} (Moinens MCP Bridge window in the module settings)`);
}

/** The areas one document operation touches. An embedded document belongs to its parent's area. */
function areasOfOp(op, folders) {
  let type = op?.parent?.type ?? op?.type;
  if (type === "Folder") type = op.data?.type ?? folders.get(op.id) ?? globalThis.game?.folders?.get(op.id)?.type;
  const area = areaOfType(type);
  return op?.pack ? [area, "compendiums"] : [area];
}

const KIND_AREA = { scene: "scenes", chat: "chat", combat: "combat", pack: "compendiums", action: "actions", macro: "macros", table: "table", actor: "actors" };

/** The areas a changing request touches, or null when there is no telling (a kind from the future). */
export function areasOf(data) {
  const out = new Set();
  const prefix = /^(scene|chat|combat|pack|action|macro|table|actor)s?(?=$|[._A-Z])/.exec(String(data?.kind))?.[1];
  if (prefix) out.add(KIND_AREA[prefix]);
  if (data?.kind === "configure") out.add("settings");
  if (Array.isArray(data?.ops)) {
    const folders = new Map(data.ops.filter((o) => o?.type === "Folder" && o.data?.type).map((o) => [o.id, o.data.type]));
    for (const op of data.ops) for (const area of areasOfOp(op, folders)) out.add(area);
  } else if (!prefix && data?.kind !== "configure") return null;
  return [...out];
}

/** What a copy is taken from is read: a compendium source needs compendiums and the area of its type. */
const sourceAreas = (data) => (Array.isArray(data?.ops) ? data.ops : [])
  .filter((op) => String(op?.from ?? "").startsWith("Compendium."))
  .flatMap((op) => ["compendiums", areaOfType(op.type)]);

export function assertReadArea(area) {
  if (!readAllowed(area)) throw new Refusal(`the Gamemaster has switched off reading in this area: ${area} (Moinens MCP Bridge window in the module settings)`);
}

/** The areas a read or dry run shows, or null when there is no telling. */
export function readAreasOf(data) {
  const kind = String(data?.kind);
  if (kind === "ping" || kind === "admin_status") return [];
  if (kind === "settings" || /^devwatch(?=$|[._A-Z])/.test(kind)) return ["settings"];
  if (kind === "schema") return [areaOfType(data.type)];
  if (/^console(?=$|[._A-Z])/.test(kind)) return ["console"];
  const areas = areasOf(data);
  return areas && [...new Set([...areas, ...sourceAreas(data)])];
}

/** While something is switched off, what cannot be told apart is refused too. */
export function assertReadable(data) {
  const states = readStates();
  const areas = readAreasOf(data);
  const off = (areas ?? AREAS).filter((a) => !states[a]);
  if (!off.length) return assertModules(data, "read");
  throw new Refusal(areas
    ? `the Gamemaster has switched off reading in this area: ${off.join(", ")} (Moinens MCP Bridge window in the module settings)`
    : `unknown kind of request, refused while reading is limited (${off.join(", ")})`);
}

/** Throws when the Gamemaster does not allow this request. A request without a requestId cannot change
 *  anything (the bridge refuses such a write), so it and dry runs only need the areas to be readable. */
export function assertAllowed(data) {
  if (!data?.requestId || (data.dryRun && data.kind !== "confirm")) return assertReadable(data);
  if (!game.settings.get(ID, "allowEdits")) throw new Refusal("edits are switched off in this world (module setting)");
  for (const area of sourceAreas(data)) assertReadArea(area);
  const states = areaStates();
  const areas = areasOf(data);
  // an unknown kind cannot be code (macro requests are all named macro_*), so the opt-in areas do not block it
  const off = (areas ?? EDIT_AREAS.filter((a) => !OPT_IN.includes(a))).filter((a) => !states[a]);
  if (!off.length) return assertModules(data, "edit");
  throw new Refusal(areas
    ? `the Gamemaster has switched off changes in this area: ${off.join(", ")} (Moinens MCP Bridge window in the module settings)`
    : `unknown kind of change, refused while any area is switched off (${off.join(", ")})`);
}

class Refusal extends Error {}

/* ---------- call log ---------- */

const logKey = () => `${ID}.callLog.${game.world?.id ?? ""}`;

export function readLog() {
  try {
    const log = JSON.parse(globalThis.localStorage.getItem(logKey()) ?? "[]");
    return Array.isArray(log) ? log : [];
  } catch {
    return [];
  }
}

export function clearLog() {
  globalThis.localStorage.removeItem(logKey());
  refresh();
}

const cut = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const list = (items, max = 3) => `${items.slice(0, max).join(", ")}${items.length > max ? ` +${items.length - max}` : ""}`;

/** What a request is about: document names and setting keys, never values, texts or message bodies. */
export function titleOf(data) {
  let out = "";
  if (Array.isArray(data?.ops)) {
    out = list(data.ops.map((op) => {
      const name = op?.data?.name ?? globalThis.game?.collections?.get(op?.type)?.get(op?.id)?.name;
      return `${cut(op?.action, 10)} ${cut(op?.type, 30)}${name ? ` "${cut(name, 40)}"` : ""}`;
    }));
  } else if (data?.kind === "configure") {
    out = list([
      ...(data.changes ?? []).map((c) => cut(`${c?.module}.${c?.key}`, 60)),
      ...(data.modules?.enable ?? []).map((m) => `+${cut(m, 40)}`),
      ...(data.modules?.disable ?? []).map((m) => `-${cut(m, 40)}`),
    ]);
  } else {
    out = [data?.action, data?.type, data?.subtype, data?.module, data?.scene, data?.combat,
      ...(String(data?.kind).startsWith("macro") ? [data.name ?? data.data?.name ?? globalThis.game?.macros?.get(data.id)?.name] : [])]
      .filter((v) => typeof v === "string" && v).map((v) => cut(v, 40)).join(" ");
  }
  return cut(`${out}${data?.dryRun ? " (dry run)" : ""}`, 120);
}

export function record(entry) {
  try {
    const log = readLog();
    // a ping comes before every request: one line per account and outcome, or pings would fill the log
    const same = entry.kind === "ping" ? log.findIndex((e) => e.kind === "ping" && e.account === entry.account && e.status === entry.status) : -1;
    const count = same >= 0 ? (log.splice(same, 1)[0].count ?? 1) + 1 : 1;
    log.unshift({ time: new Date().toISOString(), ...entry, ...(count > 1 ? { count } : {}) });
    globalThis.localStorage.setItem(logKey(), JSON.stringify(log.slice(0, LOG_LIMIT)));
    refresh();
  } catch (e) {
    console.warn(`${ID} | the call log could not be written`, e);
  }
}

const REFUSED = /not confirmed|may not use|switched off|only runs in|by a Gamemaster only|changed by hand|cannot be switched off/;

/** Wraps the query handler: may refuse a request and records it. `page` (sync) keeps the other tabs of
 *  this user silent, so that only the acting one refuses and logs. */
export const guardCalls = (handler, page) => async (data, options = {}) => {
  const started = Date.now();
  await page?.silentUnlessActing(options.timeout);
  // the handler counts its deadline from now on: take off the time already spent
  const rest = options.timeout ? { ...options, timeout: Math.max(1, options.timeout - (Date.now() - started)) } : options;
  const entry = { account: cut(options.user?.name, 40), kind: cut(data?.kind, 40), title: "", status: "ok" };
  try {
    try { entry.title = titleOf(data); } catch {}
    // strangers are turned away by the handler itself, without telling them what is switched off
    if (game.user.isGM && isAllowed(options.user, game.settings.get(ID, "allowedAccounts"))) assertAllowed(data);
    const result = await handler(data, rest);
    if (result?.result?.ok === false) entry.status = "error";
    record(entry);
    return result;
  } catch (e) {
    entry.status = e instanceof Refusal || REFUSED.test(e?.message) ? "refused" : "error";
    record(entry);
    throw e;
  }
};

/* ---------- reads ---------- */

/** Allowed accounts with the full Gamemaster role (other modules' actions time out with them). */
export const gmRoleAccounts = () => gmAccounts(game.users?.contents ?? game.users, game.settings.get(ID, "allowedAccounts"));

export const reads = {
  admin_status: () => ({
    gmAccounts: gmRoleAccounts(),
    version: game.modules.get(ID).version,
    allowEdits: !!game.settings.get(ID, "allowEdits"),
    areas: areaStates(),
    reads: readStates(),
    moduleAccess: game.settings.get(ID, "moduleAccess") ?? {},
    ...(readAllowed("actions") ? { actionModules: actionModules() } : {}),
  }),
};

/** Ids of the enabled modules that offer actions (null when the registry cannot be read). */
function actionModules() {
  try { return [...new Set([...collectActions().actions.values()].map((a) => a.module))].sort(); } catch { return null; }
}
export const writes = {};

/* ---------- the window ---------- */

const WINDOW = `${ID}-control`;

export function refresh() {
  const app = globalThis.foundry?.applications?.instances?.get(WINDOW);
  if (app?.rendered) app.render();
}

const t = (key) => game.i18n.localize(`MOINENSMCP.Admin.${key}`);

export function windowHTML() {
  const esc = foundry.utils.escapeHTML;
  const on = !!game.settings.get(ID, "allowEdits");
  const edits = areaStates();
  const reads = readStates();
  const preset = presetOf(reads, edits);
  const gm = gmRoleAccounts();
  const button = (action, label, icon, style = "") => `<button type="button" data-action="${action}" style="${style}"><i class="fa-solid ${icon}" inert></i> ${esc(label)}</button>`;
  const big = "flex:none;font-size:1.1em;font-weight:bold;height:auto;min-height:2.4em;padding:0.4em;";
  const options = [...Object.keys(PRESETS), ...(preset === "custom" ? ["custom"] : [])]
    .map((id) => `<option value="${id}"${id === preset ? " selected" : ""}${id === "custom" ? " disabled" : ""}>${esc(t(`Preset.${id}.Name`))}</option>`).join("");
  const box = (kind, area, column, checked) => `<input type="checkbox" data-${kind}="${area}" aria-label="${esc(`${t(`Area.${area}`)}: ${t(column)}`)}"${checked ? " checked" : ""}>`;
  const cell = "text-align:center;vertical-align:middle;width:5.5em";
  const areas = AREAS.map((a) => `<tr><td><strong>${esc(t(`Area.${a}`))}</strong><br><span class="hint">${esc(t(`About.${a}`))}</span></td>
<td style="${cell}">${box("read", a, "Read", reads[a])}</td><td style="${cell}">${EDIT_AREAS.includes(a) ? box("area", a, "Edit", edits[a]) : "&mdash;"}</td></tr>`).join("");
  const rows = readLog().map((e) => {
    const time = new Date(e.time).toLocaleString(game.i18n.lang);
    return `<tr><td style="white-space:nowrap">${esc(time)}</td><td>${esc(e.account)}</td><td>${esc(e.kind)}${e.count ? ` ×${Number(e.count)}` : ""}</td><td>${esc(t(`Status.${e.status}`))}</td><td>${esc(e.title)}</td></tr>`;
  });
  return `<div class="mmcp-scroll" style="max-height:calc(100vh - 9em);overflow:auto;display:flex;flex-direction:column;gap:0.6em">
<p style="margin:0"><strong>${esc(t(on ? "On" : "Off"))}</strong></p>
${gm.length ? `<p class="notification warning" style="margin:0;flex:none"><i class="fa-solid fa-triangle-exclamation" inert></i> ${esc(t("GmRole").replace("{names}", gm.join(", ")))}</p>` : ""}
${on
    ? button("stop", t("Stop"), "fa-hand", `${big}background:#8b1a1a;color:#fff`)
    : button("resume", t("Resume"), "fa-play", big)}
<div class="form-group" style="flex:none"><label>${esc(t("PresetLabel"))}</label><div class="form-fields"><select data-preset>${options}</select></div></div>
<p class="hint" style="margin:0">${esc(t(`Preset.${preset}.About`))}</p>
<table style="margin:0;flex:none"><thead><tr><th style="text-align:left">${esc(t("Areas"))}</th><th>${esc(t("Read"))}</th><th>${esc(t("Edit"))}</th></tr></thead><tbody>${areas}</tbody></table>
<p class="hint" style="margin:0">${esc(t("AreasHint"))}</p>
${modulesHTML(reads, edits)}
<fieldset style="flex:none;min-width:0;overflow-x:auto"><legend>${esc(t("Log"))}</legend>
<div style="max-height:14em;overflow:auto">${rows.length
    ? `<table><thead><tr>${["Time", "Account", "Kind", "Outcome", "What"].map((h) => `<th>${esc(t(h))}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<p class="hint">${esc(t("Empty"))}</p>`}</div>
${button("clearLog", t("Clear"), "fa-trash")}</fieldset></div>`;
}

/** Every module whose options the table covers: Foundry itself, the system, then the installed modules by title. */
export function moduleRows() {
  const installed = [...(game.modules?.values?.() ?? [])]
    .map((m) => ({ id: m.id, title: m.title ?? m.id, active: !!m.active }))
    .sort((a, b) => String(a.title).localeCompare(String(b.title)));
  return [
    { id: "core", title: "Foundry VTT", active: true },
    ...(game.system?.id ? [{ id: game.system.id, title: game.system.title ?? game.system.id, active: true }] : []),
    ...installed,
  ];
}

/** The table of module options: one row per module, Read and Edit, with its own preset. */
function modulesHTML(reads, edits) {
  const esc = foundry.utils.escapeHTML;
  const stored = game.settings.get(ID, "moduleAccess");
  const preset = modulePresetOf(stored);
  const options = [...Object.keys(MODULE_PRESETS), ...(preset === "custom" ? ["custom"] : [])]
    .map((id) => `<option value="${id}"${id === preset ? " selected" : ""}${id === "custom" ? " disabled" : ""}>${esc(t(`ModulePreset.${id}`))}</option>`).join("");
  const cell = "text-align:center;vertical-align:middle;width:5.5em";
  const box = (kind, row, column, checked, usable) => `<input type="checkbox" data-${kind}="${esc(row.id)}" aria-label="${esc(`${row.title}: ${t(column)}`)}"${checked ? " checked" : ""}${usable ? "" : " disabled"}>`;
  const rows = moduleRows().map((row) => {
    const state = moduleState(stored, row.id, reads, edits);
    // the bridge's own settings are never changed from outside (settings.mjs)
    const edit = row.id === ID ? "&mdash;" : box("medit", row, "Edit", state.edit, edits.settings === true);
    return `<tr><td><strong>${esc(row.title)}</strong> <span class="hint">${esc(row.id)}${row.active ? "" : ` (${esc(t("ModuleInactive"))})`}</span></td>
<td style="${cell}">${box("mread", row, "Read", state.read, reads.settings === true)}</td><td style="${cell}">${edit}</td></tr>`;
  }).join("");
  return `<fieldset style="flex:none;min-width:0"><legend>${esc(t("Modules"))}</legend>
<div class="form-group"><label>${esc(t("PresetLabel"))}</label><div class="form-fields"><select data-mpreset>${options}</select></div></div>
<div style="max-height:16em;overflow:auto"><table style="margin:0"><thead><tr><th style="text-align:left">${esc(t("Module"))}</th><th>${esc(t("Read"))}</th><th>${esc(t("Edit"))}</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="hint" style="margin:0">${esc(t("ModulesHint"))}</p></fieldset>`;
}

/** Only a Gamemaster's click reaches this. */
async function save(key, value) {
  try {
    if (!game.user.isGM) throw new Error("Gamemaster only");
    await game.settings.set(ID, key, value);
  } catch (e) {
    ui.notifications.error(`${t("SaveFailed")}: ${e.message}`);
  }
  refresh();
}

export const setEdits = (on) => save("allowEdits", on);
// one save after another: each starts from what the one before stored, or a quick second click would undo the first
let areaSaves = Promise.resolve();
const queued = (job) => (areaSaves = areaSaves.then(job));

export const setArea = (area, on) => (EDIT_AREAS.includes(area)
  ? queued(async () => {
    // stays readable once editing is switched off again
    if (on) await save("reads", { ...readStates(), [area]: true });
    await save("areas", { ...areaStates(), [area]: !!on });
  })
  : undefined);

/** Reading switched off takes editing with it (saved first, so there is never an edit without a read). */
export const setRead = (area, on) => (AREAS.includes(area)
  ? queued(async () => {
    const reads = { ...readStates(), [area]: !!on };
    if (!on && EDIT_AREAS.includes(area)) await save("areas", { ...areaStates(), [area]: false });
    await save("reads", reads);
  })
  : undefined);

/** One box of the module table; only modules the table shows. */
export const setModule = (id, column, on) => (["read", "edit"].includes(column) && moduleRows().some((r) => r.id === id) && !(id === ID && column === "edit")
  ? queued(() => save("moduleAccess", withModuleBox(game.settings.get(ID, "moduleAccess"), id, column, on)))
  : undefined);

/** A preset of the module table: every module's own boxes are dropped. */
export const applyModulePreset = (id) => (Object.hasOwn(MODULE_PRESETS, id)
  ? queued(() => save("moduleAccess", structuredClone(MODULE_PRESETS[id])))
  : undefined);

/** The boxes only: the emergency stop stays as it is. */
export const applyPreset = (id) => (Object.hasOwn(PRESETS, id)
  ? queued(async () => {
    const { reads, areas } = presetStates(id);
    await save("areas", areas);
    await save("reads", reads);
  })
  : undefined);

function windowClass() {
  return class BridgeControl extends foundry.applications.api.ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: WINDOW,
      window: { title: "MOINENSMCP.Admin.Title", icon: "fa-solid fa-robot", resizable: true, contentClasses: ["standard-form"] },
      position: { width: 640, height: "auto" },
      actions: {
        stop: () => setEdits(false),
        resume: () => setEdits(true),
        clearLog: () => clearLog(),
      },
    };

    _canRender() {
      if (!game.user.isGM) throw new Error("Gamemaster only");
    }

    async _renderHTML() {
      return windowHTML();
    }

    _replaceHTML(result, content) {
      // a tick redraws the window: stay where the list was
      const top = content.querySelector?.(".mmcp-scroll")?.scrollTop;
      content.innerHTML = result;
      if (top) content.querySelector(".mmcp-scroll").scrollTop = top;
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      for (const box of this.element.querySelectorAll("input[data-area]")) {
        box.addEventListener("change", () => setArea(box.dataset.area, box.checked));
      }
      for (const box of this.element.querySelectorAll("input[data-read]")) {
        box.addEventListener("change", () => setRead(box.dataset.read, box.checked));
      }
      const preset = this.element.querySelector("select[data-preset]");
      preset?.addEventListener("change", () => applyPreset(preset.value));
      for (const column of ["read", "edit"]) {
        for (const box of this.element.querySelectorAll(`input[data-m${column}]`)) {
          box.addEventListener("change", () => setModule(box.dataset[`m${column}`], column, box.checked));
        }
      }
      const modules = this.element.querySelector("select[data-mpreset]");
      modules?.addEventListener("change", () => applyModulePreset(modules.value));
    }
  };
}

export function registerAdmin() {
  for (const key of ["areas", "reads", "moduleAccess"]) {
    game.settings.register(ID, key, { scope: "world", config: false, type: Object, default: {}, onChange: refresh });
  }
  game.settings.registerMenu(ID, "control", {
    name: "MOINENSMCP.Admin.Title", label: "MOINENSMCP.Admin.Button", hint: "MOINENSMCP.Admin.Hint",
    icon: "fa-solid fa-robot", type: windowClass(), restricted: true,
  });
}
