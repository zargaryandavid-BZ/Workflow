import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseBalancedDesigner, designerOrderKey } from "./designer-balance.ts";

test("fewest open Start cards still wins", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", openQueue: 2, recentOrders: 30 },
      { id: "marianna", openQueue: 5, recentOrders: 10 },
    ]),
    "har"
  );
});

test("tie on Start → designer given fewer orders recently (not always first)", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", openQueue: 3, recentOrders: 12 },
      { id: "marianna", openQueue: 3, recentOrders: 8 },
    ]),
    "marianna"
  );
});

test("empty Start queues alternate instead of all going to the first designer", () => {
  const c = [
    { id: "har", openQueue: 0, recentOrders: 0 },
    { id: "marianna", openQueue: 0, recentOrders: 0 },
  ];
  const got: string[] = [];
  for (let i = 0; i < 4; i++) {
    const id = chooseBalancedDesigner(c)!;
    got.push(id);
    c.find((x) => x.id === id)!.recentOrders++;
  }
  assert.deepEqual(got, ["har", "marianna", "har", "marianna"]);
});

test("empty → null; order key groups lines of one order", () => {
  assert.equal(chooseBalancedDesigner([]), null);
  assert.equal(designerOrderKey({ webhook_order_number: "ORD-1" }, "x"), "o:ORD-1");
  assert.equal(designerOrderKey({}, "x"), "c:x");
});
