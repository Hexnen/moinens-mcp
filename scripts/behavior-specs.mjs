// The behavior types a region may get from here (teleport, traps, darkness, text, movement cost...): for each the
// settings it takes, how they are checked and what they say in words. executeScript and executeMacro are not among
// them on purpose. Used by behaviors.mjs, which asks the Gamemaster and writes.
import { CODE, activeMarkup, capped as cappedIn } from "./guard.mjs";
import { matchDocs } from "./match.mjs";
import { findObject, findScene } from "./placeable-data.mjs";
import { isPlain, fail, say, list, flag, text as plainText, choose, number } from "./util.mjs";

/** Text shown to players by a behavior: no script, no event handler, a sensible length. */
function text(v, what) {
  plainText(v, what);
  if (v.length > 1000) fail(`${what} is at most 1000 characters`);
  const active = activeMarkup(v);
  if (active) fail(`${what} holds ${active}`);
  return v;
}

export const capped = (items, what) => cappedIn(items, what, "items");
const norm = (v) => (Array.isArray(v) ? v.map(norm).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : v instanceof Set ? norm([...v])
  : isPlain(v) ? Object.fromEntries(Object.keys(v).filter((k) => k !== "_stats").sort().map((k) => [k, norm(v[k])])) : v);
export const json = (v) => JSON.stringify(norm(v ?? null));
export const equal = (a, b) => json(a) === json(b);

/* ---------- plain checks ---------- */

const strings = (v, what, max = 20) => {
  if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === "string" && x.trim())) fail(`${what} is a list of up to ${max} texts`);
  return [...new Set(v)];
};
export const unknownKeys = (input, known, what) => {
  const bad = Object.keys(input).filter((k) => !known.includes(k));
  if (bad.length) fail(`"${bad[0]}" cannot be set on ${what} (known: ${known.join(", ")})`);
};

/* ---------- events in words ---------- */

const EVENTS = {
  tokenEnter: ["a token enters the region", "token wchodzi do regionu"],
  tokenExit: ["a token leaves the region", "token opuszcza region"],
  tokenMoveIn: ["a token is moved into the region", "token zostaje przesunięty do regionu"],
  tokenMoveOut: ["a token is moved out of the region", "token zostaje przesunięty z regionu"],
  tokenMoveWithin: ["a token moves inside the region", "token porusza się w regionie"],
  tokenAnimateIn: ["a token's movement animation enters the region", "animacja ruchu tokenu wchodzi do regionu"],
  tokenAnimateOut: ["a token's movement animation leaves the region", "animacja ruchu tokenu wychodzi z regionu"],
  tokenTurnStart: ["a token inside starts its turn", "token w regionie zaczyna turę"],
  tokenTurnEnd: ["a token inside ends its turn", "token w regionie kończy turę"],
  tokenRoundStart: ["a round starts with a token inside", "zaczyna się runda, a token jest w regionie"],
  tokenRoundEnd: ["a round ends with a token inside", "kończy się runda, a token jest w regionie"],
};
const eventWord = (e) => (EVENTS[e] ? say(EVENTS[e][1], EVENTS[e][0]) : e);
const WHILE_INSIDE = () => say("stale, gdy token jest w regionie", "continuously, while a token is in the region");
const pick = (allowed, v) => {
  const events = strings(v, "events", allowed.length);
  const bad = events.find((e) => !allowed.includes(e));
  if (bad) fail(`event "${bad}" does not fit this behavior (allowed: ${allowed.join(", ")})`);
  return events;
};

/* ---------- references ---------- */

/** A region of this or another world scene as a uuid; it has to exist. */
function regionUuid(scene, ref) {
  let target = null;
  if (isPlain(ref)) {
    const other = findScene(ref.scene ?? scene.id);
    target = { scene: other, region: findObject(other, "region", ref.region) };
  } else if (typeof ref === "string" && /^Scene\.[^.]+\.Region\.[^.]+$/.test(ref)) {
    const [, sid, , rid] = ref.split(".");
    const other = game.scenes.get(sid) ?? fail(`no scene "${sid}" for the destination ${ref}`);
    target = { scene: other, region: other.regions.get(rid) ?? fail(`no region "${rid}" on scene "${other.name}"`) };
  } else if (typeof ref === "string") {
    target = { scene, region: findObject(scene, "region", ref) };
  } else fail("a destination is a region name or id of this scene, {scene, region} or a uuid \"Scene.<id>.Region.<id>\"");
  return `Scene.${target.scene.id}.Region.${target.region.id}`;
}

function resolveUuid(uuid, behavior) {
  const parts = String(uuid).split(".");
  if (parts[0] === "Scene") {
    const scene = game.scenes?.get(parts[1]);
    const region = scene?.regions?.get(parts[3]);
    if (parts.length === 4) return region ? { scene, region } : null;
    const doc = region?.behaviors?.get(parts[5]);
    return doc ? { scene, region, behavior: doc } : null;
  }
  if (String(uuid).startsWith(".") && typeof globalThis.fromUuidSync === "function") {
    const doc = fromUuidSync(uuid, { relative: behavior, strict: false });
    if (doc) return doc.documentName === "RegionBehavior" ? { scene: doc.scene, region: doc.region, behavior: doc } : { scene: doc.parent, region: doc };
  }
  return null;
}

/** A behavior of this region (id, name or type) or of another region of the scene (id), as a uuid. Never one that runs code. */
function behaviorUuid(scene, region, ref) {
  if (typeof ref !== "string" || !ref.trim()) fail("a behavior is given by id or name");
  let found;
  const full = /^Scene\.([^.]+)\.Region\.([^.]+)\.RegionBehavior\.([^.]+)$/.exec(ref);
  if (full) {
    const other = game.scenes.get(full[1]);
    const doc = other?.regions.get(full[2])?.behaviors.get(full[3]);
    found = doc && { scene: other, region: other.regions.get(full[2]), doc };
  } else {
    const here = matchDocs(list(region.behaviors), ref, (b) => [b.name, b.type]);
    if (here.length > 1) fail(`${here.length} behaviors of "${region.name}" match "${ref}", use an id`);
    if (here.length) found = { scene, region, doc: here[0] };
    else for (const r of list(scene.regions)) if (r.behaviors.get(ref)) found = { scene, region: r, doc: r.behaviors.get(ref) };
  }
  if (!found) fail(`no behavior "${ref}" in region "${region.name}" or elsewhere on scene "${scene.name}"`);
  if (CODE.test(found.doc.type)) fail(`"${ref}" runs a script or macro: a toggle that could switch it on is made by hand in Foundry`);
  return `Scene.${found.scene.id}.Region.${found.region.id}.RegionBehavior.${found.doc.id}`;
}

const regionLabel = (target) => (target ? `${target.region.name || target.region.id} (${target.scene.name})` : say("(brak regionu)", "(missing region)"));
const behaviorLabel = (target) => (target?.behavior ? `${target.behavior.name || target.behavior.type} / ${regionLabel(target)}` : say("(brak zachowania)", "(missing behavior)"));

/* ---------- the types ---------- */

const MODES = { override: 0, brighten: 1, darken: 2 };
const VISIBILITY = { gamemaster: 0, observer: 1, anyone: 2 };
const PLACEMENTS = { random: "random", center: "center", relative: "relative" };
const SURFACE = { bottom: "bottom", top: "top", both: "both" };
const movementActions = () => Object.fromEntries(Object.entries(globalThis.CONFIG?.Token?.movement?.actions ?? {}).map(([k, v]) => [k, v]));
const effectDocs = (uuids) => uuids.map((u) => (typeof globalThis.fromUuidSync === "function" ? fromUuidSync(u, { strict: false }) : null));

export const SPECS = {
  teleportToken: {
    keys: ["destinations", "placement", "snap", "choice", "revealed", "dialog", "transition"],
    required: ["destinations"],
    build(ctx, input) {
      const out = {};
      if (input.destinations !== undefined) {
        const uuids = [...new Set(capped(input.destinations, "destinations (regions)").map((d) => regionUuid(ctx.scene, d)))];
        if (uuids.includes(`Scene.${ctx.scene.id}.Region.${ctx.region.id}`)) fail("a region cannot teleport to itself");
        out.destinations = uuids;
      }
      if (input.placement !== undefined) out.placement = choose(PLACEMENTS, input.placement, "placement");
      for (const k of ["snap", "choice", "revealed"]) if (input[k] !== undefined) out[k] = flag(input[k], k);
      if (input.dialog !== undefined) {
        if (!isPlain(input.dialog)) fail("dialog is {revealed, unrevealed}");
        unknownKeys(input.dialog, ["revealed", "unrevealed"], "dialog");
        out.dialog = Object.fromEntries(Object.entries(input.dialog).map(([k, v]) => [k, v === null || v === "" ? null : text(v, `dialog.${k}`)]));
      }
      if (input.transition !== undefined) {
        if (!isPlain(input.transition)) fail("transition is {type, duration}");
        unknownKeys(input.transition, ["type", "duration"], "transition");
        const known = globalThis.CONFIG?.Canvas?.sceneTransitions;
        out.transition = {};
        if (input.transition.type !== undefined) {
          const t = input.transition.type;
          if (t !== null && known && !Object.hasOwn(known, t)) fail(`transition.type is one of: ${Object.keys(known).join(", ")}`);
          out.transition.type = t;
        }
        if (input.transition.duration !== undefined) {
          const d = number(input.transition.duration, "transition.duration", 500, 10000);
          if (!Number.isInteger(d)) fail("transition.duration must be a whole number of milliseconds");
          out.transition.duration = d;
        }
      }
      return out;
    },
    defaults: { placement: "random", snap: true, choice: false, revealed: false },
    events: (s) => ["tokenMoveIn", ...(s.choice ? ["tokenExit"] : [])],
    words(s, b) {
      const targets = (s.destinations ?? []).map((u) => regionLabel(resolveUuid(u, b)));
      const how = { random: ["at a random spot", "w losowym miejscu"], center: ["in the centre", "pośrodku"], relative: ["keeping its offset", "z zachowaniem położenia względem regionu"] }[s.placement ?? "random"];
      return [
        say(`Teleportuje token do: ${targets.join(targets.length > 1 ? " lub " : "") || "(brak)"}${targets.length > 1 && !s.choice ? " (losowo jeden)" : ""}, ${how[1]}.`,
          `Teleports the token to: ${targets.join(targets.length > 1 ? " or " : "") || "(none)"}${targets.length > 1 && !s.choice ? " (one at random)" : ""}, ${how[0]}.`),
        ...(s.choice ? [say("Gracz najpierw potwierdza teleport.", "The player confirms the teleport first.")] : []),
      ];
    },
  },
  toggleBehavior: {
    keys: ["events", "enable", "disable"],
    required: ["events"],
    build(ctx, input, creating) {
      const out = {};
      if (input.events !== undefined) out.events = pick(["tokenEnter", "tokenExit", "tokenMoveIn", "tokenMoveOut", "tokenTurnStart", "tokenTurnEnd", "tokenRoundStart", "tokenRoundEnd"], input.events);
      if (!out.events?.length && creating) fail("events: say when it switches (e.g. [\"tokenEnter\"])");
      for (const k of ["enable", "disable"]) if (input[k] !== undefined) out[k] = [...new Set(strings(input[k], k).map((r) => behaviorUuid(ctx.scene, ctx.region, r)))];
      if (creating && !out.enable?.length && !out.disable?.length) fail("give enable and/or disable: the behaviors to switch");
      return out;
    },
    events: (s) => s.events ?? [],
    words(s, b) {
      const names = (l) => (l ?? []).map((u) => behaviorLabel(resolveUuid(u, b))).join(", ");
      return [
        ...(s.enable?.length ? [say(`Włącza: ${names(s.enable)}.`, `Switches on: ${names(s.enable)}.`)] : []),
        ...(s.disable?.length ? [say(`Wyłącza: ${names(s.disable)}.`, `Switches off: ${names(s.disable)}.`)] : []),
      ];
    },
  },
  adjustDarknessLevel: {
    keys: ["mode", "modifier"],
    required: ["modifier"],
    build(ctx, input) {
      const out = {};
      if (input.mode !== undefined) out.mode = choose(MODES, input.mode, "mode");
      if (input.modifier !== undefined) out.modifier = number(input.modifier, "modifier", 0, 1);
      return out;
    },
    defaults: { mode: 0, modifier: 0 },
    events: () => [],
    words(s) {
      const m = Math.round((s.modifier ?? 0) * 100);
      return [{
        0: say(`Ustawia ciemność w regionie na ${s.modifier ?? 0} (0 = jasno, 1 = ciemno).`, `Sets the darkness in the region to ${s.modifier ?? 0} (0 = bright, 1 = dark).`),
        1: say(`Rozjaśnia ciemność w regionie o ${m}%.`, `Brightens the darkness in the region by ${m}%.`),
        2: say(`Przyciemnia region o ${m}%.`, `Darkens the region by ${m}%.`),
      }[s.mode ?? 0]];
    },
  },
  changeLevel: {
    keys: ["movementActions"],
    required: ["movementActions"],
    build(ctx, input) {
      const known = movementActions();
      const out = {};
      if (input.movementActions !== undefined) {
        out.movementActions = strings(input.movementActions, "movementActions", 30);
        const bad = out.movementActions.find((a) => a === "displace" || (Object.keys(known).length && !Object.hasOwn(known, a)));
        if (bad) fail(`movement action "${bad}" is not available (known: ${Object.keys(known).filter((a) => a !== "displace").join(", ") || "-"})`);
      }
      return out;
    },
    events: () => ["tokenMoveIn", "tokenExit"],
    words: (s) => [say(`Pozwala przejść na inny poziom, którego częścią jest region, ruchem: ${(s.movementActions ?? []).join(", ") || "(brak)"}.`,
      `Lets a token move to another level this region belongs to, by: ${(s.movementActions ?? []).join(", ") || "(none)"}.`)],
  },
  displayScrollingText: {
    keys: ["events", "text", "color", "visibility", "once"],
    required: ["events", "text"],
    build(ctx, input, creating) {
      const out = {};
      if (input.events !== undefined) out.events = pick(["tokenAnimateIn", "tokenAnimateOut", "tokenTurnStart", "tokenTurnEnd", "tokenRoundStart", "tokenRoundEnd"], input.events);
      if (creating && !out.events?.length) fail("events: say when the text shows (e.g. [\"tokenAnimateIn\"])");
      if (input.text !== undefined) out.text = text(input.text, "text");
      if (creating && !out.text?.trim()) fail("text: what to show above the token");
      if (input.color !== undefined) out.color = typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : fail("color must be like \"#aabbcc\"");
      if (input.visibility !== undefined) out.visibility = choose(VISIBILITY, input.visibility, "visibility");
      if (input.once !== undefined) out.once = flag(input.once, "once");
      return out;
    },
    defaults: { color: "#ffffff", visibility: 2, once: false },
    events: (s) => s.events ?? [],
    words: (s) => [say(`Pokazuje nad tokenem napis „${s.text ?? ""}” (${{ 0: "widzi go tylko MG", 1: "widzą go MG i obserwatorzy tokenu", 2: "widzą go wszyscy" }[s.visibility ?? 2]})${s.once ? ", tylko raz" : ""}.`,
      `Shows the text "${s.text ?? ""}" above the token (${{ 0: "only the Gamemaster sees it", 1: "the Gamemaster and observers of the token see it", 2: "everyone sees it" }[s.visibility ?? 2]})${s.once ? ", only once" : ""}.`)],
  },
  modifyMovementCost: {
    keys: ["difficulties"],
    required: ["difficulties"],
    build(ctx, input) {
      const out = {};
      if (input.difficulties !== undefined) {
        if (!isPlain(input.difficulties) || !Object.keys(input.difficulties).length) fail("difficulties is {movementAction: multiplier}, e.g. {\"walk\": 2}");
        const known = Object.entries(movementActions()).filter(([, c]) => c.terrainAction === undefined && c.deriveTerrainDifficulty === undefined).map(([k]) => k);
        out.difficulties = {};
        for (const [action, v] of Object.entries(input.difficulties)) {
          if (known.length && !known.includes(action)) fail(`movement action "${action}" has no own cost (known: ${known.join(", ")})`);
          if (v !== null) {
            number(v, `difficulties.${action}`, 0, 5);
            if (Math.round(v * 4) !== v * 4) fail(`difficulties.${action} goes in steps of 0.25`);
          }
          out.difficulties[action] = v;
        }
      }
      return out;
    },
    events: () => [],
    words: (s) => {
      const costs = Object.entries(s.difficulties ?? {}).filter(([, v]) => v !== 1).map(([a, v]) => `${a} ×${v ?? "-"}`);
      return [say(`Zmienia koszt ruchu w regionie: ${costs.join(", ") || "bez zmian"}.`, `Changes the movement cost in the region: ${costs.join(", ") || "no change"}.`)];
    },
  },
  suppressWeather: {
    keys: [], required: [], build: () => ({}), events: () => [],
    words: () => [say("Wyłącza efekty pogody wewnątrz regionu.", "Switches off weather effects inside the region.")],
  },
  pauseGame: {
    keys: ["once"], required: [],
    build: (ctx, input) => (input.once === undefined ? {} : { once: flag(input.once, "once") }),
    defaults: { once: false },
    events: () => ["tokenMoveIn"],
    words: (s) => [say(`Pauzuje grę, gdy gracz wprowadzi token do regionu${s.once ? " (tylko raz)" : ""}.`, `Pauses the game when a player moves a token into the region${s.once ? " (only once)" : ""}.`)],
  },
  applyActiveEffect: {
    keys: ["effects"], required: ["effects"],
    build(ctx, input) {
      const out = {};
      if (input.effects !== undefined) {
        out.effects = strings(input.effects, "effects", 20);
        effectDocs(out.effects).forEach((doc, i) => { if (!doc) fail(`no active effect "${out.effects[i]}": give uuids of effects of world actors or items`); });
      }
      return out;
    },
    events: () => ["tokenEnter", "tokenExit"],
    words: (s) => {
      const names = effectDocs(s.effects ?? []).map((d, i) => d?.name ?? s.effects[i]).join(", ");
      return [say(`Token w regionie dostaje efekty: ${names || "(brak)"}.`, `A token in the region gets the effects: ${names || "(none)"}.`)];
    },
  },
  defineSurface: {
    keys: ["placement", "light", "move", "sight", "sound", "occlusion", "exposure", "culling"], required: [],
    build(ctx, input) {
      const out = {};
      if (input.placement !== undefined) out.placement = choose(SURFACE, input.placement, "placement");
      for (const k of ["light", "move", "sight", "sound", "occlusion", "exposure", "culling"]) if (input[k] !== undefined) out[k] = flag(input[k], k);
      return out;
    },
    defaults: { placement: "bottom", light: true, move: true, sight: true, sound: true, occlusion: true, exposure: false, culling: false },
    events: () => [],
    words: (s) => {
      const on = ["light", "move", "sight", "sound"].filter((k) => s[k] !== false).map((k) => ({ light: say("światło", "light"), move: say("ruch", "movement"), sight: say("wzrok", "sight"), sound: say("dźwięk", "sound") }[k]));
      return [say(`Powierzchnia (${{ bottom: "dolna", top: "górna", both: "obie" }[s.placement ?? "bottom"]}) ogranicza: ${on.join(", ") || "nic"}.`,
        `A surface (${s.placement ?? "bottom"}) that restricts: ${on.join(", ") || "nothing"}.`)];
    },
  },
};
export const TYPE_LIST = Object.keys(SPECS);

export function specOf(type) {
  if (CODE.test(type)) fail(`"${type}" runs code: behaviors that run a script or macro are made, changed and deleted by hand in Foundry`);
  return Object.hasOwn(SPECS, type) ? SPECS[type] : fail(`type is one of: ${TYPE_LIST.join(", ")}`);
}

/** The stored data of a behavior as it counts: defaults under what was set. */
const effective = (spec, system) => ({ ...spec.defaults, ...system });
export const eventsOf = (spec, system) => {
  const events = spec.events(effective(spec, system));
  return events.length ? events.map(eventWord) : [WHILE_INSIDE()];
};
export const wordsOf = (type, system, behavior) => SPECS[type].words(effective(SPECS[type], system), behavior);

