import { test } from "node:test";
import assert from "node:assert/strict";
import { skuPageGroups } from "./order-card-sku-page-groups.ts";

const pages = (n: number) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, { page: i + 1 }]));
const pagesOf = (m: Map<string, { page: number }[]>, id: string) => (m.get(id) ?? []).map((p) => p.page);

test("double-sided: 5 SKUs, 10 pages → two pages each, in order (16177-1)", () => {
  const skus = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const g = skuPageGroups(skus, pages(10));
  assert.deepEqual(pagesOf(g, "a"), [1, 2]);
  assert.deepEqual(pagesOf(g, "b"), [3, 4]);
  assert.deepEqual(pagesOf(g, "e"), [9, 10]);
});

test("one page per SKU: the SKU's own page, else page N (unchanged)", () => {
  const skus = [{ id: "x" }, { id: "y" }];
  const g = skuPageGroups(skus, { y: { page: 1 }, other: { page: 2 } });
  assert.deepEqual(pagesOf(g, "y"), [1]);
  assert.deepEqual(pagesOf(g, "x"), [1]);   // no own page → position 0 → page 1
  const g2 = skuPageGroups(skus, pages(2));
  assert.deepEqual(pagesOf(g2, "x"), [1]);
  assert.deepEqual(pagesOf(g2, "y"), [2]);
});

test("not an exact multiple (7 pages, 5 SKUs): page N as before", () => {
  const skus = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const g = skuPageGroups(skus, pages(7));
  assert.deepEqual(pagesOf(g, "c"), [3]);
});

test("the same page listed twice (SKU id + page slot) counts once", () => {
  const skus = [{ id: "a" }, { id: "b" }];
  const g = skuPageGroups(skus, { a: { page: 1 }, p1: { page: 1 }, p2: { page: 2 }, p3: { page: 3 }, p4: { page: 4 } });
  assert.deepEqual(pagesOf(g, "a"), [1, 2]);
  assert.deepEqual(pagesOf(g, "b"), [3, 4]);
});
