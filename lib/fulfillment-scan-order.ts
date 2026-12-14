import { formatOrderDueDisplay } from "./due-date.ts";
import { skuQtySumFromSpecs } from "./skus.ts";
import { webhookPrintQty } from "./webhook-crm-parse.ts";
import {
  dieOrderNumberMatchRank,
  orderMatchesNumberSearch,
} from "./order-number-tokens.ts";

/** Read explicit per-SKU quantities such as "3200 of each of the 15 SKU". */
export function scanQtyPerSkuFromSpecs(
  specs: Record<string, unknown> | null | undefined,
  skuCount: number | null | undefined
): number | null {
  if (!skuCount || skuCount < 1) return null;
  const detail =
    typeof specs?.order_qty_details === "string"
      ? specs.order_qty_details.trim()
      : "";
  if (!detail || !/\b(each|of each)\b/i.test(detail)) return null;

  const eachMatch =
    detail.match(/([\d,]+)\s+(?:of\s+)?each\b/i) ??
    detail.match(/\beach\s*[:=-]?\s*([\d,]+)/i);
  if (!eachMatch) return null;
  const qty = Number.parseInt(eachMatch[1].replace(/,/g, ""), 10);
  if (!Number.isFinite(qty) || qty < 1) return null;

  const countMatch = detail.match(/(?:the\s+)?(\d+)\s+sku\b/i);
  if (countMatch && Number.parseInt(countMatch[1], 10) !== skuCount) {
    return null;
  }
  return qty;
}

/**
 * Job-ticket QR text: `15169-1 (1)` → order `15169-1`, 1 main line item.
 * The count in parentheses is not part of the order number.
 */
export function parseScanQuery(raw: string): {
  orderNumber: string;
  lookupToken: string;
  mainItemCount: number | null;
} {
  const trimmed = raw.trim();
  const withCount = trimmed.match(/^(.*?)\s*\((\d+)\)\s*$/);
  const orderNumber = (withCount ? withCount[1] : trimmed)
    .replace(/\s+/g, " ")
    .trim();
  const n = withCount ? Number(withCount[2]) : NaN;
  const mainItemCount = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  return {
    orderNumber,
    lookupToken: orderNumber.replace(/[%_,()]/g, "").trim().slice(0, 32),
    mainItemCount,
  };
}

export function sanitizeScanLookupToken(value: string): string {
  return parseScanQuery(value).lookupToken;
}

export function pickScannedOrder<
  T extends { title: string; specs?: Record<string, unknown> | null },
>(orders: T[], query: string): T | null {
  const q = parseScanQuery(query).orderNumber;
  if (!q || orders.length === 0) return null;
  const ranked = orders
    .filter((order) => orderMatchesNumberSearch(order, q))
    .sort(
      (a, b) =>
        dieOrderNumberMatchRank(a, q) - dieOrderNumberMatchRank(b, q)
    );
  return ranked[0] ?? null;
}

/** Each field has a display label and an ordered list of key aliases to try (all lowercased). */
const SCAN_SPEC_FIELDS: { label: string; keys: string[] }[] = [
  { label: "Line Item", keys: ["webhook_item_title", "webhook_order_title", "line_item_name", "line item name", "item_name", "item name", "line_item", "line item", "job_name", "job name"] },
  { label: "Category", keys: ["category"] },
  { label: "Product", keys: ["product"] },
  { label: "Materials", keys: ["materials", "material", "stock", "paper stock"] },
  { label: "Special effects", keys: ["special effects", "special_effects"] },
  { label: "Finishing", keys: ["finishing", "finish", "lamination"] },
  { label: "Sides", keys: ["sides"] },
  { label: "Roll Direction", keys: ["roll direction", "roll_direction", "position"] },
  { label: "Color", keys: ["color"] },
  { label: "Color Mode", keys: ["color mode", "color_mode"] },
  { label: "Die", keys: ["die", "die type", "die_type"] },
  { label: "Width", keys: ["width"] },
  { label: "Height", keys: ["height"] },
  { label: "Depth", keys: ["depth", "length"] },
  { label: "Finished Size", keys: ["finished size", "finished_size", "size", "set_size"] },
  { label: "Application", keys: ["application"] },
  { label: "Die Cut", keys: ["die cut", "die_cut"] },
  { label: "Perforation", keys: ["perforation"] },
  { label: "Zipper", keys: ["zipper"] },
  { label: "Corners", keys: ["corners", "corner"] },
  { label: "Gusset size", keys: ["gusset size", "gusset_size", "gusset"] },
  { label: "Options", keys: ["product_options", "options"] },
];

const SKIP_LEFTOVER_KEYS = new Set(
  [
    "quantity",
    "qty",
    "order qty",
    "order_qty",
    "customer name",
    "customer contact",
    "artwork (gdrive link)",
    "artwork",
    "designer",
    "designer_id",
    "designer_name",
    "owner_name",
    "request_owner_name",
    "account_manager",
    "unit price",
    "unit price ($)",
    "billing",
    "skus",
    "card_image",
    "card_images",
    "card_pdf_rev",
    "due_date",
    "due_date_label",
    "locked",
    "reprint",
    "is_key_account",
    "need_a_design",
    "design_fee",
    "spec_display",
    "spec_selections",
    "catalog_source",
    "connected_specs",
    "webhook_order_number",
    "webhook_source",
  ].map((k) => k.toLowerCase())
);

function looksInternalSpecKey(key: string): boolean {
  const k = key.trim().toLowerCase();
  if (SKIP_LEFTOVER_KEYS.has(k)) return true;
  if (k.startsWith("webhook_")) return true;
  if (k.endsWith("_id") || k.endsWith("_url") || k.endsWith("_folder")) return true;
  return false;
}

function isEmptyValue(v: unknown): boolean {
  return v === null || v === undefined || v === "" || v === false;
}

function displayValue(raw: unknown): string | null {
  if (isEmptyValue(raw)) return null;
  if (typeof raw === "boolean") return raw ? "Yes" : "No";
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return displayValue(JSON.parse(trimmed));
      } catch {
        /* keep the raw string */
      }
    }
    return trimmed;
  }
  if (Array.isArray(raw)) {
    const parts = raw.map(displayValue).filter((s): s is string => Boolean(s));
    return parts.length ? parts.join(", ") : null;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    return displayValue(
      rec.display_value ?? rec.label ?? rec.name ?? rec.value
    );
  }
  return String(raw).trim() || null;
}

/** Case-insensitive lookup on specs and/or custom-field name maps. */
export function specValueByNames(
  bag: Record<string, unknown> | null | undefined,
  names: string[]
): string | null {
  if (!bag) return null;
  const byLower = new Map(
    Object.entries(bag).map(([k, v]) => [k.toLowerCase(), v])
  );
  for (const name of names) {
    const shown = displayValue(byLower.get(name.toLowerCase()));
    if (shown) return shown;
  }
  return null;
}

export function mergeScanNamedValues(
  specs: Record<string, unknown> | null | undefined,
  fieldValuesByName: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(specs ?? {})) {
    if (!isEmptyValue(v)) out[k.toLowerCase()] = v;
  }
  for (const [k, v] of Object.entries(fieldValuesByName)) {
    if (!isEmptyValue(v)) out[k.toLowerCase()] = v;
  }
  return out;
}

function formatDueYmd(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export type ScanSpecLine = { label: string; value: string };

function parseSpecDisplayRows(raw: unknown): ScanSpecLine[] {
  if (!Array.isArray(raw)) return [];
  const rows: ScanSpecLine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const value = displayValue(rec.value);
    if (!value) continue;
    const labelRaw = typeof rec.label === "string" ? rec.label.trim() : "";
    const key = typeof rec.key === "string" ? rec.key.trim() : "";
    const label =
      labelRaw ||
      (key
        ? key.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
        : "Spec");
    if (looksInternalSpecKey(label) || looksInternalSpecKey(key)) continue;
    rows.push({ label, value });
  }
  return rows;
}

function labelKey(label: string): string {
  return label.trim().toLowerCase().replace(/[\s_-]+/g, " ");
}

export function scanQtyFromSpecs(
  specs: Record<string, unknown> | null | undefined,
  named: Record<string, unknown>
): number | null {
  const fromName =
    named["order qty"] ?? named.quantity ?? named.qty ?? named["order_qty"];
  const n = typeof fromName === "number" ? fromName : Number(fromName);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);

  const rec = (specs ?? {}) as {
    order_qty?: unknown;
    quantity?: unknown;
    Quantity?: unknown;
  };
  const print = webhookPrintQty(
    {
      order_qty: rec.order_qty,
      quantity: rec.quantity ?? rec.Quantity,
    },
    []
  );
  if (print != null && print > 0) return Math.floor(print);

  const sku = skuQtySumFromSpecs(specs);
  return sku > 0 ? sku : null;
}

export function buildScanCardDisplay(args: {
  specs: Record<string, unknown> | null | undefined;
  dueDate: string | null | undefined;
  fieldValuesByName?: Record<string, unknown>;
}): {
  qty: number | null;
  specLines: ScanSpecLine[];
  dueDisplay: string;
} {
  const named = mergeScanNamedValues(args.specs, args.fieldValuesByName ?? {});
  const specLines: ScanSpecLine[] = [];
  const used = new Set<string>();

  const pushLine = (label: string, value: string) => {
    const key = labelKey(label);
    if (!key || used.has(key)) return;
    if (/^(none|n\/a)$/i.test(value.trim())) return;
    used.add(key);
    specLines.push({ label, value });
  };

  const qty = scanQtyFromSpecs(args.specs, named);
  if (qty != null) pushLine("Qty", String(qty));

  for (const field of SCAN_SPEC_FIELDS) {
    const value = specValueByNames(named, field.keys);
    if (!value) continue;
    if (labelKey(field.label) === "die cut" && specValueByNames(named, ["die"])) {
      continue;
    }
    pushLine(field.label, value);
  }

  for (const [name, raw] of Object.entries(args.fieldValuesByName ?? {})) {
    if (looksInternalSpecKey(name)) continue;
    const value = displayValue(raw);
    if (!value) continue;
    pushLine(name, value);
  }

  for (const row of parseSpecDisplayRows(args.specs?.spec_display)) {
    pushLine(row.label, row.value);
  }
  return {
    qty,
    specLines,
    dueDisplay: formatOrderDueDisplay(args.dueDate, args.specs, formatDueYmd),
  };
}

export function scanOwnerNameFromSpecs(
  specs: Record<string, unknown> | null | undefined
): string | null {
  return specValueByNames(specs, [
    "owner_name",
    "request_owner_name",
    "account_manager",
  ]);
}

export function scanDesignerNameFromSpecs(
  specs: Record<string, unknown> | null | undefined
): string | null {
  return specValueByNames(specs, ["designer_name"]);
}

export function nestedCustomer(
  raw: unknown
): {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
} | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== "object") return null;
  const c = row as {
    id?: unknown;
    name?: unknown;
    email?: unknown;
    phone?: unknown;
  };
  if (typeof c.id !== "string") return null;
  return {
    id: c.id,
    name: typeof c.name === "string" ? c.name : null,
    email: typeof c.email === "string" ? c.email : null,
    phone: typeof c.phone === "string" ? c.phone : null,
  };
}

export type ScanPartLocation = {
  id: string;
  title: string;
  query: string;
  columnName: string;
};

/**
 * Quantity shown for each Final Production SKU page.
 * "QTY each" applies to every page. A single specs row often stores the
 * order total, so it is used only when every page has its own quantity.
 * Otherwise the order total is split evenly.
 */
export function scanSkuLineQtys(input: {
  skus: { qty?: number | null }[];
  totalQty?: number | null;
  qtyPerSku?: number | null;
}): (number | null)[] {
  const list = input.skus;
  const ownQtyCount = list.filter(
    (sku) => typeof sku.qty === "number" && sku.qty > 0
  ).length;
  const split =
    input.totalQty && input.totalQty > 0 && list.length > 0
      ? Math.round(input.totalQty / list.length)
      : null;
  const eachQty =
    input.qtyPerSku && input.qtyPerSku > 0
      ? input.qtyPerSku
      : ownQtyCount === list.length
        ? null
        : split;
  return list.map((sku) =>
    ownQtyCount === list.length &&
    typeof sku.qty === "number" &&
    sku.qty > 0
      ? Math.floor(sku.qty)
      : eachQty
  );
}

/** One row per grouped part: `0467-1` + board column name. */
export function scanPartLocationsFromMembers(
  members: Array<{ id: string; title: string; column_id: string | null }>,
  columnNameById: Map<string, string>
): ScanPartLocation[] {
  return members.map((m) => ({
    id: m.id,
    title: m.title.replace(/^ORD-\d{4}-/i, "").trim() || m.title,
    query: m.title,
    columnName:
      (m.column_id ? columnNameById.get(m.column_id)?.trim() : null) ||
      "Unknown",
  }));
}

export type JobCardSkuLine = { name: string; qty: number };

/**
 * SKU lines exactly as the job card has them — the source of truth for
 * packing slips / box labels and the Scan SKU Qty. Final Production PDF pages
 * beyond these lines (bag + label combos, front/back) are artwork only.
 *
 * - 2+ SKU rows, each with a qty → those rows (15857-1: 6 × 256).
 * - 1 row and card `sku_qty` 1 → that row (15453-1: 1 × 500).
 * - 1 row and card `sku_qty` N > 1 → the row's qty split into N designs
 *   (15708-1: 3,840 → 2 × 1,920) — only when it divides evenly.
 * - Otherwise (no qty on a row, or one row with no sku_qty) → [] so callers
 *   keep the older Final-Production-page behavior.
 */
export function jobCardSkuLines(
  skus: { name?: string | null; qty?: number | null }[],
  configuredSkuQty?: unknown
): JobCardSkuLine[] {
  const rows = skus.map((sku, index) => ({
    name: (sku.name ?? "").trim() || `SKU ${index + 1}`,
    qty:
      typeof sku.qty === "number" && Number.isFinite(sku.qty) && sku.qty > 0
        ? Math.floor(sku.qty)
        : 0,
  }));
  if (rows.length === 0 || rows.some((row) => row.qty <= 0)) return [];
  if (rows.length > 1) return rows;

  const configured = Math.floor(Number(configuredSkuQty));
  if (!Number.isFinite(configured) || configured < 1) return [];
  if (configured === 1) return rows;

  const designs = Math.min(configured, 200);
  const { name, qty: total } = rows[0];
  // Never invent per-SKU quantities the card doesn't support.
  if (total % designs !== 0) return [];
  return Array.from({ length: designs }, (_, index) => ({
    name: `${name} · design ${index + 1}`,
    qty: total / designs,
  }));
}
