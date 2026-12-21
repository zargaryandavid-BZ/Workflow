import { test } from "node:test";
import assert from "node:assert/strict";
import { pulseOrderNotes, pulseStatusLabel, sortScanNotes } from "./scan-production-notes.ts";

test("null / junk Pulse answer = not found", () => {
  assert.deepEqual(pulseOrderNotes(null), { found: false, status: null, steps: [], notes: [] });
  assert.equal(pulseOrderNotes([1, 2]).found, false);
});

test("comments, step notes and status reasons become notes; break notes are skipped", () => {
  const r = pulseOrderNotes({
    orderId: "15877-3",
    status: "in-production",
    steps: [
      { machine: "Bobst", operation: "Die cut", status: "completed", operator: "Arman", completedAt: "2026-12-18T20:00:00Z", notes: "Die was dull, re-sharpened" },
      { machine: "Gluer", operation: "Glue", status: "pending", operator: null, notes: "Break 15m" },
    ],
    comments: [{ author: "Arman", body: "  Short 40 sheets  ", at: "2026-12-18T18:00:00Z" }, { author: "X", body: " " }],
    statusNotes: [{ from: "prepress", to: "on-hold", by: "Hayk", reason: "Wrong bleed", at: "2026-12-17T17:00:00Z" }],
  });
  assert.equal(r.found, true);
  assert.equal(r.status, "In production");
  assert.equal(r.steps.length, 2);
  assert.equal(r.steps[0].operator, "Arman");
  assert.deepEqual(
    r.notes.map((n) => [n.kind, n.author, n.text, n.context ?? ""]),
    [
      ["operator", "Arman", "Short 40 sheets", ""],
      ["step", "Arman", "Die was dull, re-sharpened", "Bobst · Die cut"],
      ["status", "Hayk", "Wrong bleed", "Prepress → On hold"],
    ]
  );
});

test("notes sort oldest first, undated last", () => {
  const sorted = sortScanNotes([
    { kind: "production", author: "", text: "c", at: "" },
    { kind: "operator", author: "", text: "b", at: "2026-12-18T00:00:00.000Z" },
    { kind: "status", author: "", text: "a", at: "2026-12-17T00:00:00.000Z" },
  ]);
  assert.deepEqual(sorted.map((n) => n.text), ["a", "b", "c"]);
});

test("status label", () => {
  assert.equal(pulseStatusLabel("qc-checkout"), "Qc checkout");
  assert.equal(pulseStatusLabel(null), "");
});
