// The GM-client executor: actor and journal writes here; settings, scenes, chat and combat in their own files.
import { isAllowed, checkOp, checkFields, checkTemplate, expand } from "./guard.mjs";
import * as scenes from "./scenes.mjs";
import * as chat from "./chat.mjs";
import * as combat from "./combat.mjs";
import * as packs from "./packs.mjs";
import * as admin from "./admin.mjs";
import { listSettings, planConfiguration, applyConfiguration, confirmConfiguration } from "./settings.mjs";

const ID = "moinens-mcp";
export const QUERY = `${ID}.call`;
const MAX_CONFIRM_MS = 45_000;

const kind = (field) => {
  for (let c = field.constructor; c?.name; c = Object.getPrototypeOf(c)) {
    if (Object.hasOwn(foundry.data.fields, c.name)) return c.name;
  }
  return field.constructor.name;
};

const docClass = (type) => getDocumentClass(type);

function checkSystem(type, subtype, system) {
  if (system === undefined) return;
  const data = expand(system);
  const model = CONFIG[type].dataModels?.[subtype];
  const errors = model
    ? checkFields(model.schema.fields, data, kind)
    : checkTemplate(game.model[type]?.[subtype] ?? {}, data);
  if (errors.length) throw new Error(`invalid ${type} data: ${errors.slice(0, 10).join("; ")}`);
}

function checkSubtype(type, subtype) {
  const types = game.documentTypes[type] ?? [];
  if (!types.includes(subtype) || subtype === "base" && types.length > 1) {
    throw new Error(`no ${type} type "${subtype}" (available: ${types.filter((t) => t !== "base").join(", ")})`);
  }
}

function find(op, pending) {
  const collection = { Actor: game.actors, JournalEntry: game.journal, Folder: game.folders };
  if (!op.parent) return collection[op.type].get(op.id) ?? null;
  const parent = pending.get(op.parent.id) ?? collection[op.parent.type].get(op.parent.id);
  if (!parent) throw new Error(`${op.parent.type}.${op.parent.id} does not exist`);
  const items = op.type === "Item" ? parent.items : parent.pages;
  return items.get(op.id) ?? null;
}

const parentOf = (op, pending) => {
  if (!op.parent) return null;
  return pending.get(op.parent.id) ?? (op.parent.type === "Actor" ? game.actors : game.journal).get(op.parent.id);
};

/** Items taken from a compendium or the world (actor_import, actor_items add with "from"). */
async function resolveFrom(op) {
  if (!op.from) return op;
  const source = await fromUuid(op.from);
  if (!source || source.documentName !== op.type) throw new Error(`no ${op.type} at "${op.from}"`);
  const collection = op.type === "Actor" ? game.actors : game.items;
  const data = collection.fromCompendium(source, { clearFolder: true });
  delete data._id;
  const overrides = expand(op.data ?? {});
  if (overrides.system) checkSystem(op.type, source.type, overrides.system);
  return { ...op, from: undefined, restore: true, data: foundry.utils.mergeObject(data, { ...overrides, _id: op.id }) };
}

/** Throws before anything is written. Returns the ops with compendium sources filled in. */
async function prepare(ops) {
  const prepared = [];
  const pending = new Map(); // documents created earlier in this same request
  for (const raw of ops) {
    checkOp(raw);
    const op = await resolveFrom(raw);
    // the server chose the id: it is how it finds the document again (and Item data given for undo already has it)
    if (op.action === "create") op.data = { ...op.data, _id: op.id };
    const doc = find(op, pending);
    const data = foundry.utils.deepClone(op.data ?? {});
    if (op.action === "create") {
      if (doc) throw new Error(`${op.type}.${op.id} already exists`);
      const cls = docClass(op.type);
      if (op.type !== "Folder" && !op.restore && (op.type === "Actor" || op.type === "Item")) {
        checkSubtype(op.type, data.type);
        checkSystem(op.type, data.type, data.system);
        for (const item of data.items ?? []) {
          checkSubtype("Item", item.type);
          checkSystem("Item", item.type, item.system);
        }
      }
      // strict: invalid values throw instead of being replaced by defaults
      const temporary = new cls(foundry.utils.deepClone(data), { parent: parentOf(op, pending), strict: true });
      pending.set(op.id, temporary);
    } else {
      if (!doc) throw new Error(`${op.type}.${op.id} does not exist`);
      if (op.action === "update") {
        if (!op.restore && (op.type === "Actor" || op.type === "Item")) checkSystem(op.type, doc.type, data.system);
        const clone = doc.clone({}, { keepId: true });
        clone.updateSource(data, { fallback: false, recursive: !op.replace });
      }
    }
    prepared.push(op);
  }
  return prepared;
}

async function apply(op) {
  const none = new Map();
  if (op.action === "create") {
    const made = op.parent
      ? (await parentOf(op, none).createEmbeddedDocuments(op.type, [op.data], { keepId: true }))[0]
      : await docClass(op.type).create(op.data, { keepId: true });
    if (!made) throw new Error(`Foundry or the system refused to create ${op.type} "${op.data.name}"`);
    return;
  }
  const doc = find(op, none);
  if (!doc) throw new Error(`${op.type}.${op.id} does not exist`);
  if (op.action === "delete") await doc.delete();
  else await doc.update(foundry.utils.deepClone(op.data), op.replace ? { recursive: false, diff: false } : {});
}

async function confirmDeletes(ops, user, ms) {
  const none = new Map();
  const esc = foundry.utils.escapeHTML;
  const rows = ops.filter((o) => o.action === "delete").map((o) => {
    const doc = find(o, none);
    if (!doc) throw new Error(`${o.type}.${o.id} does not exist`);
    const where = o.parent ? ` (${esc(doc.parent.name)})` : "";
    return `<li><strong>${esc(o.type)}</strong>: ${esc(doc.name)}${where}</li>`;
  });
  const t = (key, data) => game.i18n.format(`MOINENSMCP.Confirm.${key}`, data);
  let dialog, timer;
  const answer = await foundry.applications.api.DialogV2.wait({
    window: { title: t("Title") },
    content: `<p>${t("Text", { user: esc(user.name) })}</p><ul>${rows.join("")}</ul>`,
    buttons: [
      { action: "yes", label: t("Yes"), icon: "fa-solid fa-trash" },
      { action: "no", label: t("No"), icon: "fa-solid fa-xmark", default: true },
    ],
    rejectClose: false,
    render: (_event, app) => {
      dialog = app;
      timer ??= setTimeout(() => dialog.close(), ms);
    },
  });
  clearTimeout(timer);
  return answer === "yes";
}

function describe(type, subtype) {
  const types = game.documentTypes[type] ?? [];
  const typed = ["Actor", "Item"].includes(type);
  if (typed && !subtype) return { type, subtypes: types.filter((t) => t !== "base") };
  if (subtype && !types.includes(subtype)) throw new Error(`no ${type} type "${subtype}"`);
  const out = [];
  const walk = (fields, path) => {
    for (const [name, field] of Object.entries(fields)) {
      const at = path ? `${path}.${name}` : name;
      const k = kind(field);
      if (k === "SchemaField" || k === "EmbeddedDataField") { walk(field.fields, at); continue; }
      const entry = { path: at, type: k };
      if (field.required) entry.required = true;
      if (field.nullable) entry.nullable = true;
      if (typeof field.initial !== "function" && field.initial !== undefined && field.initial !== "") entry.initial = field.initial;
      const choices = typeof field.choices === "function" ? field.choices() : field.choices;
      if (choices) entry.choices = Array.isArray(choices) ? choices : Object.keys(choices);
      for (const bound of ["min", "max"]) if (field[bound] !== undefined) entry[bound] = field[bound];
      out.push(entry);
    }
  };
  const model = typed ? CONFIG[type].dataModels?.[subtype] : CONFIG[type]?.dataModels?.[subtype];
  if (model) walk(model.schema.fields, "system");
  else if (typed) return { type, subtype, source: "template", defaults: game.model[type][subtype] };
  else walk(docClass(type).schema.fields, "");
  return { type, subtype, source: "model", fields: out };
}

const EXTENSIONS = [scenes, chat, combat, packs, admin];
const extension = (table, kind) => EXTENSIONS.map((e) => e[table]).find((t) => Object.hasOwn(t, kind))?.[kind];

async function confirmDialog(title, rows, ms) {
  const t = (key) => game.i18n.localize(`MOINENSMCP.Configure.${key}`);
  let dialog, timer;
  const answer = await foundry.applications.api.DialogV2.wait({
    window: { title },
    content: `<ul style="max-height:50vh;overflow:auto">${rows.join("")}</ul>`,
    buttons: [
      { action: "yes", label: t("Yes"), icon: "fa-solid fa-check" },
      { action: "no", label: t("No"), icon: "fa-solid fa-xmark", default: true },
    ],
    rejectClose: false,
    render: (_event, app) => {
      dialog = app;
      timer ??= setTimeout(() => dialog.close(), ms);
    },
  });
  clearTimeout(timer);
  return answer === "yes";
}

export function createBridge(page) {
  const seen = new Map();   // requestId -> result, so a repeated request never writes twice
  const approved = new Map(); // requestId -> the exact ops whose deletions the Gamemaster agreed to
  let queue = Promise.resolve();

  // never write once the asker has given up: it would report "not done" for something that then happens
  const inTime = (deadline) => {
    if (Date.now() > deadline) throw new Error("the request waited too long and was not applied");
  };

  const editsOn = () => {
    if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
  };

  async function confirm(data, user) {
    editsOn();
    const asked = JSON.stringify(data.ops); // before prepare, which fills in the ops
    const ops = await prepare(data.ops ?? []);
    const ms = Math.min(Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS);
    if (!await confirmDeletes(ops, user, ms)) throw new Error("deletion was not confirmed by the Gamemaster");
    approved.set(data.requestId, asked);
    return { confirmed: true };
  }

  async function write(data, user, deadline) {
    editsOn();
    const asked = JSON.stringify(data.ops);
    const ops = await prepare(data.ops ?? []);
    if (data.dryRun) return { ops };
    if (ops.some((o) => o.action === "delete")) {
      if (approved.get(data.requestId) !== asked) throw new Error("deletion was not confirmed by the Gamemaster");
      approved.delete(data.requestId);
    }
    inTime(deadline);
    let done = 0;
    try {
      for (const op of ops) { await apply(op); done++; }
    } catch (e) {
      throw new Error(`${e.message} (${done} of ${ops.length} operations were applied)`);
    }
    return { done };
  }

  /** Settings and modules: every real change is shown to the Gamemaster first. */
  async function configure(data, user, deadline) {
    editsOn();
    const plan = planConfiguration(data);
    if (data.dryRun || !(plan.changes.length || plan.enabled.length || plan.disabled.length)) return plan;
    const ms = Math.min(Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS);
    if (!await confirmConfiguration(plan, user, ms)) throw new Error("the change was not confirmed by the Gamemaster");
    inTime(deadline);
    editsOn();
    // the world may have moved while the dialog was open: apply only what was shown
    const now = planConfiguration(data);
    if (JSON.stringify(now) !== JSON.stringify(plan)) throw new Error("the settings changed while the dialog was open, nothing was applied");
    await applyConfiguration(plan);
    return plan;
  }

  const context = (data, user, deadline) => ({
    user,
    inTime: () => inTime(deadline),
    confirm: (title, rows, ms) => confirmDialog(title, rows, Math.min(Number(ms) || Number(data.confirmMs) || MAX_CONFIRM_MS, MAX_CONFIRM_MS)),
  });

  return async function bridge(data, { user, timeout } = {}) {
    const deadline = Date.now() + (Number(timeout) || 30_000) - 1000;
    await page.silentUnlessActing(timeout);
    if (!game.user.isGM) throw new Error("the bridge only runs in a Gamemaster's browser");
    if (!isAllowed(user, game.settings.get(ID, "allowedAccounts"))) {
      throw new Error("this account may not use the MCP bridge (module setting \"allowed accounts\")");
    }
    if (data?.kind === "ping") {
      return { version: game.modules.get(ID).version, allowEdits: game.settings.get(ID, "allowEdits"), gm: game.user.name };
    }
    if (data?.kind === "schema") return describe(data.type, data.subtype);
    if (data?.kind === "settings") return listSettings(data);
    const read = extension("reads", data?.kind);
    if (read) return read(data, context(data, user, deadline));
    const extra = extension("writes", data?.kind);
    if (!(extra || ["write", "confirm", "configure"].includes(data?.kind)) || !data.requestId) throw new Error("unknown request");
    // writing twice is worse than not writing: check again right before
    if (!await page.confirm()) return new Promise(() => {});
    const key = `${data.requestId}:${data.kind}${data.dryRun ? ":dry" : ""}`;
    if (!seen.has(key)) {
      const run = { confirm: () => confirm(data, user), write: () => write(data, user, deadline), configure: () => configure(data, user, deadline) }[data.kind];
      const result = queue.then(run ?? (async () => {
        editsOn();
        const ctx = context(data, user, deadline);
        if (data.dryRun) return extra(data, ctx);
        inTime(deadline);
        return extra(data, ctx);
      }));
      queue = result.catch(() => {});
      seen.set(key, result);
      if (seen.size > 200) seen.delete(seen.keys().next().value);
    }
    return seen.get(key);
  };
}
