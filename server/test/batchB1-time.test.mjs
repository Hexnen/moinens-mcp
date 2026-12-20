import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";
import { callTool } from "../src/server.mjs";
import { TIME_TOOLS } from "../src/time-tools.mjs";
import * as time from "../../scripts/time.mjs";

const pad = (n, w = 2) => String(n).padStart(w, "0");

/** The arithmetic of Foundry's CalendarData for a calendar without leap years. */
class Calendar {
  name = "Test calendar";
  description = "three months";
  years = { leapYear: null, firstWeekday: 0 };
  months = { values: [{ name: "Frost", ordinal: 1, days: 31 }, { name: "Thaw", ordinal: 2, days: 28 }, { name: "Bloom", ordinal: 3, days: 31 }] };
  days = { values: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name, i) => ({ name, ordinal: i + 1 })), daysPerYear: 90, hoursPerDay: 24, minutesPerHour: 60, secondsPerMinute: 60 };
  seasons = { values: [] };
  isLeapYear() { return false; }
  componentsToTime(c) {
    const day = (c.year ?? 0) * 90 + (c.day ?? 0);
    return day * 86400 + (c.hour ?? 0) * 3600 + (c.minute ?? 0) * 60 + (c.second ?? 0);
  }
  timeToComponents(time) {
    const year = Math.floor(time / (90 * 86400));
    let second = time - year * 90 * 86400;
    const day = Math.floor(second / 86400);
    second -= day * 86400;
    let dayOfMonth = day;
    let month = 0;
    for (; month < 3; month++) { if (dayOfMonth < this.months.values[month].days) break; dayOfMonth -= this.months.values[month].days; }
    const hour = Math.floor(second / 3600);
    const minute = Math.floor((second % 3600) / 60);
    return { year, day, month, dayOfMonth, dayOfWeek: Math.floor(time / 86400) % 7, hour, minute, second: second % 60, leapYear: false };
  }
  format(time) {
    const c = this.timeToComponents(time);
    return `${pad(c.year, 4)}-${pad(c.month + 1)}-${pad(c.dayOfMonth + 1)} ${pad(c.hour)}:${pad(c.minute)}:${pad(c.second)}`;
  }
}

async function make() {
  const h = await setup();
  const state = { dialogs: [], answer: true, sets: [] };
  const cal = new Calendar();
  globalThis.foundry = { utils: { escapeHTML: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") } };
  globalThis.game = {
    i18n: { lang: "en", has: () => false, localize: (k) => k },
    time: { worldTime: cal.componentsToTime({ year: 5, day: 40, hour: 22, minute: 30 }), calendar: cal, async set(t) { state.sets.push(t); if (!state.refuse) this.worldTime = t; } },
  };
  h.socket().gmTab = true;
  h.world.query = async (_user, _name, data) => {
    if (data.kind === "ping") return { allowEdits: true };
    const ctx = { user: { id: "mcp" }, inTime() {}, confirm: async (title, rows, _ms, meta) => { state.dialogs.push({ title, rows: rows.join(""), meta }); state.during?.(); return state.answer; } };
    const run = time.writes[data.kind] ?? time.reads[data.kind];
    try { return structuredClone(await run(structuredClone(data), ctx)); } catch (e) { throw Object.assign(e, { code: "rejected" }); }
  };
  const call = async (name, args = {}) => {
    const tool = TIME_TOOLS.find((t) => t.name === name);
    if (!tool) return h.call(name, args);
    const result = await callTool(h.world, tool, args);
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { state, call, cal };
}

test("time_get gives the date and the calendar", async () => {
  const { call } = await make();
  const out = await call("time_get");
  assert.equal(out.now.formatted, "0005-02-10 22:30:00");
  assert.equal(out.now.monthName, "Thaw");
  assert.equal(out.now.day, 10);
  assert.deepEqual(out.calendar.months.map((m) => m.name), ["Frost", "Thaw", "Bloom"]);
  assert.equal(out.calendar.weekdays.length, 7);
});

test("advance by hours, days and months; the dialog shows both dates; undo goes back", async () => {
  const { call, state } = await make();
  const dry = await call("time_set", { advance: { hours: 8 }, dryRun: true });
  assert.equal(dry.before.formatted, "0005-02-10 22:30:00");
  assert.equal(dry.after.formatted, "0005-02-11 06:30:00");
  assert.equal(dry.change, "+8 h");
  assert.equal(state.sets.length, 0);
  state.answer = false;
  assert.match((await call("time_set", { advance: { hours: 8 } })).error, /not confirmed/);
  assert.equal(state.sets.length, 0);
  state.answer = true;
  const done = await call("time_set", { advance: { hours: 8 } });
  assert.equal(game.time.calendar.format(game.time.worldTime), "0005-02-11 06:30:00");
  assert.match(state.dialogs.at(-1).rows, /0005-02-10 22:30:00[\s\S]*0005-02-11 06:30:00/);
  assert.equal((await call("undo", { id: done.undoId })).ok, true);
  assert.equal(game.time.calendar.format(game.time.worldTime), "0005-02-10 22:30:00");
  // calendar months: 10 Thaw + 1 month is 10 Bloom; 31 Frost + 1 month is the last day of Thaw
  const month = await call("time_set", { advance: { months: 1 }, dryRun: true });
  assert.equal(month.after.formatted, "0005-03-10 22:30:00");
  await call("time_set", { to: { month: 1, day: 31 } });
  assert.equal(game.time.calendar.format(game.time.worldTime), "0005-01-31 22:30:00");
  const clamp = await call("time_set", { advance: { months: 1 }, dryRun: true });
  assert.equal(clamp.after.formatted, "0005-02-28 22:30:00");
  const year = await call("time_set", { advance: { years: -2, days: 1 }, dryRun: true });
  assert.equal(year.after.formatted, "0003-02-01 22:30:00");
});

test("set a date: month by name, a time of day left out is 0, impossible dates are refused", async () => {
  const { call } = await make();
  const a = await call("time_set", { to: { month: "bloom", day: 3, hour: 8 }, dryRun: true });
  assert.equal(a.after.formatted, "0005-03-03 08:00:00");
  assert.equal((await call("time_set", { to: { year: 6 }, dryRun: true })).after.formatted, "0006-02-10 22:30:00");
  assert.match((await call("time_set", { to: { month: 2, day: 30 }, dryRun: true })).error, /does not exist/);
  assert.match((await call("time_set", { to: { month: "nope" }, dryRun: true })).error, /no such month/);
  assert.match((await call("time_set", { to: { hour: 24 }, dryRun: true })).error, /hour/);
  assert.match((await call("time_set", { advance: { days: -1000 }, dryRun: true })).error, /before the start/);
  assert.match((await call("time_set", { advance: { fortnights: 1 }, dryRun: true })).error, /advance: amounts/);
  assert.match((await call("time_set", { advance: { days: 1 }, seconds: 5 })).error, /exactly one/);
  assert.match((await call("time_set", {})).error, /exactly one/);
  assert.equal((await call("time_set", { seconds: 100, dryRun: true })).after.formatted, "0000-01-01 00:01:40");
});

test("nothing to do, a clock that moved, a refused change and a changed time on undo", async () => {
  const { call, state } = await make();
  assert.equal((await call("time_set", { seconds: game.time.worldTime })).note, "the time is already that");
  state.during = () => { game.time.worldTime += 5; };
  assert.match((await call("time_set", { advance: { days: 1 } })).error, /changed while the dialog was open/);
  state.during = null;
  state.refuse = true;
  assert.match((await call("time_set", { advance: { days: 1 } })).error, /refused/);
  state.refuse = false;
  const done = await call("time_set", { advance: { days: 1 } });
  game.time.worldTime += 60;
  assert.match((await call("undo", { id: done.undoId })).error, /was changed since/);
  assert.equal((await call("undo", { id: done.undoId, force: true })).ok, true);
});
