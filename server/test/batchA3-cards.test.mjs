import { test } from "node:test";
import assert from "node:assert/strict";
import { make } from "./batchA3-fake.mjs";
import { writes } from "../../scripts/play.mjs";
import { areasOf } from "../../scripts/admin.mjs";

test("every batch A3 bridge request belongs to the table area", () => {
  for (const kind of Object.keys(writes)) assert.deepEqual(areasOf({ kind }), ["table"], kind);
});

test("cards_status lists stacks and a stack's cards", async () => {
  const { call } = await make();
  const all = await call("cards_status");
  assert.equal(all.stacks.length, 4);
  assert.equal(all.stacks[0].cards, 4);
  const one = await call("cards_status", { stack: "Tarot" });
  assert.deepEqual(one.stacks[0].cardList.map((c) => c.name), ["A", "B", "C", "D"]);
});

test("deal: previewed, confirmed, done, and undo returns the cards to the deck", async () => {
  const { call, state, deck, hand1, hand2 } = await make();
  const dry = await call("cards_move", { action: "deal", from: "Tarot", to: ["Ręka Oli", "Ręka Jana"], number: 2, dryRun: true });
  assert.equal(dry.needsConfirmation, true);
  assert.equal(hand1.cards.length, 0);
  state.answer = false;
  assert.match((await call("cards_move", { action: "deal", from: "Tarot", to: ["Ręka Oli", "Ręka Jana"], number: 2 })).error, /not confirmed/);
  assert.equal(hand1.cards.length, 0);
  state.answer = true;
  const done = await call("cards_move", { action: "deal", from: "Tarot", to: ["Ręka Oli", "Ręka Jana"], number: 2 });
  assert.deepEqual([hand1.cards.length, hand2.cards.length], [2, 2]);
  assert.ok(deck.cards.every((c) => c.drawn));
  assert.match(state.dialogs[0].rows, /Deal 2 card/);
  assert.equal(state.dialogs[0].meta.players, true);
  assert.ok(done.undoId);
  await call("undo", { id: done.undoId });
  assert.deepEqual([hand1.cards.length, hand2.cards.length], [0, 0]);
  assert.ok(deck.cards.every((c) => !c.drawn));
});

test("a quiet draw between stacks nobody sees needs no dialog; too many cards are refused", async () => {
  const { call, state, hand2 } = await make();
  const done = await call("cards_move", { action: "draw", from: "Tarot", to: ["Ręka Jana"], number: 1, chat: false });
  assert.equal(state.dialogs.length, 0);
  assert.equal(hand2.cards.length, 1);
  assert.ok(done.undoId);
  assert.match((await call("cards_move", { action: "draw", from: "Tarot", to: ["Ręka Jana"], number: 9, chat: false })).error, /3 cards left/);
});

test("pass and play name cards; a card already drawn is refused", async () => {
  const { call, state, hand1, pile, deck } = await make();
  await call("cards_move", { action: "draw", from: "Tarot", to: ["Ręka Oli"], number: 2, chat: false });
  assert.equal(hand1.cards.length, 2);
  const played = await call("cards_move", { action: "play", from: "Ręka Oli", to: ["Odrzucone"], cards: ["A"] });
  assert.equal(pile.cards.length, 1);
  assert.match(state.dialogs.at(-1).rows, /Play &quot;A&quot;/);
  // the card came from the deck, but the pile is not its home: passing back is possible only to the deck
  assert.match(played.undo ?? "", /not possible/);
  assert.match((await call("cards_move", { action: "pass", from: "Tarot", to: ["Ręka Oli"], cards: ["A"] })).error, /already drawn/);
  assert.ok(deck.cards.get("c0").drawn);
});

test("shuffle undo restores the order; recall is confirmed and cannot be undone", async () => {
  const { call, state, deck, log } = await make();
  const done = await call("cards_move", { action: "shuffle", stack: "Tarot", chat: false });
  assert.deepEqual(deck.cards.map((c) => c.sort), [13, 12, 11, 10]);
  await call("undo", { id: done.undoId });
  assert.deepEqual(deck.cards.map((c) => c.sort), [0, 1, 2, 3]);
  await call("cards_move", { action: "draw", from: "Tarot", to: ["Ręka Jana"], number: 2, chat: false });
  const n = state.dialogs.length;
  const dry = await call("cards_move", { action: "reset", stack: "Tarot", dryRun: true });
  assert.equal(dry.undo, "not possible");
  await call("cards_move", { action: "reset", stack: "Tarot", chat: false });
  assert.equal(state.dialogs.length, n + 1);
  assert.ok(log.some((l) => l[0] === "recall"));
  assert.ok(deck.cards.every((c) => !c.drawn));
});

test("a stale plan writes nothing", async () => {
  const { call, state, deck, hand1 } = await make();
  state.onDialog = () => { deck.cards[0].drawn = true; };
  assert.match((await call("cards_move", { action: "deal", from: "Tarot", to: ["Ręka Oli"], number: 1 })).error, /changed while/);
  assert.equal(hand1.cards.length, 0);
});
