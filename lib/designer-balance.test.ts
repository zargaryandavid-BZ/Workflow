import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chooseBalancedDesigner,
  designerOrderKey,
  isDesignerLoadColumnName,
} from "./designer-balance.ts";

test("least busy (open orders) wins", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", openOrders: 30, recentOrders: 5 },
      { id: "marianna", openOrders: 12, recentOrders: 20 },
    ]),
    "marianna"
  );
});

test("equal busy → fewer recent orders wins (no pool-order bias)", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", openOrders: 4, recentOrders: 10 },
      { id: "marianna", openOrders: 4, recentOrders: 7 },
    ]),
    "marianna"
  );
});

test("full tie → pool order", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", openOrders: 0, recentOrders: 0 },
      { id: "marianna", openOrders: 0, recentOrders: 0 },
    ]),
    "har"
  );
});

test("Hold / Missing Info / Waiting Approval count as busy; production does not", () => {
  for (const n of ["Start (Create Order)", "Hold", "Missing Info / Changes", "Customer Replied", "Waiting Approval"]) {
    assert.equal(isDesignerLoadColumnName(n), true, n);
  }
  for (const n of ["In Production", "Prepress", "🫡 Ready to Ship", "Shipped Customer", null]) {
    assert.equal(isDesignerLoadColumnName(n), false, String(n));
  }
});

test("empty → null; order key groups lines of one order", () => {
  assert.equal(chooseBalancedDesigner([]), null);
  assert.equal(designerOrderKey({ webhook_order_number: "ORD-1" }, "x"), "o:ORD-1");
  assert.equal(designerOrderKey({}, "x"), "c:x");
});
