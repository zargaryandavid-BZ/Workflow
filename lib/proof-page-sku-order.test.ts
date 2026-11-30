import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchSkusToPages, skusInPageOrder } from "./proof-page-sku-order.ts";

describe("matchSkusToPages (BZ-569)", () => {
  const pages = [
    "SUPPLEMENT FACTS Organic Black Walnut CAPSULES 90 capsules",
    "SUPPLEMENT FACTS Organic Beet Root + Black Pepper 90 capsules",
    "Organic Chamomile dosage 2 capsules",
  ];
  it("re-matches pages when every SKU is found on its own page", () => {
    const c = matchSkusToPages(["Beetroot", "Black walnut", "Chamomile"], pages);
    assert.equal(c.status, "reordered");
    assert.deepEqual(c.pageForSku, [1, 0, 2]);
    assert.deepEqual(
      skusInPageOrder(["beet", "walnut", "chamomile"], c),
      ["walnut", "beet", "chamomile"]
    );
  });
  it("in order → ok", () => {
    assert.equal(matchSkusToPages(["Black walnut", "Beetroot", "Chamomile"], pages).status, "ok");
  });
  it("only some found and out of place → mismatch, order kept", () => {
    const c = matchSkusToPages(["Beetroot", "Mystery Flavor", "Chamomile"], pages);
    assert.equal(c.status, "mismatch");
    assert.deepEqual(c.pageForSku, [0, 1, 2]);
    assert.match(c.notes[0]!, /SKU 1 "Beetroot" is on page 2/);
  });
  it("no readable text → unreadable", () => {
    assert.equal(matchSkusToPages(["Beetroot", "Black walnut"], ["", " "]).status, "unreadable");
  });
  it("generic names and partial words don't count ('Sage' vs 'dosage')", () => {
    assert.equal(matchSkusToPages(["SKU 1", "SKU 2"], ["foo bar", "baz qux"]).status, "ok");
    assert.equal(matchSkusToPages(["Chamomile", "Sage"], ["Chamomile dosage", "Sage leaf"]).status, "ok");
  });
});
