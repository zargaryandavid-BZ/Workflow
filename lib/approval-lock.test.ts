import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalChanges,
  approvalSeenKey,
  approvalSeenMatches,
  parseApprovalLock,
  mergeApprovalChanges,
  newApprovalChanges,
} from "./approval-lock.ts";
import { buildRespondOrderRows } from "./respond-order.ts";

const fields = {
  Category: "Labels",
  Product: "Roll Labels",
  Materials: "White BOPP",
  "Roll Direction": "3-Right",
  Width: "2.5",
  Height: "4",
};
const specs = (over: Record<string, unknown> = {}, quantity = 500) => ({
  rows: buildRespondOrderRows(null, { ...fields, ...over }, {}),
  quantity,
});
const proof = { fileId: "f1", rev: "r1" };

test("roll direction changed after approval is reported, old value kept", () => {
  assert.deepEqual(
    approvalChanges(specs(), specs({ "Roll Direction": "2-Bottom" })),
    [{ label: "Roll Direction", from: "3-Right", to: "2-Bottom" }]
  );
});

test("changing it back clears the warning", () => {
  assert.deepEqual(approvalChanges(specs(), specs()), []);
});

test("size and quantity changes are reported", () => {
  const labels = approvalChanges(specs(), specs({ Width: "3" }, 1000)).map((c) => c.label);
  assert.deepEqual(labels.sort(), ["Quantity", "Width"]);
});

test("a cleared or newly added spec counts as a change", () => {
  const [cleared] = approvalChanges(specs(), specs({ "Roll Direction": "" }));
  assert.equal(cleared?.to, "not set");
  const [added] = approvalChanges(specs(), specs({ Finishing: "Gloss" }));
  assert.equal(added?.from, "not set");
});

test("staff-only fields and picking a die don't raise it", () => {
  assert.deepEqual(
    approvalChanges(
      specs({ "Die Cut": "Yes" }),
      specs({ Category: "Other", Designer: "Har", "Die Cut": "Yes", Die: "D-100" })
    ),
    []
  );
});

test("approve is refused only when the page showed something else", () => {
  const seen = approvalSeenKey(specs(), proof);
  assert.equal(approvalSeenMatches(seen, approvalSeenKey(specs(), proof)), true);
  assert.equal(
    approvalSeenMatches(seen, approvalSeenKey(specs({ "Roll Direction": "2-Bottom" }), proof)),
    false
  );
  assert.equal(
    approvalSeenMatches(seen, approvalSeenKey(specs(), { ...proof, rev: "r2" })),
    false
  );
  // Pictures still loading when the page opened.
  assert.equal(
    approvalSeenMatches(approvalSeenKey(specs(), null), approvalSeenKey(specs(), proof)),
    true
  );
});

test("missing or unknown locks fall back to the live card", () => {
  assert.equal(parseApprovalLock(null), null);
  assert.equal(parseApprovalLock({ v: 2, rows: [], skus: [] }), null);
});

test("only a change that wasn't already on the card needs a yes", () => {
  const roll = { label: "Roll Direction", from: "3-Right", to: "2-Bottom" };
  const mat = { label: "Material", from: "White BOPP", to: "Clear" };
  assert.deepEqual(newApprovalChanges([roll], [roll]), []);
  assert.deepEqual(newApprovalChanges([roll], [roll, mat]), [mat]);
  assert.deepEqual(newApprovalChanges([roll], [{ ...roll, to: "4-Left" }]).length, 1);
});

test("older approvals keep the first value and clear when changed back", () => {
  const first = { label: "Roll Direction", from: "3", to: "2" };
  assert.deepEqual(
    mergeApprovalChanges([first], [{ label: "Roll Direction", from: "2", to: "4" }]),
    [{ label: "Roll Direction", from: "3", to: "4" }]
  );
  assert.deepEqual(
    mergeApprovalChanges([first], [{ label: "Roll Direction", from: "2", to: "3" }]),
    []
  );
});
