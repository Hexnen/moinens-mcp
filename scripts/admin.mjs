// Bridge settings window, areas, emergency switch and call log.
// Nothing here can be changed through MCP: settings.mjs refuses every setting of this module, and the log
// lives in this browser's localStorage, outside Foundry's settings.
import { isAllowed } from "./guard.mjs";

const ID = "moinens-mcp";
export const AREAS = ["actors", "journals", "documents", "compendiums", "settings", "scenes", "chat", "combat", "actions", "macros", "table"];
// off until the Gamemaster ticks them: what is written there is code
const OPT_IN = ["macros"];
export const LOG_LIMIT = 200;

/* ---------- areas ---------- */

/** Every area with its state; one never saved is on, except the opt-in ones. */
export function areaStates() {
  const stored = game.settings.get(ID, "areas") ?? {};
  return Object.fromEntries(AREAS.map((a) => [a, OPT_IN.includes(a) ? stored[a] === true : stored[a] !== false]));
}

/** For a write that also touches an area its request kind does not belong to. */
export function assertArea(area) {
  if (!areaStates()[area]) throw new Error(`the Gamemaster has switched off changes in this area: ${area} (Moinens MCP Bridge window in the module settings)`);
}

const TYPE_AREA = {
  Actor: "actors", Item: "actors", JournalEntry: "journals", JournalEntryPage: "journals",
  Scene: "scenes", ChatMessage: "chat", Combat: "combat", Combatant: "combat", Compendium: "compendiums", Macro: "macros",
};

/** The areas one document operation touches. An embedded document belongs to its parent's area. */
function areasOfOp(op, folders) {
  let type = op?.parent?.type ?? op?.type;
  if (type === "Folder") type = op.data?.type ?? folders.get(op.id) ?? globalThis.game?.folders?.get(op.id)?.type;
  const area = Object.hasOwn(TYPE_AREA, type) ? TYPE_AREA[type] : "documents";
  return op?.pack ? [area, "compendiums"] : [area];
}

const KIND_AREA = { scene: "scenes", chat: "chat", combat: "combat", pack: "compendiums", action: "actions", macro: "macros", table: "table" };

/** The areas a changing request touches, or null when there is no telling (a kind from the future). */
export function areasOf(data) {
  const out = new Set();
  const prefix = /^(scene|chat|combat|pack|action|macro|table)s?(?=$|[._A-Z])/.exec(String(data?.kind))?.[1];
  if (prefix) out.add(KIND_AREA[prefix]);
  if (data?.kind === "configure") out.add("settings");
  if (Array.isArray(data?.ops)) {
    const folders = new Map(data.ops.filter((o) => o?.type === "Folder" && o.data?.type).map((o) => [o.id, o.data.type]));
    for (const op of data.ops) for (const area of areasOfOp(op, folders)) out.add(area);
  } else if (!prefix && data?.kind !== "configure") return null;
  return [...out];
}

/** Throws when the Gamemaster does not allow this request. Reads and dry runs always pass: a request
 *  without a requestId cannot change anything (the bridge refuses such a write). */
export function assertAllowed(data) {
  if (!data?.requestId || (data.dryRun && data.kind !== "confirm")) return;
  if (!game.settings.get(ID, "allowEdits")) throw new Refusal("edits are switched off in this world (module setting)");
  const states = areaStates();
  const areas = areasOf(data);
  // an unknown kind cannot be code (macro requests are all named macro_*), so the opt-in areas do not block it
  const off = (areas ?? AREAS.filter((a) => !OPT_IN.includes(a))).filter((a) => !states[a]);
  if (!off.length) return;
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

export const reads = {
  admin_status: () => ({
    version: game.modules.get(ID).version,
    allowEdits: !!game.settings.get(ID, "allowEdits"),
    areas: areaStates(),
  }),
};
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
  const states = areaStates();
  const button = (action, label, icon, style = "") => `<button type="button" data-action="${action}" style="${style}"><i class="fa-solid ${icon}" inert></i> ${esc(label)}</button>`;
  const big = "font-size:1.3em;font-weight:bold;height:auto;padding:0.6em;";
  const areas = AREAS.map((a) => `<label style="display:flex;align-items:center;gap:0.4em"><input type="checkbox" data-area="${a}"${states[a] ? " checked" : ""}> ${esc(t(`Area.${a}`))}</label>`).join("");
  const rows = readLog().map((e) => {
    const time = new Date(e.time).toLocaleString(game.i18n.lang);
    return `<tr><td style="white-space:nowrap">${esc(time)}</td><td>${esc(e.account)}</td><td>${esc(e.kind)}${e.count ? ` ×${Number(e.count)}` : ""}</td><td>${esc(t(`Status.${e.status}`))}</td><td>${esc(e.title)}</td></tr>`;
  });
  return `<p style="margin:0"><strong>${esc(t(on ? "On" : "Off"))}</strong></p>
${on
    ? button("stop", t("Stop"), "fa-hand", `${big}background:#8b1a1a;color:#fff`)
    : button("resume", t("Resume"), "fa-play", big)}
<fieldset><legend>${esc(t("Areas"))}</legend><p class="hint">${esc(t("AreasHint"))}</p><div style="display:grid;grid-template-columns:1fr 1fr;gap:0.4em">${areas}</div></fieldset>
<fieldset><legend>${esc(t("Log"))}</legend>
<div style="max-height:18em;overflow:auto">${rows.length
    ? `<table><thead><tr>${["Time", "Account", "Kind", "Outcome", "What"].map((h) => `<th>${esc(t(h))}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`
    : `<p class="hint">${esc(t("Empty"))}</p>`}</div>
${button("clearLog", t("Clear"), "fa-trash")}</fieldset>`;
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
export const setArea = (area, on) => (AREAS.includes(area)
  ? (areaSaves = areaSaves.then(() => save("areas", { ...areaStates(), [area]: !!on })))
  : undefined);

function windowClass() {
  return class BridgeControl extends foundry.applications.api.ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: WINDOW,
      window: { title: "MOINENSMCP.Admin.Title", icon: "fa-solid fa-robot", resizable: true, contentClasses: ["standard-form"] },
      position: { width: 720, height: "auto" },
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
      content.innerHTML = result;
    }

    async _onRender(context, options) {
      await super._onRender(context, options);
      for (const box of this.element.querySelectorAll("input[data-area]")) {
        box.addEventListener("change", () => setArea(box.dataset.area, box.checked));
      }
    }
  };
}

export function registerAdmin() {
  game.settings.register(ID, "areas", { scope: "world", config: false, type: Object, default: {}, onChange: refresh });
  game.settings.registerMenu(ID, "control", {
    name: "MOINENSMCP.Admin.Title", label: "MOINENSMCP.Admin.Button", hint: "MOINENSMCP.Admin.Hint",
    icon: "fa-solid fa-robot", type: windowClass(), restricted: true,
  });
}
