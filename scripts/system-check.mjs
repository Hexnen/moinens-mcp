// Checks of actor and item data against the world's data models (shared by the document bridge and the token tools).
import { checkFields, checkTemplate, expand } from "./guard.mjs";

/** The name of the schema field class a field is made of. */
export const kind = (field) => {
  for (let c = field.constructor; c?.name; c = Object.getPrototypeOf(c)) {
    if (Object.hasOwn(foundry.data.fields, c.name)) return c.name;
  }
  return field.constructor.name;
};

export function checkSystem(type, subtype, system) {
  if (system === undefined) return;
  const data = expand(system);
  const model = CONFIG[type].dataModels?.[subtype];
  const errors = model
    ? checkFields(model.schema.fields, data, kind)
    : checkTemplate(game.model[type]?.[subtype] ?? {}, data);
  if (errors.length) throw new Error(`invalid ${type} data: ${errors.slice(0, 10).join("; ")}`);
}

export function checkSubtype(type, subtype) {
  const types = game.documentTypes[type] ?? [];
  if (!types.includes(subtype) || subtype === "base" && types.length > 1) {
    throw new Error(`no ${type} type "${subtype}" (available: ${types.filter((t) => t !== "base").join(", ")})`);
  }
}
