import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatSetSizeValue,
  isSetSizeKey,
  nestedFieldOptions,
  normalizeSpecSelectOptions,
  parseSetSizeValue,
  productCatalogAliases,
  lookupCatalogMap,
  catalogOptionsForField,
  preferLinkedCatalogName,
  findMatchingSetSizeOption,
  specKeyCoveredByCustomFields,
  sentenceCaseSpecLabel,
  isHiddenFloorSpecKey,
  parseSpecDisplay,
  resolveLineSpecDisplay,
  floorSpecDisplayRows,
  namedSizeRow,
  appendUniqueSpecDisplayRows,
  webhookSpecRowsForJobTicket,
  isSpecDisplayCoveredByCustomFields,
  visibleCatalogToggles,
} from "./product-spec-options.ts";

describe("set size helpers", () => {
  it("recognizes SET_SIZE keys", () => {
    assert.equal(isSetSizeKey("SET_SIZE"), true);
    assert.equal(isSetSizeKey("SET_SIZE_3"), true);
    assert.equal(isSetSizeKey("SET SIZE"), true);
    assert.equal(isSetSizeKey("set-size"), true);
    assert.equal(isSetSizeKey("LABEL_SIZE"), true);
    assert.equal(isSetSizeKey("Label Size"), true);
    assert.equal(isSetSizeKey("ROLL_DIRECTION"), false);
    assert.equal(isSetSizeKey("FONT_SIZE"), false);
  });

  it("formats and parses WxH", () => {
    assert.equal(formatSetSizeValue("2", "4.5"), "2x4.5");
    assert.equal(formatSetSizeValue("5.375 in", "2.3 in"), "5.375x2.3");
    assert.deepEqual(parseSetSizeValue("2x4.5"), {
      width: "2",
      height: "4.5",
    });
    assert.deepEqual(parseSetSizeValue("2 × 4.5"), {
      width: "2",
      height: "4.5",
    });
    assert.deepEqual(parseSetSizeValue("4.75x4.75 in"), {
      width: "4.75",
      height: "4.75",
    });
    assert.deepEqual(parseSetSizeValue("4x6x2"), {
      width: "4",
      height: "6",
      depth: "2",
    });
    assert.equal(parseSetSizeValue(""), null);
  });

  it("normalizes CRM option shapes", () => {
    assert.deepEqual(
      normalizeSpecSelectOptions([
        { value: "2x3.65", label: "2x3.65" },
        "4x2.75",
        { name: "2.5x3.5" },
      ]),
      [
        { value: "2x3.65", label: "2x3.65" },
        { value: "4x2.75", label: "4x2.75" },
        { value: "2.5x3.5", label: "2.5x3.5" },
      ]
    );
    assert.deepEqual(normalizeSpecSelectOptions(null), []);
    assert.deepEqual(normalizeSpecSelectOptions({ value: "x" }), []);
  });

  it("reads field_options from v1 or nested v2 options", () => {
    assert.deepEqual(
      nestedFieldOptions({ field_options: { SET_SIZE: [1] } }),
      { SET_SIZE: [1] }
    );
    assert.deepEqual(
      nestedFieldOptions({
        options: { field_options: { SET_SIZE: [{ value: "2x3" }] } },
      }),
      { SET_SIZE: [{ value: "2x3" }] }
    );
    assert.equal(nestedFieldOptions({ name: "Roll Labels" }), null);
  });

  it("aliases Labels (Roll) to Roll Labels", () => {
    assert.deepEqual(productCatalogAliases("Labels (Roll)"), [
      "labels (roll)",
      "roll labels",
    ]);
    assert.deepEqual(productCatalogAliases("Roll Labels"), [
      "roll labels",
      "labels (roll)",
    ]);
    const map = { "Roll Labels": { SET_SIZE: [1] } };
    assert.deepEqual(lookupCatalogMap(map, "Labels (Roll)"), {
      SET_SIZE: [1],
    });
    assert.equal(lookupCatalogMap(map, "Vinyl Labels / 54'' Rolls"), null);
    assert.deepEqual(lookupCatalogMap(map, "🏷️ Roll Labels"), {
      SET_SIZE: [1],
    });
    assert.deepEqual(
      lookupCatalogMap(
        { "Packaging & Boxes": ["Sleeves", "Corrugated box"] },
        "📦 Packaging & Boxes"
      ),
      ["Sleeves", "Corrugated box"]
    );
    assert.equal(
      preferLinkedCatalogName("Labels (Roll)", ["Roll Labels", "Labels (Sheet)"]),
      "Roll Labels"
    );
    assert.equal(
      preferLinkedCatalogName("Labels (Roll)", [
        "Labels (Roll)",
        "Roll Labels",
      ]),
      "Roll Labels"
    );
    assert.equal(
      preferLinkedCatalogName("Business Cards", ["Business Cards", "Roll Labels"]),
      "Business Cards"
    );
    assert.deepEqual(
      findMatchingSetSizeOption(
        [
          { value: "4.75x4.75 in", label: "4.75x4.75 in" },
          { value: "2x3.65", label: "2x3.65" },
        ],
        "4.75x4.75"
      )?.value,
      "4.75x4.75 in"
    );
    assert.equal(
      findMatchingSetSizeOption(
        [
          { value: "2x3.65", label: "2x3.65" },
          { value: "2.5x3.5", label: "2.5x3.5" },
        ],
        "2.50 x 3.50"
      )?.value,
      "2.5x3.5"
    );
  });
});

describe("spec key vs custom fields", () => {
  it("hides CRM spec keys already shown as custom fields", () => {
    const names = ["Color Mode", "Roll Direction", "Width", "Height"];
    assert.equal(specKeyCoveredByCustomFields("COLOR_MODE", names), true);
    assert.equal(specKeyCoveredByCustomFields("ROLL_DIRECTION", names), true);
    assert.equal(specKeyCoveredByCustomFields("SET_SIZE", names), true);
    assert.equal(specKeyCoveredByCustomFields("DIE_NAME", names), false);
    assert.equal(specKeyCoveredByCustomFields("DIE_METHOD", ["Die"]), true);
  });
});

describe("visibleCatalogToggles", () => {
  const toggles = [
    { key: "DOUBLE_SIDED", label: "Double-sided" },
    { key: "DESIGN_SERVICE", label: "Design service" },
    { key: "WINDOW", label: "Window" },
  ];

  it("shows every catalog toggle when hide-empty is off", () => {
    assert.deepEqual(
      visibleCatalogToggles(toggles, [], false).map((t) => t.label),
      ["Double-sided", "Window"]
    );
  });

  it("hides catalog toggles already shown as custom fields", () => {
    assert.deepEqual(
      visibleCatalogToggles(
        [{ key: "ROLL_DIRECTION", label: "Roll direction" }],
        ["Roll direction"],
        false,
        { customFieldNames: ["Roll Direction"], hideCovered: true }
      ),
      []
    );
  });

  it("hides unselected toggles when hide-empty is on", () => {
    assert.deepEqual(
      visibleCatalogToggles(toggles, [], true),
      []
    );
    assert.deepEqual(
      visibleCatalogToggles(toggles, ["Window"], true).map((t) => t.label),
      ["Window"]
    );
  });
});

describe("sentenceCaseSpecLabel", () => {
  it("uses Product-style sentence case, not ALL CAPS", () => {
    assert.equal(
      sentenceCaseSpecLabel("APPAREL_CLIENT_PROVIDED"),
      "Apparel client provided"
    );
    assert.equal(sentenceCaseSpecLabel("SET_SIZE_3"), "Set size 3");
  });
});

describe("hidden floor spec keys", () => {
  it("hides mapper ids, not size or die name", () => {
    assert.equal(isHiddenFloorSpecKey("bazaar_item_id"), true);
    assert.equal(isHiddenFloorSpecKey("BAZAAR_DIE_ID"), true);
    assert.equal(isHiddenFloorSpecKey("SET_SIZE"), false);
    assert.equal(isHiddenFloorSpecKey("DIE_NAME"), false);
  });
});

describe("spec_display", () => {
  it("parses label/value rows and drops ids and empty values", () => {
    const rows = parseSpecDisplay([
      { key: "SIZE", label: "Size", value: "2.65x2.9" },
      { key: "DIE", label: "Die", value: "Stizzy 1g preroll DIELINE" },
      { key: "bazaar_item_id", label: "Item", value: "23" },
      { key: "BAZAAR_DIE_ID", label: "Die id", value: "44" },
      { key: "BOX", label: "Box size", value: "" },
    ]);
    assert.deepEqual(
      rows.map((r) => r.label),
      ["Size", "Die"]
    );
    assert.equal(rows[0]?.value, "2.65x2.9");
  });

  it("Q12 drops Size/Die from the floor list; keeps Box size", () => {
    assert.equal(isSpecDisplayCoveredByCustomFields("SET_SIZE"), true);
    assert.equal(isSpecDisplayCoveredByCustomFields("DIE"), true);
    assert.equal(isSpecDisplayCoveredByCustomFields("BOX_SIZE"), false);
    const floor = floorSpecDisplayRows([
      { key: "SET_SIZE", label: "Size", value: "2.65x2.9" },
      { key: "DIE_NAME", label: "Die", value: "Stizzy" },
      { key: "SIZE", label: "Size", value: "2.65x2.9" },
      { key: "DIE", label: "Die", value: "Stizzy" },
      { key: "BOX", label: "Box size", value: "12x8x4" },
    ]);
    assert.deepEqual(
      floor.map((r) => r.label),
      ["Box size"]
    );
  });

  it("hides Die kind and Die number on the floor; Die stays on the custom field", () => {
    assert.equal(isHiddenFloorSpecKey("DIE_KIND"), true);
    assert.equal(isHiddenFloorSpecKey("Die number"), true);
    assert.equal(specKeyCoveredByCustomFields("DIE_KIND", ["Die"]), true);
    const floor = floorSpecDisplayRows([
      { key: "DIE_KIND", label: "Die kind", value: "existing" },
      { key: "DIE_NUMBER", label: "Die number", value: "DIE-0143" },
      { key: "BOX", label: "Box size", value: "12x8x4" },
    ]);
    assert.deepEqual(
      floor.map((r) => r.label),
      ["Box size"]
    );
  });

  it("drops ROLL_DIRECTION spec_display; keeps Application Service / Box size", () => {
    assert.equal(isSpecDisplayCoveredByCustomFields("ROLL_DIRECTION"), true);
    const floor = floorSpecDisplayRows([
      { key: "ROLL_DIRECTION", label: "Roll direction", value: "1 · Top of Copy" },
      { key: "SET_SIZE", label: "Size", value: "2.65x2.9" },
      { key: "DIE", label: "Die", value: "Stizzy" },
      { key: "APPLICATION", label: "Application Service", value: "Yes" },
      { key: "BOX", label: "Box size", value: "12x8x4" },
    ]);
    assert.deepEqual(
      floor.map((r) => r.label),
      ["Application Service", "Box size"]
    );
    assert.equal(
      floor.some((r) => /top of copy/i.test(r.value)),
      false
    );
  });

  it("prints labelled spec_display first, then uncovered spec_selections and options", () => {
    const rows = webhookSpecRowsForJobTicket({
      spec_selections: {
        ZIPPER: "Child-Resistant (CR) zipper",
        CORNERS: "Rounded",
        GUSSET_SIZE: "2 in (standard)",
        FINISH_BOTH_SIDES: "Yes",
        DESIGN_LIST: "Design A 300\nDesign B 300",
        bazaar_item_id: "23",
      },
      product_options: ["TEAR_NOTCH", "GUSSET"],
      spec_display: [
        { key: "ZIPPER", label: "Zipper", value: "Cr" },
        {
          key: "DESIGN_LIST",
          label: "Design list",
          value: "Design A 300\nDesign B 300",
        },
        { key: "BOX", label: "Box size", value: "12x8x4" },
      ],
    });
    assert.deepEqual(
      rows.map((r) => r.label),
      [
        "Zipper",
        "Box size",
        "Corners",
        "Gusset size",
        "Finish both sides",
        "Tear notch",
        "Gusset",
      ]
    );
    // spec_display carries the website's own display text.
    assert.equal(rows[0]?.value, "Cr");
  });

  it("does not dump raw keys stored on the order specs root", () => {
    const rows = webhookSpecRowsForJobTicket({
      zipper: "Cr",
      corners: "Rounded",
      finish_both_sides: "Yes",
      gusset: true,
    });
    assert.deepEqual(rows, []);
  });

  it("appends cardboard spec_display onto job-ticket rows without duplicates", () => {
    const merged = appendUniqueSpecDisplayRows(
      [{ label: "Materials", value: "Clear PET" }],
      [
        { key: "MATERIALS", label: "Materials", value: "Clear PET" },
        { key: "BOX", label: "Box size", value: "12x8x4" },
        { key: "APPLICATION", label: "Application Service", value: "Yes" },
      ]
    );
    assert.deepEqual(
      merged.map((r) => r.label),
      ["Materials", "Box size", "Application Service"]
    );
  });

  it("does not inherit order-level spec_display onto a multi-item sibling", () => {
    const body = {
      spec_display: [{ key: "SIZE", label: "Size", value: "2.65x2.9" }],
      items: [{}, {}],
    };
    assert.equal(resolveLineSpecDisplay({}, body), null);
    assert.deepEqual(
      resolveLineSpecDisplay(
        { spec_display: [{ key: "SIZE", label: "Size", value: "2x3" }] },
        body
      )?.map((r) => r.value),
      ["2x3"]
    );
  });
});

describe("catalogOptionsForField", () => {
  const catalog = {
    finishingByProduct: {
      "Premium Trading Cards": ["Matte Lamination", "Gloss Lamination"],
      "Roll Labels": ["Matte Lamination"],
    },
    specialEffectsByProduct: {
      "Premium Trading Cards": ["Gold Foil", "Scodix Raised UV — 50 Microns"],
      "Standard Trading Cards": [],
      "Roll Labels": ["1-pass raised UV", "3-pass raised UV"],
    },
  };

  it("returns the product's own special effects (no label UV on trading cards)", () => {
    const opts = catalogOptionsForField("Special effects", "Premium Trading Cards", catalog);
    assert.deepEqual(opts, ["Gold Foil", "Scodix Raised UV — 50 Microns"]);
    assert.equal(opts?.includes("1-pass raised UV"), false);
  });

  it("returns the product's finishing list", () => {
    assert.deepEqual(catalogOptionsForField("Finishing", "Roll Labels", catalog), ["Matte Lamination"]);
  });

  it("matches product names loosely (case / spacing)", () => {
    assert.deepEqual(
      catalogOptionsForField("special  effects", "premium trading cards", catalog),
      ["Gold Foil", "Scodix Raised UV — 50 Microns"]
    );
  });

  it("empty list means the product has none", () => {
    assert.deepEqual(catalogOptionsForField("Special effects", "Standard Trading Cards", catalog), []);
  });

  it("falls back (null) for unknown products, other fields, or no catalog", () => {
    assert.equal(catalogOptionsForField("Special effects", "Mystery Product", catalog), null);
    assert.equal(catalogOptionsForField("Materials", "Roll Labels", catalog), null);
    assert.equal(catalogOptionsForField("Finishing", "", catalog), null);
    assert.equal(catalogOptionsForField("Finishing", "Roll Labels", null), null);
    assert.equal(catalogOptionsForField("Finishing", "Roll Labels", {}), null);
  });

  it("returns a copy so callers cannot mutate the cached catalog", () => {
    const a = catalogOptionsForField("Finishing", "Roll Labels", catalog)!;
    a.push("x");
    assert.deepEqual(catalog.finishingByProduct["Roll Labels"], ["Matte Lamination"]);
  });
});

describe("namedSizeRow — size on cards with no Width / Height", () => {
  const giftBag = {
    spec_display: [{ key: "SET_SIZE", label: "Size", value: "Vogue (16×6×12 in)" }],
    spec_selections: { SET_SIZE: "Vogue (16×6×12 in)" },
  };
  it("shows the picked size when Width / Height are empty (W930-1)", () => {
    for (const size of [undefined, { width: "", height: "" }, { width: null, height: null }, { width: 0, height: 0 }]) {
      assert.deepEqual(namedSizeRow(giftBag, size), {
        key: "SET_SIZE", label: "Size", value: "Vogue (16×6×12 in)",
      });
    }
    assert.equal(namedSizeRow({ spec_selections: { SET_SIZE: '2"x100ft' } }, {width: "", height: ""})?.value, '2"x100ft');
  });
  it("adds nothing when Width / Height show it, or no size was picked", () => {
    assert.equal(namedSizeRow(giftBag, { width: 4, height: "3" }), null);
    assert.equal(namedSizeRow({ spec_selections: { LAMINATION: "Matte" } }, undefined), null);
    assert.equal(namedSizeRow({ spec_selections: { SET_SIZE_3: "custom" } }, undefined), null);
    assert.equal(namedSizeRow(null, undefined), null);
  });
  it("never adds a box's flat sheet next to its real size (W505-1)", () => {
    const box = {
      spec_display: [{ key: "BOX_SIZE", label: "Box size (L×W×H)", value: "4.7x3x9" }],
      spec_selections: { SET_SIZE: "16.01x16.12" },
    };
    assert.equal(namedSizeRow(box, { width: "", height: "" }), null);
  });
});
