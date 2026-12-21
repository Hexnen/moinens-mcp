// Every tool schema must pass what MCP clients check in tools/list: the SDK client's Tool schema (one bad
// property and the whole list is rejected), plain JSON (no undefined), and a JSON Schema the client can compile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, InMemoryTransport, specTypeSchemas } from "@modelcontextprotocol/client";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { setup } from "./harness.mjs";
import { ALL_TOOLS, createServer } from "../src/server.mjs";

/** Paths of values that JSON cannot carry (undefined, functions, NaN...): they make the client refuse the list. */
function notJson(value, path = "", out = []) {
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint" || (typeof value === "number" && !Number.isFinite(value))) {
    out.push(path || "(root)");
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) notJson(v, `${path}.${k}`, out);
  }
  return out;
}

test("every tool schema is plain JSON", () => {
  const bad = ALL_TOOLS.flatMap((t) => notJson(t.input).map((p) => `${t.name}${p}`));
  assert.deepEqual(bad, []);
});

test("every tool passes the MCP client's Tool schema", () => {
  const bad = [];
  for (const t of ALL_TOOLS) {
    const r = specTypeSchemas.Tool.safeParse({ name: t.name, title: t.title, description: t.description, inputSchema: t.input });
    if (!r.success) bad.push(`${t.name}: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  assert.deepEqual(bad, []);
});

test("every tool schema compiles as JSON Schema in the client's validator", () => {
  const ajv = new AjvJsonSchemaValidator();
  const bad = [];
  for (const t of ALL_TOOLS) {
    try { ajv.getValidator(t.input); } catch (e) { bad.push(`${t.name}: ${e?.message ?? e}`); }
  }
  assert.deepEqual(bad, []);
});

test("the SDK client reads the whole tools/list", async () => {
  const h = await setup();
  const server = createServer(h.world);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "schema-test", version: "1" });
  await client.connect(a);
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.length > 100, `only ${tools.length} tools listed`);
    for (const name of ["journal_update", "actor_items", "doc_update"]) assert.ok(tools.some((t) => t.name === name), `${name} is listed`);
  } finally {
    await client.close();
  }
});
