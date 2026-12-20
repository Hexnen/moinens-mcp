// Creating, changing and deleting embedded documents (effects, items) of an actor or item, with the exact
// record needed to put it all back. Used for the effects and for the items of unlinked tokens.
import { get, nest } from "./token-fields.mjs";
import { leaves } from "./effect-fields.mjs";

const fail = (why) => { throw new Error(why); };
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
export const json = (v) => JSON.stringify(sorted(v ?? null));
export const equal = (a, b) => json(a) === json(b);
export const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
const strip = ({ _stats, ...data }) => data;

/**
 * plan: [{action: "create", id, data} | {action: "update", id, set} | {action: "delete", id}].
 * `set` is nested update data. Returns what really happened; an error stops the rest.
 */
export async function applyPlan(parent, type, field, plan, ctx) {
  const done = { created: [], removed: [], changed: [], error: undefined };
  const find = (id) => list(parent[field]).find((d) => d.id === id);
  for (const p of plan) {
    ctx.inTime();
    try {
      if (p.action === "create") {
        await parent.createEmbeddedDocuments(type, [structuredClone(p.data)], { keepId: true });
        if (find(p.id)) done.created.push(p.id);
      } else if (p.action === "update") {
        const doc = find(p.id) ?? fail(`${type} ${p.id} is gone`);
        const before = strip(doc.toObject());
        await doc.update(structuredClone(p.set));
        const after = strip(find(p.id)?.toObject() ?? {});
        const paths = Object.keys(leaves(p.set)).filter((path) => !equal(get(before, path), get(after, path)));
        if (paths.length) {
          done.changed.push({
            _id: p.id,
            before: Object.fromEntries(paths.map((path) => [path, get(before, path) ?? null])),
            after: Object.fromEntries(paths.map((path) => [path, get(after, path) ?? null])),
          });
        }
      } else {
        const doc = find(p.id) ?? fail(`${type} ${p.id} is gone`);
        const before = doc.toObject();
        await parent.deleteEmbeddedDocuments(type, [p.id]);
        if (!find(p.id)) done.removed.push(before);
      }
    } catch (e) {
      done.error = e;
      break;
    }
  }
  return done;
}

/** The record of a change as stored for undo. */
export const record = ({ created, removed, changed }) => ({ created, removed, changed });

/** Is everything the change made still as it left it (or already back)? */
export function undoable(parent, field, { created, removed, changed }) {
  const have = new Map(list(parent[field]).map((d) => [d.id, strip(d.toObject())]));
  for (const c of changed) {
    const now = have.get(c._id);
    if (!now) continue;
    for (const [path, after] of Object.entries(c.after)) {
      const value = get(now, path) ?? null;
      if (!equal(value, after) && !equal(value, c.before[path])) return `${path} of "${now.name ?? c._id}" was changed since`;
    }
  }
  for (const d of removed) if (have.has(d._id) && !equal(strip(d), have.get(d._id))) return `"${d.name}" was recreated and changed since`;
  return null;
}

export async function revert(parent, type, field, { created, removed, changed }, ctx) {
  const have = new Set(list(parent[field]).map((d) => d.id));
  const gone = created.filter((id) => have.has(id));
  ctx.inTime();
  if (gone.length) await parent.deleteEmbeddedDocuments(type, gone);
  const missing = removed.filter((d) => !have.has(d._id));
  if (missing.length) await parent.createEmbeddedDocuments(type, structuredClone(missing), { keepId: true });
  for (const c of changed) {
    if (!have.has(c._id)) continue;
    ctx.inTime();
    await list(parent[field]).find((d) => d.id === c._id).update(nest(structuredClone(c.before)));
  }
  return { deleted: gone.length, recreated: missing.length, restored: changed.filter((c) => have.has(c._id)).length };
}
