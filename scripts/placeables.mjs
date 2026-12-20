// What is placed on a scene (tokens, tiles, lights, sounds, walls, notes, drawings, regions), in the
// Gamemaster's browser. Same contract as combat.mjs: reads[kind](data, ctx), writes[kind](data, ctx) ->
// { result, undo }. Every kind starts with "scene_", so the "scenes" area switch applies.
//
// Safeguards:
// - only the fields listed here are written: no flags, no actor data, no region behaviors;
// - regions with behaviors (or attached to a token) are never written;
// - a token is not put into, moved through or taken out of a region that runs a script or macro, or one
//   that switches behaviors on and off; regions with other behaviors are named to the Gamemaster first;
// - the Gamemaster confirms deletions, changes of several existing objects, and everything players would
//   see at once (active or viewed scene).
import * as view from "./dialog-view.mjs";
import { assertArea, readAllowed } from "./admin.mjs";
import { MAX_BULK } from "./guard.mjs";
import { matchDocs, uuidTail } from "./match.mjs";
import { DISPOSITIONS, TOKEN_KEYS, file, nest, tokenRead, tokenValues } from "./token-fields.mjs";

export const reads = {};
export const writes = {};

export const TYPES = {
  token: { doc: "Token", coll: "tokens" },
  tile: { doc: "Tile", coll: "tiles" },
  light: { doc: "AmbientLight", coll: "lights" },
  sound: { doc: "AmbientSound", coll: "sounds" },
  wall: { doc: "Wall", coll: "walls" },
  note: { doc: "Note", coll: "notes" },
  drawing: { doc: "Drawing", coll: "drawings" },
  region: { doc: "Region", coll: "regions" },
};

// light settings that are plain numbers of the light's config: [key, min, max, whole number]
const LIGHT_NUMBERS = [["priority", 0, 1000, true], ["attenuation", 0, 1], ["luminosity", 0, 1], ["saturation", -1, 1], ["contrast", -1, 1], ["shadows", 0, 1]];
export const OCCLUSION = { fade: 1, surface: 2, radial: 4, vision: 8 };
const COMMON = ["square", "x", "y", "by", "elevation", "level", "hidden", "locked"];
const KEYS = {
  token: [...COMMON, ...TOKEN_KEYS, "sort"],
  tile: [...COMMON, "name", "src", "size", "width", "height", "rotation", "alpha", "sort", "restrictions", "occlusion", "video"],
  light: [...COMMON, "name", "rotation", "bright", "dim", "color", "alpha", "angle", "animation", "negative", "walls", "vision", "darkness", "coloration", ...LIGHT_NUMBERS.map(([k]) => k)],
  sound: [...COMMON, "name", "path", "radius", "volume", "repeat", "walls", "easing", "darkness"],
  wall: ["from", "to", "c", "preset", "move", "sight", "light", "sound", "direction", "door", "state", "doorSound", "level", "threshold", "doorAnimation"],
  note: [...COMMON.filter((k) => k !== "hidden"), "journal", "page", "text", "icon", "iconSize", "fontSize", "textColor", "global", "sort"],
  drawing: [...COMMON, "name", "shape", "size", "width", "height", "points", "rotation", "text", "fontSize", "textColor", "textAlpha", "fillColor", "fillAlpha", "strokeColor", "strokeWidth", "strokeAlpha", "sort"],
  region: ["name", "color", "shape", "square", "x", "y", "size", "width", "height", "radius", "angle", "length", "rotation", "points", "elevation", "level", "hidden", "locked", "visibility"],
};

const SENSE = { none: 0, limited: 10, normal: 20, proximity: 30, distance: 40 };
const MOVE = { none: 0, normal: 20 };
const DIRECTIONS = { both: 0, left: 1, right: 2 };
const DOORS = { none: 0, door: 1, secret: 2 };
export const DOOR_STATES = { closed: 0, open: 1, locked: 2 };
const PRESETS = {
  wall: { move: 20, sight: 20, light: 20, sound: 20, door: 0 },
  terrain: { move: 20, sight: 10, light: 10, sound: 20, door: 0 },
  invisible: { move: 20, sight: 0, light: 0, sound: 0, door: 0 },
  ethereal: { move: 0, sight: 20, light: 20, sound: 20, door: 0 },
  door: { move: 20, sight: 20, light: 20, sound: 20, door: 1 },
  secret: { move: 20, sight: 20, light: 20, sound: 20, door: 2 },
};
const VISIBILITY = { layer: "LAYER", gamemaster: "GAMEMASTER", observer: "OBSERVER", always: "ALWAYS", unlocked: "LAYER_UNLOCKED" };
const CODE = /^execute(Script|Macro)$/;
const TOKEN_EVENTS = ["tokenEnter", "tokenExit", "tokenMoveIn", "tokenMoveOut", "tokenMoveWithin", "tokenAnimateIn", "tokenAnimateOut"];
const MOVEMENT = ["x", "y", "elevation", "width", "height", "depth", "shape", "level"];

const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const esc = (v) => foundry.utils.escapeHTML(String(v ?? ""));
const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v instanceof Set ? [...v].sort().map(sorted) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const json = (v) => JSON.stringify(sorted(v ?? null));
const equal = (a, b) => (typeof a === "string" && typeof b === "string" && a[0] === "#" ? a.toLowerCase() === b.toLowerCase() : json(a) === json(b));
const get = (source, path) => path.split(".").reduce((node, k) => node?.[k], source);
const fail = (why) => { throw new Error(why); };

const sourceOf = (doc) => doc._source ?? doc.toObject();
/** The stored data, without what Foundry keeps for itself and changes on its own. */
export function stored(doc) {
  const { _stats, _movementHistory, _regions, ...data } = doc.toObject();
  return data;
}

/* ---------- finding ---------- */

export function findScene(ref) {
  const hits = game.scenes.get(ref) ? [game.scenes.get(ref)] : matchDocs(list(game.scenes), ref);
  if (hits.length > 1) fail(`several scenes match "${ref}", use an id: ${hits.slice(0, 15).map((s) => `${s.name} [${s.id}]`).join("; ")}`);
  return hits[0] ?? fail(`no scene "${ref}"`);
}

function typeOf(type) {
  return Object.hasOwn(TYPES, type) ? TYPES[type] : fail(`type is one of: ${Object.keys(TYPES).join(", ")}`);
}

// names from other areas are left out when reading them is switched off
const entryName = (id) => (id && readAllowed("journals") ? game.journal?.get(id)?.name : null);
const actorName = (id) => (readAllowed("actors") ? game.actors.get(id)?.name : null);
const reference = (id, name) => ({ id, ...(name === null ? {} : { name }) });

/** What an object is called. Walls have no name. */
function labelOf(type, doc) {
  if (type === "note") return doc.text || entryName(doc.entryId) || "";
  if (type === "drawing") return doc.name || doc.text || "";
  return doc.name ?? "";
}

export function findObject(scene, type, ref) {
  const all = list(scene[TYPES[type].coll]);
  if (!String(ref ?? "").trim()) fail(`give the ${type} by id or name`);
  const hits = matchDocs(all, ref, (d) => [labelOf(type, d)]);
  if (hits.length === 1) return hits[0];
  if (!hits.length) fail(`no ${type} "${ref}" on scene "${scene.name}"`);
  return fail(`${hits.length} ${type}s match "${ref}", use an id: ${hits.slice(0, 15).map((d) => `${labelOf(type, d)} [${d.id}]`).join("; ")}`);
}

function levelId(scene, ref) {
  const levels = list(scene.levels);
  const hit = levels.find((l) => l.id === ref) ?? levels.find((l) => l.name === ref);
  return hit ? hit.id : fail(`no level "${ref}" (levels: ${levels.map((l) => l.name).join(", ") || "-"})`);
}

/* ---------- grid ---------- */

const gridless = (scene) => !!scene.grid.isGridless;

/** Grid offset of the top left square of the map image: square [1, 1]. */
function origin(scene) {
  const { sceneX, sceneY, size } = scene.dimensions;
  return scene.grid.getOffset({ x: sceneX + size / 2, y: sceneY + size / 2 });
}

function offsetOf(scene, square) {
  if (gridless(scene)) fail("this scene has no grid: give x and y in pixels");
  if (!Array.isArray(square) || square.length !== 2 || !square.every(Number.isInteger)) fail("a square is [column, row] with whole numbers; [1, 1] is the top left square of the map");
  const o = origin(scene);
  return { i: o.i + square[1] - 1, j: o.j + square[0] - 1 };
}

const topLeft = (scene, square) => scene.grid.getTopLeftPoint(offsetOf(scene, square));
const centre = (scene, square) => scene.grid.getCenterPoint(offsetOf(scene, square));

function squareAt(scene, point) {
  if (gridless(scene)) return undefined;
  const o = origin(scene);
  const at = scene.grid.getOffset(point);
  return [at.j - o.j + 1, at.i - o.i + 1];
}

/** A grid corner: [1, 1] is the top left corner of the map (square grids). */
function corner(scene, pair) {
  if (!scene.grid.isSquare) fail("grid corners work on square grids: give pixels in c");
  const p = topLeft(scene, pair);
  return [p.x, p.y];
}

function inside(scene, x, y) {
  const { width, height } = scene.dimensions;
  if (![x, y].every(Number.isFinite) || x < 0 || y < 0 || x > width || y > height) fail(`position ${x}, ${y} is outside the canvas (0..${width}, 0..${height})`);
}

/** Where a new or moved object goes, in the pixels the document stores; null when nothing was said. */
function position(scene, type, input, current, dims) {
  const given = [input.square !== undefined, input.x !== undefined || input.y !== undefined, input.by !== undefined].filter(Boolean).length;
  if (!given) return null;
  if (given > 1) fail("give one of square, x/y or by");
  let x, y;
  if (input.by !== undefined) {
    if (!current) fail("by moves what is already there");
    if (!Array.isArray(input.by) || input.by.length !== 2 || !input.by.every(Number.isFinite)) fail("by is [columns, rows]");
    const { size } = scene.dimensions;
    if (!scene.grid.isSquare) fail("by works on square grids: give square or x/y");
    x = current.x + input.by[0] * size;
    y = current.y + input.by[1] * size;
  } else if (input.square !== undefined) {
    if (type === "tile") {
      const p = topLeft(scene, input.square);
      x = p.x + dims.width * dims.anchorX;
      y = p.y + dims.height * dims.anchorY;
    } else if (type === "token" && !scene.grid.isSquare) {
      const c = centre(scene, input.square);
      const pivot = dims.doc.getCenterPoint({ x: 0, y: 0, elevation: 0, width: dims.width, height: dims.height, shape: dims.shape });
      x = c.x - pivot.x;
      y = c.y - pivot.y;
    } else {
      const top = type === "token" || type === "drawing" || type === "region-box";
      ({ x, y } = top ? topLeft(scene, input.square) : centre(scene, input.square));
    }
  } else {
    x = input.x ?? current?.x;
    y = input.y ?? current?.y;
    if (x === undefined || y === undefined) fail("give both x and y");
  }
  x = Math.round(x);
  y = Math.round(y);
  inside(scene, x, y);
  return { x, y };
}

/* ---------- from what was asked to document data ---------- */

const choose = (table, value, what) => (Object.hasOwn(table, value) ? table[value] : fail(`${what} is one of: ${Object.keys(table).join(", ")}`));
const number = (v, what, min = -Infinity, max = Infinity) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v
  : fail(`${what} must be a number${min > -Infinity ? ` from ${min}` : ""}${max < Infinity ? ` to ${max}` : ""}`));
const flag = (v, what) => (typeof v === "boolean" ? v : fail(`${what} must be true or false`));
const text = (v, what) => (typeof v === "string" ? v : fail(`${what} must be text`));
const color = (v, what) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(`${what} must be a color like "#aabbcc"`));
const angle = (v, what) => ((number(v, what) % 360) + 360) % 360;

/** Width and height in pixels, from size [columns, rows] or width and height. */
function pixelSize(scene, input) {
  const { size } = scene.dimensions;
  if (input.size !== undefined) {
    if (input.width !== undefined || input.height !== undefined) fail("give size or width/height");
    if (!Array.isArray(input.size) || input.size.length !== 2) fail("size is [columns, rows]");
    return { width: Math.round(number(input.size[0], "size", 0.1) * size), height: Math.round(number(input.size[1], "size", 0.1) * size) };
  }
  const out = {};
  for (const k of ["width", "height"]) if (input[k] !== undefined) out[k] = Math.round(number(input[k], k, 1));
  return out;
}

/** Polygon points: grid corners, or pixel pairs when the scene has no square grid. */
function polygon(scene, points) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 100) fail("points is a list of 3 to 100 corners");
  return points.map((p) => {
    const at = scene.grid.isSquare ? corner(scene, p) : p;
    inside(scene, at?.[0], at?.[1]);
    return at;
  });
}

const distancePixels = (scene) => scene.dimensions.distancePixels;

/** The single shape of a region made or replaced here. */
export function regionShape(scene, input, current) {
  const type = input.shape ?? current?.type ?? "rectangle";
  if (!["rectangle", "circle", "ellipse", "cone", "line", "polygon"].includes(type)) fail("shape is rectangle, circle, ellipse, cone, line or polygon");
  const shape = current?.type === type ? { ...current } : { type, rotation: 0 };
  if (type === "polygon") {
    const ignored = ["square", "x", "y", "size", "width", "height", "radius", "angle", "length", "rotation"].filter((k) => input[k] !== undefined);
    if (ignored.length) fail(`a polygon is placed and moved by its points alone, not by ${ignored.join(", ")}`);
    if (input.points !== undefined) shape.points = polygon(scene, input.points).flat();
    if (!shape.points) fail("a polygon needs points");
    shape.origin ??= null;
    return shape;
  }
  const at = position(scene, type === "rectangle" ? "region-box" : "region", input, current?.type === type ? current : null);
  if (at) Object.assign(shape, at);
  if (shape.x === undefined) fail("say where the region goes (square or x/y)");
  if (input.rotation !== undefined) shape.rotation = angle(input.rotation, "rotation");
  const units = (v, what) => number(v, what, 0.1) * distancePixels(scene);
  if (type === "rectangle") {
    Object.assign(shape, pixelSize(scene, input));
    shape.width ??= scene.dimensions.size;
    shape.height ??= scene.dimensions.size;
  } else if (type === "line") {
    if (input.length !== undefined) shape.length = units(input.length, "length");
    if (input.width !== undefined) shape.width = units(input.width, "width");
    if (shape.length === undefined) fail("a line needs length (distance units)");
    shape.width ??= scene.dimensions.size;
  } else {
    if (input.radius !== undefined) {
      const r = units(input.radius, "radius");
      if (type === "ellipse") Object.assign(shape, { radiusX: r, radiusY: r });
      else shape.radius = r;
    }
    if ((shape.radius ?? shape.radiusX) === undefined) fail(`a ${type} needs radius (distance units)`);
    if (type === "cone") shape.angle = input.angle !== undefined ? number(input.angle, "angle", 1, 360) : shape.angle ?? 90;
  }
  return shape;
}

/** Document paths and values for what was asked. `doc` is the existing document, null for a new one. */
async function patch(scene, type, input, doc, base = null) {
  if (!isPlain(input)) fail("every object is given as {key: value}");
  for (const [key, value] of Object.entries(input)) {
    if (!KEYS[type].includes(key)) fail(`"${key}" cannot be set on a ${type} (known: ${KEYS[type].join(", ")})`);
    if (json(value).includes("[REDACTED]")) fail(`${key}: a filtered value cannot be written back`);
  }
  const current = doc ? sourceOf(doc) : null;
  const out = {};
  const put = (key, path, check) => { if (input[key] !== undefined) out[path] = check(input[key], key); };
  const all = (keys, check) => { for (const k of keys) put(k, k, check); };

  put("level", type === "token" ? "level" : "levels", (v) => {
    if (type === "token") return levelId(scene, v);
    return v === null ? [] : [levelId(scene, v)];
  });
  if (type === "region") {
    put("name", "name", (v) => text(v, "name").trim() || fail("a region needs a name"));
    put("color", "color", color);
    put("hidden", "hidden", flag);
    put("locked", "locked", flag);
    put("visibility", "visibility", (v) => CONST.REGION_VISIBILITY[choose(VISIBILITY, v, "visibility")]);
    put("elevation", "elevation", (v) => {
      if (!isPlain(v)) fail("elevation of a region is {bottom, top}, null for no limit");
      return { ...current?.elevation, ...v };
    });
    const geometry = ["shape", "square", "x", "y", "size", "width", "height", "radius", "angle", "length", "rotation", "points"];
    if (!doc || geometry.some((k) => input[k] !== undefined)) {
      if (current && current.shapes.length !== 1) fail("this region has several shapes: change its geometry in Foundry");
      out.shapes = [regionShape(scene, input, current?.shapes[0])];
    }
    if (!doc && !out.name) fail("a region needs a name");
    return out;
  }

  put("elevation", "elevation", (v) => number(v, "elevation"));
  put("hidden", "hidden", flag);
  put("locked", "locked", flag);
  put("sort", "sort", (v) => (Number.isInteger(v) ? v : fail("sort must be a whole number")));
  if (type !== "note" && type !== "wall") put("name", "name", text);

  if (type === "token") {
    Object.assign(out, await tokenValues(input, current ?? base, { creating: !doc }));
  } else if (type === "tile") {
    if (input.src !== undefined) out["texture.src"] = await file(input.src, "src");
    Object.assign(out, pixelSize(scene, input));
    put("rotation", "rotation", angle);
    put("alpha", "alpha", (v) => number(v, "alpha", 0, 1));
    subfields(input, out, "restrictions", { light: flag, weather: flag });
    subfields(input, out, "video", { loop: flag, autoplay: flag, volume: (v, k) => number(v, k, 0, 1) });
    if (input.occlusion !== undefined) {
      const o = input.occlusion;
      if (!isPlain(o) || Object.keys(o).some((k) => !["modes", "alpha"].includes(k))) fail("occlusion is {modes, alpha}");
      if (o.modes !== undefined) {
        if (!Array.isArray(o.modes) || o.modes.some((m) => !Object.hasOwn(OCCLUSION, m))) fail(`occlusion.modes is a list of: ${Object.keys(OCCLUSION).join(", ")} (empty list: none)`);
        out["occlusion.modes"] = [...new Set(o.modes.map((m) => OCCLUSION[m]))].sort((a, b) => a - b);
      }
      if (o.alpha !== undefined) out["occlusion.alpha"] = number(o.alpha, "occlusion.alpha", 0, 1);
    }
  } else if (type === "light") {
    for (const [k, min, max, whole] of LIGHT_NUMBERS) put(k, `config.${k}`, (v) => (whole && !Number.isInteger(v) ? fail(`${k} must be a whole number`) : number(v, k, min, max)));
    put("coloration", "config.coloration", (v) => {
      if (!Number.isInteger(v)) fail("coloration must be a whole number (a lighting technique of this Foundry)");
      const known = globalThis.foundry?.canvas?.rendering?.shaders?.AdaptiveLightingShader?.SHADER_TECHNIQUES;
      if (known && !Object.values(known).some((t) => (t?.id ?? t) === v)) fail(`coloration is one of: ${Object.values(known).map((t) => t?.id ?? t).join(", ")}`);
      return v;
    });
    put("rotation", "rotation", angle);
    for (const k of ["walls", "vision"]) put(k, k, flag);
    for (const k of ["bright", "dim"]) put(k, `config.${k}`, (v) => number(v, k, 0));
    put("color", "config.color", (v) => (v === null || v === "" ? null : color(v, "color")));
    put("alpha", "config.alpha", (v) => number(v, "alpha", 0, 1));
    put("angle", "config.angle", (v) => number(v, "angle", 0, 360));
    put("negative", "config.negative", flag);
    put("animation", "config.animation", (v) => {
      if (!isPlain(v) || Object.keys(v).some((k) => !["type", "speed", "intensity", "reverse"].includes(k))) fail("animation is {type, speed, intensity, reverse}");
      const known = { ...CONFIG.Canvas?.lightAnimations, ...CONFIG.Canvas?.darknessAnimations };
      if (v.type && !Object.hasOwn(known, v.type)) fail(`animation.type is one of: ${Object.keys(known).join(", ")}`);
      return { ...current?.config?.animation, ...v };
    });
  } else if (type === "sound") {
    if (input.path !== undefined) out.path = await file(input.path, "path");
    put("radius", "radius", (v) => number(v, "radius", 0));
    put("volume", "volume", (v) => number(v, "volume", 0, 1));
    for (const k of ["repeat", "walls", "easing"]) put(k, k, flag);
  } else if (type === "note") {
    put("journal", "entryId", (v) => (v === null ? null : (game.journal.get(v) ?? fail(`no journal entry "${v}"`)).id));
    if (input.page !== undefined) {
      const entry = game.journal.get(out.entryId ?? current?.entryId);
      out.pageId = input.page === null ? null : (entry?.pages.get(input.page) ?? list(entry?.pages).find((p) => p.name === input.page) ?? fail(`no page "${input.page}" in that journal entry`)).id;
    } else if (input.journal !== undefined && current?.pageId) out.pageId = null;
    put("text", "text", text);
    if (input.icon !== undefined) out["texture.src"] = await file(input.icon, "icon");
    put("iconSize", "iconSize", (v) => number(v, "iconSize", 32, 1000));
    put("fontSize", "fontSize", (v) => number(v, "fontSize", 8, 128));
    put("textColor", "textColor", color);
    put("global", "global", flag);
  } else if (type === "drawing") {
    put("rotation", "rotation", angle);
    put("text", "text", text);
    put("fontSize", "fontSize", (v) => number(v, "fontSize", 8, 256));
    all(["textColor", "fillColor", "strokeColor"], color);
    all(["textAlpha", "fillAlpha", "strokeAlpha"], (v, k) => number(v, k, 0, 1));
    put("strokeWidth", "strokeWidth", (v) => number(v, "strokeWidth", 0, 100));
    if (input.fillColor !== undefined) out.fillType = CONST.DRAWING_FILL_TYPES.SOLID;
    if (input.points !== undefined) {
      if (input.square !== undefined || input.x !== undefined || input.by !== undefined) fail("a polygon is placed by its points alone");
      const points = polygon(scene, input.points);
      const x = Math.min(...points.map((p) => p[0]));
      const y = Math.min(...points.map((p) => p[1]));
      Object.assign(out, {
        x, y, "shape.type": "p",
        "shape.width": Math.max(...points.map((p) => p[0])) - x, "shape.height": Math.max(...points.map((p) => p[1])) - y,
        "shape.points": [...points, points[0]].flatMap((p) => [p[0] - x, p[1] - y]),
      });
    } else {
      if (input.shape !== undefined) out["shape.type"] = choose({ rectangle: "r", ellipse: "e" }, input.shape, "shape (or give points)");
      for (const [k, v] of Object.entries(pixelSize(scene, input))) out[`shape.${k}`] = v;
      if (!doc) {
        out["shape.type"] ??= "r";
        out["shape.width"] ??= scene.dimensions.size * 2;
        out["shape.height"] ??= scene.dimensions.size;
      }
    }
  } else if (type === "wall") {
    if (input.c !== undefined && (input.from !== undefined || input.to !== undefined)) fail("give c or from/to");
    let c = null;
    if (input.c !== undefined) {
      if (!Array.isArray(input.c) || input.c.length !== 4 || !input.c.every(Number.isFinite)) fail("c is [x1, y1, x2, y2] in pixels");
      c = input.c.map(Math.round);
    } else if (input.from !== undefined || input.to !== undefined) {
      c = [...(input.from !== undefined ? corner(scene, input.from) : current?.c.slice(0, 2) ?? fail("give from and to")),
        ...(input.to !== undefined ? corner(scene, input.to) : current?.c.slice(2) ?? fail("give from and to"))];
    } else if (!doc) fail("a wall needs from and to (grid corners) or c (pixels)");
    if (c) {
      inside(scene, c[0], c[1]);
      inside(scene, c[2], c[3]);
      if (c[0] === c[2] && c[1] === c[3]) fail("a wall needs two different ends");
      out.c = c;
    }
    if (input.preset !== undefined) Object.assign(out, choose(PRESETS, input.preset, "preset"));
    put("move", "move", (v) => choose(MOVE, v, "move"));
    all(["sight", "light", "sound"], (v, k) => choose(SENSE, v, k));
    put("direction", "dir", (v) => choose(DIRECTIONS, v, "direction"));
    put("door", "door", (v) => choose(DOORS, v, "door"));
    put("state", "ds", (v) => choose(DOOR_STATES, v, "state"));
    put("doorSound", "doorSound", (v) => {
      text(v, "doorSound");
      if (v && !Object.hasOwn(CONFIG.Wall?.doorSounds ?? {}, v)) fail(`doorSound is one of: ${Object.keys(CONFIG.Wall?.doorSounds ?? {}).join(", ")}`);
      return v;
    });
    if (input.threshold !== undefined) {
      const t = input.threshold;
      if (!isPlain(t) || Object.keys(t).some((k) => !["light", "sight", "sound", "attenuation"].includes(k))) fail("threshold is {light, sight, sound, attenuation}: distances, null for none");
      for (const k of ["light", "sight", "sound"]) if (t[k] !== undefined) out[`threshold.${k}`] = t[k] === null ? null : number(t[k], `threshold.${k}`, 0.0001);
      if (t.attenuation !== undefined) out["threshold.attenuation"] = flag(t.attenuation, "threshold.attenuation");
    }
    if (input.doorAnimation !== undefined) {
      const a = input.doorAnimation;
      if (!isPlain(a) || Object.keys(a).some((k) => !["type", "direction", "double", "duration", "flip", "strength"].includes(k))) fail("doorAnimation is {type, direction (-1 or 1), double, duration (ms), flip, strength (0-2)}");
      const known = CONFIG.Wall?.animationTypes;
      if (a.type !== undefined) {
        text(a.type, "doorAnimation.type");
        if (known && a.type !== "" && !Object.hasOwn(known, a.type)) fail(`doorAnimation.type is one of: ${Object.keys(known).join(", ")}`);
        out["animation.type"] = a.type;
      }
      if (a.direction !== undefined) out["animation.direction"] = [-1, 1].includes(a.direction) ? a.direction : fail("doorAnimation.direction is -1 or 1");
      for (const k of ["double", "flip"]) if (a[k] !== undefined) out[`animation.${k}`] = flag(a[k], `doorAnimation.${k}`);
      if (a.duration !== undefined) out["animation.duration"] = Number.isInteger(a.duration) && a.duration > 0 && a.duration <= 60000 ? a.duration : fail("doorAnimation.duration is milliseconds, a whole number up to 60000");
      if (a.strength !== undefined) out["animation.strength"] = number(a.strength, "doorAnimation.strength", 0, 2);
    }
    if (out.ds !== undefined && !(out.door ?? current?.door)) fail("this wall is not a door");
  }

  if (type === "light" || type === "sound") {
    put("darkness", type === "light" ? "config.darkness" : "darkness", (v) => {
      if (!isPlain(v)) fail("darkness is {min, max}");
      const old = type === "light" ? current?.config?.darkness : current?.darkness;
      return { min: number(v.min ?? old?.min ?? 0, "darkness.min", 0, 1), max: number(v.max ?? old?.max ?? 1, "darkness.max", 0, 1) };
    });
  }

  if (type !== "wall" && type !== "token" && out["shape.points"] === undefined) {
    const dims = type === "tile" ? {
      width: out.width ?? current?.width, height: out.height ?? current?.height,
      anchorX: current?.texture?.anchorX ?? 0.5, anchorY: current?.texture?.anchorY ?? 0.5,
    } : null;
    if (type === "tile" && !doc && !(dims.width && dims.height)) fail("a tile needs size or width and height");
    const at = position(scene, type, input, current, dims);
    if (at) Object.assign(out, at);
    else if (!doc) fail(`say where the ${type} goes (square or x/y)`);
  }
  if (!doc) {
    if (type === "tile" && !out["texture.src"]) fail("a tile needs src");
    if (type === "sound" && !out.path) fail("a sound needs path");
    if (type === "sound") out.radius ??= scene.grid.distance * 2;
    if (type === "note" && !out.entryId && !out.text) fail("a note needs journal or text");
    if (type === "drawing" && out.text) Object.assign(out, { strokeWidth: out.strokeWidth ?? 0, textAlpha: out.textAlpha ?? 1 });
  }
  return out;
}

/** An object under one key (restrictions: {light}) becomes dotted paths ("restrictions.light"). */
function subfields(input, out, key, checks) {
  if (input[key] === undefined) return;
  const v = input[key];
  if (!isPlain(v) || Object.keys(v).some((k) => !Object.hasOwn(checks, k))) fail(`${key} is {${Object.keys(checks).join(", ")}}`);
  for (const [k, check] of Object.entries(checks)) if (v[k] !== undefined) out[`${key}.${k}`] = check(v[k], `${key}.${k}`);
}

async function tokenPatch(scene, input, doc) {
  const out = await patch(scene, "token", input, doc);
  const at = position(scene, "token", input, sourceOf(doc), {
    doc, width: out.width ?? doc.width, height: out.height ?? doc.height, shape: out.shape ?? sourceOf(doc).shape,
  });
  return at ? Object.assign(out, at) : out;
}

/* ---------- validation ---------- */

/** Apply to a copy, strictly, and see that the values arrive unchanged. Returns the real changes. */
function changesOf(doc, data) {
  const source = sourceOf(doc);
  const changes = Object.entries(data).map(([path, after]) => ({ path, before: structuredClone(get(source, path) ?? null), after }))
    .filter((c) => !equal(c.before, c.after));
  if (!changes.length) return [];
  const clone = doc.clone({}, { keepId: true });
  clone.updateSource(nest(Object.fromEntries(changes.map((c) => [c.path, c.after]))), { fallback: false });
  for (const c of changes) {
    const value = get(sourceOf(clone), c.path) ?? null;
    // region shapes gain default fields of their own
    if (c.path !== "shapes" && !equal(value, c.after)) fail(`${c.path} would be stored as ${json(value)}, not ${json(c.after)}`);
  }
  return changes;
}

/* ---------- regions and their behaviors ---------- */

const behaviorsOf = (region) => list(region.behaviors).filter((b) => !b.disabled
  && (typeof b.hasEvent !== "function" || TOKEN_EVENTS.some((e) => b.hasEvent(e))));

/** Regions with behaviors a token sets off by being at, coming to or leaving one of these places. */
export function triggered(scene, token, from, to, action = "displace") {
  const out = new Map();
  for (const region of list(scene.regions)) {
    // a toggle can switch on code that is disabled now, so it counts in any state
    const toggles = list(region.behaviors).some((b) => b.type === "toggleBehavior");
    const behaviors = behaviorsOf(region);
    if (!behaviors.length && !toggles) continue;
    const attached = token.id && region.attachment?.token && (region.attachment.token.id ?? region.attachment.token) === token.id;
    const hit = attached
      || [from, to].some((place) => place && token.testInsideRegion(region, place))
      || (from && to && !equal(from, to) && token.segmentizeRegionMovementPath(region, [{ ...from, action }, { ...to, action }]).length > 0);
    if (!hit) continue;
    if (toggles) fail(`token "${token.name}" would set off the region "${region.name}", which switches behaviors on and off (it can turn on a script or macro): do this by hand in Foundry`);
    out.set(region.id, { id: region.id, name: region.name, types: behaviors.map((b) => b.type) });
  }
  const code = [...out.values()].find((r) => r.types.some((t) => CODE.test(t)));
  if (code) fail(`token "${token.name}" would set off the region "${code.name}", which runs a script or macro: do this by hand in Foundry`);
  return [...out.values()];
}

export const placeOf = (source, data = {}) => Object.fromEntries(MOVEMENT.map((k) => [k, data[k] ?? source[k]]).filter(([, v]) => v !== undefined));

function regionGuard(doc) {
  if (list(doc.behaviors).length) fail(`region "${doc.name}" has behaviors: it is only changed by hand in Foundry`);
  if (doc.attachment?.token) fail(`region "${doc.name}" is attached to a token: it is only changed by hand in Foundry`);
}

/* ---------- asking the Gamemaster ---------- */

export const viewers = (scene) => [...game.users.values()].filter((u) => u.active && !u.isGM && u.viewedScene === scene.id);
export const onStage = (scene) => !!scene.active || viewers(scene).length > 0;
const hiddenKind = (type) => !["wall", "note"].includes(type);
/** Could players notice this object, as it is or as it will be? */
const seen = (scene, type, ...states) => onStage(scene) && states.some((s) => s && !(hiddenKind(type) && s.hidden));

const short = (v) => {
  const s = typeof v === "string" ? v : json(v);
  return s.length > 300 ? `${s.slice(0, 300)}… (${s.length})` : s;
};

function reasons({ scene, deletes, visible, several, triggers, combatants, relinked }) {
  const out = [];
  if (relinked) out.push(say("Zmienia się powiązanie tokenu z aktorem: własne dane tokenu mogą przepaść.", "The link between token and actor changes: data of the token's own may be lost."));
  if (deletes) out.push(say("Usuwanie obiektów ze sceny.", "Objects are deleted from the scene."));
  if (visible) out.push(scene.active ? say("To jest aktywna scena: gracze zobaczą zmianę od razu.", "This is the active scene: players see the change at once.")
    : say("Gracze właśnie oglądają tę scenę.", "Players are viewing this scene right now."));
  if (several) out.push(say("Zmiana wielu obiektów naraz.", "Several objects are changed at once."));
  for (const r of triggers) out.push(say(`Zadziała region „${r.name}” (${r.types.join(", ")}).`, `The region "${r.name}" will react (${r.types.join(", ")}).`));
  if (combatants?.length) out.push(say(`Znikną też z walki (cofnięcie ich tam nie przywróci): ${combatants.join(", ")}.`, `Also removed from combat (undo does not put them back): ${combatants.join(", ")}.`));
  return out;
}

/** Ask if there is a reason to, and make sure what was shown is still true afterwards. */
export async function approve(ctx, scene, why, rows, state, meta) {
  if (why.length) {
    const before = json(state());
    const title = `${say("Claude chce zmienić zawartość sceny", "Claude wants to change what is on the scene")}: ${scene.name}`;
    const items = [...why.map((r) => view.note(r)), ...(typeof rows === "function" ? rows() : rows).map((r) => (typeof r === "string" ? view.line(r) : r.li))];
    if (!await ctx.confirm(title, items, undefined, { players: !!scene.active || viewers(scene).length > 0, ...meta })) fail("the change was not confirmed by the Gamemaster");
    ctx.inTime();
    if (json(state()) !== before) fail("the scene changed while the dialog was open, nothing was changed");
  }
  ctx.inTime();
}

const sceneState = (scene, type, ids) => json([!!scene.active, viewers(scene).length > 0,
  ids.map((id) => { const d = scene[TYPES[type].coll].get(id); return d ? stored(d) : null; })]);

const capped = (items, what) => {
  if (!Array.isArray(items) || !items.length) fail(`give ${what}`);
  if (items.length > MAX_BULK) fail(`at most ${MAX_BULK} objects in one request`);
  return items;
};

const head = (scene, type) => ({ scene: scene.name, sceneId: scene.id, type });
/** A new (or restored) object with all its data. */
const newBlock = (type, data) => ({ li: view.group({
  kind: "new", type: TYPES[type].doc, name: data.name || data.text || TYPES[type].doc,
  rows: Object.entries(data).filter(([key]) => !["_id", "_stats"].includes(key)).map(([key, v]) => view.field(view.fieldLabel(key, TYPES[type].doc), v)),
}) });
const failed = (e) => ({ ok: false, error: e.message, warning: "only part may have been applied" });

/* ---------- creating ---------- */

/** A new token from a world actor, as dragging the actor onto the map would make it. */
async function tokenData(scene, input, level) {
  const { actor: ref, ...rest } = input;
  const actor = game.actors.get(ref) ?? fail(`no actor "${ref}" in the world`);
  const proto = actor.prototypeToken.toObject();
  const cls = getDocumentClass("Token");
  const temporary = new cls({ ...proto, actorId: actor.id }, { parent: scene });
  const data = await patch(scene, "token", rest, null, proto);
  const at = position(scene, "token", rest, null, {
    doc: temporary, width: data.width ?? proto.width ?? 1, height: data.height ?? proto.height ?? 1, shape: data.shape ?? temporary.shape,
  });
  if (!at) fail("say where the token goes (square or x/y)");
  Object.assign(data, at);
  if (level) data.level ??= level;
  if (data.elevation === undefined) {
    const bottom = scene.levels?.get(data.level ?? "")?.elevation?.bottom;
    if (Number.isFinite(bottom)) data.elevation = bottom;
  }
  return { actor, data: nest(data), name: data.name ?? proto.name ?? actor.name, hidden: data.hidden ?? !!proto.hidden };
}

async function createObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  const { doc: docName, coll } = typeOf(type);
  const inputs = capped(data.objects, "the objects to add");
  const level = list(scene.levels).length > 1 ? scene.initialLevel?.id : undefined;
  const planned = [];
  const probes = [];
  const triggersNow = () => [...new Map(probes.flatMap(([probe, to]) => triggered(scene, probe, null, to)).map((r) => [r.id, r])).values()];
  for (const [i, input] of inputs.entries()) {
    try {
      if (type === "token") {
        // a token is on exactly one level; left out, Foundry stores "defaultLevel0000", which this scene may not have
        const made = await tokenData(scene, input, level ?? scene.initialLevel?.id ?? list(scene.levels)[0]?.id);
        const probe = new (getDocumentClass("Token"))({ ...made.actor.prototypeToken.toObject(), actorId: made.actor.id, ...made.data }, { parent: scene });
        probes.push([probe, placeOf(sourceOf(probe), made.data)]);
        triggered(scene, probe, null, probes.at(-1)[1]); // refused here, so that the object is named
        planned.push(made);
      } else {
        const flat = await patch(scene, type, input, null);
        if (level) flat.levels ??= [level];
        const full = nest(flat);
        new (getDocumentClass(docName))(structuredClone(full), { parent: scene, strict: true });
        planned.push({ data: full, hidden: !!full.hidden });
      }
    } catch (e) {
      fail(`object ${i + 1}: ${e.message}`);
    }
  }
  const visible = planned.some((p) => seen(scene, type, p));
  const rows = () => planned.map((p) => newBlock(type, type === "token" ? { name: p.name, ...p.data } : p.data));
  const why = reasons({ scene, visible, triggers: triggersNow() });
  if (data.dryRun) return { ...head(scene, type), add: planned.map((p) => (p.name ? { name: p.name, ...p.data } : p.data)), ...(why.length ? { gamemasterConfirms: why } : {}), gamemasterAsked: why.length > 0 };
  await approve(ctx, scene, why, rows, () => [sceneState(scene, type, []), triggersNow()]);

  const made = [];
  let error;
  try {
    if (type === "token") {
      // one at a time: each new token sees the numbers taken by those before it
      for (const p of planned) {
        const token = await p.actor.getTokenDocument(p.data, { parent: scene });
        const [created] = await scene.createEmbeddedDocuments("Token", [token.toObject()]);
        if (created) made.push(created);
      }
    } else made.push(...await scene.createEmbeddedDocuments(docName, planned.map((p) => p.data)));
  } catch (e) {
    if (!made.length) throw e;
    error = failed(e);
  }
  if (!made.length) fail("Foundry, the system or a module refused, nothing was added");
  return {
    result: { ...head(scene, type), added: made.map((d) => row(scene, type, d)), ...(made.length < planned.length ? { warning: `${planned.length - made.length} were not added` } : {}), ...error },
    undo: { kind: "scene_place_remove", scene: scene.id, type, ids: made.map((d) => d.id), expect: Object.fromEntries(made.map((d) => [d.id, stored(scene[coll].get(d.id) ?? d)])), confirm: true },
  };
}

/* ---------- changing ---------- */

/** How a token gets to its new place: a jump ("displace"), or when asked to animate its own way of moving
 *  (walking if that one teleports). A change of level or of size alone has no path to walk. */
function moveAction(doc, flat, animate) {
  if (!animate || "level" in flat || !("x" in flat || "y" in flat)) return "displace";
  const actions = globalThis.CONFIG?.Token?.movement?.actions;
  const walks = (name) => !!name && (actions ? !!actions[name] && !actions[name].teleport : name !== "displace" && name !== "blink");
  return [doc.movementAction, "walk", ...Object.keys(actions ?? {})].find(walks) ?? "displace";
}

/** Write planned changes; returns what really changed, per object. */
async function writeChanges(scene, type, planned) {
  const { doc: docName, coll } = TYPES[type];
  const moves = {};
  const updates = [];
  for (const p of planned) {
    const flat = Object.fromEntries(p.changes.map((c) => [c.path, c.after]));
    if (type === "token" && MOVEMENT.some((k) => k in flat)) {
      // placed by the Gamemaster: no walls, no movement cost
      moves[p.doc.id] = {
        destination: { ...nest(flat), action: p.action }, method: "api", autoRotate: false, showRuler: false,
        constrainOptions: { ignoreWalls: true, ignoreCost: true },
      };
    } else updates.push({ _id: p.doc.id, ...nest(flat) });
  }
  let error;
  try {
    if (Object.keys(moves).length) await scene.moveTokens(moves);
    if (updates.length) await scene.updateEmbeddedDocuments(docName, updates);
  } catch (e) {
    error = e;
  }
  const done = [];
  for (const p of planned) {
    const source = sourceOf(scene[coll].get(p.doc.id) ?? p.doc);
    const changes = p.changes.map((c) => ({ ...c, asked: c.after, after: get(source, c.path) ?? null }))
      .filter((c) => !equal(c.before, c.after));
    if (changes.length) done.push({ id: p.doc.id, name: labelOf(type, p.doc), changes });
  }
  if (!done.length) throw error ?? new Error("Foundry, the system or a module refused the change, nothing was changed");
  return { done, error };
}

function changeResult(scene, type, done, error) {
  const differs = done.flatMap((d) => d.changes.filter((c) => c.path !== "shapes" && !equal(c.after, c.asked)).map((c) => ({ id: d.id, path: c.path, asked: c.asked, stored: c.after })));
  return {
    ...head(scene, type),
    changed: done.map((d) => ({ id: d.id, ...(d.name ? { name: d.name } : {}), changes: Object.fromEntries(d.changes.map((c) => [c.path, { before: c.before, after: c.after }])) })),
    ...(differs.length ? { storedDifferently: differs } : {}),
    ...(error ? failed(error) : {}),
  };
}

/** Plan, ask and write. `wanted` is [{doc, data}] with data as path -> value. */
async function change(ctx, scene, type, wanted, { dryRun, undo = true, animate = false }) {
  const planned = [];
  const moving = [];
  const triggersNow = () => [...new Map(moving.flatMap(([doc, flat, action]) => {
    const source = sourceOf(doc);
    const way = (how) => triggered(scene, doc, placeOf(source), placeOf(source, flat), how);
    if (action === "displace") return way(action);
    try {
      return way(action);
    } catch (e) {
      way("displace"); // refused for a jump too: say only that
      throw new Error(`${e.message} (it is on the walking path: without animate the token jumps and does not cross it)`);
    }
  }).map((r) => [r.id, r])).values()];
  for (const { doc, data } of wanted) {
    if (type === "region") regionGuard(doc);
    const changes = changesOf(doc, data);
    if (!changes.length) continue;
    let action;
    if (type === "token" && changes.some((c) => MOVEMENT.includes(c.path))) {
      const flat = Object.fromEntries(changes.map((c) => [c.path, c.after]));
      action = moveAction(doc, flat, animate);
      moving.push([doc, flat, action]);
    }
    planned.push({ doc, changes, action });
  }
  const after = (p) => ({ ...sourceOf(p.doc), ...nest(Object.fromEntries(p.changes.map((c) => [c.path, c.after]))) });
  const why = reasons({
    scene, triggers: triggersNow(), several: planned.length > 1,
    relinked: type === "token" && planned.some((p) => p.changes.some((c) => c.path === "actorLink")),
    visible: planned.some((p) => seen(scene, type, sourceOf(p.doc), after(p))),
  });
  const preview = {
    ...head(scene, type),
    changes: planned.map((p) => ({ id: p.doc.id, name: labelOf(type, p.doc), values: p.changes })),
    ...(why.length ? { gamemasterConfirms: why } : {}),
    gamemasterAsked: why.length > 0,
  };
  if (dryRun) return preview;
  if (!planned.length) return { result: { ...head(scene, type), note: "nothing needed to change" }, undo: null };

  const rows = () => planned.map((p) => ({ li: view.group({
    type: TYPES[type].doc, name: labelOf(type, p.doc) || type, tech: [p.doc.id, ...p.changes.map((c) => c.path)],
    rows: p.changes.map((c) => view.change(view.fieldLabel(c.path, TYPES[type].doc), c.before, c.after)),
  }) }));
  await approve(ctx, scene, why, rows, () => [sceneState(scene, type, planned.map((p) => p.doc.id)), triggersNow()]);
  const { done, error } = await writeChanges(scene, type, planned);
  return {
    result: changeResult(scene, type, done, error),
    undo: undo ? {
      kind: "scene_place_revert", scene: scene.id, type, confirm: true,
      changes: done.map((d) => ({ id: d.id, data: Object.fromEntries(d.changes.map((c) => [c.path, c.before])), expect: Object.fromEntries(d.changes.map((c) => [c.path, c.after])) })),
    } : null,
  };
}

async function updateObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  typeOf(type);
  const updates = capped(data.updates, "the changes");
  const wanted = [];
  const taken = new Set();
  for (const [i, { ref, ...input }] of updates.entries()) {
    const doc = findObject(scene, type, ref);
    if (taken.has(doc.id)) fail(`${type} "${ref}" is given twice`);
    taken.add(doc.id);
    try {
      wanted.push({ doc, data: type === "token" ? await tokenPatch(scene, input, doc) : await patch(scene, type, input, doc) });
    } catch (e) {
      fail(`change ${i + 1}: ${e.message}`);
    }
  }
  return change(ctx, scene, type, wanted, { dryRun: data.dryRun, animate: data.animate === true });
}

/** Open, close or lock doors. */
async function doors(data, ctx) {
  const scene = findScene(data.scene);
  const ds = choose(DOOR_STATES, data.state, "state");
  const all = list(scene.walls).filter((w) => w.door);
  const picked = data.all ? all : capped(data.walls, "walls (ids) or all: true").map((id) => {
    const wall = scene.walls.get(uuidTail(id)) ?? fail(`no wall "${id}" on scene "${scene.name}"`);
    return wall.door ? wall : fail(`wall ${id} is not a door`);
  });
  if (!picked.length) fail("this scene has no doors");
  if (picked.length > MAX_BULK) fail(`at most ${MAX_BULK} objects in one request`);
  return change(ctx, scene, "wall", picked.map((doc) => ({ doc, data: { ds } })), { dryRun: data.dryRun });
}

/* ---------- deleting ---------- */

async function remove(ctx, scene, type, docs, { dryRun, undo = true }) {
  const { doc: docName, coll } = TYPES[type];
  const triggersNow = () => (type === "token" ? [...new Map(docs.flatMap((doc) => triggered(scene, doc, placeOf(sourceOf(doc)), null)).map((r) => [r.id, r])).values()] : []);
  const combatantsNow = () => (type === "token" ? docs.filter((doc) => list(game.combats).some((c) => list(c.combatants).some((x) => x.tokenId === doc.id && (x.sceneId ?? scene.id) === scene.id))).map((doc) => doc.name) : []);
  for (const doc of docs) {
    if (type === "region") regionGuard(doc);
    if (type !== "token") continue;
    if (list(scene.regions).some((r) => (r.attachment?.token?.id ?? r.attachment?.token) === doc.id)) {
      fail(`token "${doc.name}" has a region attached that would be deleted with it: delete it by hand in Foundry`);
    }
  }
  const triggers = triggersNow();
  const combatants = combatantsNow();
  // Foundry takes their combatants along
  if (combatants.length && !dryRun) assertArea("combat");
  const why = reasons({ scene, deletes: true, visible: docs.some((d) => seen(scene, type, sourceOf(d))), triggers, combatants });
  const names = docs.map((d) => ({ id: d.id, name: labelOf(type, d) }));
  if (dryRun) return { ...head(scene, type), remove: names, gamemasterConfirms: why, gamemasterAsked: true };
  if (!docs.length) return { result: { ...head(scene, type), note: "nothing to remove" }, undo: null };

  await approve(ctx, scene, why, docs.map((d) => `- ${labelOf(type, d) || type} [${d.id}] ${type === "wall" ? short(sourceOf(d).c) : `${sourceOf(d).x ?? ""}, ${sourceOf(d).y ?? ""}`}`),
    () => [sceneState(scene, type, docs.map((d) => d.id)), triggersNow(), combatantsNow()], { danger: true, undo: true });
  if (combatants.length) assertArea("combat");
  const kept = docs.map(stored);
  let error;
  try {
    await scene.deleteEmbeddedDocuments(docName, docs.map((d) => d.id));
  } catch (e) {
    error = e;
  }
  const gone = kept.filter((d) => !scene[coll].get(d._id));
  if (!gone.length) throw error ?? new Error("Foundry, the system or a module refused, nothing was deleted");
  return {
    result: { ...head(scene, type), removed: names.filter((n) => gone.some((d) => d._id === n.id)), ...(combatants.length ? { removedFromCombat: combatants } : {}), ...(error ? failed(error) : {}) },
    undo: undo ? { kind: "scene_place_restore", scene: scene.id, type, documents: gone, confirm: true } : null,
  };
}

async function deleteObjects(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  typeOf(type);
  const docs = [...new Set(capped(data.objects, "the objects to delete").map((ref) => findObject(scene, type, ref)))];
  return remove(ctx, scene, type, docs, { dryRun: data.dryRun });
}

/* ---------- undo ---------- */

async function undoCreate(data, ctx) {
  const scene = findScene(data.scene);
  const { coll } = typeOf(data.type);
  const docs = data.ids.map((id) => scene[coll].get(id)).filter(Boolean);
  if (!data.force && docs.some((d) => !equal(stored(d), data.expect[d.id]))) fail("not undone, something was changed since it was added. Pass force: true to delete it anyway.");
  return remove(ctx, scene, data.type, docs, { dryRun: data.dryRun, undo: false });
}

async function undoChange(data, ctx) {
  const scene = findScene(data.scene);
  const { coll } = typeOf(data.type);
  const wanted = [];
  for (const c of data.changes) {
    const doc = scene[coll].get(c.id);
    if (!doc) continue;
    // a value already back (an earlier attempt that stopped halfway) is not somebody else's change
    const now = (path) => get(sourceOf(doc), path) ?? null;
    if (!data.force && Object.entries(c.expect).some(([path, value]) => !equal(now(path), value) && !equal(now(path), c.data[path]))) {
      fail("not undone, somebody changed it since. Pass force: true to overwrite.");
    }
    // a text never set reads as null, but its field only takes ""
    const back = Object.fromEntries(Object.entries(c.data).map(([path, v]) => [path, v === null && ["name", "text", "doorSound"].includes(path) ? "" : v]));
    wanted.push({ doc, data: back });
  }
  return change(ctx, scene, data.type, wanted, { dryRun: data.dryRun, undo: false });
}

async function undoDelete(data, ctx) {
  const scene = findScene(data.scene);
  const { type } = data;
  const { doc: docName, coll } = typeOf(type);
  const missing = data.documents.filter((d) => !scene[coll].get(d._id));
  if (type === "region" && missing.some((d) => d.behaviors?.length)) fail("a region with behaviors is not restored from here");
  const probes = type === "token" ? missing.map((d) => [new (getDocumentClass("Token"))(structuredClone(d), { parent: scene }), placeOf(d)]) : [];
  const triggersNow = () => [...new Map(probes.flatMap(([probe, to]) => triggered(scene, probe, null, to)).map((r) => [r.id, r])).values()];
  const why = reasons({ scene, visible: missing.some((d) => seen(scene, type, d)), triggers: triggersNow(), several: false });
  const names = missing.map((d) => d.name ?? d.text ?? d._id);
  if (data.dryRun) return { ...head(scene, type), restore: names, ...(why.length ? { gamemasterConfirms: why } : {}) };
  if (!missing.length) return { result: { ...head(scene, type), note: "nothing to restore" }, undo: null };
  await approve(ctx, scene, why, () => missing.map((d) => newBlock(type, d)),
    () => [sceneState(scene, type, missing.map((d) => d._id)), triggersNow()]);
  await scene.createEmbeddedDocuments(docName, structuredClone(missing), { keepId: true });
  const restored = missing.filter((d) => scene[coll].get(d._id)).length;
  if (!restored) fail("Foundry, the system or a module refused, nothing was restored");
  return { result: { ...head(scene, type), restored, ...(restored < missing.length ? { ok: false, warning: `${missing.length - restored} were not restored` } : {}) }, undo: null };
}

/* ---------- reading ---------- */

const inLevel = (scene, type, source, id) => (type === "token" ? source.level === id : !source.levels?.length || list(source.levels).includes(id));
const named = (table, value) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? value;

/** One object, in the same words the changes are given in. */
function row(scene, type, doc, details = false) {
  const s = sourceOf(doc);
  const levels = list(scene.levels);
  const levelName = (id) => levels.find((l) => l.id === id)?.name ?? id;
  const out = { id: doc.id };
  const name = labelOf(type, doc);
  if (name) out.name = name;
  if (type === "wall") {
    out.c = s.c;
    if (scene.grid.isSquare) out.from = squareAt(scene, { x: s.c[0] + 1, y: s.c[1] + 1 }), out.to = squareAt(scene, { x: s.c[2] + 1, y: s.c[3] + 1 });
    for (const k of ["move", "sight", "light", "sound"]) out[k] = named(k === "move" ? MOVE : SENSE, s[k]);
    if (s.dir) out.direction = named(DIRECTIONS, s.dir);
    if (s.door) out.door = named(DOORS, s.door), out.state = named(DOOR_STATES, s.ds);
    if (s.threshold && ["light", "sight", "sound"].some((k) => s.threshold[k] != null)) out.threshold = s.threshold;
    if (s.door && s.animation?.type) out.doorAnimation = s.animation;
  } else if (type === "region") {
    out.shapes = s.shapes;
    out.elevation = s.elevation;
    out.behaviors = list(doc.behaviors).map((b) => b.type);
    if (doc.attachment?.token) out.attached = true;
  } else {
    out.x = s.x;
    out.y = s.y;
    let at = { x: s.x, y: s.y };
    const { size } = scene.dimensions;
    if (type === "token" || type === "drawing") at = { x: s.x + size / 2, y: s.y + size / 2 };
    if (type === "tile") at = { x: s.x - s.width * (s.texture?.anchorX ?? 0.5) + size / 2, y: s.y - s.height * (s.texture?.anchorY ?? 0.5) + size / 2 };
    const square = squareAt(scene, at);
    if (square) out.square = square;
    out.elevation = s.elevation;
  }
  if (s.hidden) out.hidden = true;
  if (s.locked) out.locked = true;
  if (levels.length > 1) {
    if (type === "token") out.level = levelName(s.level);
    else if (s.levels?.length || s.levels?.size) out.levels = list(s.levels).map(levelName);
  }
  if (type === "token") Object.assign(out, {
    width: s.width, height: s.height, rotation: s.rotation, disposition: named(DISPOSITIONS, s.disposition),
    actor: s.actorId ? reference(s.actorId, actorName(s.actorId)) : null, linked: !!s.actorLink,
  });
  if (type === "token") {
    // statuses live on the actor, so they are only told where actors may be read
    const statuses = readAllowed("actors") ? [...(doc.actor?.statuses ?? [])] : [];
    if (statuses.length) out.statuses = statuses;
    if (details) {
      for (const [k, v] of Object.entries(tokenRead(s))) out[k] ??= v;
    }
  }
  if (type === "tile") {
    Object.assign(out, { src: s.texture?.src, width: s.width, height: s.height, rotation: s.rotation });
    if (details) {
      const modes = list(s.occlusion?.modes);
      Object.assign(out, { restrictions: s.restrictions, occlusion: { modes: Object.keys(OCCLUSION).filter((k) => modes.includes(OCCLUSION[k])), alpha: s.occlusion?.alpha }, video: s.video });
    }
  }
  if (type === "light") {
    Object.assign(out, { bright: s.config?.bright, dim: s.config?.dim, color: s.config?.color, animation: s.config?.animation?.type });
    if (details) for (const [k] of LIGHT_NUMBERS) out[k] = s.config?.[k];
    else if (s.config?.priority) out.priority = s.config.priority;
  }
  if (type === "sound") Object.assign(out, { path: s.path, radius: s.radius, volume: s.volume, repeat: s.repeat });
  if (type === "note") Object.assign(out, { journal: s.entryId ? reference(s.entryId, entryName(s.entryId)) : null, page: s.pageId ?? undefined });
  if (type === "drawing") Object.assign(out, { shape: s.shape, text: s.text || undefined });
  return out;
}

reads.scene_place_list = (data) => {
  const scene = findScene(data.scene);
  const { size, sceneWidth, sceneHeight, sceneX, sceneY } = scene.dimensions;
  const info = {
    scene: scene.name, sceneId: scene.id, active: !!scene.active,
    grid: { size, distance: scene.grid.distance, units: scene.grid.units, columns: Math.ceil(sceneWidth / size), rows: Math.ceil(sceneHeight / size), mapX: sceneX, mapY: sceneY },
    ...(list(scene.levels).length > 1 ? { levels: list(scene.levels).map((l) => ({ id: l.id, name: l.name, ...l.elevation })) } : {}),
  };
  if (!data.type) return { ...info, placed: Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, list(scene[t.coll]).length])) };
  const { coll } = typeOf(data.type);
  const needle = String(data.name ?? "").toLowerCase();
  const level = data.level === undefined ? null : levelId(scene, data.level);
  const rows = list(scene[coll]).filter((d) => {
    const s = sourceOf(d);
    return (!needle || labelOf(data.type, d).toLowerCase().includes(needle) || (data.type === "token" && String(actorName(s.actorId) ?? "").toLowerCase().includes(needle)))
      && (data.hidden === undefined || !!s.hidden === data.hidden)
      && (!data.doors || !!s.door)
      && (!level || inLevel(scene, data.type, s, level));
  }).map((d) => row(scene, data.type, d, !!data.details));
  const offset = Math.max(0, Number(data.offset) || 0);
  const limit = Math.min(MAX_BULK, Math.max(1, Number(data.limit) || 50));
  return { ...info, type: data.type, total: rows.length, items: rows.slice(offset, offset + limit), ...(offset + limit < rows.length ? { nextOffset: offset + limit } : {}) };
};

Object.assign(writes, {
  scene_place_create: createObjects,
  scene_place_update: updateObjects,
  scene_place_delete: deleteObjects,
  scene_place_doors: doors,
  scene_place_remove: undoCreate,
  scene_place_revert: undoChange,
  scene_place_restore: undoDelete,
});
