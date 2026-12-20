// What is on an Invincible character sheet besides the rolls (for sheet_rolls): powers with boosts and limits,
// gear, talents, drawbacks, effects, conditions, critical injuries, health and resolve. Reads only.

const list = (collection) => [...(collection?.contents ?? collection ?? [])];

// Rules (a power's levels) live only in descriptions: cut late, later still where the system applies nothing
const LIMIT = { power: 1500, manual: 3000, injury: 1000, item: 400 };

const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", times: "×", hellip: "…" };

/** A description as short plain text. */
export function plain(html, limit = LIMIT.item) {
  const text = String(html ?? "")
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
    .replace(/<\/(p|li|h\d|tr|div)>|<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&(\w+);/g, (all, name) => ENTITIES[name] ?? all)
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return undefined;
  return text.length > limit ? `${text.slice(0, limit)}… [cut: read the item for the rest]` : text;
}

const compact = (object) => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false && !(Array.isArray(v) && !v.length)));

const changesOf = (effect) => list(effect.changes ?? effect.system?.changes).map((c) => `${c.key} ${c.value}`);
const working = (item) => list(item.effects).some((e) => !e.disabled && (changesOf(e).length || e.statuses?.size));
const automationsOf = (item) => Object.values(item.system?.automations ?? {});

function effectsOf(actor) {
  if (typeof actor.allApplicableEffects === "function") return [...actor.allApplicableEffects()];
  return [...list(actor.effects), ...list(actor.items).flatMap((i) => list(i.effects).filter((e) => e.transfer !== false))];
}

function effectEntry(actor, effect) {
  const from = effect.parent && effect.parent !== actor ? effect.parent.name : undefined;
  return compact({
    name: effect.name, from: from === effect.name ? undefined : from,
    state: effect.disabled ? "inactive (not applied)" : "active",
    changes: changesOf(effect), statuses: [...(effect.statuses ?? [])],
    description: plain(effect.description),
  });
}

/** health / resolve as the sheet computes them, and what to watch. */
export function vitals(actor) {
  const out = {};
  const warnings = [];
  for (const key of ["health", "resolve"]) {
    const d = actor.system.derived?.[key];
    if (!d) continue;
    out[key] = { value: d.value, max: d.max };
    if (!(d.max > 0)) continue;
    if (d.value <= 0) warnings.push(`${key} is 0 of ${d.max}: the character is broken`);
    else if (d.value < d.max) warnings.push(`${key} is below maximum: ${d.value} of ${d.max}`);
  }
  return { ...out, ...(warnings.length ? { warnings } : {}) };
}

/** Everything else. rolls: [{ id, item }] of the item rolls sheet_rolls lists. */
export function sheetInfo(actor, rolls) {
  const items = list(actor.items);
  const of = (...types) => items.filter((i) => types.includes(i.type));
  const rollsOf = (item) => rolls.filter((r) => r.item === item).map((r) => r.id);

  const simple = (item, limit = LIMIT.item) => {
    const ids = rollsOf(item);
    const nothing = !ids.length && !working(item);
    return compact({ name: item.name, description: plain(item.system.description, limit), rolls: ids, systemAppliesNothing: nothing });
  };

  const powers = of("power").map((power) => {
    const mods = items.filter((i) => (i.type === "boost" || i.type === "limit") && i.system.power === power.id);
    const ids = [power, ...mods].flatMap(rollsOf);
    const toggles = automationsOf(power).filter((a) => a.type === "toggleActiveEffect");
    const switched = toggles.some((a) => a.activeEffectUuid) || [power, ...mods].some((i) => list(i.effects).length);
    const applied = [power, ...mods].some(working);
    let note;
    if (toggles.length && switched) note = "switched by a toggle on the sheet (sheet_roll cannot switch it): only effects listed as active count; apply the rest of the description yourself";
    else if (!ids.length && !applied) note = `the system applies NOTHING for this power${toggles.length ? " (its toggle has no active effect)" : ""}: apply the rule from the description yourself`;
    else if (!ids.length) note = "no roll: the system applies only its active effects; apply the rest of the description yourself";
    const level = power.system.level || String(power.system.powerLevel ?? "").trim();
    const mod = (i) => compact({
      name: i.name,
      description: plain(i.system.description),
      // a modify* automation is taken into the pool and damage (on its own or as an optional modifier)
      systemAppliesNothing: !rollsOf(i).length && !working(i) && !automationsOf(i).some((a) => ids.length && String(a.type).startsWith("modify")),
    });
    return compact({
      name: power.name, level: level.startsWith("INVINCIBLE.") ? undefined : level,
      description: plain(power.system.description, !ids.length && !applied ? LIMIT.manual : LIMIT.power),
      rolls: ids, note,
      boosts: mods.filter((i) => i.type === "boost").map(mod),
      limits: mods.filter((i) => i.type === "limit").map(mod),
    });
  });

  const gear = of("gear", "vehicleWeapon").map((item) => {
    const attacks = automationsOf(item).filter((a) => a.baseDamage || a.minRange || a.maxRange || a.rollBonus);
    return compact({
      ...simple(item),
      // as written on the item; the rolls above carry what the system computes
      stats: attacks.map((a) => compact({
        name: a.name, damage: a.baseDamage, range: a.minRange || a.maxRange ? `${a.minRange ?? 0}-${a.maxRange ?? 0}` : undefined,
        bonusDice: a.rollBonus, bypassArmor: a.bypassArmor === true,
      })),
      singleUse: item.system.singleUse,
    });
  });

  const injuries = of("criticalInjury").map((item) => {
    const penalties = list(item.effects).filter((e) => !e.disabled).flatMap(changesOf);
    return compact({
      name: item.name, lethal: item.system.lethal, healingTime: item.system.healingTime,
      description: plain(item.system.description, LIMIT.injury),
      penalties,
      note: penalties.length ? undefined : "no automatic penalty: apply what the description says yourself",
    });
  });

  const known = ["power", "boost", "limit", "gear", "vehicleWeapon", "criticalInjury", "talent", "drawback", "powerSource"];
  const armor = Math.max(0, ...Object.values(actor.system.bonuses?.armorProtection ?? {}));
  const { armour, maneuverability, speed, passengers } = actor.system;
  return compact({
    armor: armor || undefined,
    vehicle: actor.type === "vehicle" ? compact({ armour, maneuverability, speed, passengers }) : undefined,
    powers, gear,
    talents: of("talent").map((i) => simple(i)),
    drawbacks: of("drawback").map((i) => simple(i)),
    criticalInjuries: injuries,
    conditions: [...(actor.statuses ?? [])],
    effects: effectsOf(actor).map((e) => effectEntry(actor, e)),
    otherItems: items.filter((i) => !known.includes(i.type)).map((i) => simple(i)),
  });
}
