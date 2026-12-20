// The one way names are matched, by the MCP server and in the Gamemaster's browser (no Foundry globals).

/** Case- and diacritics-insensitive (ł does not decompose, so it is mapped by hand). */
export const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").toLowerCase();

const UUID = /^(?:[A-Z][A-Za-z]+\.[^.\s]+\.)*[A-Z][A-Za-z]+\.([A-Za-z0-9_-]+)$/;
/** "Actor.abc" -> "abc"; anything else as it is. */
export const uuidTail = (ref) => UUID.exec(String(ref ?? ""))?.[1] ?? ref;

/** The documents a reference means: by id or uuid, else by exact name, else by part of the name.
 *  More than one hit is ambiguous and for the caller to refuse. */
export function matchDocs(docs, ref, names = (d) => [d.name]) {
  const key = fold(ref);
  if (!key.trim()) return [];
  const idOf = (d) => d._id ?? d.id;
  for (const id of [ref, uuidTail(ref)]) {
    const hit = docs.filter((d) => idOf(d) === id);
    if (hit.length) return hit;
  }
  const test = (how) => docs.filter((d) => names(d).some((n) => n && how(fold(n))));
  const exact = test((n) => n === key);
  return exact.length ? exact : test((n) => n.includes(key));
}
