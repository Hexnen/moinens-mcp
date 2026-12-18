import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig, loadConfig } from "../src/config.mjs";
import { readFileSync } from "node:fs";

const one = (c) => ({ connections: { x: { user: "u", ...c } } });

test("connections are chosen and validated", () => {
  const example = JSON.parse(readFileSync(new URL("../config.example.json", import.meta.url), "utf8"));
  assert.equal(parseConfig(example).name, "local");
  assert.equal(parseConfig(example, "remote").url, "https://foundry.example.com");
  assert.equal(parseConfig(one({ url: "http://localhost:30000/join" })).url, "http://localhost:30000");
  assert.equal(parseConfig(one({ url: "https://h.test/vtt/" })).url, "https://h.test/vtt");
  assert.throws(() => parseConfig(example, "nope"), /no connection/);
  assert.throws(() => parseConfig(one({ url: "http://foundry.example.com" })), /unencrypted/);
  assert.throws(() => parseConfig(one({ url: "https://a:b@h.test" })), /credentials/);
  assert.throws(() => loadConfig({ MOINENS_MCP_CONFIG: "/does/not/exist" }), /not found/);
});
