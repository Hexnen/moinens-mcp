import { test } from "node:test";
import assert from "node:assert/strict";
import { str, bool, num, object, list, names, many, strings, dryRun, tool } from "../src/schema.mjs";
import { MAX_BULK } from "../../scripts/guard.mjs";

test("schema builders", () => {
  assert.deepEqual(str("x"), { type: "string", description: "x" });
  assert.deepEqual(bool("x"), { type: "boolean", description: "x" });
  assert.deepEqual(num("x"), { type: "integer", description: "x" });
  assert.deepEqual(object({ a: str("a") }, ["a"]), { type: "object", properties: { a: str("a") }, required: ["a"], additionalProperties: false });
  assert.deepEqual(object({}).required, []);
  assert.deepEqual(list({ type: "number" }, "d"), { type: "array", items: { type: "number" }, description: "d" });
  assert.deepEqual(names("d").items, { type: "string" });
  assert.deepEqual(many("d"), { type: "array", items: { type: "object" }, minItems: 1, maxItems: MAX_BULK, description: "d" });
  assert.deepEqual(strings("d").items, { type: "string" });
  assert.equal(dryRun.type, "boolean");
  const t = tool("n", "T", "d", object({}), () => 1, { write: true });
  assert.equal(t.write, true);
  assert.equal(t.name, "n");
});
