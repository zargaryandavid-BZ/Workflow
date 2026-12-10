import test from "node:test";
import assert from "node:assert/strict";
import { orderNeedsDesign, webhookLineNeedsDesign } from "./design-service.ts";

test("CRM line with design_required → need_a_design", () => {
  assert.equal(webhookLineNeedsDesign({}, { need_a_design: true }), true);
  assert.equal(webhookLineNeedsDesign({}, { need_a_design: false, design_fee: 0 }), false);
  assert.equal(webhookLineNeedsDesign({}, { design_fee: 150 }), true);
  assert.equal(webhookLineNeedsDesign({ need_a_design: true }, {}), true);
  assert.equal(webhookLineNeedsDesign({ need_a_design: true }, { need_a_design: false }), false);
});

test("website / portal DESIGN_* artwork", () => {
  assert.equal(webhookLineNeedsDesign({}, { artwork_type: "DESIGN_FROM_SCRATCH" }), true);
  assert.equal(webhookLineNeedsDesign({}, { artwork_type: "DESIGN_CORRECTION" }), true);
  assert.equal(webhookLineNeedsDesign({}, { artwork_type: "PRINT_READY" }), false);
});

test("CRM design capture + SKU flags", () => {
  assert.equal(webhookLineNeedsDesign({ design_source: "needs_design" }, {}), true);
  assert.equal(webhookLineNeedsDesign({ design_source: "has_files" }, {}), false);
  assert.equal(webhookLineNeedsDesign({}, { skus: [{ need_a_design: true }] }), true);
});

test("card: every signal", () => {
  assert.equal(orderNeedsDesign(null), false);
  assert.equal(orderNeedsDesign({}), false);
  assert.equal(orderNeedsDesign({ need_a_design: true }), true);
  assert.equal(orderNeedsDesign({}, true), true);
  assert.equal(orderNeedsDesign({}, "Yes"), true);
  assert.equal(orderNeedsDesign({}, false), false);
  assert.equal(orderNeedsDesign({ design_source: "needs_design" }), true);
  assert.equal(orderNeedsDesign({ design_source: "files_coming" }), false);
  assert.equal(orderNeedsDesign({ design_fee: 300 }), true);
  assert.equal(orderNeedsDesign({ design_price: "$150" }), true);
  assert.equal(orderNeedsDesign({ design_price: "0" }), false);
  assert.equal(orderNeedsDesign({ skus: [{ name: "a" }, { need_a_design: true }] }), true);
});
