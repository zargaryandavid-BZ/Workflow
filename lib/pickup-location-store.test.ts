import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isPickupReadyColumn, pickupSpecsPatch, storedPickupFromSpecs } from "./pickup-location-store.ts";

describe("pickup location on the card", () => {
  it("reads the saved address + hours", () => {
    assert.deepEqual(
      storedPickupFromSpecs({ pickup_location: " Main shop — 1025 E 16th St, Los Angeles, CA 90021 ", pickup_hours: "Mon–Fri 9–5" })
    , { pickupLocation: "Main shop — 1025 E 16th St, Los Angeles, CA 90021", pickupHours: "Mon–Fri 9–5" });
    assert.equal(storedPickupFromSpecs({}), null);
    assert.equal(storedPickupFromSpecs(null), null);
  });

  it("patch only adds pickup keys", () => {
    const p = pickupSpecsPatch({ pickupLocation: "306 Boyd St", pickupHours: "" }, new Date("2026-11-30T00:00:00Z"));
    assert.deepEqual(Object.keys(p).sort(), ["pickup_hours", "pickup_location", "pickup_location_set_at"]);
    assert.equal(p.pickup_hours, null);
  });

  it("knows the ready / pickup columns", () => {
    assert.equal(isPickupReadyColumn("🫡 Ready to Ship"), true);
    assert.equal(isPickupReadyColumn("Pickups "), true);
    assert.equal(isPickupReadyColumn("Not Picked Up"), true);
    assert.equal(isPickupReadyColumn("In Production"), false);
    assert.equal(isPickupReadyColumn("Shipped Customer"), false);
  });
});
