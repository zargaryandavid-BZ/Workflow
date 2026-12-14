import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildScanCardDisplay,
  jobCardSkuLines,
  parseScanQuery,
  pickScannedOrder,
  sanitizeScanLookupToken,
  scanQtyPerSkuFromSpecs,
  scanSkuLineQtys,
  scanPartLocationsFromMembers,
} from "./fulfillment-scan-order.ts";

describe("pickScannedOrder", () => {
  const orders = [
    {
      id: "a",
      title: "ORD-2026-15219-1",
      specs: { webhook_order_number: "ORD-2026-15219" },
    },
    { id: "b", title: "123123-1", specs: null },
    {
      id: "c",
      title: "Business Cards",
      specs: { webhook_order_number: "ORD-2026-0467" },
    },
  ];

  it("matches short order numbers, not only exact titles", () => {
    assert.equal(pickScannedOrder(orders, "15219-1")?.id, "a");
    assert.equal(pickScannedOrder(orders, "123123")?.id, "b");
    assert.equal(pickScannedOrder(orders, "467")?.id, "c");
  });

  it("returns null when nothing matches", () => {
    assert.equal(pickScannedOrder(orders, "99999"), null);
  });
});

describe("scanSkuLineQtys", () => {
  it("splits the order total when only one page stores that total", () => {
    assert.deepEqual(
      scanSkuLineQtys({
        skus: [{ qty: 750 }, { qty: null }, { qty: null }],
        totalQty: 750,
        qtyPerSku: null,
      }),
      [250, 250, 250]
    );
  });

  it("uses the each-quantity for every SKU", () => {
    assert.deepEqual(
      scanSkuLineQtys({
        skus: [{ qty: 48000 }, { qty: null }],
        totalQty: 48000,
        qtyPerSku: 3200,
      }),
      [3200, 3200]
    );
  });

  it("keeps a quantity stored on every SKU", () => {
    assert.deepEqual(
      scanSkuLineQtys({
        skus: [{ qty: 100 }, { qty: 200 }, { qty: 450 }],
        totalQty: 750,
        qtyPerSku: null,
      }),
      [100, 200, 450]
    );
  });
});

describe("parseScanQuery", () => {
  it("reads order number and main item count from ticket QR text", () => {
    const parsed = parseScanQuery("15169-1 (1)");
    assert.equal(parsed.orderNumber, "15169-1");
    assert.equal(parsed.lookupToken, "15169-1");
    assert.equal(parsed.mainItemCount, 1);
  });

  it("accepts no space before the count", () => {
    assert.equal(parseScanQuery("15169-1(3)").mainItemCount, 3);
    assert.equal(parseScanQuery("15169-1(3)").orderNumber, "15169-1");
  });

  it("leaves a plain order number unchanged", () => {
    const parsed = parseScanQuery("15169-1");
    assert.equal(parsed.orderNumber, "15169-1");
    assert.equal(parsed.mainItemCount, null);
  });
});

describe("sanitizeScanLookupToken", () => {
  it("strips PostgREST filter metacharacters from the order number", () => {
    assert.equal(sanitizeScanLookupToken("12%3_4"), "1234");
  });

  it("does not treat a QR item-count suffix as part of the lookup", () => {
    assert.equal(sanitizeScanLookupToken("15169-1 (1)"), "15169-1");
  });
});

describe("pickScannedOrder", () => {
  it("finds 15169-1 when the QR includes a main-item count", () => {
    const orders = [
      { id: "a", title: "15169-1", specs: null },
      { id: "b", title: "15169-2", specs: null },
    ];
    assert.equal(pickScannedOrder(orders, "15169-1 (1)")?.id, "a");
  });
});

describe("buildScanCardDisplay", () => {
  it("reads webhook Quantity/Product keys, not only lowercase specs.quantity", () => {
    const d = buildScanCardDisplay({
      specs: {
        Quantity: 250,
        Product: "Labels",
        Materials: "White vinyl",
        due_date_label: "5 working days after approval",
      },
      dueDate: null,
    });
    assert.equal(d.dueDisplay, "5 working days after approval");
    assert.equal(d.qty, 250);
    assert.ok(d.specLines.some((l) => l.value === "Labels"));
    assert.ok(d.specLines.some((l) => l.value === "White vinyl"));
  });

  it("unwraps catalog {label,value} spec objects", () => {
    const d = buildScanCardDisplay({
      specs: { Product: { label: "Folding carton", value: "fc-1" } },
      dueDate: null,
    });
    assert.ok(d.specLines.some((l) => l.value === "Folding carton"));
  });

  it("prefers custom-field names the same way board cards do", () => {
    const d = buildScanCardDisplay({
      specs: {},
      dueDate: "2026-09-30",
      fieldValuesByName: { Product: "Folding carton" },
    });
    assert.equal(d.dueDisplay, "Sep 30, 2026");
    assert.deepEqual(d.specLines, [
      { label: "Product", value: "Folding carton" },
    ]);
  });

  it("builds a qty-first table from print fields, leftover card fields, and spec_display", () => {
    const d = buildScanCardDisplay({
      specs: {
        Quantity: 5000,
        Category: { label: "Packaging & Boxes", value: "pkg" },
        Width: 4,
        Height: 5,
        spec_display: [{ key: "DIE", label: "Die", value: "Converting" }],
      },
      dueDate: null,
      fieldValuesByName: {
        Product: "Stand Up Pouches",
        Materials: "MET PET",
        Finishing: "Matte Lamination",
        Zipper: "Yes",
      },
    });
    assert.deepEqual(
      d.specLines.map((l) => l.label),
      [
        "Qty",
        "Category",
        "Product",
        "Materials",
        "Finishing",
        "Width",
        "Height",
        "Zipper",
        "Die",
      ]
    );
    assert.equal(d.specLines.find((l) => l.label === "Category")?.value, "Packaging & Boxes");
  });
});

describe("scanPartLocationsFromMembers", () => {
  it("lists each part with its column name", () => {
    const cols = new Map([
      ["a", "In Production"],
      ["b", "(Boyd Only) Ready to Ship"],
    ]);
    assert.deepEqual(
      scanPartLocationsFromMembers(
        [
          { id: "1", title: "0467-1", column_id: "a" },
          { id: "2", title: "0467-2", column_id: "b" },
        ],
        cols
      ),
      [
        {
          id: "1",
          title: "0467-1",
          query: "0467-1",
          columnName: "In Production",
        },
        {
          id: "2",
          title: "0467-2",
          query: "0467-2",
          columnName: "(Boyd Only) Ready to Ship",
        },
      ]
    );
  });
});

describe("scanQtyPerSkuFromSpecs", () => {
  it("reads an explicit each quantity when its SKU count matches the PDF", () => {
    assert.equal(
      scanQtyPerSkuFromSpecs(
        { order_qty_details: "3200 of each of the 15 SKU" },
        15
      ),
      3200
    );
  });

  it("does not infer a quantity when the written and PDF SKU counts differ", () => {
    assert.equal(
      scanQtyPerSkuFromSpecs(
        { order_qty_details: "3200 of each of the 15 SKU" },
        14
      ),
      null
    );
  });
});

describe("jobCardSkuLines (job card is the source of truth)", () => {
  it("15857-1: 6 card rows × 256 stay 6 lines, even with sku_qty 1", () => {
    const names = ["THE GRINCH", "LORAX", "THE NUTCRACKER", "HOME ALONE", "FROSTY", "CHARLIE BROWN"];
    const lines = jobCardSkuLines(names.map((name) => ({ name, qty: 256 })), 1);
    assert.equal(lines.length, 6);
    assert.ok(lines.every((l) => l.qty === 256));
    assert.equal(lines.reduce((s, l) => s + l.qty, 0), 1536);
  });
  it("15453-1: one row, sku_qty 1 → 1 × 500", () => {
    assert.deepEqual(jobCardSkuLines([{ name: "1 Ounce Bag", qty: 500 }], 1), [
      { name: "1 Ounce Bag", qty: 500 },
    ]);
  });
  it("15708-1: one row 3840, sku_qty 2 → 2 × 1920", () => {
    assert.deepEqual(
      jobCardSkuLines([{ name: "4x5 Bag", qty: 3840 }], 2).map((l) => l.qty),
      [1920, 1920]
    );
  });
  it("an uneven split is not guessed", () => {
    assert.deepEqual(jobCardSkuLines([{ name: "X", qty: 1001 }], 3), []);
  });
  it("no card guidance → [] (old page-based behavior)", () => {
    assert.deepEqual(jobCardSkuLines([{ name: "X", qty: 500 }], undefined), []);
    assert.deepEqual(jobCardSkuLines([{ name: "A", qty: 5 }, { name: "B", qty: null }], 2), []);
    assert.deepEqual(jobCardSkuLines([], 3), []);
  });
});
