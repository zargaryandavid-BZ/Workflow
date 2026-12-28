import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  loadOrderExportData,
  type OrderExportData,
  type OrderExportSkuRow,
} from "@/lib/button-automation-order-data";
import {
  generatePackingSlipPdf,
  generateThermalBoxSlipPdf,
  packingSlipOrderLabel,
  type ThermalSlipBox,
} from "@/lib/packing-slip-pdf";
import { generateSummaryPackingSlipPdf } from "@/lib/packing-slip-summary-pdf";
import { defaultDeliveryAddress } from "@/lib/shipping-address";
import type { SkuItem } from "@/lib/skus";
import { jobCardSkuLines } from "@/lib/fulfillment-scan-order";
import {
  SENDER_PACKING_SPEC_KEY,
  senderPackingFromSlipBoxes,
} from "@/lib/sender-packing";
import { artworkPagesForSku, skuDisplayName } from "@/lib/scan-artwork-labels";
import type { FedExRateOption, ShippingDeliveryAddress } from "@/lib/types";
import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "order-assets";

export type PackingSlipBoxInput = {
  boxNumber?: number;
  sizeLabel?: string;
  weightLbs?: number;
  lines?: { skuId?: string; qty?: number; fromQty?: number }[];
};

export function normalizeSlipBoxes(
  raw: PackingSlipBoxInput[] | undefined
): ThermalSlipBox[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const boxes = raw
    .map((box, index) => ({
      boxNumber:
        typeof box?.boxNumber === "number" && box.boxNumber > 0
          ? Math.floor(box.boxNumber)
          : index + 1,
      sizeLabel:
        typeof box?.sizeLabel === "string" && box.sizeLabel.trim()
          ? box.sizeLabel.trim().slice(0, 80)
          : undefined,
      weightLbs:
        typeof box?.weightLbs === "number" &&
        Number.isFinite(box.weightLbs) &&
        box.weightLbs > 0
          ? Math.round(box.weightLbs * 100) / 100
          : undefined,
      lines: (Array.isArray(box?.lines) ? box.lines : [])
        .map((line) => ({
          skuId: typeof line?.skuId === "string" ? line.skuId.trim() : "",
          qty:
            typeof line?.qty === "number" && Number.isFinite(line.qty)
              ? Math.max(0, Math.floor(line.qty))
              : 0,
          fromQty:
            typeof line?.fromQty === "number" &&
            Number.isFinite(line.fromQty) &&
            line.fromQty > 0
              ? Math.floor(line.fromQty)
              : undefined,
        }))
        .filter((line) => line.skuId && line.qty > 0),
    }))
    .filter((box) => box.boxNumber > 0);
  return boxes.length > 0 ? boxes : undefined;
}

export type PackingSlipPageSize = "letter" | "4x6" | "summary";

/** Body value → page size. "summary" = letter packing slip built from the boxes. */
export function parsePackingSlipPageSize(raw: unknown): PackingSlipPageSize {
  return raw === "4x6" || raw === "summary" ? raw : "letter";
}

/** Ship-to + ship-via for the summary slip: latest shipping request, else order fields. */
async function loadSummaryShipping(exportData: OrderExportData): Promise<{
  shipTo: ShippingDeliveryAddress | null;
  shipVia: string | null;
  tracking: string[];
}> {
  const orderFields: Record<string, unknown> = {};
  for (const field of exportData.customFields) {
    const value = exportData.fieldValues[field.id];
    if (value != null && value !== "") orderFields[field.name] = value;
  }
  let saved: ShippingDeliveryAddress | null = null;
  let shipVia: string | null = null;
  const tracking: string[] = [];
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("shipping_requests")
      .select("client_choice, fedex_selection, delivery_address, fedex_tracking_number")
      .eq("order_id", exportData.order.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const row = data as {
      client_choice: string | null;
      fedex_selection: FedExRateOption | null;
      delivery_address: ShippingDeliveryAddress | null;
      fedex_tracking_number: string | null;
    } | null;
    if (row) {
      saved = row.delivery_address ?? null;
      if (row.client_choice === "pickup") shipVia = "Customer pickup";
      else if (row.client_choice === "uber") shipVia = "Uber";
      else if (row.fedex_selection?.serviceName) shipVia = row.fedex_selection.serviceName;
      if (row.fedex_tracking_number) tracking.push(row.fedex_tracking_number);
    }
  } catch (err) {
    console.error("[packing-slip summary] shipping request", err);
  }
  const addr = defaultDeliveryAddress(orderFields, saved, {
    name: exportData.customerName !== "—" ? exportData.customerName : null,
  });
  const hasAddress = Boolean(addr.street || addr.city);
  return { shipTo: hasAddress ? addr : null, shipVia, tracking };
}

export function packingSlipPartFromOrderNumber(orderNumber: string): number {
  const m = String(orderNumber).trim().match(/-(\d+)\s*$/);
  if (!m) return 1;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/** Longest a slip waits for first-time artwork rendering before printing without it. */
const ARTWORK_WAIT_MS = 45_000;

/**
 * Stacked print JPEG (Artwork + foil / Spot UV) for the packing slip.
 *
 * Returns BOTH the composite URL map AND the expanded SKU list from the proof
 * system. When the production PDF has more pages than specs.skus (e.g. 15-page
 * PDF for a 1-SKU order), expandedSkus has one entry per PDF page, which lets
 * the caller build one packing-slip cell per page.
 */
export async function loadPackingSlipCompositePreviewUrls(
  orderId: string,
  skus: SkuItem[]
): Promise<{ compositeUrls: Map<string, string>; expandedSkus: SkuItem[] }> {
  const compositeUrls = new Map<string, string>();
  if (skus.length === 0) return { compositeUrls, expandedSkus: skus };

  try {
    const { loadRespondCustomerProofForOrderId, generateApprovalLayerPreviewsForOrder } = await import(
      "@/lib/approval-layer-previews"
    );
    const { ensurePrintProofJpeg } = await import("@/lib/flatten-print-proof");

    // Ensure layer previews exist for this order before loading them.
    // Job-ticket does this; packing slip was missing it — so multi-SKU orders
    // that hadn't been through the approval send flow had no artwork at all.
    const adminForGen = createAdminClient();
    const { data: order } = await adminForGen
      .from("orders")
      .select("id, title, tenant_id, specs")
      .eq("id", orderId)
      .maybeSingle();
    if (order?.tenant_id) {
      // First-time rasterize of a many-page Final PDF can take minutes (12 pages
      // ≈ 2.5 min) — longer than the function limit, so the slip never came back
      // and every retry started over. Wait at most ARTWORK_WAIT_MS; past that,
      // print without the missing pictures and let the rasterize finish after
      // the response so the next print has them.
      const generation = generateApprovalLayerPreviewsForOrder({
        id: order.id as string,
        title: String(order.title ?? ""),
        tenant_id: order.tenant_id as string,
        specs: (order.specs ?? {}) as never,
      })
        .then(() => true)
        .catch((err) => {
          console.warn(
            "[packing-slip] generate layer previews failed:",
            err instanceof Error ? err.message : err
          );
          return true;
        });
      const done = await Promise.race([
        generation,
        new Promise<false>((resolve) => setTimeout(() => resolve(false), ARTWORK_WAIT_MS)),
      ]);
      if (!done) {
        console.warn(
          `[packing-slip] artwork still rendering after ${ARTWORK_WAIT_MS / 1000}s for ${orderId}; printing without it`
        );
        try {
          after(() => generation);
        } catch {
          // Outside a request scope: the promise still runs while the process lives.
        }
      }
    }

    const proof = await loadRespondCustomerProofForOrderId(
      orderId,
      skus as never
    );
    // proof.skus is already aligned to PDF page count via alignSkusToPdfPages:
    // for a 15-page PDF with 1 SKU in specs, proof.skus has 15 entries
    // (1 real + 14 synthetic __pdf_page_N__).
    const expandedSkus = (proof.skus as SkuItem[]).length > 0
      ? (proof.skus as SkuItem[])
      : skus;

    const previews = proof.layerPreviews as Record<
      string,
      {
        fileId: string;
        rev: string;
        page: number;
        layers: { id: string; name: string }[];
      }
    >;
    if (Object.keys(previews).length === 0) {
      return { compositeUrls, expandedSkus };
    }

    const admin = createAdminClient();
    const pathToSku = new Map<string, string>();

    // Parallelize artwork JPEG generation — for a 15-SKU order serial calls
    // would take 30-45 s and likely time out. Run all pages concurrently.
    await Promise.all(
      Object.entries(previews).map(async ([skuId, p]) => {
        const path = await ensurePrintProofJpeg(admin, p);
        if (path) pathToSku.set(path, skuId);
      })
    );
    if (pathToSku.size > 0) {
      const { data: signed } = await admin.storage
        .from(BUCKET)
        .createSignedUrls([...pathToSku.keys()], 180);

      for (const row of signed ?? []) {
        if (row.path && row.signedUrl && !row.error) {
          const skuId = pathToSku.get(row.path);
          if (skuId) compositeUrls.set(skuId, row.signedUrl);
        }
      }
    }

    return { compositeUrls, expandedSkus };
  } catch (err) {
    console.error("[generate-packing-slip] composite preview load", err);
  }

  return { compositeUrls, expandedSkus: skus };
}

export async function generatePackingSlipPdfFromExport(
  exportData: OrderExportData,
  opts: {
    part: number;
    totalParts: number;
    blind?: boolean;
    poNumber?: string;
    /** Only include these SKU IDs (undefined / empty = all). */
    selectedSkuIds?: string[];
    /** Per-SKU qty overrides from the modal's "Copy QTY" column. */
    copyQties?: Record<string, number>;
    /** "one_per_slip" forces SKU_PER_PAGE = 1 inside the PDF generator. */
    layout?: "multiple" | "one_per_slip";
    /** Total boxes — pre-fills the BOX section on the slip. */
    boxCount?: number;
    /** Sender thermal labels; "summary" = letter packing slip from the boxes. */
    pageSize?: PackingSlipPageSize;
    boxes?: ThermalSlipBox[];
    /** 4×6 only: add the Packing Pallet Slip as the last page. */
    palletSlip?: boolean;
  }
): Promise<{ buffer: Buffer }> {
  // Load composite artwork URLs from the proof/layer-preview system.
  // For a 15-page PDF with 1 SKU in specs, compositeUrls has 15 entries
  // (one per page) and expandedSkus has 15 items (1 real + 14 synthetic).
  const { compositeUrls, expandedSkus } =
    await loadPackingSlipCompositePreviewUrls(exportData.order.id, exportData.skus);

  const specs = (exportData.order.specs ?? {}) as Record<string, unknown>;
  const configuredSkuQty = Math.floor(Number(specs.sku_qty ?? 0));

  // "Multi-page single-SKU" pattern: production PDF has more pages than
  // specs.skus entries (e.g. 15-page PDF for a 1-SKU order). The expanded
  // SKU list from the proof system gives us one entry per PDF page.
  // Rule (per user): SKU count = PDF page count. Per-SKU qty = totalQty ÷
  // sku_qty when configured, otherwise show totalQty on each cell.
  const isMultiPageSingleSku = expandedSkus.length > exportData.skus.length;

  let pdfData: OrderExportData;

  // Job card is the source of truth for SKU lines + qty (Scan, slip, labels).
  // Extra Final Production pages (bag + label combos, front/back) are artwork
  // only — never extra SKUs with the total split across them.
  const cardLines = jobCardSkuLines(exportData.skus, specs.sku_qty);
  const useCardLines =
    cardLines.length > 0 &&
    (isMultiPageSingleSku || cardLines.length !== exportData.skus.length);

  if (useCardLines) {
    const skuRows: OrderExportSkuRow[] = cardLines.map((line, i) => {
      const id = expandedSkus[i]?.id ?? exportData.skus[i]?.id ?? `__pdf_page_${i + 1}__`;
      const baseRow = exportData.skuRows[i];
      // Combos (jar + lid): 40 pages for 20 SKUs → SKU i's pictures are its own
      // pages side by side, not page i (which was Design 1's lid on "Design 2").
      const pageUrls = artworkPagesForSku(expandedSkus, cardLines.length, i)
        .map((page) => compositeUrls.get(page.id))
        .filter((url): url is string => Boolean(url));
      return {
        id,
        index: i + 1,
        name: skuDisplayName(line.name),
        qty: line.qty,
        imageLinks: pageUrls.length > 0 ? pageUrls : (baseRow?.imageLinks ?? []),
        imageFiles: baseRow?.imageFiles ?? [],
      };
    });
    pdfData = {
      ...exportData,
      skuRows,
      skus: skuRows.map((r) => ({ id: r.id, name: r.name, qty: r.qty })),
    };
  } else if (isMultiPageSingleSku) {
    const baseRow = exportData.skuRows[0]; // the one real SKU row (may have gallery images)
    const galleryImages = baseRow?.imageFiles ?? [];

    // Per-cell qty: divide total by the larger of sku_qty spec or PDF page count.
    const divisor =
      configuredSkuQty >= expandedSkus.length
        ? configuredSkuQty
        : expandedSkus.length;
    const perQty =
      exportData.totalQty != null
        ? Math.round(exportData.totalQty / divisor)
        : null;

    const skuRows: OrderExportSkuRow[] = expandedSkus.map((sku, i) => {
      const compositeUrl = compositeUrls.get(sku.id);
      // Gallery images are sorted by position; assume position i → PDF page i+1.
      const galleryImg = galleryImages[i];
      const imageLinks = [compositeUrl, galleryImg?.url].filter(
        (u): u is string => Boolean(u)
      );
      // Prefer gallery image file name (e.g. "Sour Diesel") as the SKU label;
      // fall back to the sku name from specs or a generic "SKU N".
      const name = galleryImg
        ? galleryImg.name.replace(/\.\w+$/, "").trim()
        : sku.name.trim();
      return {
        id: sku.id,
        index: i + 1,
        name: name || `SKU ${i + 1}`,
        // Per user rule: "if no qty mention for each SKU just set total"
        qty: perQty ?? exportData.totalQty,
        imageLinks,
        imageFiles: galleryImg ? [galleryImg] : [],
      };
    });

    pdfData = {
      ...exportData,
      skuRows,
      // Update skus so the header shows the correct SKU count (15, not 1).
      // totalQty stays unchanged — it's the total across all cells.
      skus: skuRows.map((r) => ({ id: r.id, name: r.name, qty: r.qty })),
    };
  } else {
    // Normal path: map composite URLs to existing skuRows.
    const skuRows: OrderExportSkuRow[] = exportData.skuRows.map((row) => {
      const compositeUrl = compositeUrls.get(row.id);
      if (compositeUrl) return { ...row, imageLinks: [compositeUrl] };
      return row;
    });
    pdfData = { ...exportData, skuRows };
  }

  // ── Apply modal selections ───────────────────────────────────────────────
  // 1. Filter to selected SKUs only (if the user deselected some).
  // 2. Override each SKU's qty with the Copy QTY the user typed.
  const { selectedSkuIds, copyQties } = opts;

  if (selectedSkuIds && selectedSkuIds.length > 0) {
    const keepSet = new Set(selectedSkuIds);
    pdfData = {
      ...pdfData,
      skuRows: pdfData.skuRows.filter((r) => keepSet.has(r.id)),
      skus: pdfData.skus.filter((s) => keepSet.has(s.id)),
    };
  }

  if (copyQties && Object.keys(copyQties).length > 0) {
    pdfData = {
      ...pdfData,
      skuRows: pdfData.skuRows.map((r) =>
        copyQties[r.id] != null ? { ...r, qty: copyQties[r.id] } : r
      ),
      skus: pdfData.skus.map((s) =>
        copyQties[s.id] != null ? { ...s, qty: copyQties[s.id] } : s
      ),
    };
  }

  // Recalculate totalQty from (possibly filtered + overridden) SKUs.
  const newTotal = pdfData.skus.reduce(
    (sum, s) => sum + (typeof s.qty === "number" ? s.qty : 0),
    0
  );
  if (newTotal > 0) {
    pdfData = { ...pdfData, totalQty: newTotal };
  }

  if (opts.pageSize === "summary" && opts.boxes && opts.boxes.length > 0) {
    const orderLabel = opts.blind
      ? (opts.poNumber?.trim() || "Order")
      : packingSlipOrderLabel(
          pdfData.orderNumberDisplay || pdfData.orderNumber,
          pdfData.orderNumber,
          opts.totalParts
        );
    const customerName =
      pdfData.customerName && pdfData.customerName !== "—" ? pdfData.customerName : "";
    const shipping = await loadSummaryShipping(pdfData);
    const buffer = await generateSummaryPackingSlipPdf({
      orderLabel,
      customerName,
      poNumber: opts.blind ? null : opts.poNumber ?? null,
      blind: Boolean(opts.blind),
      shipTo: shipping.shipTo
        ? {
            company: customerName || null,
            name:
              shipping.shipTo.name && shipping.shipTo.name !== customerName
                ? shipping.shipTo.name
                : null,
            lines: [
              shipping.shipTo.street,
              [shipping.shipTo.city, [shipping.shipTo.state, shipping.shipTo.zip].filter(Boolean).join(" ")]
                .filter(Boolean)
                .join(", "),
              shipping.shipTo.phone ?? "",
            ],
          }
        : { company: customerName || "Customer", lines: [] },
      shipVia: shipping.shipVia,
      trackingNumbers: shipping.tracking,
      skus: pdfData.skuRows.flatMap((row, index) => {
        const sku = { id: row.id, name: row.name, number: index + 1 };
        const pageId = `__pdf_page_${index + 1}__`;
        return row.id === pageId ? [sku] : [sku, { ...sku, id: pageId }];
      }),
      boxes: opts.boxes,
    });
    return { buffer };
  }

  if (opts.pageSize === "4x6" && opts.boxes && opts.boxes.length > 0) {
    const orderLabel = opts.blind
      ? (opts.poNumber?.trim() || "Order")
      : packingSlipOrderLabel(
          pdfData.orderNumberDisplay || pdfData.orderNumber,
          pdfData.orderNumber,
          opts.totalParts
        );
    const buffer = await generateThermalBoxSlipPdf({
      orderLabel,
      customerName:
        pdfData.customerName && pdfData.customerName !== "—"
          ? pdfData.customerName
          : "",
      skus: pdfData.skuRows.flatMap((row, index) => {
        // Alias entries share the real SKU's number so labels read 1, 2, 3…
        const sku = {
          id: row.id,
          name: row.name,
          imageUrl: row.imageLinks[0] ?? null,
          number: index + 1,
        };
        const pageId = `__pdf_page_${index + 1}__`;
        return row.id === pageId ? [sku] : [sku, { ...sku, id: pageId }];
      }),
      boxes: opts.boxes,
      layout: opts.layout === "one_per_slip" ? "one_per_slip" : "multiple",
      palletSlip: opts.palletSlip,
    });
    return { buffer };
  }

  const { buffer } = await generatePackingSlipPdf(pdfData, {
    part: opts.part,
    totalParts: opts.totalParts,
    blind: Boolean(opts.blind),
    poNumber: opts.poNumber,
    oneSkuPerSlip: opts.layout === "one_per_slip",
    boxCount: opts.boxCount,
  });
  return { buffer };
}

export async function generatePackingSlipPdfBuffer(
  supabase: SupabaseClient,
  orderId: string,
  tenantId: string,
  tenantName: string
): Promise<
  { buffer: Buffer; orderNumber: string; part: number; totalParts: number } | {
    error: string;
    status: number;
  }
> {
  let exportData: OrderExportData | null;
  try {
    exportData = await loadOrderExportData(
      supabase,
      orderId,
      tenantId,
      tenantName
    );
  } catch (err) {
    console.error("[generate-packing-slip] loadOrderExportData", err);
    return { error: "Failed to load order data for packing slip", status: 500 };
  }
  if (!exportData) {
    return { error: "Order not found", status: 404 };
  }

  const groupSize =
    exportData.groupSize != null && exportData.groupSize >= 1
      ? exportData.groupSize
      : 1;
  const part = Math.min(
    packingSlipPartFromOrderNumber(exportData.orderNumber),
    groupSize
  );
  const totalParts = groupSize;

  try {
    const { buffer } = await generatePackingSlipPdfFromExport(exportData, {
      part,
      totalParts,
    });
    if (!buffer?.length) {
      return { error: "Packing slip PDF was empty", status: 500 };
    }
    return { buffer, orderNumber: exportData.orderNumber, part, totalParts };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to generate packing slip";
    console.error("[generate-packing-slip]", err);
    return { error: message, status: 500 };
  }
}

/** No-login Sender print. Same PDF options as the staff generate route. */
export async function generateFloorPackingSlip(
  supabase: SupabaseClient,
  orderId: string,
  tenantId: string,
  tenantName: string,
  body: {
    part?: number;
    totalParts?: number;
    layout?: "multiple" | "one_per_slip";
    pageSize?: PackingSlipPageSize;
    boxes?: PackingSlipBoxInput[];
    palletSlip?: boolean;
  }
): Promise<
  { buffer: Buffer; orderNumber: string; part: number; totalParts: number } | {
    error: string;
    status: number;
  }
> {
  let exportData: OrderExportData | null;
  try {
    exportData = await loadOrderExportData(
      supabase,
      orderId,
      tenantId,
      tenantName
    );
  } catch (err) {
    console.error("[floor-packing-slip] loadOrderExportData", err);
    return { error: "Failed to load order data for packing slip", status: 500 };
  }
  if (!exportData) {
    return { error: "Order not found", status: 404 };
  }

  const groupSize =
    exportData.groupSize != null && exportData.groupSize >= 1
      ? exportData.groupSize
      : 1;
  const requestedPart =
    typeof body.part === "number" && body.part >= 1 ? Math.floor(body.part) : 1;
  const requestedTotal =
    typeof body.totalParts === "number" && body.totalParts >= 1
      ? Math.floor(body.totalParts)
      : groupSize;
  const totalParts = Math.max(requestedTotal, requestedPart, groupSize);
  const part = Math.min(requestedPart, totalParts);

  try {
    const { buffer } = await generatePackingSlipPdfFromExport(exportData, {
      part,
      totalParts,
      layout: body.layout === "one_per_slip" ? "one_per_slip" : "multiple",
      pageSize: parsePackingSlipPageSize(body.pageSize),
      boxes: normalizeSlipBoxes(body.boxes),
      palletSlip:
        typeof body.palletSlip === "boolean" ? body.palletSlip : undefined,
    });
    if (!buffer?.length) {
      return { error: "Packing slip PDF was empty", status: 500 };
    }
    await saveSenderPacking(supabase, orderId, tenantId, normalizeSlipBoxes(body.boxes));
    return { buffer, orderNumber: exportData.orderNumber, part, totalParts };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to generate packing slip";
    console.error("[floor-packing-slip]", err);
    return { error: message, status: 500 };
  }
}

/**
 * Remember the Sender's box sizes/weights on the order so Ready to Ship can
 * offer them when the order was not repacked. Best effort: never fails the slip.
 */
export async function saveSenderPacking(
  supabase: SupabaseClient,
  orderId: string,
  tenantId: string,
  boxes: ThermalSlipBox[] | undefined
): Promise<void> {
  const packing = senderPackingFromSlipBoxes(boxes);
  if (!packing) return;
  try {
    const { data } = await supabase
      .from("orders")
      .select("specs")
      .eq("id", orderId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!data) return;
    const specs = ((data as { specs?: unknown }).specs ?? {}) as Record<string, unknown>;
    const { error } = await supabase
      .from("orders")
      .update({ specs: { ...specs, [SENDER_PACKING_SPEC_KEY]: packing } })
      .eq("id", orderId)
      .eq("tenant_id", tenantId);
    if (error) console.warn("[sender-packing] save failed", error.message);
  } catch (err) {
    console.warn("[sender-packing] save failed", err);
  }
}
