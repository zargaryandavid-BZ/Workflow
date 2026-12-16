import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWebsiteShipTo, websiteShippingNote, websiteShipToForOrder, websiteShipToSpecs } from "./website-ship-to.ts";

const address = { name: "Test Buyer", street: " 1 Main St ", city: "Austin", state: "TX", zip: "78701", country: "US" };

describe("website ship-to address", () => {
  it("keeps a complete address", () => {
    assert.deepEqual(parseWebsiteShipTo(address), { name: "Test Buyer", street: "1 Main St", city: "Austin", state: "TX", zip: "78701", country: "US" });
  });
  it("ignores incomplete or wrong values", () => {
    for (const bad of [null, "x", [], { ...address, zip: "" }, { ...address, street: 5 }]) {
      assert.equal(parseWebsiteShipTo(bad), null);
    }
  });
  it("adds nothing to a card when the website sent nothing", () => {
    assert.deepEqual(websiteShipToSpecs(undefined, undefined), {});
  });
  it("reads the note and the address back from the card", async () => {
    const specs = websiteShipToSpecs(address, "SHIPPING PAID ONLINE: FedEx Ground $17.42");
    assert.equal(websiteShippingNote(specs), "SHIPPING PAID ONLINE: FedEx Ground $17.42");
    const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { specs } }) }) }) }) };
    assert.equal((await websiteShipToForOrder(admin, "o1"))?.zip, "78701");
    assert.equal(await websiteShipToForOrder(admin, null), null);
  });
});
