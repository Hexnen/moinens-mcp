import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCapture, redactText, reads, knownSecrets } from "../../scripts/console.mjs";
import { CONSOLE_TOOLS } from "../src/console-tools.mjs";
import { createRedactor } from "../src/redact.mjs";
import { callTool } from "../src/server.mjs";

const fake = () => {
  const printed = [];
  const con = Object.fromEntries(["error", "warn", "info", "log", "debug"].map((l) => [l, (...a) => printed.push([l, ...a])]));
  const target = new EventTarget();
  const capture = createCapture({ console: con, target });
  return { printed, con, target, capture };
};
const stackIn = (error, path) => Object.assign(error, { stack: `Error: ${error.message}\n    at run (http://localhost:30000/${path}/main.mjs:3:5)` });
const texts = (answer) => answer.entries.map((e) => e.text);

test("calls pass through unchanged and are recorded with level, module and stack", () => {
  const { printed, con, capture } = fake();
  const error = stackIn(new Error("boom"), "modules/my-mod/scripts");
  con.log("a %s b %d %cstyled", "x", 2, "color: red", { n: 1 });
  con.error("failed", error);
  assert.deepEqual(printed[1], ["error", "failed", error]);
  const { entries } = capture.read();
  assert.equal(entries[0].text, "a x b 2 styled { n: 1 }");
  assert.equal(entries[1].level, "error");
  assert.equal(entries[1].module, "my-mod");
  assert.match(entries[1].stack, /my-mod/);
  assert.equal(entries[1].text, "failed Error: boom");
});

test("uncaught errors, rejections and failed files", () => {
  const { target, capture } = fake();
  target.dispatchEvent(Object.assign(new Event("error"), { error: stackIn(new TypeError("bad"), "systems/sys/module") }));
  target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "nope" }));
  const { entries } = capture.read();
  assert.deepEqual(entries.map((e) => [e.source, e.module, e.text]), [["uncaught", "system:sys", "Uncaught TypeError: bad"], ["rejection", null, 'Unhandled rejection: nope']]);
});

test("hostile values neither throw nor run getters, and nothing recurses", () => {
  const { con, capture, printed } = fake();
  const loop = { deep: { a: { b: { c: { d: 1 } } } } };
  loop.self = loop;
  let ran = 0;
  const lazy = { get x() { ran++; return 1; } };
  const proxy = new Proxy({}, { ownKeys() { throw new Error("no"); }, getPrototypeOf() { throw new Error("no"); } });
  const chatty = { get documentName() { con.log("inside"); return undefined; } };
  con.log(loop, lazy, proxy, chatty, "y".repeat(100_000), new Array(10_000).fill("z"), 5n, Symbol("s"));
  const { entries } = capture.read();
  assert.equal(entries.length, 1);
  assert.equal(ran, 0);
  assert.equal(printed.length, 2);
  assert.match(entries[0].text, /\[circular\]/);
  assert.match(entries[0].text, /x: \[getter\]/);
  assert.match(entries[0].text, /\[unreadable\]/);
  assert.ok(entries[0].text.length < 4100);
});

const SECRETS = [
  ["sk-ant-abcdefghijklmnopqrstuvwxyz0123", "key is sk-ant-abcdefghijklmnopqrstuvwxyz0123"],
  ["hunter2pass", "password: hunter2pass"],
  ["hunter2pass", '{"password":"hunter2pass"}'],
  ["abc123def456", "apiKey=abc123def456"],
  ["0123456789abcdef01234567", "Connected to server socket using session 0123456789abcdef01234567"],
  ["s%3Aabcdef", "Cookie: session=s%3Aabcdef"],
  ["QWxhZGRpbjpvcGVu", "Authorization: Basic QWxhZGRpbjpvcGVu"],
  ["iVBORw0KGgoAAAA", "img data:image/png;base64,iVBORw0KGgoAAAA="],
  ["zzz999zzz999", "https://x.test/a?sessionid=zzz999zzz999"],
];

test("secrets are redacted on capture, in strings and by key", () => {
  const { con, capture } = fake();
  for (const [, line] of SECRETS) con.warn(line);
  con.log({ password: "pw-in-object", apiKey: "k-in-object", sessionId: "sid-in-object", token: { name: "Goblin" }, cookie: "c-in-object" });
  const all = JSON.stringify(capture.read());
  for (const [secret] of SECRETS) assert.ok(!all.includes(secret), secret);
  assert.doesNotMatch(all, /pw-in|k-in|sid-in|c-in/);
  assert.match(all, /Goblin/);
  assert.equal(redactText("the token Goblin moved, data: none"), "the token Goblin moved, data: none");
});

test("a secret across the length limit does not leak in part, known values are hidden", () => {
  const { con, capture } = fake();
  con.log(`${"a ".repeat(1990)}sk-ant-abcdefghijklmnopqrstuvwxyz0123`);
  con.log("value literal-secret-1234 here");
  const all = JSON.stringify(capture.read({}, ["literal-secret-1234"]));
  assert.doesNotMatch(all, /sk-ant|literal-secret/);
  assert.equal(capture.read({ contains: "literal-secret" }, ["literal-secret-1234"]).entries.length, 0);
});

test("every value pattern of the server's filter is in the browser's", () => {
  const server = readFileSync(new URL("../src/redact.mjs", import.meta.url), "utf8");
  const own = readFileSync(new URL("../../scripts/console.mjs", import.meta.url), "utf8");
  const block = server.slice(server.indexOf("const VALUE_PATTERNS"), server.indexOf("/** Patterns where only part"));
  const patterns = block.split("\n").flatMap((l) => /^\s+(\/.*\/g),/.exec(l)?.[1] ?? []);
  assert.ok(patterns.length >= 12);
  for (const p of patterns) assert.ok(own.includes(p), p);
});

test("marker, filters, limit and reading on", () => {
  const { con, capture } = fake();
  con.log("before");
  const { cursor } = capture.read({ mark: true });
  for (let i = 0; i < 5; i++) con.log(`line ${i}`);
  con.warn("Careful");
  assert.deepEqual(texts(capture.read({ since: cursor, levels: ["warn"] })), ["Careful"]);
  assert.deepEqual(texts(capture.read({ contains: "CARE" })), ["Careful"]);
  const newest = capture.read({ limit: 2 });
  assert.deepEqual(texts(newest), ["line 4", "Careful"]);
  assert.equal(newest.earlier, 5);
  const first = capture.read({ since: cursor, limit: 4 });
  assert.equal(first.more, 2);
  assert.deepEqual(texts(capture.read({ since: first.cursor })), ["line 4", "Careful"]);
  assert.equal(capture.read({ since: "other:3" }).reloaded, true);
  assert.throws(() => capture.read({ since: "yesterday" }), /since/);
});

test("bounded: repeats are counted, chatter keeps the errors, long answers are cut", () => {
  const { con, capture } = fake();
  con.error("keep me");
  for (let i = 0; i < 3; i++) con.log("same");
  assert.equal(capture.read().entries[1].count, 3);
  for (let i = 0; i < 3000; i++) con.debug(`n${i} ${"x".repeat(900)}`);
  assert.deepEqual(texts(capture.read({ levels: ["error"] })), ["keep me"]);
  const answer = capture.read();
  assert.ok(JSON.stringify(answer, null, 1).length < 40_000);
  assert.ok(answer.entries.at(-1).text.startsWith("n2999"));
  assert.equal(answer.entries.length + answer.earlier, 1001);
});

test("stop restores the console and leaves a later wrapper working", () => {
  const { con, capture, printed } = fake();
  const inner = con.log;
  con.log = (...a) => inner(...a);
  capture.stop();
  con.log("x");
  con.warn("y");
  assert.equal(printed.length, 2);
  assert.equal(capture.read().entries.length, 0);
});

test("the tool sends console_read and redacts the answer again", async () => {
  let sent;
  const world = {
    sync: async () => {},
    setting: async () => undefined,
    redactor: createRedactor(),
    writer: { ask: async (data) => { sent = data; return { cursor: "a:1", entries: [{ level: "log", text: "password: hunter2pass" }] }; } },
  };
  const result = await callTool(world, CONSOLE_TOOLS[0], { levels: ["log"] });
  assert.deepEqual(sent, { levels: ["log"], kind: "console_read" });
  assert.ok(!result.content[0].text.includes("hunter2pass"));
  assert.throws(() => reads.console_read({}), /not captured|switched off/);
});

test("the browser's session id is hidden, and long dotted text is filtered quickly", () => {
  const before = globalThis.game;
  globalThis.game = { socket: { session: { sessionId: "sessionid-abcdef-123456" } }, settings: { settings: new Map() } };
  try {
    assert.ok(knownSecrets().includes("sessionid-abcdef-123456"));
  } finally {
    globalThis.game = before;
  }
  const long = "a.".repeat(100_000);
  for (const filter of [redactText, createRedactor().text]) {
    const started = performance.now();
    assert.equal(filter(long), long);
    assert.ok(performance.now() - started < 1000);
    assert.equal(filter("git+ssh://me:hunter2@host/x"), "git+ssh://me:[REDACTED]@host/x");
  }
});
