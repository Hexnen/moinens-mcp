// Scene settings in the Gamemaster's browser.
// reads[kind](data, ctx) answers a question; writes[kind](data, ctx) changes the world and returns
// { result, undo } where undo is the data of a later write that reverses it (or null).
// ctx: { user, confirm(title, rows, ms) -> boolean, inTime() }; rows are HTML list items, escape them.
export const reads = {};
export const writes = {};
