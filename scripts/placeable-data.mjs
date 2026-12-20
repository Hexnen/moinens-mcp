// What a scene object is made of: the types and their fields, finding scenes and objects, grid maths, and turning what
// was asked into document data (patch, position). Used by placeables.mjs (which asks and writes) and by the
// modules that work on the same objects (tokens, levels, behaviors).
import { readAllowed } from "./admin.mjs";
import { CODE, activeMarkup } from "./guard.mjs";
import { matchDocs } from "./match.mjs";
import { TOKEN_KEYS, file, nest, tokenValues } from "./token-fields.mjs";
import { isPlain, fail, say, list, sourceOf, get, flag, text as plainText, color, angle, choose, number, json, equalColor as equal } from "./util.mjs";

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
/** A name or label shown on the map: one text of a sensible length, no script. */
const text = (v, what) => {
  plainText(v, what);
  if (v.length > 2000) fail(`${what} is at most 2000 characters`);
  const active = activeMarkup(v);
  if (active) fail(`${what} holds ${active}`);
  return v;
};
const MAX_PIXELS = 100_000;
const MAX_DISTANCE = 5000;

export const LIGHT_NUMBERS = [["priority", 0, 1000, true], ["attenuation", 0, 1], ["luminosity", 0, 1], ["saturation", -1, 1], ["contrast", -1, 1], ["shadows", 0, 1]];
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

export const SENSE = { none: 0, limited: 10, normal: 20, proximity: 30, distance: 40 };
export const MOVE = { none: 0, normal: 20 };
export const DIRECTIONS = { both: 0, left: 1, right: 2 };
export const DOORS = { none: 0, door: 1, secret: 2 };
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
const TOKEN_EVENTS = ["tokenEnter", "tokenExit", "tokenMoveIn", "tokenMoveOut", "tokenMoveWithin", "tokenAnimateIn", "tokenAnimateOut"];
export const MOVEMENT = ["x", "y", "elevation", "width", "height", "depth", "shape", "level"];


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

export function typeOf(type) {
  return Object.hasOwn(TYPES, type) ? TYPES[type] : fail(`type is one of: ${Object.keys(TYPES).join(", ")}`);
}

// names from other areas are left out when reading them is switched off
export const entryName = (id) => (id && readAllowed("journals") ? game.journal?.get(id)?.name : null);
export const actorName = (id) => (readAllowed("actors") ? game.actors.get(id)?.name : null);
export const reference = (id, name) => ({ id, ...(name === null ? {} : { name }) });

/** What an object is called. Walls have no name. */
export function labelOf(type, doc) {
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

export function levelId(scene, ref) {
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

export function squareAt(scene, point) {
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
export function position(scene, type, input, current, dims) {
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


/** Width and height in pixels, from size [columns, rows] or width and height. */
function pixelSize(scene, input) {
  const { size } = scene.dimensions;
  if (input.size !== undefined) {
    if (input.width !== undefined || input.height !== undefined) fail("give size or width/height");
    if (!Array.isArray(input.size) || input.size.length !== 2) fail("size is [columns, rows]");
    return { width: Math.round(number(input.size[0], "size", 0.1, 1000) * size), height: Math.round(number(input.size[1], "size", 0.1, 1000) * size) };
  }
  const out = {};
  for (const k of ["width", "height"]) if (input[k] !== undefined) out[k] = Math.round(number(input[k], k, 1, MAX_PIXELS));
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
  const units = (v, what) => number(v, what, 0.1, MAX_DISTANCE) * distancePixels(scene);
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
export async function patch(scene, type, input, doc, base = null) {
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
    for (const k of ["bright", "dim"]) put(k, `config.${k}`, (v) => number(v, k, 0, MAX_DISTANCE));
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
    put("radius", "radius", (v) => number(v, "radius", 0, MAX_DISTANCE));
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

export async function tokenPatch(scene, input, doc) {
  const out = await patch(scene, "token", input, doc);
  const at = position(scene, "token", input, sourceOf(doc), {
    doc, width: out.width ?? doc.width, height: out.height ?? doc.height, shape: out.shape ?? sourceOf(doc).shape,
  });
  return at ? Object.assign(out, at) : out;
}

/* ---------- validation ---------- */

/** Apply to a copy, strictly, and see that the values arrive unchanged. Returns the real changes. */
export function changesOf(doc, data) {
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

export function regionGuard(doc) {
  if (list(doc.behaviors).length) fail(`region "${doc.name}" has behaviors: it is only changed by hand in Foundry`);
  if (doc.attachment?.token) fail(`region "${doc.name}" is attached to a token: it is only changed by hand in Foundry`);
}

