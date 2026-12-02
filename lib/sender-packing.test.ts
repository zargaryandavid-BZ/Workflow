import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readSenderPacking,
  senderBoxDrafts,
  senderPackingFromSlipBoxes,
  senderPackingSummary,
  sharedSenderSize,
} from "./sender-packing.ts";

const now = new Date("2026-12-02T18:00:00Z");

test("slip boxes with size/weight are saved; empty ones are not", () => {
  assert.equal(senderPackingFromSlipBoxes([{ boxNumber: 1 }], now), null);
  assert.equal(senderPackingFromSlipBoxes(undefined, now), null);
  const saved = senderPackingFromSlipBoxes(
    [
      { boxNumber: 1, sizeLabel: "12×10×8 in", weightLbs: 22 },
      { boxNumber: 2, sizeLabel: "12×10×8 in", weightLbs: 18.5 },
    ],
    now
  );
  assert.deepEqual(saved, {
    boxes: [
      { boxNumber: 1, sizeLabel: "12×10×8 in", weightLbs: 22 },
      { boxNumber: 2, sizeLabel: "12×10×8 in", weightLbs: 18.5 },
    ],
    savedAt: now.toISOString(),
  });
});

test("drafts fill L/W/H from preset and custom sizes; Bag leaves them blank", () => {
  const packing = readSenderPacking({
    sender_packing: {
      boxes: [
        { boxNumber: 1, sizeLabel: "5×8×5 in", weightLbs: 3 },
        { boxNumber: 2, sizeLabel: "Bag", weightLbs: 1.2 },
        { boxNumber: 3, weightLbs: 4 },
      ],
      savedAt: now.toISOString(),
    },
  });
  assert.ok(packing);
  assert.deepEqual(senderBoxDrafts(packing), [
    { length: "5", width: "8", height: "5", weight: "3" },
    { length: "", width: "", height: "", weight: "1.2" },
    { length: "", width: "", height: "", weight: "4" },
  ]);
  assert.equal(sharedSenderSize(packing), "");
  assert.equal(senderPackingSummary(packing), "3 boxes · 5×8×5 in, Bag · 3, 1.2, 4 lbs");
});

test("no saved data → null; shared size detected", () => {
  assert.equal(readSenderPacking({}), null);
  assert.equal(readSenderPacking({ sender_packing: { boxes: [{ boxNumber: 1 }] } }), null);
  const p = readSenderPacking({
    sender_packing: { boxes: [{ boxNumber: 1, sizeLabel: "18×12×12 in" }, { boxNumber: 2, sizeLabel: "18×12×12 in" }] },
  });
  assert.equal(p && sharedSenderSize(p), "18×12×12 in");
});
