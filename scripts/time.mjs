// World time and the calendar. Foundry keeps one number (core.time, seconds); the calendar (CONFIG.time, set by
// the system or a module) turns it into a date. Reading is free; changing is confirmed by the Gamemaster and
// shown as a date, never as a number of seconds alone. The kinds start with table_, so the "table" area rules.
// Same contract as table.mjs: reads[kind](data, ctx), writes[kind](data, ctx) -> { result, undo }.
import * as view from "./dialog-view.mjs";

export const reads = {};
export const writes = {};

const t = (en, pl) => (game.i18n.lang === "pl" ? pl : en);
const loc = (key) => (typeof key === "string" && game.i18n.has?.(key) ? game.i18n.localize(key) : String(key ?? ""));
const MAX_AMOUNT = 1_000_000;
const MAX_TIME = 1e13;

const calendar = () => {
  const cal = game.time?.calendar;
  if (!cal) throw new Error("this world has no calendar");
  return cal;
};
const monthsOf = (cal) => cal.months?.values ?? [];
const fold = (s) => String(s).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** A moment as people say it. */
function describe(seconds) {
  const cal = calendar();
  const c = cal.timeToComponents(seconds);
  const month = monthsOf(cal)[c.month];
  const weekday = cal.days.values[c.dayOfWeek];
  const season = c.season === undefined ? undefined : cal.seasons?.values?.[c.season];
  return {
    worldTime: seconds,
    formatted: cal.format(seconds),
    year: c.year, ...(month ? { month: c.month + 1, monthName: loc(month.name), day: c.dayOfMonth + 1 } : { day: c.day + 1 }),
    ...(weekday ? { weekday: loc(weekday.name) } : {}), hour: c.hour, minute: c.minute, second: c.second,
    ...(season ? { season: loc(season.name) } : {}), ...(c.leapYear ? { leapYear: true } : {}),
  };
}

const shown = (d) => `${d.formatted}${d.weekday ? ` (${d.weekday}${d.monthName ? `, ${d.day} ${d.monthName} ${d.year}` : ""})` : ""}`;

reads.table_time_get = () => {
  const cal = calendar();
  const now = describe(game.time.worldTime);
  return {
    now,
    calendar: {
      name: loc(cal.name), ...(cal.description ? { description: loc(cal.description) } : {}),
      months: monthsOf(cal).map((m, i) => ({ number: i + 1, name: loc(m.name), days: m.days, ...(m.leapDays ? { leapDays: m.leapDays } : {}) })),
      weekdays: (cal.days.values ?? []).map((d) => loc(d.name)),
      seasons: (cal.seasons?.values ?? []).map((s) => loc(s.name)),
      daysPerYear: cal.days.daysPerYear, hoursPerDay: cal.days.hoursPerDay, minutesPerHour: cal.days.minutesPerHour, secondsPerMinute: cal.days.secondsPerMinute,
      ...(cal.years?.leapYear ? { leapYears: cal.years.leapYear } : {}),
    },
    note: "time is stored as seconds since the calendar's zero; time_set changes it (the Gamemaster confirms)",
  };
};

/** A date made of parts, in seconds. Year, month index and day of month (from 0) as in the calendar's components. */
function seconds(cal, p) {
  let day = p.dayOfYear ?? 0;
  if (p.dayOfYear === undefined) {
    const leap = cal.isLeapYear(p.year);
    const months = monthsOf(cal);
    for (let i = 0; i < p.month; i++) day += leap ? (months[i].leapDays ?? months[i].days) : months[i].days;
    day += p.dayOfMonth;
  }
  return cal.componentsToTime({ year: p.year, day, hour: p.hour, minute: p.minute, second: p.second });
}

function whole(value, what, { min = -MAX_AMOUNT, max = MAX_AMOUNT } = {}) {
  const n = Number(value);
  if (typeof value === "boolean" || value === "" || !Number.isInteger(n) || n < min || n > max) throw new Error(`${what}: a whole number from ${min} to ${max}`);
  return n;
}

function monthIndex(cal, value) {
  const months = monthsOf(cal);
  if (!months.length) throw new Error("this calendar has no months: give day (day of the year) instead");
  if (typeof value === "number" || /^\d+$/.test(String(value).trim())) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > months.length) throw new Error(`month: 1 to ${months.length}`);
    return n - 1;
  }
  const key = fold(value);
  const hits = months.map((m, i) => [m, i]).filter(([m]) => [m.name, m.abbreviation].some((n) => n && fold(loc(n)) === key));
  if (hits.length !== 1) throw new Error(`month "${value}": no such month (${months.map((m) => loc(m.name)).join(", ")})`);
  return hits[0][1];
}

const UNITS = ["years", "months", "weeks", "days", "hours", "minutes", "seconds"];

/** The new time asked for, worked out from the current one. */
function target(data, now) {
  const cal = calendar();
  const given = [data.advance, data.to, data.seconds].filter((v) => v !== undefined);
  if (given.length !== 1) throw new Error("give exactly one of advance, to or seconds");
  let to;
  if (data.seconds !== undefined) {
    to = Number(data.seconds);
    if (typeof data.seconds === "boolean" || !Number.isFinite(to)) throw new Error("seconds: a number");
  } else if (data.advance !== undefined) {
    const a = data.advance;
    const bad = Object.keys(a ?? {}).filter((k) => !UNITS.includes(k));
    if (!a || typeof a !== "object" || bad.length || !Object.keys(a).length) throw new Error(`advance: amounts in ${UNITS.join(", ")} (negative goes back)`);
    const c = cal.timeToComponents(now);
    const per = cal.days;
    const dayLength = per.hoursPerDay * per.minutesPerHour * per.secondsPerMinute;
    let base = now;
    const calendarMonths = a.years !== undefined || a.months !== undefined;
    if (calendarMonths) {
      const months = monthsOf(cal);
      if (!months.length) throw new Error("this calendar has no months: advance in days");
      const steps = c.year * months.length + c.month + whole(a.years ?? 0, "years") * months.length + whole(a.months ?? 0, "months");
      const year = Math.floor(steps / months.length);
      const month = ((steps % months.length) + months.length) % months.length;
      const m = months[month];
      const length = cal.isLeapYear(year) ? (m.leapDays ?? m.days) : m.days;
      // a day the new month does not have (31 January + 1 month) is the last one of it
      base = seconds(cal, { year, month, dayOfMonth: Math.min(c.dayOfMonth, length - 1), hour: c.hour, minute: c.minute, second: c.second });
    }
    to = base + whole(a.weeks ?? 0, "weeks") * calendar().days.values.length * dayLength + whole(a.days ?? 0, "days") * dayLength
      + whole(a.hours ?? 0, "hours") * per.minutesPerHour * per.secondsPerMinute + whole(a.minutes ?? 0, "minutes") * per.secondsPerMinute + whole(a.seconds ?? 0, "seconds");
  } else {
    const a = data.to;
    const keys = ["year", "month", "day", "hour", "minute", "second"];
    const bad = Object.keys(a ?? {}).filter((k) => !keys.includes(k));
    if (!a || typeof a !== "object" || bad.length || !Object.keys(a).length) throw new Error(`to: any of ${keys.join(", ")} (month as a number or a name, day from 1; what is left out keeps its value, except that a time of day left out is 0)`);
    const c = cal.timeToComponents(now);
    const timeOfDay = ["hour", "minute", "second"].some((k) => a[k] !== undefined);
    const hasMonths = monthsOf(cal).length > 0;
    const p = {
      year: a.year !== undefined ? whole(a.year, "year", { min: 0, max: 1_000_000 }) : c.year,
      hour: timeOfDay ? whole(a.hour ?? 0, "hour", { min: 0, max: cal.days.hoursPerDay - 1 }) : c.hour,
      minute: timeOfDay ? whole(a.minute ?? 0, "minute", { min: 0, max: cal.days.minutesPerHour - 1 }) : c.minute,
      second: timeOfDay ? whole(a.second ?? 0, "second", { min: 0, max: cal.days.secondsPerMinute - 1 }) : c.second,
    };
    if (hasMonths) {
      p.month = a.month !== undefined ? monthIndex(cal, a.month) : c.month;
      p.dayOfMonth = a.day !== undefined ? whole(a.day, "day", { min: 1, max: 400 }) - 1 : c.dayOfMonth;
    } else {
      if (a.month !== undefined) throw new Error("this calendar has no months");
      p.dayOfYear = a.day !== undefined ? whole(a.day, "day", { min: 1, max: 1000 }) - 1 : c.day;
    }
    to = seconds(cal, p);
    // a date the calendar does not have (30 February) comes out as another one: refuse instead
    const back = cal.timeToComponents(to);
    const asked = hasMonths ? [p.year, p.month, p.dayOfMonth, p.hour, p.minute, p.second] : [p.year, p.dayOfYear, p.hour, p.minute, p.second];
    const got = hasMonths ? [back.year, back.month, back.dayOfMonth, back.hour, back.minute, back.second] : [back.year, back.day, back.hour, back.minute, back.second];
    if (asked.some((v, i) => v !== got[i])) throw new Error(`that date does not exist in this calendar (it would be ${cal.format(to)})`);
  }
  if (!Number.isFinite(to) || to < 0 || to > MAX_TIME) throw new Error("the result is before the start of the calendar (time 0) or too far away");
  return Math.round(to);
}

/** "3 days, 2 hours" for a difference in seconds, in the calendar's own lengths. */
function span(delta) {
  const cal = calendar();
  const { hoursPerDay, minutesPerHour, secondsPerMinute } = cal.days;
  const sign = delta < 0 ? "-" : "+";
  let rest = Math.abs(delta);
  const units = [[hoursPerDay * minutesPerHour * secondsPerMinute, t("d", "d")], [minutesPerHour * secondsPerMinute, t("h", "godz.")], [secondsPerMinute, t("min", "min")], [1, "s"]];
  const parts = [];
  for (const [size, name] of units) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n) parts.push(`${n} ${name}`);
  }
  return `${sign}${parts.join(" ") || "0 s"}`;
}

writes.table_time_set = async (data, ctx) => {
  const before = game.time.worldTime;
  const undoing = data.expect !== undefined;
  if (undoing && !data.force && before !== data.expect.seconds) throw new Error("not undone, the world time was changed since. Pass force: true to overwrite.");
  const to = target(data, before);
  const was = describe(before);
  const will = describe(to);
  const preview = { before: was, after: will, change: span(to - before), needsConfirmation: to !== before };
  if (to === before) return data.dryRun ? { ...preview, nothingToChange: true } : { result: { note: "the time is already that", ...preview, needsConfirmation: undefined }, undo: null };
  if (data.dryRun) return preview;
  const title = undoing ? t("UNDO: Claude wants to set the world time back", "COFNIĘCIE: Claude chce przywrócić czas świata") : t("Claude wants to change the world time", "Claude chce zmienić czas świata");
  const ok = await ctx.confirm(title, [
    view.change(t("Date and time", "Data i godzina"), shown(was), shown(will)),
    view.field(t("Difference", "Różnica"), span(to - before)),
    ...(to < before ? [view.warning(t("This goes back in time.", "To cofa czas."))] : []),
    view.note(t("Effects that last for some time, light and weather modules and calendars follow the world time.", "Efekty z czasem trwania, moduły światła, pogody i kalendarze podążają za czasem świata.")),
    view.field(t("World time (seconds)", "Czas świata (sekundy)"), `${before} → ${to}`),
  ], undefined, { undo: true });
  if (!ok) throw new Error("the change was not confirmed by the Gamemaster");
  ctx.inTime();
  // the time may have moved (a clock module): refuse instead of landing somewhere else than shown
  if (game.time.worldTime !== before) throw new Error("the world time changed while the dialog was open, nothing was done");
  await game.time.set(to);
  if (game.time.worldTime !== to) throw new Error("Foundry or a module refused the change, the time was not changed");
  return {
    result: { ...preview, needsConfirmation: undefined, after: describe(to) },
    undo: { kind: "table_time_set", seconds: before, expect: { seconds: to }, confirm: true },
  };
};
