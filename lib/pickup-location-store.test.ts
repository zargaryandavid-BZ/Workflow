import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { exportBoxes, isPickupReadyColumn, pickupSpecsPatch, storedPickupFromSpecs } from "./pickup-location-store.ts";

describe("pickup location on the card", () => {
  it("reads the saved address + hours", () => {
    assert.deepEqual(
      storedPickupFromSpecs({ pickup_location: " Main shop — 1025 E 16th St, Los Angeles, CA 90021 ", pickup_hours: "Mon–Fri 9–5", pickup_location_explicit: true })
    , { pickupLocation: "Main shop — 1025 E 16th St, Los Angeles, CA 90021", pickupHours: "Mon–Fri 9–5" });
    assert.equal(storedPickupFromSpecs({}), null);
    // 16th St saved by the old default (not picked by staff) → ignored, default = Boyd.
    assert.equal(storedPickupFromSpecs({ pickup_location: "1025 E 16th St, Los Angeles, CA 90021" }), null);
    assert.deepEqual(storedPickupFromSpecs({ pickup_location: "306 Boyd St, Los Angeles, CA 90013" }), {
      pickupLocation: "306 Boyd St, Los Angeles, CA 90013", pickupHours: "" });
    assert.equal(storedPickupFromSpecs(null), null);
  });

  it("patch only adds pickup keys", () => {
    const p = pickupSpecsPatch({ pickupLocation: "306 Boyd St", pickupHours: "" }, new Date("2026-11-30T00:00:00Z"));
    assert.deepEqual(Object.keys(p).sort(), ["pickup_hours", "pickup_location", "pickup_location_set_at"]);
    assert.equal(p.pickup_hours, null);
    assert.equal(pickupSpecsPatch({ pickupLocation: "1025 E 16th St", pickupHours: "", explicit: true }).pickup_location_explicit, true);
  });

  it("knows the ready / pickup columns", () => {
    assert.equal(isPickupReadyColumn("🫡 Ready to Ship"), true);
    assert.equal(isPickupReadyColumn("Pickups "), true);
    assert.equal(isPickupReadyColumn("Not Picked Up"), true);
    assert.equal(isPickupReadyColumn("In Production"), false);
    assert.equal(isPickupReadyColumn("Shipped Customer"), false);
  });
});

describe("boxes from the Ready to Ship popup", () => {
  it("keeps size + weight per box, ignores junk", () => {
    assert.deepEqual(
      exportBoxes([{ width: 8, height: 8, length: 10, weight: 12.5, dimUnit: "in", weightUnit: "lbs" }, null, "x"]),
      [{ length: 10, width: 8, height: 8, dim_unit: "in", weight: 12.5, weight_unit: "lbs" }]
    );
    assert.deepEqual(exportBoxes(null), []);
    assert.deepEqual(exportBoxes([{}]), [
      { length: null, width: null, height: null, dim_unit: null, weight: null, weight_unit: null },
    ]);
  });
});
