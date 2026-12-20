// The settings of a token (placed, or the prototype of an actor) under flat names, and their checks.
// Used in the Gamemaster's browser; the MCP server only takes the help text, so nothing here may touch
// Foundry when the file is loaded.
import { fileExists, localPath } from "./files.mjs";

export const DISPOSITIONS = { secret: -2, hostile: -1, neutral: 0, friendly: 1 };
const DISPLAY = { none: 0, control: 10, ownerHover: 20, hover: 30, owner: 40, always: 50 };
const TURN_MARKER = { disabled: 0, default: 1, custom: 2 };
const RING_EFFECTS = { RING_PULSE: 2, RING_GRADIENT: 4, BKG_WAVE: 8, INVISIBILITY: 16, COLOR_OVER_SUBJECT: 32 };

const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (why) => { throw new Error(why); };
export const get = (source, path) => path.split(".").reduce((node, k) => node?.[k], source);

export const number = (v, what, min = -Infinity, max = Infinity) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v
  : fail(`${what} must be a number${min > -Infinity ? ` from ${min}` : ""}${max < Infinity ? ` to ${max}` : ""}`));
const whole = (min, max) => (v, what) => (Number.isInteger(number(v, what, min, max)) ? v : fail(`${what} must be a whole number`));
const range = (min, max) => (v, what) => number(v, what, min, max);
const flag = (v, what) => (typeof v === "boolean" ? v : fail(`${what} must be true or false`));
const text = (v, what) => (typeof v === "string" ? v : fail(`${what} must be text`));
const color = (v, what) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(`${what} must be a color like "#aabbcc"`));
const optionalColor = (v, what) => (v === null || v === "" ? null : color(v, what));
const angle = (v, what) => ((number(v, what) % 360) + 360) % 360;
const choose = (table, value, what) => (Object.hasOwn(table, value) ? table[value] : fail(`${what} is one of: ${Object.keys(table).join(", ")}`));
const named = (table, value) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? value;
const oneOf = (names, value, what) => (names.includes(value) ? value : fail(`${what} is one of: ${names.join(", ") || "-"}`));

/** Only files of this Foundry server: an outside address would make every player's browser call it. */
export async function file(path, what) {
  text(path, what);
  const clean = localPath(path) ?? fail(`${what}: only a file path of this Foundry server, not an address`);
  if (!await fileExists(clean)) fail(`${what}: no file at "${path}"`);
  return clean;
}
export const IMAGE = /\.(apng|avif|bmp|gif|jpe?g|png|svg|tiff?|webp)$/i;

/** The image of a random-image prototype token: a "*" pattern needs its folder on the server and at
 *  least one image matching it; a plain path is a file like any other. */
export async function wildcardFiles(path, what) {
  text(path, what);
  const clean = localPath(path) ?? fail(`${what}: only a file path of this Foundry server, not an address`);
  if (!clean.includes("*")) return file(clean, what);
  if (clean.slice(0, Math.max(0, clean.lastIndexOf("/"))).includes("*")) fail(`${what}: "*" only in the file name, not in folders`);
  if (globalThis.game?.user?.hasPermission?.("FILES_BROWSE") === false) fail(`${what}: the account of the Gamemaster tab may not browse files`);
  // where Foundry itself will look for the matches
  const source = (CONST.FILE_PICKER_PUBLIC_DIRS ?? []).some((dir) => clean.startsWith(`${dir}/`)) ? "public" : "data";
  let found;
  try {
    found = await foundry.applications.apps.FilePicker.implementation.browse(source, clean, { wildcard: true });
  } catch {
    fail(`${what}: no such folder for "${path}"`);
  }
  if (!found.files?.some((f) => IMAGE.test(f))) fail(`${what}: no image matches "${path}"`);
  return clean;
}

const optionalFile = async (v, what) => (v === null || v === "" ? null : file(v, what));

const enumerated = (table) => ({ check: (v, k) => choose(table, v, k), read: (v) => named(table, v) });
const shapes = () => Object.fromEntries(Object.entries(globalThis.CONST?.TOKEN_SHAPES ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
const ringEffects = () => Object.fromEntries(Object.entries(CONFIG.Token?.ring?.ringClass?.effects ?? RING_EFFECTS).filter(([, v]) => v > 1));
const field = (path, check, more = {}) => ({ path, check, ...more });

/** flat key -> {path, check(value, key, current), read(stored)} */
export const TOKEN_FIELDS = {
  name: field("name", text),
  displayName: field("displayName", null, enumerated(DISPLAY)),
  displayBars: field("displayBars", null, enumerated(DISPLAY)),
  bar1: field("bar1.attribute", (v, k) => (v === null || v === "" ? null : text(v, k))),
  bar2: field("bar2.attribute", (v, k) => (v === null || v === "" ? null : text(v, k))),
  disposition: field("disposition", null, enumerated(DISPOSITIONS)),
  actorLink: field("actorLink", flag),
  lockRotation: field("lockRotation", flag),
  rotation: field("rotation", angle),
  alpha: field("alpha", range(0, 1)),
  width: field("width", range(0.5, 30)),
  height: field("height", range(0.5, 30)),
  depth: field("depth", range(0, 30)),
  shape: field("shape", (v, k) => choose(shapes(), v, k), { read: (v) => named(shapes(), v) }),
  movementAction: field("movementAction", (v, k) => (v === null || v === "" ? null : oneOf(Object.keys(CONFIG.Token?.movement?.actions ?? {}), v, k))),

  src: field("texture.src", file),
  scaleX: field("texture.scaleX", (v, k) => number(v, k, -20, 20) || fail(`${k} cannot be 0`)),
  scaleY: field("texture.scaleY", (v, k) => number(v, k, -20, 20) || fail(`${k} cannot be 0`)),
  tint: field("texture.tint", (v, k) => (v === null || v === "" ? "#ffffff" : color(v, k))),
  fit: field("texture.fit", (v, k) => oneOf([...CONST.TEXTURE_DATA_FIT_MODES], v, k)),
  anchorX: field("texture.anchorX", range(-5, 5)),
  anchorY: field("texture.anchorY", range(-5, 5)),
  alphaThreshold: field("texture.alphaThreshold", range(0, 1)),

  lightBright: field("light.bright", range(0)),
  lightDim: field("light.dim", range(0)),
  lightColor: field("light.color", optionalColor),
  lightAlpha: field("light.alpha", range(0, 1)),
  lightAngle: field("light.angle", range(0, 360)),
  lightNegative: field("light.negative", flag),
  lightPriority: field("light.priority", whole(0)),
  lightColoration: field("light.coloration", whole()),
  lightAttenuation: field("light.attenuation", range(0, 1)),
  lightLuminosity: field("light.luminosity", range(0, 1)),
  lightSaturation: field("light.saturation", range(-1, 1)),
  lightContrast: field("light.contrast", range(-1, 1)),
  lightShadows: field("light.shadows", range(0, 1)),
  lightAnimation: field("light.animation", (v, k, current) => {
    if (!isPlain(v) || Object.keys(v).some((x) => !["type", "speed", "intensity", "reverse"].includes(x))) fail(`${k} is {type, speed, intensity, reverse}`);
    const known = Object.keys({ ...CONFIG.Canvas?.lightAnimations, ...CONFIG.Canvas?.darknessAnimations });
    if (v.type) oneOf(known, v.type, `${k}.type`);
    if (v.speed !== undefined) whole(0, 10)(v.speed, `${k}.speed`);
    if (v.intensity !== undefined) whole(1, 10)(v.intensity, `${k}.intensity`);
    if (v.reverse !== undefined) flag(v.reverse, `${k}.reverse`);
    return { ...current, ...v, ...(v.type === "" ? { type: null } : {}) };
  }),
  lightDarkness: field("light.darkness", (v, k, current) => {
    if (!isPlain(v)) fail(`${k} is {min, max}`);
    return { min: number(v.min ?? current?.min ?? 0, `${k}.min`, 0, 1), max: number(v.max ?? current?.max ?? 1, `${k}.max`, 0, 1) };
  }),

  sightEnabled: field("sight.enabled", flag),
  sightRange: field("sight.range", (v, k) => (v === null ? null : number(v, k, 0))),
  sightAngle: field("sight.angle", range(0, 360)),
  visionMode: field("sight.visionMode", (v, k) => oneOf(Object.keys(CONFIG.Canvas?.visionModes ?? {}), v, k)),
  sightColor: field("sight.color", optionalColor),
  sightAttenuation: field("sight.attenuation", range(0, 1)),
  sightBrightness: field("sight.brightness", range(-1, 1)),
  sightSaturation: field("sight.saturation", range(-1, 1)),
  sightContrast: field("sight.contrast", range(-1, 1)),
  // one path per mode, see tokenValues
  detectionModes: field("detectionModes", null),
  occlusionRadius: field("occludable.radius", range(0)),

  ringEnabled: field("ring.enabled", flag),
  ringColor: field("ring.colors.ring", optionalColor),
  ringBackground: field("ring.colors.background", optionalColor),
  ringEffects: field("ring.effects", (v, k) => {
    if (!Array.isArray(v)) fail(`${k} is a list of: ${Object.keys(ringEffects()).join(", ")}`);
    return v.reduce((bits, name) => bits | choose(ringEffects(), name, k), 1);
  }, { read: (v) => Object.entries(ringEffects()).filter(([, bit]) => v & bit).map(([name]) => name) }),
  ringScale: field("ring.subject.scale", range(0.5, 20)),
  ringSubject: field("ring.subject.texture", optionalFile),

  turnMarkerMode: field("turnMarker.mode", null, enumerated(TURN_MARKER)),
  turnMarkerAnimation: field("turnMarker.animation", (v, k) => (v === null || v === "" ? null
    : oneOf((CONFIG.Combat?.settings?.turnMarkerAnimations ?? []).map((a) => a.value), v, k))),
  turnMarkerSrc: field("turnMarker.src", optionalFile),
  turnMarkerDisposition: field("turnMarker.disposition", flag),
};

/** What only a prototype token has. */
export const PROTOTYPE_ONLY = {
  randomImg: field("randomImg", flag),
  appendNumber: field("appendNumber", flag),
  prependAdjective: field("prependAdjective", flag),
};

/** "scale" is a shorthand for both directions. */
export const TOKEN_KEYS = [...Object.keys(TOKEN_FIELDS), "scale"];
export const PROTOTYPE_KEYS = [...TOKEN_KEYS.filter((k) => k !== "shape"), ...Object.keys(PROTOTYPE_ONLY)];

export const TOKEN_HELP = [
  "name, displayName, displayBars (none, control, ownerHover, hover, owner, always), bar1, bar2 (actor attribute like attributes.hp, null for none), disposition (friendly, neutral, hostile, secret), actorLink, rotation, lockRotation, alpha, width, height, depth (grid squares), movementAction.",
  "Image: src (file on the server), scale or scaleX/scaleY (negative mirrors), tint, fit (fill, contain, cover, width, height), anchorX, anchorY, alphaThreshold.",
  "Light the token emits: lightBright, lightDim (distance units), lightColor, lightAlpha, lightAngle, lightAnimation {type, speed, intensity, reverse}, lightNegative (darkness), lightPriority, lightColoration, lightAttenuation, lightLuminosity, lightSaturation, lightContrast, lightShadows, lightDarkness {min, max}.",
  "Vision: sightEnabled, sightRange (null = unlimited), sightAngle, visionMode, sightColor, sightAttenuation, sightBrightness, sightSaturation, sightContrast, detectionModes {id: {range, enabled} or null to remove}, occlusionRadius.",
  "Dynamic ring: ringEnabled, ringColor, ringBackground, ringEffects [RING_PULSE, RING_GRADIENT, BKG_WAVE, INVISIBILITY, COLOR_OVER_SUBJECT], ringScale, ringSubject (image).",
  "Turn marker: turnMarkerMode (disabled, default, custom), turnMarkerAnimation, turnMarkerSrc, turnMarkerDisposition.",
].join(" ");

/** Document paths and values for the token keys in `input`. `current` is the stored data the change starts
 *  from; `creating` for a token that does not exist yet. Keys that are not in the tables are left alone. */
export async function tokenValues(input, current, { creating = false, prototype = false } = {}) {
  const table = prototype ? { ...TOKEN_FIELDS, ...PROTOTYPE_ONLY } : TOKEN_FIELDS;
  const out = {};
  if (input.scale !== undefined) {
    if (input.scaleX !== undefined || input.scaleY !== undefined) fail("give scale or scaleX/scaleY");
    const size = number(input.scale, "scale", 0.05, 20);
    for (const axis of ["scaleX", "scaleY"]) out[`texture.${axis}`] = (current?.texture?.[axis] ?? 1) < 0 ? -size : size;
  }
  for (const [key, f] of Object.entries(table)) {
    const value = input[key];
    if (value === undefined) continue;
    if (key === "detectionModes") {
      const known = Object.keys(CONFIG.Canvas?.detectionModes ?? {});
      if (!isPlain(value) || !Object.keys(value).length) fail("detectionModes is {id: {range, enabled} or null}");
      for (const [id, mode] of Object.entries(value)) {
        oneOf(known, id, "detection mode");
        const old = current?.detectionModes?.[id];
        if (mode === null) {
          if (creating) fail("remove a detection mode after the token is placed");
          out[`detectionModes.${id}`] = null;
          continue;
        }
        if (!isPlain(mode) || Object.keys(mode).some((k) => !["range", "enabled"].includes(k))) fail("a detection mode is {range, enabled}");
        const reach = mode.range !== undefined ? mode.range : old?.range;
        if (reach === undefined) fail(`detection mode ${id} needs range (null = unlimited)`);
        out[`detectionModes.${id}`] = {
          enabled: flag(mode.enabled ?? old?.enabled ?? true, "enabled"),
          range: reach === null ? null : number(reach, "range", 0),
        };
      }
      continue;
    }
    const check = prototype && key === "src" && String(value).includes("*") ? wildcardFiles : f.check;
    out[f.path] = check ? await check(value, key, get(current, f.path)) : value;
  }
  if (prototype && (input.src !== undefined || input.randomImg !== undefined)) {
    const src = out["texture.src"] ?? current?.texture?.src;
    const random = out.randomImg ?? current?.randomImg;
    if (!random && String(src).includes("*")) fail('a "*" pattern in src needs randomImg: true (or give a plain src)');
    // turned on for the path that is there already: that one has to match something too
    if (input.randomImg === true && input.src === undefined) await wildcardFiles(src, "src");
  }
  return out;
}

/** Stored token data in the words the changes are given in. */
export function tokenRead(source, { prototype = false } = {}) {
  const table = prototype ? { ...TOKEN_FIELDS, ...PROTOTYPE_ONLY } : TOKEN_FIELDS;
  const out = {};
  for (const [key, f] of Object.entries(table)) {
    const value = get(source, f.path);
    if (value !== undefined) out[key] = value !== null && f.read ? f.read(value) : value;
  }
  return out;
}

/** {path: value} as nested update data; a removed detection mode becomes Foundry's deletion operator. */
export function nest(flat) {
  const out = {};
  for (const [path, value] of Object.entries(flat)) {
    const keys = path.split(".");
    let node = out;
    for (const key of keys.slice(0, -1)) node = node[key] ??= {};
    node[keys.at(-1)] = value === null && keys[0] === "detectionModes" && keys.length === 2 ? new foundry.data.operators.ForcedDeletion() : value;
  }
  return out;
}
