// Shared builders for tool input schemas and tool tables (JSON Schema fragments used by every *-tools file).
import { MAX_BULK } from "../../scripts/guard.mjs";

/** The fragment with its description; none given, no key at all: a `description: undefined` is not JSON,
 *  and MCP clients that check tools/list (the SDK's Tool schema) reject the whole list for it. */
const described = (schema, description) => (description === undefined ? schema : { ...schema, description });
export const str = (description) => described({ type: "string" }, description);
export const bool = (description) => described({ type: "boolean" }, description);
export const num = (description) => described({ type: "integer" }, description);
export const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
export const list = (items, description) => described({ type: "array", items }, description);
/** Array of strings (ids, names), no bounds. */
export const names = (description) => list({ type: "string" }, description);
/** 1..MAX_BULK entries; objects unless items says otherwise. */
export const many = (description, items = { type: "object" }) => described({ type: "array", items, minItems: 1, maxItems: MAX_BULK }, description);
/** 1..MAX_BULK strings. */
export const strings = (description) => many(description, { type: "string" });
export const dryRun = bool("Preview without writing");
/** The opt-out of the read-before-write check (stale-check.mjs), added to every tool that takes part. */
export const force = bool("Write even though the document changed since you read it in this session. Only after reading it again, or when the user says so");
/** One entry of a tool table. */
export const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });
