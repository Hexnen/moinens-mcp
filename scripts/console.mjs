// The console of the Gamemaster's tab, for module development. Read only: console_read.
// module.mjs imports this file first, so capture starts before the rest of the module is evaluated. What was
// logged earlier (core, modules loaded before this one) is not seen. Everything stays in memory, nothing is
// stored or sent until it is asked for. Secrets are redacted on capture, before anything leaves the browser.
//
// Same contract as combat.mjs: reads[kind](data, ctx), writes[kind](data, ctx) -> { result, undo }.
import * as admin from "./admin.mjs";

export const LEVELS = ["error", "warn", "info", "log", "debug"];
const REDACTED = "[REDACTED]";
const LOUD = 500;       // errors and warnings are kept apart, so that chatter cannot push them out
const QUIET = 1000;     // info, log, debug
const MAX_TEXT = 4000;
const MAX_STRING = 1000;
const MAX_SCAN = 20_000; // how much of one string is looked at
const MAX_STACK_LINES = 12;
const MAX_ENTRIES = 100;
const MAX_ANSWER = 30_000; // characters, below what the server would shorten

/* ---------- secrets ---------- */

// the value shapes of server/src/redact.mjs (the server is not part of the module download; a test compares)
const VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-(?:ant-|or-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g,
  /\bsk_(?:live_|test_)?[A-Za-z0-9]{16,}/g,
  /\b(?:rk|pk)_live_[A-Za-z0-9]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bAQ\.[0-9A-Za-z_-]{30,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:hf|r8|gsk|xai)[_-][A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'<>\\]+/g,
];

// only the first group is kept
const PARTIAL_PATTERNS = [
  /\b(data:)(?:image\/svg\+xml[^\n]*|[\w.+-]*(?:\/[\w.+-]+)?(?:;[\w.+-]+(?:=[\w.+-]+)?)*,[^\s"'`<>)]*)/gi,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g,
  /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"'<>]+:)[^\s/@"'<>]+(?=@)/gi,
  /([?&](?:api[_-]?key|key|token|access[_-]?token|auth|secret|password|sig|signature|session(?:id)?)=)[^&\s"'<>\\]{6,}/gi,
  /(\b(?:set-)?cookie\\?["']?\s*[:=]\s*\\?["']?)(?!\[)[^\r\n"'`]+/gi,
  /(\bauthorization\\?["']?\s*[:=]\s*\\?["']?(?:(?:basic|bearer|token)\s+)?)(?!\[|basic\b|bearer\b)[^\s"',}]{6,}/gi,
  /((?:password|passwd|passphrase|pwd)\\?["']?\s*[:=]\s*\\?["'`])(?!\[)[^"'`\\\r\n]{3,}/gi,
  /((?:password|passwd|passphrase|pwd)\\?["']?\s*[:=]\s*)(?![["'`\\])[^\s,;&}\]]{3,}/gi,
  /((?:api[_-]?key|client[_-]?secret|secret[_-]?key|(?:access|auth|refresh|api|bot|session)[_-]?token)\\?["']?\s*[:=]\s*\\?["'`]?)(?![["'`\\])[^\s"'`,;&}\]\\]{6,}/gi,
  // words that are also game words: only a long value with a digit in it
  /(\b(?:token|secret|session(?:[ _-]?id)?|connect\.sid|sid|auth)\\?["']?(?:\s*[:=]\s*|\s+)\\?["']?)(?=[A-Za-z._~+/=%-]*\d)[A-Za-z0-9._~+/=%-]{20,}/gi,
];

export function redactText(input) {
  let s = String(input);
  for (const re of VALUE_PATTERNS) s = s.replace(re, REDACTED);
  for (const re of PARTIAL_PATTERNS) s = s.replace(re, `$1${REDACTED}`);
  return s;
}

// keys whose value is a credential; the second list is of ordinary game words, so only their texts are hidden
const SECRET_KEY = /(^|[._-])(pass(word|wd|phrase)?|pwd)$|password|api[_-]?key|(client|api|app)[_-]?secret|secret[_-]?key|(access|auth|bearer|refresh|api|bot|session)[_-]?token|^authorization$|^cookie$|credential|private[_-]?key|webhook/i;
const SECRET_TEXT_KEY = /^(token|secret|session([_-]?id)?|sid|auth)$/i;

/** Redact first, cut afterwards: a secret cut in half would no longer look like one. */
function clean(value, max) {
  let s = String(value);
  const length = s.length;
  if (length > MAX_SCAN) s = s.slice(0, MAX_SCAN).replace(/\S{0,500}$/, "");
  s = redactText(s);
  return s.length > max || length > MAX_SCAN ? `${s.slice(0, max)}… [${length} chars]` : s;
}

/* ---------- serialising ---------- */

/** A short readable form of anything. Getters are not run (except to name errors and documents). */
function show(value, depth, seen, budget) {
  if (typeof value === "string") return depth ? JSON.stringify(clean(value, MAX_STRING)) : clean(value, MAX_TEXT);
  if (typeof value === "function") return `[function ${value.name || "anonymous"}]`;
  if (typeof value === "symbol") return clean(value.toString(), MAX_STRING);
  if (typeof value === "bigint") return `${value}n`;
  if (!value || typeof value !== "object") return String(value);
  try {
    if (value instanceof Error) {
      const cause = value.cause && depth < 2 ? ` (cause: ${show(value.cause, depth + 1, seen, budget)})` : "";
      return clean(`${value.name}: ${value.message}`, MAX_STRING) + cause;
    }
    if (seen.has(value)) return "[circular]";
    if (typeof value.nodeType === "number" && typeof value.nodeName === "string") {
      return `<${value.nodeName.toLowerCase()}${value.id ? `#${value.id}` : ""}>`;
    }
    const name = Object.getPrototypeOf(value)?.constructor?.name;
    if (typeof value.documentName === "string") return clean(`[${value.documentName} ${value.id} "${value.name}"]`, MAX_STRING);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[${name} ${value.byteLength} bytes]`;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? "[invalid date]" : value.toISOString();
    if (value instanceof RegExp) return String(value);
    const isArray = Array.isArray(value);
    const isSet = value instanceof Set;
    const isMap = value instanceof Map;
    if (depth >= 3 || budget.left <= 0) return isArray ? `[array of ${value.length}]` : `[${name ?? "object"}]`;
    seen.add(value);
    const parts = [];
    let more = false;
    const add = (text) => { parts.push(text); budget.left -= text.length; };
    const full = () => parts.length >= 20 || budget.left <= 0;
    const entry = (key, item) => {
      const secret = typeof key === "string" && item && (SECRET_KEY.test(key)
        ? typeof item === "string" || typeof item === "object"
        : SECRET_TEXT_KEY.test(key) && typeof item === "string");
      return `${clean(key, 100)}: ${secret ? REDACTED : show(item, depth + 1, seen, budget)}`;
    };
    if (isArray || isSet) {
      for (const item of value) {
        if (full()) { more = true; break; }
        add(show(item, depth + 1, seen, budget));
      }
    } else if (isMap) {
      for (const [key, item] of value) {
        if (full()) { more = true; break; }
        add(entry(typeof key === "string" ? key : show(key, depth + 1, seen, budget), item));
      }
    } else {
      for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        if (full()) { more = true; break; }
        const own = Object.getOwnPropertyDescriptor(value, key);
        add("value" in own ? entry(key, own.value) : `${clean(key, 100)}: [getter]`);
      }
    }
    seen.delete(value);
    if (more) parts.push("…");
    const body = parts.join(", ");
    if (isArray) return `[${body}]`;
    const label = name && name !== "Object" ? `${name} ` : "";
    return body ? `${label}{ ${body} }` : `${label}{}`;
  } catch {
    return "[unreadable]";
  }
}

/** The arguments of a console call as one line of text, with the format directives applied. */
function format(args) {
  const budget = { left: MAX_TEXT * 2 };
  const one = (v) => show(v, 0, new Set(), budget);
  let rest = args;
  const out = [];
  if (typeof args[0] === "string" && args[0].includes("%")) {
    let used = 1;
    out.push(args[0].slice(0, MAX_SCAN).replace(/%([%sdifoOc])/g, (all, code) => {
      if (code === "%") return "%";
      if (used >= args.length) return all;
      const value = args[used++];
      return code === "c" ? "" : one(value);
    }));
    out[0] = clean(out[0], MAX_TEXT);
    rest = args.slice(used);
  }
  for (const value of rest) {
    if (budget.left <= 0) { out.push("…"); break; }
    out.push(one(value));
  }
  return clean(out.join(" "), MAX_TEXT);
}

const OWN_FRAME = /\/moinens-mcp\/scripts\/console\.mjs/;

/** The frames of a stack string, without this file, and the package of the first one that has any. */
function frames(stack) {
  if (typeof stack !== "string") return { lines: [], module: null };
  const lines = stack.slice(0, MAX_SCAN).split("\n").filter((l) => /^\s*at\s|@/.test(l) && !OWN_FRAME.test(l));
  let module = null;
  for (const line of lines) {
    const found = /\/(modules|systems)\/([^/\s?]+)\//.exec(line);
    if (found) {
      module = found[1] === "systems" ? `system:${found[2]}` : found[2];
      break;
    }
  }
  return { lines: lines.slice(0, MAX_STACK_LINES).map((l) => clean(l.trim(), 300)), module };
}

/* ---------- capturing ---------- */

// instanceof itself throws on a hostile proxy
const isError = (value) => {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
};

/** Wraps `con` and listens on `target`. Never throws and never records what it logs itself. */
export function createCapture({ console: con = globalThis.console, target } = {}) {
  const session = Date.now().toString(36);
  const loud = [];
  const quiet = [];
  const originals = new Map();
  const listeners = [];
  let seq = 0;
  let busy = false;
  let stopped = false;

  function push(level, text, stack, module, source) {
    const ring = level === "error" || level === "warn" ? loud : quiet;
    const last = ring.at(-1);
    // the same line again and again (a render loop) is one entry with a count
    if (last && last.seq === seq && last.level === level && last.text === text && last.stack === stack) {
      last.seq = ++seq;
      last.time = Date.now();
      last.count++;
      return;
    }
    ring.push({ seq: ++seq, time: Date.now(), level, text, stack, module, source, count: 1 });
    if (ring.length > (ring === loud ? LOUD : QUIET)) ring.shift();
  }

  function capture(body) {
    if (busy || stopped) return;
    busy = true;
    try {
      body();
    } catch { /* capturing must never break what logs */ }
    busy = false;
  }

  // the default of 10 frames would be half used up by this file and by Foundry's hooks
  function callSite() {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 30;
    const stack = new Error().stack;
    Error.stackTraceLimit = limit;
    return frames(stack);
  }

  function record(level, args) {
    capture(() => {
      const error = args.find(isError);
      const own = frames(error?.stack);
      // where it was thrown says more than where it was logged
      const found = own.lines.length ? own : callSite();
      const module = found.module ?? (own.lines.length ? callSite().module : null);
      const keep = level === "error" || level === "warn" || !!own.lines.length;
      push(level, format(args), keep && found.lines.length ? found.lines.join("\n") : "", module, "console");
    });
  }

  for (const level of LEVELS) {
    const original = con[level];
    if (typeof original !== "function") continue;
    const wrapper = function (...args) {
      original.apply(this, args);
      record(level, args);
    };
    originals.set(level, { original, wrapper });
    con[level] = wrapper;
  }

  function listen(type, handler) {
    target?.addEventListener(type, handler, true);
    listeners.push([type, handler]);
  }
  listen("error", (event) => capture(() => {
    const element = event.target;
    if (element && element !== target && element.nodeName) { // a file that did not load
      const url = String(element.src || element.href || "");
      const module = frames(`at ${url}`).module;
      push("error", clean(`failed to load <${element.nodeName.toLowerCase()}> ${url}`, MAX_TEXT), "", module, "resource");
      return;
    }
    const error = event.error;
    const own = frames(error?.stack ?? (event.filename ? `at ${event.filename}:${event.lineno}:${event.colno}` : ""));
    const text = error ? show(error, 0, new Set(), { left: MAX_TEXT }) : String(event.message);
    push("error", clean(`Uncaught ${text}`, MAX_TEXT), own.lines.join("\n"), own.module, "uncaught");
  }));
  listen("unhandledrejection", (event) => capture(() => {
    const reason = event.reason;
    const own = frames(reason?.stack);
    push("error", clean(`Unhandled rejection: ${show(reason, 0, new Set(), { left: MAX_TEXT })}`, MAX_TEXT), own.lines.join("\n"), own.module, "rejection");
  }));

  return {
    stop() {
      stopped = true;
      loud.length = quiet.length = 0;
      // somebody who wrapped the console after this keeps working: the wrapper only passes on then
      for (const [level, { original, wrapper }] of originals) if (con[level] === wrapper) con[level] = original;
      for (const [type, handler] of listeners) target?.removeEventListener(type, handler, true);
    },

    /** `since` is a cursor of an earlier answer or a date. Without it the newest entries are returned,
     *  with it the oldest ones after it, so that reading on skips nothing. */
    read({ levels, module, contains, since, limit, mark } = {}, secrets = []) {
      const cursor = (n) => `${session}:${n}`;
      if (mark) return { cursor: cursor(seq), marked: true };
      let after = 0;
      let afterTime = 0;
      let reloaded = false;
      if (since) {
        const parts = /^([0-9a-z]+):(\d+)$/.exec(since);
        if (parts) {
          if (parts[1] === session) after = Number(parts[2]);
          else reloaded = true;
        } else {
          afterTime = Date.parse(since);
          if (Number.isNaN(afterTime)) throw new Error("since must be a cursor from an earlier answer or an ISO date");
        }
      }
      const hide = (text) => secrets.reduce((s, secret) => s.split(secret).join(REDACTED), text);
      const wanted = levels?.length ? new Set(levels) : null;
      const needle = String(contains ?? "").toLowerCase();
      const hits = [...loud, ...quiet]
        .filter((e) => e.seq > after && e.time > afterTime && (!wanted || wanted.has(e.level)) && (!module || e.module === module))
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({ ...e, text: hide(e.text), stack: hide(e.stack) }))
        .filter((e) => !needle || e.text.toLowerCase().includes(needle) || e.stack.toLowerCase().includes(needle));
      const forward = !!since && !reloaded;
      const max = Math.min(Math.max(Math.trunc(Number(limit)) || MAX_ENTRIES, 1), MAX_ENTRIES);
      const entries = [];
      let size = 0;
      let last = 0;
      for (let i = 0; i < hits.length && entries.length < max; i++) {
        const e = hits[forward ? i : hits.length - 1 - i];
        const out = {
          time: new Date(e.time).toISOString(), level: e.level, module: e.module, text: e.text,
          ...(e.stack ? { stack: e.stack } : {}), ...(e.source !== "console" ? { source: e.source } : {}), ...(e.count > 1 ? { count: e.count } : {}),
        };
        size += JSON.stringify(out, null, 1).length + 20;
        if (entries.length && size > MAX_ANSWER) break;
        entries.push(out);
        last = e.seq;
      }
      if (!forward) entries.reverse();
      const left = hits.length - entries.length;
      return {
        cursor: cursor(forward && left ? last : seq),
        entries,
        ...(left ? (forward ? { more: left } : { earlier: left }) : {}),
        ...(reloaded ? { reloaded: true } : {}),
      };
    },
  };
}

let tab = null;
if (typeof window !== "undefined" && typeof document !== "undefined") {
  tab = createCapture({ target: window });
  // players' browsers are never asked
  globalThis.Hooks?.once("ready", () => { if (!game.user.isGM) tab.stop(); });
}

/* ---------- reading ---------- */

/** Values of this browser that must not appear, whatever they look like: the session and stored keys. */
export function knownSecrets() {
  const out = new Set();
  const add = (v) => { if (typeof v === "string" && v.length >= 8 && !/\s/.test(v)) out.add(v); };
  try { add(game.socket?.session?.sessionId); } catch {}
  try {
    for (const { namespace, key } of game.settings.settings.values()) {
      if (!/pass|pwd|secret|api[_-]?key|token|credential|webhook|licen[cs]e|auth|key$/i.test(key)) continue;
      try {
        const value = game.settings.get(namespace, key);
        // identifiers without digits are usually key bindings or modes, not secrets
        if (typeof value === "string" && /\d|[^A-Za-z]/.test(value)) add(value);
      } catch {}
    }
  } catch {}
  return [...out];
}

export const reads = {
  console_read: (data) => {
    // the permission table of admin.mjs: area "console"
    if (admin.readAllowed && !admin.readAllowed("console")) {
      throw new Error("the Gamemaster has switched off reading in this area: console (Moinens MCP Bridge window in the module settings)");
    }
    if (!tab) throw new Error("the console of this tab is not captured");
    return tab.read(data, knownSecrets());
  },
};
export const writes = {};
