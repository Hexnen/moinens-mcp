// access.mjs: changes need the Assistant Gamemaster role (3) or higher; lower roles are refused with one message.
import test from "node:test";
import assert from "node:assert/strict";
import { whyNoEdits } from "../src/access.mjs";

const ROLE_MSG = "the MCP account needs the Assistant Gamemaster role to change anything";
const worldAs = (role) => ({
  config: {},
  info: { userId: "u1", modules: [{ id: "moinens-mcp" }] },
  users: new Map(role === undefined ? [] : [["u1", { id: "u1", name: "MCP", role }]]),
});

for (const [role, label] of [[1, "PLAYER"], [2, "TRUSTED"]]) {
  test(`whyNoEdits: role ${role} (${label}) is refused with the Assistant message`, () => {
    assert.equal(whyNoEdits(worldAs(role), true), ROLE_MSG);
  });
}

test("whyNoEdits: an account missing from the user list is refused like a player", () => {
  assert.equal(whyNoEdits(worldAs(undefined), true), ROLE_MSG);
});

for (const role of [3, 4]) {
  test(`whyNoEdits: role ${role} may change the world`, () => {
    assert.equal(whyNoEdits(worldAs(role), true), null);
  });
}

test("whyNoEdits: the earlier reasons come first (read-only, module off, allowEdits off)", () => {
  assert.match(whyNoEdits({ ...worldAs(1), config: { readOnly: true } }, true), /read-only \("readOnly"/);
  assert.match(whyNoEdits({ ...worldAs(1), info: { userId: "u1", modules: [] } }, true), /enable the module/);
  assert.match(whyNoEdits(worldAs(2), false), /Allow Claude to change the world/);
});
