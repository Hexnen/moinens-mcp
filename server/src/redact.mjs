// Secret filter. Two layers: data is scrubbed when it enters the cache (so search can't probe it),
// and every outgoing string is scrubbed again (error messages, values learned after ingest).

export const REDACTED = "[REDACTED]";

/** Object keys (anywhere in document data or flags) whose value is a credential. Narrow on purpose:
 *  "token" and "secret" are ordinary game words in Foundry data. */
const FIELD_KEY = /(^|[._-])(pass(word|wd|phrase)?|pwd)$|password|passwordSalt|api[_-]?key|(client|api|app)[_-]?secret|secret[_-]?key|(access|auth|bearer|refresh|api|bot|session)[_-]?token|^authorization$|^cookie$|credential|private[_-]?key|webhook/i;

/** Setting keys are module configuration, so the net is wider. */
const SETTING_KEY = /pass|pwd|secret|api[_-]?key|token|credential|webhook|licen[cs]e|auth|key$/i;

/** Credentials recognisable by shape, wherever they appear (journals, macros, chat). */
const VALUE_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bsk-(?:ant-|or-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic, OpenRouter
  /\bsk_(?:live_|test_)?[A-Za-z0-9]{16,}/g,              // ElevenLabs, Stripe
  /\b(?:rk|pk)_live_[A-Za-z0-9]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,                            // Google
  /\bAQ\.[0-9A-Za-z_-]{30,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:hf|r8|gsk|xai)[_-][A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'<>\\]+/g,
];

/** Patterns where only part of the match is the secret. */
const PARTIAL_PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, `$1${REDACTED}`],
  [/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"'<>]+:)[^\s/@"'<>]+(@)/gi, `$1${REDACTED}$2`],
  [/([?&](?:api[_-]?key|key|token|access[_-]?token|auth|secret|password|sig|signature)=)[^&\s"'<>\\]{8,}/gi, `$1${REDACTED}`],
  // code-like assignments with a quoted literal: apiKey = "...", "password": '...'
  [/((?:api[_-]?key|client[_-]?secret|secret[_-]?key|access[_-]?token|auth[_-]?token|password|passwd)\\?["']?\s*[:=]\s*\\?["'`])[^"'`\\\r\n]{4,}(?=\\?["'`])/gi, `$1${REDACTED}`],
];

/** Is this module setting a credential, judging by its name? */
export const isSecretSetting = (key) => SETTING_KEY.test(key);

export function createRedactor(initialSecrets = []) {
  const literals = new Set();

  function addSecret(value) {
    if (typeof value === "string" && value.length >= 6 && value !== REDACTED) literals.add(value);
  }
  for (const s of initialSecrets) addSecret(s);

  function text(input) {
    let s = input;
    // longest first: a secret that starts with another one must not leave its tail behind
    for (const l of [...literals].sort((a, b) => b.length - a.length)) if (s.includes(l)) s = s.split(l).join(REDACTED);
    for (const re of VALUE_PATTERNS) s = s.replace(re, REDACTED);
    for (const [re, to] of PARTIAL_PATTERNS) s = s.replace(re, to);
    return s;
  }

  function hide(value) {
    if (typeof value === "string") {
      if (!value) return value;
      addSecret(value);
      return REDACTED;
    }
    if (value && typeof value === "object") {
      return Array.isArray(value)
        ? value.map(hide)
        : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hide(v)]));
    }
    return value; // booleans, numbers (e.g. "hasApiKey": true) stay
  }

  /** Deep scrubbed copy. */
  function data(value) {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(data);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = FIELD_KEY.test(k) ? hide(v) : data(v);
    return out;
  }

  /** Remember the secrets held in world settings, so copies pasted elsewhere are caught too.
   *  Settings themselves are never cached or returned. */
  function learnFromSettings(settings = []) {
    for (const { key, value } of settings) {
      if (typeof value !== "string") continue;
      let parsed = value;
      try { parsed = JSON.parse(value); } catch { /* plain string */ }
      if (typeof parsed === "string") {
        // identifiers without digits or too short are usually key bindings or modes, not secrets
        if (SETTING_KEY.test(key) && parsed.length >= 8 && !/\s/.test(parsed) && /\d|[^A-Za-z]/.test(parsed)) addSecret(parsed);
      } else data(parsed); // FIELD_KEY hits inside object settings get learned by hide()
    }
  }

  return { text, data, addSecret, learnFromSettings };
}
