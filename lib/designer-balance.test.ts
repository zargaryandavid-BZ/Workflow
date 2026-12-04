import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseBalancedDesigner, designerOrderKey } from "./designer-balance.ts";

test("fewest recent orders wins even with a bigger open queue", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", recentOrders: 30, openQueue: 2 },
      { id: "marianna", recentOrders: 20, openQueue: 6 },
    ]),
    "marianna"
  );
});

test("equal recent orders → smaller open queue wins", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", recentOrders: 10, openQueue: 5 },
      { id: "marianna", recentOrders: 10, openQueue: 3 },
    ]),
    "marianna"
  );
});

test("full tie → pool order", () => {
  assert.equal(
    chooseBalancedDesigner([
      { id: "har", recentOrders: 0, openQueue: 0 },
      { id: "marianna", recentOrders: 0, openQueue: 0 },
    ]),
    "har"
  );
});

test("alternates when assigning a stream of orders", () => {
  const c = [
    { id: "har", recentOrders: 0, openQueue: 0 },
    { id: "marianna", recentOrders: 0, openQueue: 0 },
  ];
  const got: string[] = [];
  for (let i = 0; i < 6; i++) {
    const id = chooseBalancedDesigner(c)!;
    got.push(id);
    c.find((x) => x.id === id)!.recentOrders++;
  }
  assert.deepEqual(got, ["har", "marianna", "har", "marianna", "har", "marianna"]);
});

test("empty → null; order key groups lines of one order", () => {
  assert.equal(chooseBalancedDesigner([]), null);
  assert.equal(designerOrderKey({ webhook_order_number: "ORD-1" }, "x"), "o:ORD-1");
  assert.equal(designerOrderKey({}, "x"), "c:x");
});
