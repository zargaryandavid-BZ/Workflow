import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isShipTogetherStageColumn,
  isShippedOrFinishedColumnName,
  planShipTogether,
  shipTogetherTitles,
} from "./ship-together.ts";

const card = (id: string, group?: string) => ({
  id,
  title: `T-${id}`,
  specs: group ? { ship_together_id: group } : {},
});
const plan = (order: ReturnType<typeof card>, candidates: ReturnType<typeof card>[], selectedIds: string[]) =>
  planShipTogether({ order, candidates, selectedIds, newId: () => "new" });

test("ticking one card links both", () => {
  assert.deepEqual(plan(card("1"), [card("2"), card("3")], ["2"]), [
    { id: "1", shipTogetherId: "new" },
    { id: "2", shipTogetherId: "new" },
  ]);
});

test("adding to an existing shipment keeps its id", () => {
  assert.deepEqual(plan(card("1", "g"), [card("2", "g"), card("3")], ["2", "3"]), [
    { id: "3", shipTogetherId: "g" },
  ]);
});

test("un-ticking everything clears the whole shipment", () => {
  assert.deepEqual(plan(card("1", "g"), [card("2", "g")], []), [
    { id: "1", shipTogetherId: null },
    { id: "2", shipTogetherId: null },
  ]);
});

test("cards in another shipment are left alone unless ticked", () => {
  assert.deepEqual(plan(card("1", "g"), [card("2", "g"), card("3", "x")], ["2"]), []);
});

test("no change writes nothing", () => {
  assert.deepEqual(plan(card("1"), [card("2")], []), []);
});

test("titles list the other cards, and a lone card shows nothing", () => {
  assert.deepEqual(shipTogetherTitles([card("1", "g"), card("2", "g"), card("3", "x")]), {
    "1": ["T-2"],
    "2": ["T-1"],
  });
});

test("shipped and finished columns are not open", () => {
  assert.equal(isShippedOrFinishedColumnName("Shipped Customer"), true);
  assert.equal(isShippedOrFinishedColumnName("Finished: Review Request"), true);
  assert.equal(isShippedOrFinishedColumnName("Shipped Boyd"), false);
  assert.equal(isShippedOrFinishedColumnName("To be Shipped "), false);
  assert.equal(isShippedOrFinishedColumnName("Finishing / Converting"), false);
});

test("ship-together checkboxes only at the ready-to-ship stage (Hayk 2026-12-18)", () => {
  for (const c of ["🫡 Ready to Ship", "Pickups ", "🚫📦 Not Picked Up", "To be Shipped"]) {
    assert.equal(isShipTogetherStageColumn(c), true, c);
  }
  for (const c of ["Prepress", "Start (Create Order)", "Waiting Approval", "In Production", "Production Completed", "Hold", "Shipped Customer", "Finished: Review Request", null]) {
    assert.equal(isShipTogetherStageColumn(c), false, String(c));
  }
});
