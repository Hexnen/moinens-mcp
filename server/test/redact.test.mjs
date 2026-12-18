import { test } from "node:test";
import assert from "node:assert/strict";
import { createRedactor, REDACTED } from "../src/redact.mjs";

// Fake credentials, assembled at run time so that no scanner sees a key in the repository.
const fake = {
  openai: "sk-" + "proj-" + "A1b2".repeat(8),
  anthropic: "sk-" + "ant-" + "Zz9".repeat(12),
  google: "AIza" + "Sy0123456789abcdefghijklmnopqrstu",
  github: "ghp" + "_" + "a1".repeat(18),
  eleven: "sk" + "_" + "0f".repeat(24),
  jwt: ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "c2lnbmF0dXJlMTIz"].join("."),
  custom: "Qx7-plain-looking-credential-42",
};

test("credentials recognised by shape are removed from free text", () => {
  const r = createRedactor();
  for (const [name, value] of Object.entries(fake)) {
    if (name === "custom") continue;
    const out = r.text(`before ${value} after`);
    assert.ok(!out.includes(value), name);
    assert.match(out, /^before \[REDACTED\] after$/, name);
  }
});

test("partial patterns keep the context", () => {
  const r = createRedactor();
  assert.equal(r.text("https://bob:hunter2222@example.com/x"), `https://bob:${REDACTED}@example.com/x`);
  assert.equal(r.text("https://x.test/a?key=abcdef123456&v=1"), `https://x.test/a?key=${REDACTED}&v=1`);
  assert.equal(r.text('const apiKey = "abc123def456";'), `const apiKey = "${REDACTED}";`);
  assert.equal(r.text("Authorization: Bearer abcdefghij0123456789"), `Authorization: Bearer ${REDACTED}`);
  assert.ok(!r.text("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----").includes("MIIabc"));
});

test("credential fields are hidden whatever their value looks like", () => {
  const r = createRedactor();
  const out = r.data({ flags: { mod: { apiKey: fake.custom, password: "tea", hasPassword: true, nested: { accessToken: [fake.custom] } } } });
  assert.ok(!JSON.stringify(out).includes(fake.custom));
  assert.equal(out.flags.mod.password, REDACTED);
  assert.equal(out.flags.mod.hasPassword, true);
  // a value learned from a field is caught elsewhere too
  assert.equal(r.text(`copy: ${fake.custom}`), `copy: ${REDACTED}`);
});

test("game data with words like token or secret survives", () => {
  const r = createRedactor();
  const data = {
    prototypeToken: { name: "Bob" },
    system: { secret: "he is the villain", tokens: 3, key: "brass key", passive: "x" },
    content: "<p>Password: swordfish, says the guard. The token sk-ill is here.</p>",
  };
  assert.deepEqual(r.data(data), data);
});

test("secrets stored in world settings are remembered, including ones without a known shape", () => {
  const r = createRedactor();
  r.learnFromSettings([
    { key: "some-module.apiKey", value: JSON.stringify(fake.custom) },
    { key: "other.config", value: JSON.stringify({ provider: { apiKey: "zzz-very-private-99" } }) },
    { key: "third.plainToken", value: "raw-unquoted-9999" },
    { key: "core.moduleConfiguration", value: JSON.stringify({ "some-module": true }) },
    { key: "mod.toggleKey", value: JSON.stringify("Control") },
  ]);
  const out = r.text(`${fake.custom} zzz-very-private-99 raw-unquoted-9999 some-module Control`);
  assert.equal(out, `${REDACTED} ${REDACTED} ${REDACTED} some-module Control`);
});

test("the connection password is filtered", () => {
  const r = createRedactor(["correct-horse-battery"]);
  assert.equal(r.text("x correct-horse-battery y"), `x ${REDACTED} y`);
});
