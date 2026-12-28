import { test } from "node:test";
import assert from "node:assert/strict";
import { artworkPagesForSku, artworkPerSku, artworkTileTitle, skuDisplayName } from "./scan-artwork-labels.ts";

test("artworkPerSku: exact multiples only", () => {
  assert.equal(artworkPerSku(20, 40), 2);
  assert.equal(artworkPerSku(20, 20), null);
  assert.equal(artworkPerSku(20, 41), null);
  assert.equal(artworkPerSku(0, 40), null);
  assert.equal(artworkPerSku(null, 40), null);
  assert.equal(artworkPerSku(3, 9), 3);
});

test("artworkTileTitle: pages side by side belong to one SKU", () => {
  const names = ["Design 1", "Design 2"];
  assert.equal(artworkTileTitle(0, "Design 1", names, 2), "SKU 1 · label 1/2");
  assert.equal(artworkTileTitle(1, "Design 2", names, 2), "SKU 1 · label 2/2");
  assert.equal(artworkTileTitle(2, "SKU 3", names, 2), "SKU 2 · label 1/2");
  assert.equal(artworkTileTitle(5, "SKU 6", names, 3), "SKU 2 · label 3/3");
  assert.equal(artworkTileTitle(1, "Design 2", names, null), "SKU 2");
});

test("artworkPagesForSku: jar + lid stay together", () => {
  const pages = ["j1", "l1", "j2", "l2"];
  assert.deepEqual(artworkPagesForSku(pages, 2, 0), ["j1", "l1"]);
  assert.deepEqual(artworkPagesForSku(pages, 2, 1), ["j2", "l2"]);
  assert.deepEqual(artworkPagesForSku(pages, 4, 1), ["l1"]);
  assert.deepEqual(artworkPagesForSku(pages, 3, 2), ["j2"]);
  assert.deepEqual(artworkPagesForSku(pages, 5, 4), []);
});

test("skuDisplayName: Design N → SKU N, real names kept", () => {
  assert.equal(skuDisplayName("Design 1"), "SKU 1");
  assert.equal(skuDisplayName(" design 20 "), "SKU 20");
  assert.equal(skuDisplayName("Wedding Cake"), "Wedding Cake");
  assert.equal(skuDisplayName("Design Pack 2"), "Design Pack 2");
});
