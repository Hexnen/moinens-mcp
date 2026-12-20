// Small helpers the bridge scripts share. Nothing here touches Foundry at load time: the MCP server and the
// tests import modules that import this one.

export const ID = "moinens-mcp";

/* ---------- language ---------- */

/** Polish or English text, by the language of the Gamemaster's Foundry. */
export const pl = () => globalThis.game?.i18n?.lang === "pl";
export const say = (polish, en) => (pl() ? polish : en);
/** The same with the English text first. */
export const t = (en, polish) => say(polish, en);

/* ---------- html ---------- */

export const esc = (v) => foundry.utils.escapeHTML(String(v));
/** Like esc, but nothing (null, undefined) shows as nothing. */
export const escOpt = (v) => foundry.utils.escapeHTML(String(v ?? ""));
export const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|svg|avif)$/i;

/* ---------- plain data ---------- */

export const fail = (why) => { throw new Error(why); };
export const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** The items of a Foundry collection, a Map, a Set or an array. */
export const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
export const get = (source, path) => path.split(".").reduce((node, k) => node?.[k], source);
/** Without what Foundry changes on its own. */
export const strip = ({ _stats, ...data }) => data;
export const sourceOf = (doc) => doc._source ?? doc.toObject();

/** Keys sorted all the way down (sets become sorted lists), so that equal data gives equal text. */
export const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v instanceof Set ? [...v].sort().map(sorted)
  : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
export const json = (v) => JSON.stringify(sorted(v ?? null));
export const equal = (a, b) => json(a) === json(b);
/** Like equal, but "#AABBCC" is "#aabbcc". */
export const equalColor = (a, b) => (typeof a === "string" && typeof b === "string" && a[0] === "#" ? a.toLowerCase() === b.toLowerCase() : equal(a, b));

/* ---------- checks of what was asked ---------- */

export const number = (v, what, min = -Infinity, max = Infinity) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v
  : fail(`${what} must be a number${min > -Infinity ? ` from ${min}` : ""}${max < Infinity ? ` to ${max}` : ""}`));
export const flag = (v, what) => (typeof v === "boolean" ? v : fail(`${what} must be true or false`));
export const text = (v, what) => (typeof v === "string" ? v : fail(`${what} must be text`));
export const color = (v, what) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(`${what} must be a color like "#aabbcc"`));
export const angle = (v, what) => ((number(v, what) % 360) + 360) % 360;
export const choose = (table, value, what) => (Object.hasOwn(table, value) ? table[value] : fail(`${what} is one of: ${Object.keys(table).join(", ")}`));
/** The name a value goes by in a table of names (or the value itself). */
export const named = (table, value) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? value;

/* ---------- the Gamemaster's window ---------- */

export const allowed = () => {
  if (!game.settings.get(ID, "allowEdits")) throw new Error("edits are switched off in this world (module setting)");
};

/** Players who are looking at a scene right now. */
export const viewers = (scene) => [...game.users.values()].filter((u) => u.active && !u.isGM && u.viewedScene === scene.id);

/**
 * Ask the Gamemaster, then make sure what was shown is still true: `snap()` is taken before the dialog and
 * again after it, and a difference means nothing is done.
 */
export async function confirmUnchanged(ctx, title, items, meta, { snap, stale, refused = "the change was not confirmed by the Gamemaster" }) {
  const before = await snap();
  if (!await ctx.confirm(title, items, undefined, meta)) throw new Error(refused);
  ctx.inTime();
  if (await snap() !== before) throw new Error(stale);
}

/** confirmUnchanged for a plan: `replan()` is made again after the dialog and must come out the same. */
export const confirmPlanned = (ctx, title, rows, replan, meta) => confirmUnchanged(ctx, title, rows, meta, {
  snap: async () => JSON.stringify(await replan()),
  stale: "something changed while the dialog was open, nothing was done",
  refused: "not confirmed by the Gamemaster, nothing was done",
});
