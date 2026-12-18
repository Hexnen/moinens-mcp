// Pure helpers over document source data: ids, merging, differences.
import { randomInt } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** A document id in Foundry's format. */
export const randomId = (length = 16) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isCollection = (v) => Array.isArray(v) && v.every((e) => isPlain(e) && e._id);
const IGNORED = new Set(["_stats"]);

/** Turn {"a.b": 1} into {a: {b: 1}}, merging with nested keys. */
export function expand(data) {
  if (!isPlain(data)) return data;
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    const parts = key.split(".");
    if (parts.some((p) => p === "__proto__" || p === "constructor" || p === "prototype")) throw new Error(`key "${key}" is not allowed`);
    let node = out;
    for (const part of parts.slice(0, -1)) node = node[part] = isPlain(node[part]) ? node[part] : {};
    const last = parts.at(-1);
    const next = expand(value);
    node[last] = isPlain(node[last]) && isPlain(next) ? { ...node[last], ...next } : next;
  }
  return out;
}

export function merge(target, changes) {
  const out = isPlain(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(changes)) out[key] = isPlain(value) ? merge(out[key], value) : value;
  return out;
}

export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    if (isCollection(a) && isCollection(b)) { // embedded documents have no order
      const byId = new Map(b.map((e) => [e._id, e]));
      return a.every((e) => same(e, byId.get(e._id)));
    }
    return a.every((v, i) => same(v, b[i]));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !IGNORED.has(k)));
  return [...keys].every((k) => same(a[k], b[k]));
}

/** [{path, before, after}]; a created or deleted document is one entry. */
export function diff(before, after, path = "", out = []) {
  if (same(before, after)) return out;
  if (isCollection(before) && isCollection(after)) {
    const a = new Map(before.map((e) => [e._id, e]));
    const b = new Map(after.map((e) => [e._id, e]));
    for (const id of new Set([...a.keys(), ...b.keys()])) diff(a.get(id), b.get(id), `${path}.${id}`, out);
    return out;
  }
  if (isPlain(before) && isPlain(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!IGNORED.has(key)) diff(before[key], after[key], path ? `${path}.${key}` : key, out);
    }
    return out;
  }
  out.push({ path, before: before ?? null, after: after ?? null });
  return out;
}

export const EMBEDDED_KEY = { Item: "items", JournalEntryPage: "pages" };
export const rootOf = (op) => op.parent ?? { type: op.type, id: op.id };
export const rootKey = (ref) => `${ref.type}.${ref.id}`;

/** What the documents would look like after the ops: a preview, computed without Foundry. */
export function applyOps(before, ops) {
  const docs = new Map([...before].map(([k, v]) => [k, structuredClone(v)]));
  for (const op of ops) {
    const key = rootKey(rootOf(op));
    let doc = docs.get(key);
    const data = op.data ? structuredClone(expand(op.data)) : {};
    const change = (old) => (op.replace ? { ...old, ...data } : merge(old, data));
    if (!op.parent) {
      docs.set(key, op.action === "delete" ? null : op.action === "create" ? { ...data, _id: op.id } : change(doc));
      continue;
    }
    if (!doc) continue;
    const field = EMBEDDED_KEY[op.type];
    let list = doc[field] ?? [];
    if (op.action === "create") list = [...list, { ...data, _id: op.id }];
    else if (op.action === "delete") list = list.filter((e) => e._id !== op.id);
    else list = list.map((e) => (e._id === op.id ? change(e) : e));
    doc = { ...doc, [field]: list };
    docs.set(key, doc);
  }
  return docs;
}

/** Requested values that are not what ended up stored (cast, cleaned, changed by the system or ignored). */
export function differences(ops, after) {
  const out = [];
  for (const op of ops) {
    if (op.action === "delete" || op.restore || !op.data) continue;
    let doc = after.get(rootKey(rootOf(op)));
    if (doc && op.parent) doc = doc[EMBEDDED_KEY[op.type]]?.find((e) => e._id === op.id);
    const walk = (wanted, stored, path) => {
      if (isPlain(wanted)) {
        for (const [k, v] of Object.entries(wanted)) walk(v, stored?.[k], `${path}.${k}`);
      } else if (!Array.isArray(wanted) && wanted !== undefined && !same(wanted, stored)) {
        out.push({ path, asked: wanted, stored: stored ?? null });
      }
    };
    walk(expand(op.data), doc, `${op.type}.${op.id}`);
  }
  return out;
}

/**
 * Ops that take the documents from `current` back to `before`, touching only what the recorded change
 * (before -> after) touched. `conflicts` names values that somebody has changed again since.
 */
export function undoOps(targets, current) {
  const ops = [];
  const conflicts = [];
  for (const { type, id, before, after } of targets) {
    const ref = `${type}.${id}`;
    const now = current.get(ref) ?? null;
    if (!before) {
      if (!now) continue;
      if (!same(now, after)) conflicts.push(`${ref} was changed after it was created`);
      ops.push({ action: "delete", type, id, parent: null });
      continue;
    }
    if (!now) {
      if (after) conflicts.push(`${ref} was deleted since`);
      ops.push({ action: "create", type, id, parent: null, data: before, restore: true });
      continue;
    }
    if (!after) { // it was deleted by the change, yet exists again
      if (!same(now, before)) conflicts.push(`${ref} exists again with other content`);
      continue;
    }
    const data = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (IGNORED.has(key) || same(before[key], after[key])) continue;
      const childType = Object.keys(EMBEDDED_KEY).find((t) => EMBEDDED_KEY[t] === key);
      if (childType && isCollection(before[key] ?? []) && isCollection(after[key] ?? [])) {
        undoChildren(childType, { type, id }, before[key] ?? [], after[key] ?? [], now[key] ?? [], ops, conflicts);
        continue;
      }
      if (same(now[key], before[key])) continue;
      if (!same(now[key], after[key])) conflicts.push(`${ref}.${key} was changed again since`);
      data[key] = before[key] ?? null;
    }
    if (Object.keys(data).length) ops.push({ action: "update", type, id, parent: null, data, replace: true, restore: true });
  }
  return { ops, conflicts };
}

function undoChildren(type, parent, before, after, now, ops, conflicts) {
  const [a, b, c] = [before, after, now].map((list) => new Map(list.map((e) => [e._id, e])));
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(id), became = b.get(id), is = c.get(id);
    if (same(was, became) || same(is, was)) continue;
    const ref = `${parent.type}.${parent.id}.${type}.${id}`;
    if (!same(is, became)) conflicts.push(`${ref} was changed again since`);
    if (!was) { if (is) ops.push({ action: "delete", type, id, parent }); continue; }
    if (!is) { ops.push({ action: "create", type, id, parent, data: was, restore: true }); continue; }
    const data = {};
    for (const key of Object.keys(was)) if (key !== "_id" && !IGNORED.has(key) && !same(was[key], is[key])) data[key] = was[key];
    ops.push({ action: "update", type, id, parent, data, replace: true, restore: true });
  }
}
