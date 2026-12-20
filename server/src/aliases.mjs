// Parameter names agents tend to try. An alias is renamed only when the tool has the real parameter,
// does not have the alias itself and the real one was not given; anything else is left for the schema.

/** The parameter that "id"/"name" means, by the tool's family. */
const PRIMARY = { actor: "actor", journal: "journal", scene: "scene", combat: "combat", doc: "doc", macro: "macro", pack: "pack" };
const ALIASES = {
  actor: ["actorId"], journal: ["journalId"], scene: ["sceneId"], combat: ["combatId"], macro: ["macroId"], doc: ["docId", "document"],
  table: ["tableId"], playlist: ["playlistId"], pack: ["packId", "compendium"], page: ["pageId"],
  actors: ["actor"], tokens: ["token"], combatants: ["combatant"], documents: ["document"], entries: ["entry"],
  query: ["q", "search"], search: ["query", "q"], from: ["uuid"], limit: ["maxResults"],
  dryRun: ["dry_run"], createFolder: ["create_folder"], set: ["changes"],
};

export function aliased(tool, args) {
  const known = tool.input?.properties;
  if (!known || !args || typeof args !== "object" || Array.isArray(args)) return args;
  let out = args;
  const rename = (real, alias) => {
    if (!Object.hasOwn(known, real) || Object.hasOwn(known, alias) || out[alias] === undefined || out[real] !== undefined) return;
    const { [alias]: value, ...rest } = out;
    out = { ...rest, [real]: known[real].type === "array" && !Array.isArray(value) ? [value] : value };
  };
  for (const [real, aliases] of Object.entries(ALIASES)) for (const alias of aliases) rename(real, alias);
  const primary = PRIMARY[tool.name.split("_")[0]];
  if (primary) for (const alias of ["id", "name"]) rename(primary, alias);
  return out;
}
