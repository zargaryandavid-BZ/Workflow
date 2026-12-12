import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  coveredStaffSelection,
  isShippingCoveredAwaitingPick,
  shippingCoveredSelection,
  specsHaveShippingCovered,
} from "./shipping-covered.ts";

describe("shipping on us", () => {
  it("reads only a real true flag from the card", () => {
    assert.equal(specsHaveShippingCovered({ shipping_covered_by_bazaar: true }), true);
    assert.equal(specsHaveShippingCovered({ shipping_covered_by_bazaar: "true" }), false);
    assert.equal(specsHaveShippingCovered({}), false);
    assert.equal(specsHaveShippingCovered(null), false);
  });

  it("customer answer waits for staff and never books a label (empty service)", () => {
    const marker = shippingCoveredSelection();
    assert.equal(marker.serviceType, "");
    assert.equal(marker.totalCharge, 0);
    assert.equal(isShippingCoveredAwaitingPick(marker), true);
  });

  it("staff pick bills our account, keeps the real rate, is no longer waiting", () => {
    const picked = coveredStaffSelection({
      serviceType: "FEDEX_GROUND",
      serviceName: "FedEx Ground",
      totalCharge: 14.2,
      currency: "USD",
      deliveryDate: null,
      transitDays: "3",
      clientAccountNumber: "123456789",
    });
    assert.equal(picked.clientAccountNumber, null);
    assert.equal(picked.provider, "fedex");
    assert.equal(picked.totalCharge, 14.2);
    assert.equal(picked.shippingCovered, true);
    assert.equal(isShippingCoveredAwaitingPick(picked), false);
  });

  it("other selections are not covered", () => {
    assert.equal(isShippingCoveredAwaitingPick(null), false);
    assert.equal(
      isShippingCoveredAwaitingPick({ serviceType: "", serviceName: "Customer's own label", totalCharge: null, currency: "USD", deliveryDate: null, transitDays: null, ownLabel: true }),
      false,
    );
  });
});
