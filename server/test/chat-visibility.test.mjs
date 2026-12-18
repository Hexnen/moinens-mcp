import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";

test("generic search and get do not leak whispers or private rolls", async () => {
  const h = await setup();
  const put = (m) => h.world.docs.get("ChatMessage").set(m._id, { author: "someoneElse000001", timestamp: 1, ...m });
  put({ _id: "open000000000001", content: "open talk" });
  put({ _id: "whisper000000001", content: "hidden plan", whisper: ["someoneElse000001"] });
  put({ _id: "roll000000000001", content: "987", flavor: "sneaking", whisper: ["someoneElse000001"], rolls: ['{"total":987}'] });
  const found = JSON.stringify(await h.call("search", { types: ["ChatMessage"] }));
  assert.match(found, /open talk/);
  assert.doesNotMatch(found, /hidden plan|987|sneaking/);
  assert.match(JSON.stringify(await h.call("get", { uuid: "ChatMessage.whisper000000001" })), /no document/);
  assert.match(JSON.stringify(await h.call("get", { type: "ChatMessage", id: "whisper000000001" })), /no |not found/i);
  assert.doesNotMatch(JSON.stringify(await h.call("get", { uuid: "ChatMessage.roll000000000001" })), /987|sneaking/);
});
