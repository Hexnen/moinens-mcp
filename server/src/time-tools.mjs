// World time and the calendar. Everything happens in the Gamemaster's tab (scripts/time.mjs): the calendar is part
// of the running game (the system or a module sets it), and the Gamemaster confirms every change.
import { ToolError } from "./tools.mjs";
import { num, object, tool } from "./schema.mjs";


export const TIME_TOOLS = [
  tool("time_get", "World time and calendar",
    "The current world time as a date (year, month, day, weekday, hour, season) as the world's calendar gives it, and the calendar itself: month and weekday names, lengths. Needs GM tab.",
    object({}),
    (world) => world.writer.ask({ kind: "table_time_get" })),
  tool("time_set", "Change the world time",
    'Advance or set the world time (effects with a duration, light, weather and calendar modules follow it). Give exactly one of: advance (amounts in years, months, weeks, days, hours, minutes, seconds; negative goes back; e.g. {"hours": 8} for a long rest), to (a date: year, month as number or name, day from 1, hour, minute, second; omitted parts keep their value, but an omitted time of day counts as 0, so {"hour": 8} is 8:00:00), or seconds (raw world time). Years and months follow the calendar (31 January + 1 month = last day of February). Dates the calendar lacks, and times before its start, are refused. The GM sees old and new date and confirms. Needs GM tab. Undo sets the old time again. dryRun shows both dates.',
    object({
      advance: {
        type: "object", additionalProperties: false, description: "Move by these amounts",
        properties: { years: num("Calendar years"), months: num("Calendar months"), weeks: num("Weeks"), days: num("Days"), hours: num("Hours"), minutes: num("Minutes"), seconds: num("Seconds") },
      },
      to: {
        type: "object", additionalProperties: false, description: "Set to this date and time",
        properties: { year: num("Year"), month: { type: ["integer", "string"], description: "Month number from 1, or its name" }, day: num("Day of the month from 1 (day of the year in a calendar without months)"), hour: num("Hour"), minute: num("Minute"), second: num("Second") },
      },
      seconds: { type: "number", description: "The raw world time in seconds since the calendar's zero" },
      dryRun: { type: "boolean", description: "Preview without changing anything" },
    }),
    (world, a) => {
      const given = [a.advance, a.to, a.seconds].filter((v) => v !== undefined).length;
      if (given !== 1) throw new ToolError("give exactly one of advance, to or seconds");
      return world.writer.act({
        tool: "time_set", title: a.advance ? "advance the world time" : "set the world time",
        data: { kind: "table_time_set", ...(a.advance ? { advance: a.advance } : {}), ...(a.to ? { to: a.to } : {}), ...(a.seconds !== undefined ? { seconds: a.seconds } : {}), dryRun: !!a.dryRun },
        confirm: true,
      });
    }, { write: true, destructive: true }),
];
