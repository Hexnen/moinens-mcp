// Region behaviors (teleport, traps, darkness, movement cost...) and the shapes of a region, in the
// Gamemaster's browser. Same contract as placeables.mjs: reads[kind](data, ctx), writes[kind](data, ctx) ->
// { result, undo }. Every kind starts with "scene_", so the "scenes" area switch applies.
//
// Safeguards:
// - only the types listed in SPECS are written. executeScript and executeMacro run code: they are never
//   created, changed, switched on or deleted from here, and a toggleBehavior may not point at one;
// - a teleport leads only to a region that exists (this scene or another world scene);
// - the Gamemaster confirms every change, in words: which region, what sets it off, what it does.
import * as view from "./dialog-view.mjs";
import { MAX_BULK } from "./guard.mjs";
import { matchDocs } from "./match.mjs";
import { findObject, findScene, onStage, regionShape, viewers } from "./placeables.mjs";
import { nest } from "./token-fields.mjs";

export const reads = {};
export const writes = {};

export const CODE = /^execute(Script|Macro)$/;
const say = (pl, en) => (game.i18n.lang === "pl" ? pl : en);
const fail = (why) => { throw new Error(why); };
const list = (collection) => [...(collection?.contents ?? collection?.values?.() ?? collection ?? [])];
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (v) => (Array.isArray(v) ? v.map(norm).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : v instanceof Set ? norm([...v])
  : isPlain(v) ? Object.fromEntries(Object.keys(v).filter((k) => k !== "_stats").sort().map((k) => [k, norm(v[k])])) : v);
const json = (v) => JSON.stringify(norm(v ?? null));
const equal = (a, b) => json(a) === json(b);
const get = (source, path) => path.split(".").reduce((node, k) => node?.[k], source);
const sourceOf = (doc) => doc._source ?? doc.toObject();
const capped = (items, what) => {
  if (!Array.isArray(items) || !items.length) fail(`give ${what}`);
  if (items.length > MAX_BULK) fail(`at most ${MAX_BULK} items in one request`);
  return items;
};

/* ---------- plain checks ---------- */

const bool = (v, what) => (typeof v === "boolean" ? v : fail(`${what} must be true or false`));
const word = (v, what) => (typeof v === "string" ? v : fail(`${what} must be text`));
const num = (v, what, min = -Infinity, max = Infinity) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v
  : fail(`${what} must be a number${min > -Infinity ? ` from ${min}` : ""}${max < Infinity ? ` to ${max}` : ""}`));
const choose = (table, v, what) => (Object.hasOwn(table, v) ? table[v] : fail(`${what} is one of: ${Object.keys(table).join(", ")}`));
const strings = (v, what, max = 20) => {
  if (!Array.isArray(v) || v.length > max || !v.every((x) => typeof x === "string" && x.trim())) fail(`${what} is a list of up to ${max} texts`);
  return [...new Set(v)];
};
const unknownKeys = (input, known, what) => {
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
const named = (table, value) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? value;
const movementActions = () => Object.fromEntries(Object.entries(globalThis.CONFIG?.Token?.movement?.actions ?? {}).map(([k, v]) => [k, v]));
const effectDocs = (uuids) => uuids.map((u) => (typeof globalThis.fromUuidSync === "function" ? fromUuidSync(u, { strict: false }) : null));

const SPECS = {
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
      for (const k of ["snap", "choice", "revealed"]) if (input[k] !== undefined) out[k] = bool(input[k], k);
      if (input.dialog !== undefined) {
        if (!isPlain(input.dialog)) fail("dialog is {revealed, unrevealed}");
        unknownKeys(input.dialog, ["revealed", "unrevealed"], "dialog");
        out.dialog = Object.fromEntries(Object.entries(input.dialog).map(([k, v]) => [k, v === null || v === "" ? null : word(v, `dialog.${k}`)]));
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
          const d = num(input.transition.duration, "transition.duration", 500, 10000);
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
      if (input.modifier !== undefined) out.modifier = num(input.modifier, "modifier", 0, 1);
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
      if (input.text !== undefined) out.text = word(input.text, "text");
      if (creating && !out.text?.trim()) fail("text: what to show above the token");
      if (input.color !== undefined) out.color = typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : fail("color must be like \"#aabbcc\"");
      if (input.visibility !== undefined) out.visibility = choose(VISIBILITY, input.visibility, "visibility");
      if (input.once !== undefined) out.once = bool(input.once, "once");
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
            num(v, `difficulties.${action}`, 0, 5);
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
    build: (ctx, input) => (input.once === undefined ? {} : { once: bool(input.once, "once") }),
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
      for (const k of ["light", "move", "sight", "sound", "occlusion", "exposure", "culling"]) if (input[k] !== undefined) out[k] = bool(input[k], k);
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
const TYPE_LIST = Object.keys(SPECS);

function specOf(type) {
  if (CODE.test(type)) fail(`"${type}" runs code: behaviors that run a script or macro are made, changed and deleted by hand in Foundry`);
  return Object.hasOwn(SPECS, type) ? SPECS[type] : fail(`type is one of: ${TYPE_LIST.join(", ")}`);
}

/** The stored data of a behavior as it counts: defaults under what was set. */
const effective = (spec, system) => ({ ...spec.defaults, ...system });
const eventsOf = (spec, system) => {
  const events = spec.events(effective(spec, system));
  return events.length ? events.map(eventWord) : [WHILE_INSIDE()];
};
const wordsOf = (type, system, behavior) => SPECS[type].words(effective(SPECS[type], system), behavior);

/* ---------- finding ---------- */

function findBehavior(region, ref) {
  if (typeof ref !== "string" || !ref.trim()) fail("give the behavior by id, name or type");
  const hits = matchDocs(list(region.behaviors), ref, (b) => [b.name, b.type]);
  if (hits.length === 1) return hits[0];
  if (!hits.length) fail(`no behavior "${ref}" in region "${region.name}"`);
  return fail(`${hits.length} behaviors match "${ref}", use an id: ${hits.slice(0, 15).map((b) => `${b.name || b.type} [${b.id}]`).join("; ")}`);
}

const head = (scene, region) => ({ scene: scene.name, sceneId: scene.id, region: region.name, regionId: region.id });
const storedBehavior = (b) => { const { _stats, ...data } = b.toObject(); return data; };
const regionState = (scene, region) => json([!!scene.active, viewers(scene).length > 0, !!region.hidden, list(region.behaviors).map(storedBehavior), region.shapes?.map?.((s) => s.toObject?.() ?? s)]);

/* ---------- asking the Gamemaster ---------- */

const reasons = (scene, region, extra = []) => [
  say("Zachowania regionów zmieniają przebieg gry (teleporty, pułapki, ciemność, koszt ruchu).", "Region behaviors change how the game plays (teleports, traps, darkness, movement cost)."),
  ...(onStage(scene) && !region.hidden ? [scene.active ? say("To jest aktywna scena, a region jest widoczny: gracze odczują zmianę od razu.", "This is the active scene and the region is shown: players feel the change at once.")
    : say("Gracze oglądają tę scenę, a region jest widoczny.", "Players are viewing this scene and the region is shown.")] : []),
  ...(region.hidden ? [say("Region jest ukryty, więc jego zachowania są nieaktywne, dopóki go nie odkryjesz.", "The region is hidden, so its behaviors are inactive until it is revealed.")] : []),
  ...extra,
];

async function approve(ctx, scene, region, title, why, rows, state, meta = {}) {
  const before = json(state());
  const items = [...why.map((r) => view.note(r)), ...rows()];
  if (!await ctx.confirm(`${title}: ${region.name || region.id} (${scene.name})`, items, undefined, { players: onStage(scene) && !region.hidden, ...meta })) fail("the change was not confirmed by the Gamemaster");
  ctx.inTime();
  if (json(state()) !== before) fail("the region changed while the dialog was open, nothing was changed");
}

/** One behavior in the window: where, what sets it off, what it does. */
function block(kind, scene, region, { type, name, system, disabled, id, behavior }, changes = []) {
  const spec = SPECS[type];
  const shown = system ?? {};
  return view.group({
    kind, type: "RegionBehavior", name: name || spec.label || type,
    badge: kind === "delete" ? say("Usunięcie", "Deletion") : undefined,
    rows: [
      view.field(say("Region", "Region"), `${region.name || region.id} (${scene.name})`),
      view.field(say("Typ", "Type"), type),
      view.field(say("Kiedy", "When"), eventsOf(spec, shown).join("; ")),
      view.field(say("Efekt", "Effect"), wordsOf(type, shown, behavior).join(" ")),
      view.field(say("Stan", "State"), disabled ? say("wyłączone", "disabled") : say("włączone", "enabled")),
      ...changes.map((c) => view.change(c.path === "disabled" ? say("Włączone", "Enabled") : view.fieldLabel(c.path === "name" ? "name" : `system.${c.path}`, "RegionBehavior", type),
        c.path === "disabled" ? !c.before : c.before, c.path === "disabled" ? !c.after : c.after)),
    ],
    tech: id ? [id] : [],
  });
}

/* ---------- reading ---------- */

function rowOf(scene, region, b) {
  const s = sourceOf(b);
  const code = CODE.test(s.type);
  return {
    id: b.id, ...(s.name ? { name: s.name } : {}), type: s.type, enabled: !s.disabled,
    ...(code ? { runsCode: true, note: "runs a script or macro: it cannot be changed from here" } : {
      when: SPECS[s.type] ? eventsOf(SPECS[s.type], s.system) : undefined,
      effect: SPECS[s.type] ? wordsOf(s.type, s.system, b) : undefined,
      settings: s.system,
    }),
  };
}

reads.scene_behavior_list = (data) => {
  const scene = findScene(data.scene);
  const regions = data.region ? [findObject(scene, "region", data.region)] : list(scene.regions);
  const out = regions.map((r) => ({
    id: r.id, name: r.name, ...(r.hidden ? { hidden: true } : {}),
    ...(r.attachment?.token ? { attachedToken: r.attachment.token.id ?? r.attachment.token } : {}),
    shapes: list(r.shapes).map((s, index) => ({ index, ...(s.toObject?.() ?? s) })),
    behaviors: list(r.behaviors).map((b) => rowOf(scene, r, b)),
  })).filter((r) => data.region || r.behaviors.length || data.all);
  return { scene: scene.name, sceneId: scene.id, types: TYPE_LIST, regions: out };
};

/* ---------- creating ---------- */

function build(ctx, input, creating) {
  if (!isPlain(input)) fail("every behavior is {type, ...keys}");
  const { type, name, disabled, ref: _ref, ...rest } = input;
  const spec = specOf(type);
  unknownKeys(rest, spec.keys, type);
  const system = spec.build(ctx, rest, creating);
  if (creating) for (const k of spec.required) if (system[k] === undefined) fail(`${type} needs ${k}`);
  return {
    type, system,
    ...(name !== undefined ? { name: word(name, "name") } : {}),
    ...(disabled !== undefined ? { disabled: bool(disabled, "disabled") } : {}),
  };
}

function checkDocument(region, data) {
  const cls = getDocumentClass("RegionBehavior");
  new cls(structuredClone(data), { parent: region, strict: true });
}

async function addBehaviors(data, ctx) {
  const scene = findScene(data.scene);
  const region = findObject(scene, "region", data.region);
  const planned = capped(data.behaviors, "the behaviors to add").map((input, i) => {
    try {
      const p = build({ scene, region }, input, true);
      const full = { type: p.type, name: p.name ?? "", system: p.system, disabled: !!p.disabled };
      checkDocument(region, full);
      return { ...full, blank: p };
    } catch (e) {
      return fail(`behavior ${i + 1}: ${e.message}`);
    }
  });
  const why = reasons(scene, region);
  const rows = () => planned.map((p) => block("new", scene, region, p));
  if (data.dryRun) {
    return { ...head(scene, region), add: planned.map((p) => ({ type: p.type, name: p.name, enabled: !p.disabled, when: eventsOf(SPECS[p.type], p.system), effect: wordsOf(p.type, p.system) })), gamemasterConfirms: why, gamemasterAsked: true };
  }
  await approve(ctx, scene, region, say("Claude chce dodać zachowania regionu", "Claude wants to add region behaviors"), why, rows, () => regionState(scene, region), { undo: true });
  const made = await region.createEmbeddedDocuments("RegionBehavior", planned.map(({ type, name, system, disabled }) => ({ type, name, system, disabled })));
  if (!made?.length) fail("Foundry, the system or a module refused, nothing was added");
  return {
    result: { ...head(scene, region), added: made.map((b) => rowOf(scene, region, b)), ...(made.length < planned.length ? { warning: `${planned.length - made.length} were not added` } : {}) },
    undo: { kind: "scene_behavior_remove", scene: scene.id, region: region.id, ids: made.map((b) => b.id), expect: Object.fromEntries(made.map((b) => [b.id, storedBehavior(b)])), confirm: true },
  };
}

/* ---------- changing ---------- */

const flatten = (system) => {
  const out = {};
  for (const [k, v] of Object.entries(system)) {
    if (isPlain(v)) for (const [sub, x] of Object.entries(v)) out[`${k}.${sub}`] = x;
    else out[k] = v;
  }
  return out;
};

/** What differs: [{path, before, after}] for system keys (path without "system.") plus name and disabled. */
function diffOf(b, wanted) {
  const source = sourceOf(b);
  const out = [];
  for (const k of ["name", "disabled"]) if (wanted[k] !== undefined && !equal(source[k], wanted[k])) out.push({ path: k, before: source[k] ?? null, after: wanted[k] });
  for (const [path, after] of Object.entries(flatten(wanted.system ?? {}))) {
    const before = get(source.system, path) ?? null;
    if (!equal(before, after)) out.push({ path, before, after });
  }
  return out;
}

const updateData = (id, changes) => {
  const flat = {};
  for (const c of changes) flat[["name", "disabled"].includes(c.path) ? c.path : `system.${c.path}`] = c.after;
  return { _id: id, ...nest(flat) };
};

async function changeBehaviors(ctx, scene, region, wanted, { dryRun, undo = true, title }) {
  const planned = [];
  for (const { doc, input } of wanted) {
    const p = input;
    const changes = diffOf(doc, p);
    if (!changes.length) continue;
    const merged = { type: doc.type, name: p.name ?? doc.name, disabled: p.disabled ?? doc.disabled, system: { ...sourceOf(doc).system, ...Object.fromEntries(Object.entries(p.system ?? {}).map(([k, v]) => [k, isPlain(v) ? { ...sourceOf(doc).system?.[k], ...v } : v])) } };
    checkDocument(region, merged);
    planned.push({ doc, changes, merged });
  }
  const why = reasons(scene, region);
  if (dryRun) {
    return { ...head(scene, region), changes: planned.map((p) => ({ id: p.doc.id, type: p.doc.type, values: p.changes, effect: wordsOf(p.doc.type, p.merged.system, p.doc), when: eventsOf(SPECS[p.doc.type], p.merged.system) })), gamemasterConfirms: why, gamemasterAsked: planned.length > 0 };
  }
  if (!planned.length) return { result: { ...head(scene, region), note: "nothing needed to change" }, undo: null };
  const rows = () => planned.map((p) => block("edit", scene, region, { ...p.merged, id: p.doc.id, behavior: p.doc }, p.changes));
  await approve(ctx, scene, region, title ?? say("Claude chce zmienić zachowania regionu", "Claude wants to change region behaviors"), why, rows, () => regionState(scene, region), { undo: true });
  await region.updateEmbeddedDocuments("RegionBehavior", planned.map((p) => updateData(p.doc.id, p.changes)));
  const done = planned.map((p) => {
    const now = region.behaviors.get(p.doc.id);
    const changes = p.changes.map((c) => ({ ...c, asked: c.after, after: get(c.path === "name" || c.path === "disabled" ? sourceOf(now) : sourceOf(now).system, c.path) ?? null })).filter((c) => !equal(c.before, c.after));
    return { id: p.doc.id, type: p.doc.type, changes };
  }).filter((d) => d.changes.length);
  if (!done.length) fail("Foundry, the system or a module refused the change, nothing was changed");
  return {
    result: { ...head(scene, region), changed: done.map((d) => ({ id: d.id, type: d.type, changes: Object.fromEntries(d.changes.map((c) => [c.path, { before: c.before, after: c.after }])) })) },
    undo: undo ? {
      kind: "scene_behavior_revert", scene: scene.id, region: region.id, confirm: true,
      changes: done.map((d) => ({ id: d.id, data: Object.fromEntries(d.changes.map((c) => [c.path, c.before])), expect: Object.fromEntries(d.changes.map((c) => [c.path, c.after])) })),
    } : null,
  };
}

const refuseCode = (b) => { if (CODE.test(b.type)) fail(`"${b.name || b.type}" runs a script or macro: it is not changed from here, only by hand in Foundry`); };

async function updateBehaviors(data, ctx) {
  const scene = findScene(data.scene);
  const region = findObject(scene, "region", data.region);
  const taken = new Set();
  const wanted = capped(data.updates, "the changes").map((input, i) => {
    try {
      const doc = findBehavior(region, input.ref);
      refuseCode(doc);
      if (taken.has(doc.id)) fail(`behavior "${input.ref}" is given twice`);
      taken.add(doc.id);
      const { ref: _ref, type, ...rest } = input;
      if (type !== undefined && type !== doc.type) fail("the type of a behavior cannot change: delete it and add another");
      return { doc, input: build({ scene, region }, { type: doc.type, ...rest }, false) };
    } catch (e) {
      return fail(`change ${i + 1}: ${e.message}`);
    }
  });
  return changeBehaviors(ctx, scene, region, wanted, { dryRun: data.dryRun });
}

async function enableBehaviors(data, ctx) {
  const scene = findScene(data.scene);
  const region = findObject(scene, "region", data.region);
  if (typeof data.enabled !== "boolean") fail("enabled must be true or false");
  const docs = data.all ? list(region.behaviors) : [...new Set(capped(data.behaviors, "behaviors (ids, names or types) or all: true").map((r) => findBehavior(region, r)))];
  if (!docs.length) fail(`region "${region.name}" has no behaviors`);
  docs.forEach(refuseCode);
  return changeBehaviors(ctx, scene, region, docs.map((doc) => ({ doc, input: { disabled: !data.enabled } })), {
    dryRun: data.dryRun, title: data.enabled ? say("Claude chce włączyć zachowania regionu", "Claude wants to switch region behaviors on") : say("Claude chce wyłączyć zachowania regionu", "Claude wants to switch region behaviors off"),
  });
}

/* ---------- deleting ---------- */

async function removeBehaviors(ctx, scene, region, docs, { dryRun, undo = true, title }) {
  docs.forEach(refuseCode);
  const why = reasons(scene, region, [say("Usuwanie zachowań regionu.", "Region behaviors are deleted.")]);
  if (dryRun) return { ...head(scene, region), remove: docs.map((b) => ({ id: b.id, type: b.type, name: b.name })), gamemasterConfirms: why, gamemasterAsked: true };
  if (!docs.length) return { result: { ...head(scene, region), note: "nothing to remove" }, undo: null };
  const rows = () => docs.map((b) => block("delete", scene, region, { type: b.type, name: b.name, system: sourceOf(b).system, disabled: b.disabled, id: b.id, behavior: b }));
  await approve(ctx, scene, region, title ?? say("Claude chce usunąć zachowania regionu", "Claude wants to delete region behaviors"), why, rows, () => regionState(scene, region), { danger: true, undo: true });
  const kept = docs.map(storedBehavior);
  await region.deleteEmbeddedDocuments("RegionBehavior", docs.map((b) => b.id));
  const gone = kept.filter((d) => !region.behaviors.get(d._id));
  if (!gone.length) fail("Foundry, the system or a module refused, nothing was deleted");
  return {
    result: { ...head(scene, region), removed: gone.map((d) => ({ id: d._id, type: d.type, ...(d.name ? { name: d.name } : {}) })) },
    undo: undo ? { kind: "scene_behavior_restore", scene: scene.id, region: region.id, documents: gone, confirm: true } : null,
  };
}

async function deleteBehaviors(data, ctx) {
  const scene = findScene(data.scene);
  const region = findObject(scene, "region", data.region);
  const docs = [...new Set(capped(data.behaviors, "the behaviors to delete").map((r) => findBehavior(region, r)))];
  return removeBehaviors(ctx, scene, region, docs, { dryRun: data.dryRun });
}

/* ---------- undo ---------- */

async function undoAdd(data, ctx) {
  const scene = findScene(data.scene);
  const region = scene.regions.get(data.region) ?? fail("not undone, the region is gone");
  const docs = data.ids.map((id) => region.behaviors.get(id)).filter(Boolean);
  if (!data.force && docs.some((d) => !equal(storedBehavior(d), data.expect[d.id]))) fail("not undone, something was changed since it was added. Pass force: true to delete it anyway.");
  return removeBehaviors(ctx, scene, region, docs, { dryRun: data.dryRun, undo: false, title: say("Cofnięcie: usunięcie dodanych zachowań", "Undo: delete the added behaviors") });
}

async function undoChange(data, ctx) {
  const scene = findScene(data.scene);
  const region = scene.regions.get(data.region) ?? fail("not undone, the region is gone");
  const wanted = [];
  for (const c of data.changes) {
    const doc = region.behaviors.get(c.id);
    if (!doc) continue;
    const now = (path) => get(["name", "disabled"].includes(path) ? sourceOf(doc) : sourceOf(doc).system, path) ?? null;
    if (!data.force && Object.entries(c.expect).some(([path, value]) => !equal(now(path), value) && !equal(now(path), c.data[path]))) fail("not undone, somebody changed it since. Pass force: true to overwrite.");
    const system = nest(Object.fromEntries(Object.entries(c.data).filter(([p]) => !["name", "disabled"].includes(p))));
    wanted.push({ doc, input: { ...(c.data.name !== undefined ? { name: c.data.name ?? "" } : {}), ...(c.data.disabled !== undefined ? { disabled: c.data.disabled } : {}), system } });
  }
  return changeBehaviors(ctx, scene, region, wanted, { dryRun: data.dryRun, undo: false, title: say("Cofnięcie zmiany zachowań regionu", "Undo: change region behaviors back") });
}

async function undoDelete(data, ctx) {
  const scene = findScene(data.scene);
  const region = scene.regions.get(data.region) ?? fail("not undone, the region is gone");
  const missing = data.documents.filter((d) => !region.behaviors.get(d._id));
  missing.forEach(refuseCode);
  const why = reasons(scene, region);
  if (data.dryRun) return { ...head(scene, region), restore: missing.map((d) => d.name || d.type), gamemasterConfirms: why };
  if (!missing.length) return { result: { ...head(scene, region), note: "nothing to restore" }, undo: null };
  await approve(ctx, scene, region, say("Cofnięcie: przywrócenie zachowań regionu", "Undo: restore region behaviors"), why,
    () => missing.map((d) => block("new", scene, region, { type: d.type, name: d.name, system: d.system, disabled: d.disabled, id: d._id })), () => regionState(scene, region));
  await region.createEmbeddedDocuments("RegionBehavior", structuredClone(missing), { keepId: true });
  const restored = missing.filter((d) => region.behaviors.get(d._id)).length;
  if (!restored) fail("Foundry, the system or a module refused, nothing was restored");
  return { result: { ...head(scene, region), restored }, undo: null };
}

/* ---------- shapes of a region ---------- */

const SHAPE_KEYS = ["shape", "square", "x", "y", "size", "width", "height", "radius", "angle", "length", "rotation", "points", "hole"];

const shapeWords = (s) => `${s.hole ? say("dziura: ", "hole: ") : ""}${s.type}`;

function attachId(scene, ref) {
  if (ref === null) return null;
  const tokens = list(scene.tokens);
  const hits = matchDocs(tokens, ref);
  if (hits.length === 1) return hits[0];
  return fail(hits.length ? `${hits.length} tokens match "${ref}", use an id` : `no token "${ref}" on scene "${scene.name}"`);
}

/** Set or add the shapes of a region (several, with holes) and attach it to a token or detach it. */
async function shapes(data, ctx) {
  const scene = findScene(data.scene);
  const region = findObject(scene, "region", data.region);
  if (list(region.behaviors).some((b) => CODE.test(b.type))) fail(`region "${region.name}" runs a script or macro: change it by hand in Foundry`);
  const mode = data.mode ?? "set";
  if (!["set", "add"].includes(mode)) fail("mode is set (replace all shapes) or add");
  if (data.shapes === undefined && data.attach === undefined) fail("give shapes and/or attach");
  const current = sourceOf(region);
  const out = {};
  if (data.shapes !== undefined) {
    const made = capped(data.shapes, "the shapes").map((input, i) => {
      try {
        if (!isPlain(input)) fail("a shape is {shape, ...geometry}");
        unknownKeys(input, SHAPE_KEYS, "a region shape");
        const { hole, ...geometry } = input;
        const shape = regionShape(scene, geometry, null);
        return { ...shape, ...(hole !== undefined ? { hole: bool(hole, "hole") } : {}) };
      } catch (e) {
        return fail(`shape ${i + 1}: ${e.message}`);
      }
    });
    const all = mode === "add" ? [...current.shapes, ...made] : made;
    if (all.length > 50) fail("at most 50 shapes in a region");
    if (all.every((s) => s.hole)) fail("a region of holes only covers nothing: add a shape that is not a hole");
    out.shapes = all;
  }
  let token;
  if (data.attach !== undefined) {
    token = attachId(scene, data.attach);
    out.attachment = { token: token ? token.id : null };
  }
  const changed = Object.keys(out).filter((k) => !equal(current[k], out[k]));
  const active = list(region.behaviors).filter((b) => !b.disabled).map((b) => b.type);
  const why = [
    ...(onStage(scene) && !region.hidden ? [say("Gracze zobaczą zmianę regionu od razu.", "Players will see the change of the region at once.")] : []),
    ...(active.length ? [say(`Region ma aktywne zachowania (${active.join(", ")}): zmiana kształtu zmienia, kogo obejmują.`, `The region has active behaviors (${active.join(", ")}): a new shape changes whom they reach.`)] : []),
    ...(token ? [say(`Region będzie podążał za tokenem „${token.name}”.`, `The region will follow the token "${token.name}".`)] : []),
    ...(out.attachment && !token ? [say("Region przestanie podążać za tokenem.", "The region stops following its token.")] : []),
  ];
  const summary = {
    ...head(scene, region), ...(out.shapes ? { shapes: out.shapes.map(shapeWords) } : {}),
    ...(out.attachment ? { attachedToken: token ? { id: token.id, name: token.name } : null } : {}),
  };
  if (data.dryRun) return { ...summary, gamemasterConfirms: why, gamemasterAsked: why.length > 0 };
  if (!changed.length) return { result: { ...summary, note: "nothing needed to change" }, undo: null };
  if (why.length) {
    await approve(ctx, scene, region, say("Claude chce zmienić kształt regionu", "Claude wants to change a region"), why,
      () => [view.group({ kind: "edit", type: "Region", name: region.name || region.id, rows: [
        ...(out.shapes ? [view.change(say("Kształty", "Shapes"), current.shapes.map(shapeWords).join(", "), out.shapes.map(shapeWords).join(", "))] : []),
        ...(out.attachment ? [view.change(say("Przypięty token", "Attached token"), current.attachment?.token ?? null, token ? token.name : null)] : []),
      ] })], () => regionState(scene, region), { undo: true });
  } else ctx.inTime();
  const before = Object.fromEntries(changed.map((k) => [k, structuredClone(current[k])]));
  await scene.updateEmbeddedDocuments("Region", [{ _id: region.id, ...Object.fromEntries(changed.map((k) => [k, out[k]])) }]);
  return {
    result: summary,
    undo: { kind: "scene_region_revert", scene: scene.id, region: region.id, before, expect: Object.fromEntries(changed.map((k) => [k, structuredClone(out[k])])), confirm: true },
  };
}

async function undoShapes(data, ctx) {
  const scene = findScene(data.scene);
  const region = scene.regions.get(data.region) ?? fail("not undone, the region is gone");
  const current = sourceOf(region);
  if (!data.force && Object.entries(data.expect).some(([k, v]) => !equal(current[k], v) && !equal(current[k], data.before[k]))) fail("not undone, somebody changed it since. Pass force: true to overwrite.");
  if (list(region.behaviors).some((b) => CODE.test(b.type))) fail(`region "${region.name}" runs a script or macro: change it by hand in Foundry`);
  const why = [say("Region wraca do poprzedniego kształtu.", "The region goes back to its former shape.")];
  if (data.dryRun) return { ...head(scene, region), gamemasterConfirms: why };
  await approve(ctx, scene, region, say("Cofnięcie zmiany regionu", "Undo: change the region back"), why,
    () => [view.line(Object.keys(data.before).join(", "))], () => regionState(scene, region));
  await scene.updateEmbeddedDocuments("Region", [{ _id: region.id, ...structuredClone(data.before) }]);
  return { result: head(scene, region), undo: null };
}

Object.assign(writes, {
  scene_behavior_add: addBehaviors,
  scene_behavior_update: updateBehaviors,
  scene_behavior_enable: enableBehaviors,
  scene_behavior_delete: deleteBehaviors,
  scene_behavior_remove: undoAdd,
  scene_behavior_revert: undoChange,
  scene_behavior_restore: undoDelete,
  scene_region_shapes: shapes,
  scene_region_revert: undoShapes,
});

export { TYPE_LIST as BEHAVIOR_TYPES, SHAPE_KEYS };
