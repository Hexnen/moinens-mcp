// Pure checks of the bridge (no Foundry globals, so they run in node tests).

export const ASSISTANT = 3;

/** May this user drive the bridge? `list` is the comma separated world setting (names or ids). */
export function isAllowed(user, list) {
  if (!user || !(user.role >= ASSISTANT)) return false;
  const allowed = String(list ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.includes(user.id) || allowed.includes(user.name);
}

/** (type, parent type) pairs the bridge will touch, with the top-level keys it accepts. */
export const WRITABLE = {
  Actor: { parent: null, keys: ["_id", "name", "type", "img", "folder", "system", "ownership", "sort", "items"] },
  JournalEntry: { parent: null, keys: ["_id", "name", "folder", "ownership", "sort", "pages"] },
  Folder: { parent: null, keys: ["_id", "name", "type", "folder", "color", "sorting", "sort"] },
  Item: { parent: "Actor", keys: ["_id", "name", "type", "img", "system", "sort"] },
  JournalEntryPage: { parent: "JournalEntry", keys: ["_id", "name", "type", "text", "src", "image", "video", "title", "ownership", "sort"] },
};

export function checkOp(op) {
  const rule = Object.hasOwn(WRITABLE, op?.type) ? WRITABLE[op.type] : null;
  if (!rule) throw new Error(`the bridge does not write ${op?.type} documents`);
  if (!["create", "update", "delete"].includes(op.action)) throw new Error(`unknown action "${op.action}"`);
  if ((op.parent?.type ?? null) !== rule.parent) throw new Error(`${op.type} has the wrong parent`);
  if (!op.id) throw new Error("operation without an id");
  // a restore puts back values read from the real document, whatever keys it has
  if (op.action === "delete" || op.restore) return;
  for (const key of Object.keys(op.data ?? {})) {
    if (!rule.keys.includes(key)) throw new Error(`${op.type}: "${key}" cannot be written`);
  }
  if (op.type === "Folder" && op.action === "create" && !["Actor", "JournalEntry"].includes(op.data?.type)) {
    throw new Error("only actor and journal folders");
  }
  if (op.action === "update" && op.data?.type !== undefined) throw new Error("the document type cannot be changed");
}

const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Turn {"a.b": 1} into {a: {b: 1}}, merging with nested keys. */
export function expand(data) {
  if (!isPlain(data)) return data;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    const parts = key.split(".");
    if (parts.some((p) => /^(__proto__|constructor|prototype)$/.test(p))) throw new Error(`key "${key}" is not allowed`);
    let node = out;
    for (const part of parts.slice(0, -1)) node = node[part] = isPlain(node[part]) ? node[part] : {};
    const last = parts.at(-1);
    const next = expand(value);
    node[last] = isPlain(node[last]) && isPlain(next) ? { ...node[last], ...next } : next;
  }
  return out;
}

const BAD_KEY = /^(-=|==)|^(__proto__|constructor|prototype)$/;

// Foundry clamps and rounds numbers without a word; refuse instead
function checkNumber(field, value, at) {
  const n = Number(value);
  if (typeof value === "object" || typeof value === "boolean" || value === "" || !Number.isFinite(n)) return [`${at} must be a number`];
  if (field.min !== undefined && field.min !== null && n < field.min) return [`${at} must be at least ${field.min}`];
  if (field.max !== undefined && field.max !== null && n > field.max) return [`${at} must be at most ${field.max}`];
  if (field.integer && !Number.isInteger(n)) return [`${at} must be a whole number`];
  return [];
}

/** Problems with system data that Foundry would silently drop or cast into something else.
 *  `fields` are DataModel schema fields ({name: field}), `kind(field)` names the field class. */
export function checkFields(fields, data, kind, path = "system") {
  const errors = [];
  if (!isPlain(data)) return [`${path} must be an object`];
  for (const [key, value] of Object.entries(data)) {
    const at = `${path}.${key}`;
    if (BAD_KEY.test(key)) errors.push(`${at}: operator keys are not allowed`);
    else if (!Object.hasOwn(fields, key)) errors.push(`${at}: no such field (known: ${Object.keys(fields).slice(0, 30).join(", ")})`);
    else {
      const field = fields[key];
      const type = kind(field);
      if (type === "SchemaField" || type === "EmbeddedDataField") errors.push(...checkFields(field.fields, value, kind, at));
      else if (value === null) continue;
      else if (type === "NumberField") errors.push(...checkNumber(field, value, at));
      else if (type === "BooleanField" && typeof value !== "boolean") errors.push(`${at} must be true or false`);
      else if (/^(String|HTML|FilePath|Color|DocumentId|DocumentUUID)Field$/.test(type) && typeof value === "object") errors.push(`${at} must be text`);
    }
  }
  return errors;
}

/** The same for systems without DataModels: compare with the template defaults (game.model). */
export function checkTemplate(template, data, path = "system") {
  const errors = [];
  if (!isPlain(data)) return [`${path} must be an object`];
  for (const [key, value] of Object.entries(data)) {
    const at = `${path}.${key}`;
    if (BAD_KEY.test(key)) errors.push(`${at}: operator keys are not allowed`);
    else if (!Object.hasOwn(template, key)) errors.push(`${at}: no such field (known: ${Object.keys(template).slice(0, 30).join(", ")})`);
    else if (isPlain(template[key]) && Object.keys(template[key]).length) errors.push(...checkTemplate(template[key], value, at));
    else if (typeof template[key] === "number" && value !== null && !Number.isFinite(Number(value))) errors.push(`${at} must be a number`);
    else if (typeof template[key] === "boolean" && typeof value !== "boolean") errors.push(`${at} must be true or false`);
  }
  return errors;
}
