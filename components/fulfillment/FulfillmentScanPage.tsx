"use client";

import { ScanProductionNotes } from "@/components/fulfillment/ScanProductionNotes";
import { artworkPerSku, artworkTileTitle, skuDisplayName } from "@/lib/scan-artwork-labels";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleCheck,
  GripVertical,
  Loader2,
  MapPinCheck,
  Package,
  PackageCheck,
  Plus,
  SwitchCamera,
  Trash2,
  Truck,
  X,
  LineChart,
} from "lucide-react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { formatPhoneDisplay } from "@/lib/sms-phone";
import { Modal } from "@/components/ui/modal";
import type { BoardColumn } from "@/lib/types";
import {
  SCAN_CAMERA_EVENT,
  SCAN_CONFIGURE_EVENT,
  SCAN_FOCUS_EVENT,
  SCAN_LOADING_EVENT,
  SCAN_QUERY_EVENT,
} from "@/components/fulfillment/FulfillmentNav";
import {
  MAX_SCAN_BUTTONS,
  SCAN_STATION_STORAGE_KEY,
  newScanButton,
  parseScanStation,
  scanButtonsForStation,
  serializeScanButtons,
  type ScanActionButton,
  type ScanStation,
} from "@/lib/fulfillment-scan-config";
import { ReadyToShipPopup } from "@/components/notify/ReadyToShipPopup";
import { ScanDeliveryHistory } from "@/components/fulfillment/ScanDeliveryHistory";
import {
  PickupAlreadyDoneError,
  PickupConfirmationModal,
  type PickupFinishedChoice,
  type PickupSaveInput,
  type PickupSaveOutcome,
  type PickupWindowStatus,
} from "@/components/fulfillment/PickupConfirmationModal";
import {
  SCAN_SHIPPING_ACTION_BTN,
  SCAN_SHIPPING_ACTION_BTN_READY,
  ScanShippingSlipButtons,
} from "@/components/fulfillment/ScanShippingSlipButtons";
import { scanSkuLineQtys } from "@/lib/fulfillment-scan-order";
import { finishedCustomerSmsKind } from "@/lib/net-terms-fulfill";
import type { QrScannerController } from "@/lib/scan-qr-camera";
import { resetMobileZoom, scrollToTopFrom } from "@/lib/fit-mobile-viewport";
import type { CustomField, OrderWithRelations } from "@/lib/types";

/** True only on phones — used to decide camera auto-open and inline mode. */
function isPhoneScan(): boolean {
  return /Mobi|Android|iPhone/i.test(navigator.userAgent);
}

/**
 * True on phones AND tablets (including iPadOS 13+ which sends a Mac UA).
 * Used to require a tap-to-confirm before executing scan actions.
 */
function isTouchScan(): boolean {
  if (isPhoneScan()) return true;
  // iPadOS 13+ disguises itself as Macintosh; real Macs have 0 touch points.
  if (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    return true;
  return false;
}

function isFinishedReviewRequestColumn(name: string | null | undefined) {
  return finishedCustomerSmsKind(name) === "review";
}

interface OrderResult {
  id: string;
  title: string;
  due_date: string | null;
  due_display?: string | null;
  column_id: string;
  column_name: string | null;
  spec_lines?: { label: string; value: string }[];
  qty?: number | null;
  final_artwork_sku_count?: number | null;
  qty_per_sku?: number | null;
  /** Job card SKU lines + qty (source of truth for SKU count / labels). */
  card_sku_lines?: { name: string; qty: number }[];
  order_number?: string | null;
  main_item_count?: number | null;
  group_parts?: {
    id: string;
    title: string;
    query: string;
    columnName: string;
  }[];
  specs?: {
    quantity?: unknown;
    stock?: unknown;
    finish?: unknown;
    size?: unknown;
    color?: unknown;
    production_notes?: unknown;
  };
  customer: { id: string; name: string | null; email: string | null; phone: string | null } | null;
  thumbnail_url: string | null;
  sku_images?: {
    sku_id: string;
    sku_name: string;
    url: string;
    qty?: number | null;
  }[];
  owner_name: string | null;
  designer_name: string | null;
  billing: { deposit: number | null; balance: number | null } | null;
  shipping_request?: {
    token: string | null;
    client_choice: "pickup" | "delivery" | "uber" | "curri" | null;
    status: string | null;
  } | null;
  last_sms_at?: string | null;
}

const ACTION_ICON_COLORS = [
  "bg-blue-50 text-blue-700",
  "bg-emerald-50 text-emerald-700",
  "bg-amber-50 text-amber-700",
  "bg-slate-100 text-slate-600",
  "bg-violet-50 text-violet-700",
  "bg-rose-50 text-rose-700",
];

function ActionGlyph({ index }: { index: number }) {
  const cls = "h-4 w-4";
  const i = index % 5;
  if (i === 0) return <PackageCheck className={cls} />;
  if (i === 1) return <MapPinCheck className={cls} />;
  if (i === 2) return <Truck className={cls} />;
  if (i === 3) return <CircleCheck className={cls} />;
  return <CheckCircle2 className={cls} />;
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  } catch {
    return iso;
  }
}

function SkuQtyList({
  count,
  lines,
}: {
  count: number;
  lines: { id: string; label: string; name: string; qty: number | null }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function onDoc(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const badge = (
    <span className="inline-flex items-center justify-center rounded-full bg-blue-600 px-2.5 py-0.5 text-[13px] font-bold text-white md:text-[15px]">
      {count.toLocaleString()} SKU
    </span>
  );
  if (lines.length === 0) return badge;

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center justify-center rounded-full bg-blue-600 px-2.5 py-0.5 text-[13px] font-bold text-white hover:bg-blue-700 md:text-[15px]"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {count.toLocaleString()} SKU
      </button>
      {open ? (
        <div className="absolute left-0 z-40 mt-1 w-max min-w-[18rem] max-w-[24rem] rounded-xl border border-slate-200 bg-white py-1.5 shadow-lg">
          {lines.map((line) => {
            const showName =
              line.name.length > 0 &&
              line.name.toLowerCase() !== line.label.toLowerCase();
            return (
              <div
                key={line.id}
                className="flex items-baseline gap-3 px-3 py-1.5 text-[13px] md:text-[15px]"
              >
                <span className="shrink-0 font-semibold text-slate-900">
                  {line.label}
                </span>
                {showName ? (
                  <span className="min-w-0 flex-1 truncate text-slate-700">
                    {line.name}
                  </span>
                ) : (
                  <span className="flex-1" />
                )}
                <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                  {line.qty != null ? line.qty.toLocaleString() : "—"}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function isLate(due: string | null): boolean {
  if (!due) return false;
  return new Date(due) < new Date();
}

function ScanSpecValue({ label, value }: { label: string; value: string }) {
  const isCategory = label.trim().toLowerCase() === "category";
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] md:text-[15px] font-semibold text-slate-900">
      {isCategory ? (
        <Package className="h-3.5 w-3.5 shrink-0 text-slate-500" />
      ) : null}
      <span className="min-w-0 break-words">{value}</span>
    </span>
  );
}

function MainOrderItemsCount({
  count,
  parts,
  currentOrderId,
}: {
  count: number | null | undefined;
  parts: {
    id: string;
    title: string;
    query: string;
    columnName: string;
  }[];
  currentOrderId: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const label = count != null ? String(count) : "—";
  if (parts.length === 0) {
    return (
      <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-blue-600 px-2 py-0.5 text-[13px] font-bold text-white md:text-[15px]">
        {label}
      </span>
    );
  }

  function openPart(part: (typeof parts)[number]) {
    setOpen(false);
    if (part.id === currentOrderId) return;
    window.dispatchEvent(
      new CustomEvent(SCAN_QUERY_EVENT, { detail: { query: part.query } })
    );
  }

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-w-6 items-center justify-center rounded-full bg-blue-600 px-2 py-0.5 text-[13px] font-bold text-white hover:bg-blue-700 md:text-[15px]"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        {label}
      </button>
      {open ? (
        <div className="absolute left-0 z-40 mt-1 w-max min-w-[16rem] rounded-xl border border-slate-200 bg-white py-1.5 shadow-lg">
          {parts.map((p) => {
            const isCurrent = p.id === currentOrderId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => openPart(p)}
                className={cn(
                  "flex w-full flex-nowrap items-center gap-4 whitespace-nowrap px-3 py-1.5 text-left text-[13px] md:text-[15px]",
                  isCurrent ? "bg-blue-50" : "hover:bg-slate-50"
                )}
              >
                <span className="shrink-0 font-semibold tabular-nums text-slate-900">
                  {p.title}
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-md px-1.5 py-0.5",
                    isFinishedReviewRequestColumn(p.columnName)
                      ? "bg-red-600 font-semibold text-white"
                      : "bg-blue-600 font-semibold text-white"
                  )}
                >
                  {p.columnName}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** 2×N grid spec table — label and value on the same line. */
function ScanSpecTable({
  rows,
}: {
  rows: { label: string; value: string }[];
}) {
  if (rows.length === 0) {
    return <p className="text-[12px] md:text-[14px] text-slate-400">No spec data</p>;
  }
  // Full-width labels (long text fields that shouldn't be squeezed into half a row)
  const FULL_WIDTH_LABELS = new Set(["line item", "designer information", "production notes", "options", "special effects"]);
  const isFullWidth = (label: string) => FULL_WIDTH_LABELS.has(label.toLowerCase());

  // Build display rows: full-width rows stay alone; others pair up
  type DisplayRow = { type: "pair"; left: typeof rows[0]; right: typeof rows[0] | null } | { type: "full"; row: typeof rows[0] };
  const displayRows: DisplayRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (isFullWidth(row.label)) {
      displayRows.push({ type: "full", row });
      i++;
    } else {
      const next = rows[i + 1] && !isFullWidth(rows[i + 1].label) ? rows[i + 1] : null;
      displayRows.push({ type: "pair", left: row, right: next });
      i += next ? 2 : 1;
    }
  }

  return (
    <dl className="bg-white">
      {displayRows.map((dr, idx) =>
        dr.type === "full" ? (
          <div
            key={idx}
            className={cn("flex items-start gap-2 px-4 py-2.5", idx > 0 && "border-t border-slate-100")}
          >
            <dt className="shrink-0 text-[11px] md:text-[13px] text-slate-400">{dr.row.label}:</dt>
            <dd className="min-w-0 flex-1">
              <ScanSpecValue label={dr.row.label} value={dr.row.value} />
            </dd>
          </div>
        ) : (
          <div
            key={idx}
            className={cn("grid grid-cols-2 gap-px", idx > 0 && "border-t border-slate-100")}
          >
            {[dr.left, dr.right].map((row, j) =>
              row ? (
                <div
                  key={j}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2.5",
                    j === 0 && dr.right && "border-r border-slate-100"
                  )}
                >
                  <dt className="shrink-0 text-[11px] md:text-[13px] text-slate-400">{row.label}:</dt>
                  <dd className="min-w-0 flex-1">
                    <ScanSpecValue label={row.label} value={row.value} />
                  </dd>
                </div>
              ) : (
                <div key={j} />
              )
            )}
          </div>
        )
      )}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Pinned spec table with collapsible "More details"
// ---------------------------------------------------------------------------

function PinnedSpecTable({
  order,
  specsArr,
}: {
  order: OrderResult;
  specsArr: { label: string; value: string }[];
}) {
  const [expanded, setExpanded] = useState(false);

  const PINNED = ["line item", "qty", "sku qty", "category", "product"];
  const getVal = (label: string) =>
    specsArr.find(r => r.label.toLowerCase() === label)?.value ?? null;

  const lineItem = getVal("line item");
  const ttlQty   = getVal("qty") ?? (order.qty != null ? String(order.qty) : "—");
  const cardLines = order.card_sku_lines ?? [];
  // Job card wins; Final Production PDF page count only when the card has no
  // usable SKU lines (bag + label combos have extra pages that aren't SKUs).
  const skuCount =
    cardLines.length > 0
      ? cardLines.length
      : order.final_artwork_sku_count && order.final_artwork_sku_count > 0
        ? order.final_artwork_sku_count
        : order.sku_images?.length;
  const category = getVal("category");
  const product  = getVal("product");
  const rest     = specsArr.filter(r => !PINNED.includes(r.label.toLowerCase()));

  function PinnedCell({ label, value, border = false }: { label: string; value: string | null; border?: boolean }) {
    return (
      <div className={cn("flex items-baseline gap-2 px-4 py-2.5", border && "border-l border-slate-100")}>
        <span className="shrink-0 text-[11px] md:text-[13px] text-slate-400">{label}:</span>
        <span className="min-w-0 break-words text-[13px] md:text-[15px] font-semibold text-slate-900">{value ?? "—"}</span>
      </div>
    );
  }

  function SkuQtyCell() {
    const images = order.sku_images ?? [];
    // Combos: 40 artwork pictures for 20 job-card SKUs → "40 labels · 2 per SKU".
    const labelsPerSku =
      cardLines.length > 0
        ? artworkPerSku(cardLines.length, images.filter((i) => i.url).length)
        : null;
    const parsedTotal = Number(String(ttlQty).replace(/,/g, ""));
    const lineQtys = scanSkuLineQtys({
      skus: images.map((sku) => ({ qty: sku.qty })),
      totalQty:
        Number.isFinite(parsedTotal) && parsedTotal > 0
          ? parsedTotal
          : order.qty,
      qtyPerSku: order.qty_per_sku,
    });
    const lines =
      cardLines.length > 0
        ? cardLines.map((line, index) => ({
            id: `card-${index}`,
            label: `SKU ${index + 1}`,
            name: skuDisplayName(line.name),
            qty: line.qty,
          }))
        : images.map((sku, index) => ({
            id: `${sku.sku_id}-${index}`,
            label: `SKU ${index + 1}`,
            name: skuDisplayName(sku.sku_name),
            qty: lineQtys[index] ?? null,
          }));
    return (
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <span className="shrink-0 text-[11px] text-slate-400 md:text-[13px]">
          SKU Qty:
        </span>
        {skuCount ? (
          <>
            <SkuQtyList count={skuCount} lines={lines} />
            {labelsPerSku ? (
              <span
                className="inline-flex items-center justify-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[12px] font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 md:text-[14px]"
                title="The artwork has more than one label per SKU (e.g. jar + lid)"
              >
                {(skuCount * labelsPerSku).toLocaleString()} labels · {labelsPerSku} per SKU
              </span>
            ) : null}
            {order.qty_per_sku && order.qty_per_sku > 0 ? (
              <span className="inline-flex items-center justify-center rounded-full bg-blue-600 px-2.5 py-0.5 text-[13px] font-bold text-white md:text-[15px]">
                {order.qty_per_sku.toLocaleString()} QTY each
              </span>
            ) : null}
          </>
        ) : (
          <span className="text-[13px] font-semibold text-slate-900 md:text-[15px]">
            —
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="relative rounded-xl border border-slate-200 bg-white">
      {/* Row 1: Order Number + Main order items (one cell) | Line Item */}
      <div className="grid grid-cols-2 border-b border-slate-100">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-4 py-2.5">
          <span className="inline-flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-[11px] md:text-[13px] text-slate-400">Order Number:</span>
            <span className="text-[13px] md:text-[15px] font-semibold text-slate-900">
              {order.order_number?.trim() || order.title}
            </span>
          </span>
          <span className="inline-flex min-w-0 items-baseline gap-1.5">
            <span className="shrink-0 text-[11px] md:text-[13px] text-slate-400">Main order items:</span>
            <MainOrderItemsCount
              count={order.main_item_count}
              parts={order.group_parts ?? []}
              currentOrderId={order.id}
            />
          </span>
        </div>
        <PinnedCell label="Line Item" value={lineItem} border />
      </div>
      {/* Row 2: SKU Qty | Total Qty */}
      <div className="grid grid-cols-2 border-b border-slate-100">
        <SkuQtyCell />
        <PinnedCell label="Total Qty" value={ttlQty} border />
      </div>
      {/* Row 3: Category | Product */}
      <div className={cn("grid grid-cols-2", rest.length > 0 && "border-b border-slate-100")}>
        <PinnedCell label="Category" value={category} />
        <PinnedCell label="Product" value={product} border />
      </div>
      {/* Collapsible "More details" */}
      {rest.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setExpanded(v => !v)}
            className="flex w-full items-center gap-2 px-4 py-2 text-left hover:bg-slate-50"
          >
            <span className="text-[10px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
              More details
            </span>
            <div className="flex-1 border-t border-slate-100" />
            <svg
              className={cn("h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform", expanded && "rotate-180")}
              viewBox="0 0 20 20" fill="currentColor"
            >
              <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z" clipRule="evenodd" />
            </svg>
          </button>
          {expanded && <ScanSpecTable rows={rest} />}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shipping reminder section
// ---------------------------------------------------------------------------

const SHIPPING_LABELS: Record<string, { label: string; color: string }> = {
  pickup:   { label: "Pickup",   color: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  delivery: { label: "FedEx",    color: "bg-blue-50 text-blue-700 border-blue-200" },
  uber:     { label: "Uber",     color: "bg-slate-800 text-white border-slate-800" },
  curri:    { label: "Curri",    color: "bg-orange-50 text-orange-700 border-orange-200" },
};

const BASE_URL = "https://workflow-rho-one.vercel.app";

function ShippingReminderSection({
  order,
}: {
  order: OrderResult;
}) {
  const [sending, setSending] = useState<"pickup" | "shipping" | null>(null);
  const [sent, setSent]       = useState<"pickup" | "shipping" | null>(null);
  const [smsError, setSmsError] = useState<string | null>(null);

  const sr = order.shipping_request;
  const choice = sr?.client_choice ?? null;
  const token  = sr?.token ?? null;
  const phone  = order.customer?.phone ?? null;
  const slipNumber = order.order_number?.trim() || order.title;
  const groupSize = Math.max(1, order.main_item_count ?? 1);

  const lastSentLabel = order.last_sms_at
    ? new Date(order.last_sms_at).toLocaleString("en-US", {
        month: "short", day: "numeric", year: "numeric",
        hour: "numeric", minute: "2-digit",
      })
    : null;
  const shippingUrl = token ? `${BASE_URL}/shipping/${token}` : null;

  const choiceMeta = choice ? SHIPPING_LABELS[choice] : null;

  async function sendReminder(type: "pickup" | "shipping") {
    if (!phone) return;
    setSending(type);
    setSmsError(null);
    setSent(null);

    let body = "";
    if (type === "pickup") {
      if (choice === "pickup") {
        body = `Hi, this is Bazaar Printing. Kindly reminder your order ${order.title} is ready to pickup.`;
      } else {
        // Awaiting — send the portal link
        body = shippingUrl
          ? `Hi, this is Bazaar Printing. Your order ${order.title} is ready. View order and choose pickup or delivery: ${shippingUrl}`
          : `Hi, this is Bazaar Printing. Your order ${order.title} is ready. Please contact us to arrange pickup or delivery.`;
      }
    } else {
      body = shippingUrl
        ? `Hi, this is Bazaar Printing. Your order ${order.title} is ready. View order and choose pickup or delivery: ${shippingUrl}`
        : `Hi, this is Bazaar Printing. Your order ${order.title} is ready. Please contact us to arrange shipping.`;
    }

    try {
      const res = await fetch(`/api/orders/${order.id}/actions/quick-sms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, body }),
      });
      const json = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Failed to send SMS");
      setSent(type);
      setTimeout(() => setSent(null), 4000);
    } catch (err) {
      setSmsError(err instanceof Error ? err.message : "Failed to send SMS");
    } finally {
      setSending(null);
    }
  }

  return (
    <div>
      <p className="mb-3 text-[11px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
        Shipping
      </p>
      <div className="overflow-hidden rounded-xl border border-slate-100 bg-slate-50 p-3">
        {/* Delivery method badge */}
        {sr && <div className="mb-3 flex items-center gap-2">
          <span className="text-[12px] md:text-[14px] text-slate-500">Delivery option:</span>
          {choiceMeta ? (
            <span className={cn("rounded-full border px-2.5 py-0.5 text-[11px] md:text-[13px] font-semibold", choiceMeta.color)}>
              {choiceMeta.label}
            </span>
          ) : (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] md:text-[13px] font-semibold text-amber-700">
              Awaiting
            </span>
          )}
          {!phone && (
            <span className="ml-auto text-[11px] md:text-[13px] text-slate-400">No phone on file</span>
          )}
        </div>}

        {/* Extra info for delivery types */}
        {choice === "delivery" && (
          <p className="mb-3 text-[12px] md:text-[14px] text-slate-500">FedEx — print shipping label</p>
        )}

        <div className="flex flex-col gap-2">
          {/* SMS reminder — primary CTA after shipping portal sent */}
          {sr && (choice === "pickup" || choice === null) && (
            <button
              type="button"
              disabled={!phone || sending !== null}
              onClick={() => void sendReminder(choice === "pickup" ? "pickup" : "shipping")}
              className={cn(
                "inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl px-4 text-[14px] font-semibold transition-colors",
                sent !== null
                  ? "bg-emerald-600 text-white"
                  : phone
                    ? "bg-slate-900 text-white hover:bg-slate-700"
                    : "cursor-not-allowed bg-slate-100 text-slate-400"
              )}
            >
              {sending !== null ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              ) : sent !== null ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : choice === "pickup" ? (
                <Package className="h-4 w-4 shrink-0" />
              ) : (
                <Truck className="h-4 w-4 shrink-0" />
              )}
              {sending !== null
                ? "Sending…"
                : sent !== null
                  ? "Reminder Sent ✓"
                  : choice === "pickup"
                    ? "Send Pickup Reminder"
                    : "Send Shipping Reminder"}
            </button>
          )}

          {/* Print + Download — secondary, side by side */}
          <ScanShippingSlipButtons
            orderId={order.id}
            orderNumber={slipNumber}
            groupSize={groupSize}
            compact
            skuImages={order.sku_images}
            totalQty={order.qty}
            qtyPerSku={order.qty_per_sku}
            cardSkuLines={order.card_sku_lines}
          />
        </div>

        {sr && lastSentLabel && (
          <p className="mt-2 text-[11px] md:text-[13px] text-slate-400">Last sent: {lastSentLabel}</p>
        )}

        {smsError && (
          <p className="mt-2 text-[12px] md:text-[14px] text-red-600">{smsError}</p>
        )}
      </div>
    </div>
  );
}

type ActionFeedback =
  | { phase: "loading"; label: string }
  | { phase: "ok"; label: string; column: string }
  | { phase: "error"; message: string };

function ActionFeedbackPopup({
  feedback,
  onClose,
}: {
  feedback: ActionFeedback;
  onClose: () => void;
}) {
  useEffect(() => {
    if (feedback.phase === "loading") return;
    const ms = feedback.phase === "ok" ? 1800 : 2800;
    const t = window.setTimeout(onClose, ms);
    return () => window.clearTimeout(t);
  }, [feedback, onClose]);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4"
      onClick={feedback.phase === "loading" ? undefined : onClose}
    >
      <div
        className="flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl bg-white px-6 py-8 text-center shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {feedback.phase === "loading" ? (
          <>
            <Loader2 className="h-12 w-12 animate-spin text-slate-800" />
            <p className="text-base font-semibold text-slate-900">Working…</p>
            <p className="text-sm text-slate-500">{feedback.label}</p>
          </>
        ) : null}
        {feedback.phase === "ok" ? (
          <>
            <CircleCheck className="h-12 w-12 text-emerald-600" />
            <p className="text-base font-semibold text-slate-900">Implemented</p>
            <p className="text-sm text-slate-600">
              {feedback.label}
              {feedback.column ? (
                <>
                  {" "}
                  — moved to{" "}
                  <span className="font-semibold">{feedback.column}</span>
                </>
              ) : null}
            </p>
          </>
        ) : null}
        {feedback.phase === "error" ? (
          <>
            <p className="text-base font-semibold text-red-700">Couldn’t complete</p>
            <p className="text-sm text-slate-600">{feedback.message}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings panel
// ---------------------------------------------------------------------------

function SortableActionRow({
  button,
  columns,
  onChange,
  onRemove,
}: {
  button: ScanActionButton;
  columns: BoardColumn[];
  onChange: (next: Partial<ScanActionButton>) => void;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: button.id });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
      }}
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2",
        isDragging && "bg-white shadow-md"
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label="Drag to reorder"
        className="flex h-8 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-slate-600 active:cursor-grabbing"
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <input
        value={button.label}
        onChange={(e) => onChange({ label: e.target.value })}
        placeholder="Button name"
        className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 text-[13px] font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-300"
      />
      <select
        value={button.columnId ?? ""}
        onChange={(e) => onChange({ columnId: e.target.value || null })}
        className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 text-[13px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-300"
      >
        <option value="">— not configured —</option>
        {columns.map((col) => (
          <option key={col.id} value={col.id}>
            {col.name}
          </option>
        ))}
      </select>
      <div className="flex shrink-0 rounded-md border border-slate-200 bg-white p-0.5">
        <button
          type="button"
          aria-pressed={button.receiver}
          title="Show for Receiver"
          onClick={() => {
            const receiver = !button.receiver;
            const sender = receiver || button.sender ? button.sender : true;
            onChange({ receiver, sender });
          }}
          className={cn(
            "h-7 rounded px-2 text-[11px] font-medium",
            button.receiver
              ? "bg-slate-900 text-white"
              : "text-slate-500 hover:text-slate-800"
          )}
        >
          Receiver
        </button>
        <button
          type="button"
          aria-pressed={button.sender}
          title="Show for Sender"
          onClick={() => {
            const sender = !button.sender;
            const receiver = sender || button.receiver ? button.receiver : true;
            onChange({ receiver, sender });
          }}
          className={cn(
            "h-7 rounded px-2 text-[11px] font-medium",
            button.sender
              ? "bg-slate-900 text-white"
              : "text-slate-500 hover:text-slate-800"
          )}
        >
          Sender
        </button>
      </div>
      <button
        type="button"
        aria-label="Remove button"
        onClick={onRemove}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-white hover:text-red-600"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}

function SettingsPanel({
  columns,
  buttons,
  onSave,
  onClose,
}: {
  columns: BoardColumn[];
  buttons: ScanActionButton[];
  onSave: (buttons: ScanActionButton[]) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ScanActionButton[]>(buttons);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  function patch(id: string, next: Partial<ScanActionButton>) {
    setDraft((prev) => prev.map((b) => (b.id === id ? { ...b, ...next } : b)));
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setDraft((prev) => {
      const oldIndex = prev.findIndex((b) => b.id === active.id);
      const newIndex = prev.findIndex((b) => b.id === over.id);
      if (oldIndex < 0 || newIndex < 0) return prev;
      return arrayMove(prev, oldIndex, newIndex);
    });
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const cleaned = draft.map((b) => ({
        ...b,
        label: b.label.trim() || "Action",
      }));
      await onSave(cleaned);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between px-6 pt-6">
          <h2 className="text-base font-semibold text-slate-900">Scan actions</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 hover:bg-slate-100">
            <X className="h-4 w-4 text-slate-500" />
          </button>
        </div>
        <p className="px-6 pt-1 text-[13px] text-slate-500">
          Rename, drag to reorder, or remove buttons. Each one moves the scanned order to the column you pick. Use Receiver / Sender on the right to choose which Scan station sees the button (default Receiver).
        </p>

        <div className="mt-4 flex min-h-0 flex-col gap-2 overflow-y-auto px-6">
          {draft.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 px-3 py-6 text-center text-[13px] text-slate-400">
              No scan buttons yet.
            </p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={draft.map((b) => b.id)}
                strategy={verticalListSortingStrategy}
              >
                {draft.map((button) => (
                  <SortableActionRow
                    key={button.id}
                    button={button}
                    columns={columns}
                    onChange={(next) => patch(button.id, next)}
                    onRemove={() =>
                      setDraft((prev) => prev.filter((b) => b.id !== button.id))
                    }
                  />
                ))}
              </SortableContext>
            </DndContext>
          )}
        </div>

        <div className="px-6 pt-3">
          <button
            type="button"
            disabled={draft.length >= MAX_SCAN_BUTTONS}
            onClick={() => setDraft((prev) => [...prev, newScanButton()])}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-blue-700 hover:text-blue-800 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            Add button
          </button>
        </div>

        {error && (
          <p className="px-6 pt-2 text-[12px] md:text-[14px] text-red-600">{error}</p>
        )}

        <div className="flex justify-end gap-2 px-6 py-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-200 px-4 py-1.5 text-[13px] hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

interface Props {
  columns: BoardColumn[];
  initialButtons: ScanActionButton[];
  tenantName: string;
  customFields: CustomField[];
  smsConfigured: boolean;
  /** Public kiosk: `/api/kiosk/<token>`. Defaults to staff `/api/fulfillment/scan`. */
  scanApiBase?: string;
}

export function FulfillmentScanPage({ columns, initialButtons, tenantName, customFields, smsConfigured, scanApiBase }: Props) {
  const scanBase = scanApiBase ?? "/api/fulfillment/scan";
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [order, setOrder] = useState<OrderResult | null>(null);
  // Multi-item boxes this order is packed in (badge under the column).
  const [orderBoxes, setOrderBoxes] = useState<
    {
      id: string;
      name: string;
      status: string;
      quantity: number;
      carrier: string | null;
      trackingNumber: string | null;
      shippedAt: string | null;
    }[]
  >([]);
  const orderIdForBoxes = order?.id ?? null;
  useEffect(() => {
    setOrderBoxes([]);
    if (!orderIdForBoxes) return;
    let cancelled = false;
    fetch(`/api/multiitem-boxes/by-order?order_id=${encodeURIComponent(orderIdForBoxes)}`, {
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { boxes?: typeof orderBoxes } | null) => {
        if (!cancelled && json?.boxes) setOrderBoxes(json.boxes);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [orderIdForBoxes]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraInline, setCameraInline] = useState(false);
  const [cameraSession, setCameraSession] = useState(0);
  const [cameraFacing, setCameraFacing] = useState<"user" | "environment">(
    "user"
  );
  const [cameraSwitching, setCameraSwitching] = useState(false);
  const cameraFacingRef = useRef(cameraFacing);
  cameraFacingRef.current = cameraFacing;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<QrScannerController | null>(null);
  const lookupSequenceRef = useRef(0);
  // Set by a camera scan so the loaded order is fitted to the phone screen.
  const fitAfterCameraScanRef = useRef(false);
  const layoutRootRef = useRef<HTMLDivElement>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<{ label: string; column: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<ActionFeedback | null>(
    null
  );
  const [actingOn, setActingOn] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<ScanActionButton | null>(null);
  const [scanButtons, setScanButtons] = useState<ScanActionButton[]>(initialButtons);
  const [scanStation, setScanStation] = useState<ScanStation>("receiver");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [readyToShipPopup, setReadyToShipPopup] = useState<{
    order: OrderWithRelations;
    columnId: string;
    buttonId: string;
    label: string;
  } | null>(null);
  const [pickupOpen, setPickupOpen] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  useEffect(() => {
    const open = () => setShowSettings(true);
    window.addEventListener(SCAN_CONFIGURE_EVENT, open);
    return () => window.removeEventListener(SCAN_CONFIGURE_EVENT, open);
  }, []);

  useEffect(() => {
    try {
      setScanStation(
        parseScanStation(localStorage.getItem(SCAN_STATION_STORAGE_KEY))
      );
    } catch {
      /* ignore */
    }
  }, []);

  const visibleScanButtons = useMemo(
    () => scanButtonsForStation(scanButtons, scanStation),
    [scanButtons, scanStation]
  );
  const pickupFinishedChoices = useMemo<PickupFinishedChoice[]>(() => {
    return (["review", "no_review"] as const).map((kind) => {
      const column =
        columns.find(
          (candidate) => finishedCustomerSmsKind(candidate.name) === kind
        ) ?? null;
      const button =
        column == null
          ? null
          : scanButtons.find((candidate) => candidate.columnId === column.id) ??
            null;
      return {
        kind,
        columnName:
          column?.name ??
          (kind === "review"
            ? "Finished: Review Request"
            : "Finished: No Review Request"),
        buttonId: button?.id ?? null,
      };
    });
  }, [columns, scanButtons]);

  function selectScanStation(next: ScanStation) {
    setScanStation(next);
    try {
      localStorage.setItem(SCAN_STATION_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }

  function openCamera() {
    // The header camera button starts a fresh scan, even when an order or an
    // existing camera session is currently displayed.
    lookupSequenceRef.current += 1;
    setLoading(false);
    setOrder(null);
    setQuery("");
    setLookupError(null);
    setActionResult(null);
    setActionError(null);
    setActionFeedback(null);
    setActingOn(null);
    setPendingAction(null);
    setReadyToShipPopup(null);
    setPickupOpen(false);
    setLightboxUrl(null);
    window.dispatchEvent(
      new CustomEvent(SCAN_LOADING_EVENT, { detail: { loading: false } })
    );
    const inline =
      isPhoneScan() || window.matchMedia("(max-width: 767px)").matches;
    setCameraInline(inline);
    setCameraSession((session) => session + 1);
    setCameraOpen(true);
  }

  function switchCamera() {
    if (cameraSwitching) return;
    const previous = cameraFacing;
    const next = cameraFacing === "user" ? "environment" : "user";
    setCameraFacing(next);
    const scanner = scannerRef.current;
    if (!scanner) return;
    setCameraSwitching(true);
    void scanner
      .setCamera(next)
      .catch(async (err) => {
        console.error("[scan-camera-switch]", err);
        setCameraFacing(previous);
        try {
          await scanner.setCamera(previous);
        } catch (restoreErr) {
          console.error("[scan-camera-restore]", restoreErr);
        }
      })
      .finally(() => setCameraSwitching(false));
  }

  // Listen for camera-open event (dispatched by nav or other callers)
  useEffect(() => {
    function onCamera(e: Event) {
      const open = (e as CustomEvent<{ open?: boolean }>).detail?.open;
      if (open === false) {
        setCameraOpen(false);
      } else {
        openCamera();
      }
    }
    window.addEventListener(SCAN_CAMERA_EVENT, onCamera);
    return () => window.removeEventListener(SCAN_CAMERA_EVENT, onCamera);
  }, []);

  // Auto-open camera on mobile when the page first loads
  useEffect(() => {
    if (
      isPhoneScan() ||
      window.matchMedia("(max-width: 767px)").matches
    ) {
      setCameraInline(true);
      setCameraOpen(true);
    }
  }, []);

  // QrScanner lifecycle — starts when cameraOpen, cleans up on close
  useEffect(() => {
    if (!cameraOpen) return;
    let destroyed = false;
    void (async () => {
      if (destroyed || !videoRef.current) return;
      const { startQrScanner } = await import("@/lib/scan-qr-camera");
      if (destroyed || !videoRef.current) return;
      let scanner: QrScannerController | null = null;
      try {
        scanner = await startQrScanner(
          videoRef.current,
          (code) => {
            scanner?.stop();
            scanner?.destroy();
            scanner = null;
            scannerRef.current = null;
            setCameraOpen(false);
            fitAfterCameraScanRef.current = true;
            resetMobileZoom();
            window.dispatchEvent(
              new CustomEvent(SCAN_QUERY_EVENT, { detail: { query: code } })
            );
          },
          cameraFacingRef.current
        );
      } catch (err) {
        console.error("[scan-camera]", err);
        if (!destroyed) setCameraOpen(false);
        return;
      }
      if (destroyed) {
        scanner.stop();
        scanner.destroy();
        return;
      }
      scannerRef.current = scanner;
    })();
    return () => {
      destroyed = true;
      if (scannerRef.current) {
        scannerRef.current.stop();
        scannerRef.current.destroy();
        scannerRef.current = null;
      }
      setCameraSwitching(false);
    };
  }, [cameraOpen, cameraSession]);

  // Mobile browsers can detach or pause the video track when orientation
  // changes. Re-select the active physical camera after the layout settles.
  useEffect(() => {
    if (!cameraOpen) return;
    let timer: number | null = null;
    let portrait = window.innerHeight >= window.innerWidth;

    const recoverCamera = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const scanner = scannerRef.current;
        if (!scanner) return;
        setCameraSwitching(true);
        void scanner
          .setCamera(cameraFacingRef.current)
          .catch((err) => console.error("[scan-camera-rotate]", err))
          .finally(() => setCameraSwitching(false));
      }, 400);
    };
    const onResize = () => {
      const nextPortrait = window.innerHeight >= window.innerWidth;
      if (nextPortrait === portrait) return;
      portrait = nextPortrait;
      recoverCamera();
    };

    window.addEventListener("orientationchange", recoverCamera);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("orientationchange", recoverCamera);
      window.removeEventListener("resize", onResize);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [cameraOpen]);

  const lookup = useCallback(async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    const sequence = ++lookupSequenceRef.current;
    setLoading(true);
    window.dispatchEvent(new CustomEvent(SCAN_LOADING_EVENT, { detail: { loading: true } }));
    setLookupError(null);
    setOrder(null);
    setActionResult(null);
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = await fetch(`${scanBase}?q=${encodeURIComponent(trimmed)}`);
      const json = await res.json();
      if (sequence !== lookupSequenceRef.current) return;
      if (!res.ok) {
        setLookupError(json.error ?? "Order not found");
      } else {
        setOrder(json as OrderResult);
      }
    } catch {
      if (sequence !== lookupSequenceRef.current) return;
      setLookupError("Network error");
    } finally {
      if (sequence !== lookupSequenceRef.current) return;
      setLoading(false);
      window.dispatchEvent(new CustomEvent(SCAN_LOADING_EVENT, { detail: { loading: false } }));
      if (fitAfterCameraScanRef.current) {
        fitAfterCameraScanRef.current = false;
        // After the order renders: undo any zoom and show it from the top.
        window.requestAnimationFrame(() => {
          resetMobileZoom();
          scrollToTopFrom(layoutRootRef.current);
        });
      }
    }
  }, [scanBase]);

  // Listen for scan query events dispatched from the nav input
  useEffect(() => {
    function onQuery(e: Event) {
      const q = (e as CustomEvent<{ query: string }>).detail?.query;
      if (q) void lookup(q);
    }
    window.addEventListener(SCAN_QUERY_EVENT, onQuery);
    return () => window.removeEventListener(SCAN_QUERY_EVENT, onQuery);
  }, [lookup]);

  async function handleAction(
    button: ScanActionButton,
    options?: { skipPhoneConfirm?: boolean }
  ) {
    if (!order || !button.columnId) return;
    const targetColumn = columns.find(
      (column) => column.id === button.columnId
    );
    // Ready to Ship columns always open the box-size popup — on the staff page
    // and on the no-login floor / kiosk page (via `<scanApiBase>/ready-to-ship`).
    const opensShippingSetup = targetColumn?.kind === "ready_to_ship";
    if (
      isTouchScan() &&
      !opensShippingSetup &&
      !options?.skipPhoneConfirm &&
      pendingAction?.id !== button.id
    ) {
      setPendingAction(button);
      return;
    }
    setPendingAction(null);
    setActingOn(button.id);
    setActionResult(null);
    setActionError(null);
    setActionFeedback({ phase: "loading", label: button.label });
    try {
      if (opensShippingSetup) {
        const orderRes = await fetch(
          scanApiBase
            ? `${scanApiBase}/ready-to-ship/order?orderId=${encodeURIComponent(order.id)}`
            : `/api/orders/${order.id}`
        );
        const orderJson = await orderRes.json().catch(() => ({})) as {
          error?: string;
          order?: OrderWithRelations;
        };
        if (!orderRes.ok || !orderJson.order) {
          throw new Error(orderJson.error ?? "Could not load shipping details");
        }
        setActionFeedback(null);
        setReadyToShipPopup({
          order: orderJson.order,
          columnId: button.columnId,
          buttonId: button.id,
          label: button.label,
        });
        return;
      }

      const res = await fetch(`${scanBase}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: order.id, button_id: button.id }),
      });
      const json = await res.json();
      if (!res.ok) {
        const message = json.error ?? "Failed";
        setActionError(message);
        setActionFeedback({ phase: "error", message });
      } else {
        const column = json.column_name ?? "";
        markOrderColumn(json.column_id, column);
        setActionResult({
          label: button.label,
          column,
        });
        setActionFeedback({
          phase: "ok",
          label: button.label,
          column,
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network error";
      setActionError(message);
      setActionFeedback({ phase: "error", message });
    } finally {
      setActingOn(null);
    }
  }

  async function loadPickupStatus(): Promise<PickupWindowStatus> {
    if (!order) throw new Error("Scan an order first.");
    const response = await fetch(
      `${scanBase}/pickup?order_id=${encodeURIComponent(order.id)}`,
      { cache: "no-store" }
    );
    const json = (await response.json().catch(() => ({}))) as Partial<
      PickupWindowStatus
    > & { error?: string };
    if (!response.ok) {
      throw new Error(json.error ?? "Could not load this order");
    }
    return {
      codeRequired: json.codeRequired === true,
      alreadyPickedUp: json.alreadyPickedUp ?? null,
      pickupsColumnName: json.pickupsColumnName ?? null,
      partCount: json.partCount ?? 1,
    };
  }

  async function savePickupConfirmation(
    input: PickupSaveInput
  ): Promise<PickupSaveOutcome> {
    if (!order) throw new Error("Scan an order first.");
    const response = await fetch(`${scanBase}/pickup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        order_id: order.id,
        firstName: input.firstName,
        lastName: input.lastName,
        signatureDataUrl: input.signatureDataUrl,
        pickup_code: input.pickupCode,
        confirm_again: input.confirmAgain,
        skip_code: input.skipCode,
        skipped_by: input.skippedBy,
      }),
    });
    const json = (await response.json().catch(() => ({}))) as {
      error?: string;
      alreadyPickedUp?: { pickedUpBy: string; pickedUpAt: string } | null;
      customerNotified?: { message?: string };
      movedTo?: string | null;
      movedToColumnId?: string | null;
      orderNumbers?: string[];
      confirmation?: { picked_up_at?: string };
    };
    if (!response.ok) {
      if (response.status === 409 && json.alreadyPickedUp) {
        throw new PickupAlreadyDoneError(
          json.error ?? "Already picked up",
          json.alreadyPickedUp
        );
      }
      throw new Error(json.error ?? "Failed to confirm pickup");
    }
    if (json.movedTo && json.movedToColumnId) {
      markOrderColumn(json.movedToColumnId, json.movedTo);
    }
    const at = json.confirmation?.picked_up_at;
    return {
      message:
        json.customerNotified?.message ??
        "The customer was notified that the order was picked up.",
      movedTo: json.movedTo ?? null,
      orderNumbers: json.orderNumbers ?? [],
      pickedUpAt: at
        ? new Date(at).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : null,
    };
  }

  async function finishPickup(choice: PickupFinishedChoice) {
    const button = scanButtons.find(
      (candidate) => candidate.id === choice.buttonId
    );
    if (!button) {
      throw new Error(
        `Configure a scan action for “${choice.columnName}” first.`
      );
    }
    setPickupOpen(false);
    await handleAction(button, { skipPhoneConfirm: true });
  }

  const actionFeedbackRef = useRef<ActionFeedback | null>(null);
  actionFeedbackRef.current = actionFeedback;
  const closeActionFeedback = useCallback(() => {
    const current = actionFeedbackRef.current;
    setActionFeedback(null);
    if (current?.phase === "ok") {
      setOrder(null);
      setQuery("");
      setActionResult(null);
      window.dispatchEvent(new Event(SCAN_FOCUS_EVENT));
    }
  }, []);

  async function saveConfig(buttons: ScanActionButton[]) {
    const res = await fetch("/api/fulfillment/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scan_column_config: serializeScanButtons(buttons) }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(j.error ?? "Save failed");
    }
    setScanButtons(buttons);
  }

  const late = isLate(order?.due_date ?? null);
  const dueLabel = order?.due_display?.trim() || formatDate(order?.due_date ?? null);
  const specsArr: { label: string; value: string }[] = order
    ? (order.spec_lines?.length
        ? order.spec_lines
        : [
            { label: "Qty", value: order.specs?.quantity },
            { label: "Stock", value: order.specs?.stock },
            { label: "Finish", value: order.specs?.finish },
            { label: "Size", value: order.specs?.size },
            { label: "Color", value: order.specs?.color },
          ]
            .filter((s) => s.value != null && String(s.value).trim() !== "")
            .map((s) => ({ label: s.label, value: String(s.value) }))
      )
    : [];
  const artworkImages = (order?.sku_images ?? []).filter((sku) => sku.url);
  // Combos (jar + lid…): pages side by side belong to one job-card SKU → "Design 1 · label 2/2".
  const artworkLabelsPerSku = artworkPerSku(
    order?.card_sku_lines?.length ?? 0,
    artworkImages.length
  );

  /** After a move, the loaded order is in the new column (its button greys out). */
  function markOrderColumn(columnId: string | undefined, columnName: string) {
    if (!columnId) return;
    setOrder((prev) =>
      prev
        ? { ...prev, column_id: columnId, column_name: columnName || prev.column_name }
        : prev
    );
  }

  async function completeReadyToShipAction() {
    const popup = readyToShipPopup;
    const current = order;
    setReadyToShipPopup(null);
    if (!popup || !current) {
      setOrder(null);
      setQuery("");
      setActionResult(null);
      window.dispatchEvent(new Event(SCAN_FOCUS_EVENT));
      return;
    }
    setActingOn(popup.buttonId);
    setActionFeedback({ phase: "loading", label: popup.label });
    try {
      const res = await fetch(`${scanBase}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_id: current.id,
          button_id: popup.buttonId,
        }),
      });
      const json = await res.json().catch(() => ({})) as {
        error?: string;
        column_id?: string;
        column_name?: string;
      };
      if (!res.ok) {
        const message = json.error ?? "Failed";
        setActionError(message);
        setActionFeedback({ phase: "error", message });
        return;
      }
      const column = json.column_name ?? "";
      markOrderColumn(json.column_id, column);
      setActionResult({ label: popup.label, column });
      setActionFeedback({
        phase: "ok",
        label: popup.label,
        column,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Network error";
      setActionError(message);
      setActionFeedback({ phase: "error", message });
    } finally {
      setActingOn(null);
    }
  }

  return (
    <>
      {actionFeedback ? (
        <ActionFeedbackPopup
          feedback={actionFeedback}
          onClose={closeActionFeedback}
        />
      ) : null}

      {cameraOpen && !cameraInline ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/90">
          <video
            ref={videoRef}
            className="h-full w-full object-cover"
            playsInline
            muted
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-56 w-56 rounded-xl border-4 border-white/80 shadow-lg" />
          </div>
          <p className="absolute bottom-10 left-0 right-0 text-center text-sm font-medium text-white/70">
            Point the {cameraFacing === "user" ? "front" : "back"} camera at a QR code
          </p>
          <button
            type="button"
            onClick={switchCamera}
            disabled={cameraSwitching}
            aria-label={`Use ${cameraFacing === "user" ? "back" : "front"} camera`}
            className="absolute left-4 top-4 inline-flex items-center gap-2 rounded-full bg-white/20 px-3 py-2 text-sm font-semibold text-white hover:bg-white/30 disabled:cursor-wait disabled:opacity-60"
          >
            {cameraSwitching ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <SwitchCamera className="h-5 w-5" />
            )}
            {cameraSwitching
              ? "Switching…"
              : cameraFacing === "user"
                ? "Back camera"
                : "Front camera"}
          </button>
          <button
            type="button"
            onClick={() => setCameraOpen(false)}
            aria-label="Close camera"
            className="absolute right-4 top-4 rounded-full bg-white/20 p-2 text-white hover:bg-white/30"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      ) : null}

      {readyToShipPopup ? (
        <ReadyToShipPopup
          order={readyToShipPopup.order}
          columnId={readyToShipPopup.columnId}
          tenantName={tenantName}
          customFields={customFields}
          fieldValues={{}}
          smsConfigured={smsConfigured}
          apiBase={scanApiBase ? `${scanApiBase}/ready-to-ship` : undefined}
          onClose={() => setReadyToShipPopup(null)}
          onSent={() => void completeReadyToShipAction()}
        />
      ) : null}

      {pickupOpen && order ? (
        <PickupConfirmationModal
          orderNumber={order.title}
          choices={pickupFinishedChoices}
          loadStatus={loadPickupStatus}
          onSave={savePickupConfirmation}
          onChoose={finishPickup}
          onClose={() => setPickupOpen(false)}
        />
      ) : null}

      {pendingAction && order ? (
        <Modal
          open
          onClose={() => setPendingAction(null)}
          title="Confirm move"
          footer={
            <div className="flex w-full gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-[15px] font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleAction(pendingAction)}
                className="flex-1 rounded-xl bg-slate-900 px-4 py-3 text-[15px] font-semibold text-white"
              >
                Confirm
              </button>
            </div>
          }
        >
          <p className="text-[15px] leading-relaxed text-slate-700">
            Move <span className="font-semibold">#{order.title}</span> to{" "}
            <span className="font-semibold">
              {columns.find((c) => c.id === pendingAction.columnId)?.name ?? "this column"}
            </span>
            ?
          </p>
          <p className="mt-2 text-[13px] text-slate-500">
            {pendingAction.label}
          </p>
        </Modal>
      ) : null}

      {/* Artwork lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            aria-label="Close"
            onClick={() => setLightboxUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={lightboxUrl}
            alt="Artwork"
            className="max-h-[90dvh] max-w-full rounded-xl object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {showSettings && (
        <SettingsPanel
          columns={columns}
          buttons={scanButtons}
          onSave={saveConfig}
          onClose={() => setShowSettings(false)}
        />
      )}

      <div ref={layoutRootRef} className="flex flex-col lg:h-full lg:min-h-0 lg:flex-1 lg:flex-row lg:overflow-hidden">
        {/* On small screens `contents` unwraps so identity + shipping sit above artwork. */}
        <div className="max-lg:contents flex min-h-0 min-w-0 w-full flex-col lg:h-full lg:w-[55%] lg:overflow-hidden lg:border-r lg:border-slate-100">
          {lookupError && (
            <div className="order-first mx-4 mt-3 shrink-0 rounded-lg border border-red-100 bg-red-50 px-4 py-3 text-[13px] md:text-[15px] text-red-700 lg:mx-5 lg:mt-4">
              {lookupError}
            </div>
          )}

          {order && (
            <div className="order-3 shrink-0 border-b border-slate-100 px-4 py-3">
              <p className="mb-1.5 text-[11px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
                Product specification
              </p>
              <PinnedSpecTable order={order} specsArr={specsArr} />
            </div>
          )}

          {order && (
            <ScanProductionNotes
              key={order.id}
              orderId={order.id}
              scanBase={scanBase}
              className="order-3"
            />
          )}

          {order && (
            <div className="order-4 flex min-h-[9rem] flex-col border-b border-slate-100 px-4 py-3 lg:min-h-0 lg:flex-1 lg:overflow-hidden lg:border-b-0">
              <p className="mb-2 shrink-0 text-[11px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
                Artwork
                {artworkLabelsPerSku ? (
                  <span className="ml-2 normal-case tracking-normal text-slate-500">
                    {artworkImages.length} labels · {artworkLabelsPerSku} per SKU
                  </span>
                ) : null}
              </p>
              {artworkImages.length > 0 ? (
                <div
                  className="grid grid-cols-2 gap-3 pr-1 lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
                  style={{
                    gridAutoRows:
                      artworkImages.length <= 4
                        ? "minmax(0, 1fr)"
                        : "minmax(10rem, 1fr)",
                  }}
                >
                  {artworkImages.map((sku, artIndex) => (
                    <button
                      type="button"
                      key={sku.sku_id}
                      onClick={() => setLightboxUrl(sku.url)}
                      className={cn(
                        "flex h-44 min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 text-left transition hover:border-blue-300 hover:bg-blue-50/30 lg:h-auto",
                        artworkImages.length === 1 &&
                          "col-span-2 lg:col-span-1"
                      )}
                      aria-label={`View ${sku.sku_name} artwork`}
                    >
                      <p className="shrink-0 truncate border-b border-slate-100 px-3 py-1.5 text-[11px] font-medium text-slate-700">
                        {artworkTileTitle(
                          artIndex,
                          sku.sku_name,
                          (order.card_sku_lines ?? []).map((l) => l.name),
                          artworkLabelsPerSku
                        )}
                      </p>
                      <div className="relative min-h-0 flex-1">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={sku.url}
                          alt={sku.sku_name}
                          className="absolute inset-0 h-full w-full object-contain p-2"
                        />
                      </div>
                    </button>
                  ))}
                </div>
              ) : order.thumbnail_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={order.thumbnail_url}
                  alt="Artwork"
                  className="min-h-0 w-full flex-1 rounded-xl border border-slate-100 object-contain"
                />
              ) : (
                <div className="flex min-h-0 flex-1 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 text-[12px] md:text-[14px] text-slate-400">
                  No artwork preview
                </div>
              )}
            </div>
          )}

          {loading && !order ? (
            <div
              className="order-2 flex min-h-[15rem] flex-1 flex-col items-center justify-center gap-3 text-slate-500"
              role="status"
              aria-live="polite"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-blue-50">
                <Loader2 className="h-7 w-7 animate-spin text-blue-600" />
              </div>
              <p className="text-sm font-semibold text-slate-700">
                Loading order…
              </p>
              <p className="text-xs text-slate-400">
                Finding order details
              </p>
            </div>
          ) : null}

          {!order && !loading && !lookupError && (
            <div className="order-2 flex flex-1 flex-col items-center justify-center text-slate-400">
              {cameraOpen && cameraInline ? (
                <div className="relative min-h-[15rem] w-full flex-1 overflow-hidden bg-black">
                  <video
                    ref={videoRef}
                    className="absolute inset-0 h-full w-full object-cover"
                    playsInline
                    muted
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="h-36 w-36 rounded-xl border-4 border-white/80 shadow-lg" />
                  </div>
                  <p className="absolute bottom-3 left-0 right-0 text-center text-xs font-medium text-white/80">
                    Point the {cameraFacing === "user" ? "front" : "back"} camera at a QR code
                  </p>
                  <button
                    type="button"
                    onClick={switchCamera}
                    disabled={cameraSwitching}
                    aria-label={`Use ${cameraFacing === "user" ? "back" : "front"} camera`}
                    className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-black/70 disabled:cursor-wait disabled:opacity-60"
                  >
                    {cameraSwitching ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <SwitchCamera className="h-4 w-4" />
                    )}
                    {cameraSwitching
                      ? "Switching…"
                      : cameraFacing === "user"
                        ? "Back"
                        : "Front"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraOpen(false)}
                    aria-label="Close camera"
                    className="absolute right-3 top-3 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/70"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-3 py-16">
                  <svg className="h-10 w-10 opacity-40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
                    <rect x="8" y="8" width="8" height="8" rx="1" />
                  </svg>
                  <p className="text-[13px] md:text-[15px] font-medium text-slate-500">Scan or enter an order number</p>
                  <p className="text-[12px] md:text-[14px]">Order details will appear here</p>
                  <button
                    type="button"
                    onClick={openCamera}
                    className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-4 text-base font-semibold text-white hover:bg-slate-800"
                  >
                    <Camera className="h-5 w-5" />
                    Use camera
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="max-lg:contents flex w-full min-w-0 flex-col gap-4 lg:h-full lg:min-h-0 lg:w-[45%] lg:overflow-y-auto lg:px-5 lg:py-5">
          {/* Two cards: identity, then owner/designer + billing */}
          {order && (
            <div className="order-1 flex shrink-0 flex-col gap-3 px-4 pt-4 lg:px-0 lg:pt-0">
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                {/* Row 1: order # / customer / artwork + X close */}
                <div className="grid min-w-0 divide-x divide-slate-100" style={{ gridTemplateColumns: (order.thumbnail_url || order.sku_images?.length) ? "1fr 1fr auto" : "1fr 1fr" }}>
                  {/* Order # + stage + due + close */}
                  <div className="relative flex min-w-0 flex-col justify-center gap-2 px-3 py-3 pr-9">
                    {/* #order | due, then the board column as the headline */}
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] md:text-[14px]">
                      <span className="rounded-full bg-blue-50 px-2 py-0.5 font-bold text-blue-700">
                        #{order.title}
                      </span>
                      <span aria-hidden className="text-slate-300">|</span>
                      <span className={cn("whitespace-nowrap font-medium", late ? "text-red-600" : "text-slate-500")}>
                        Due {dueLabel}{late && " · Late"}
                      </span>
                    </div>
                    {order.column_name && (
                      <span className={cn("w-fit max-w-full break-words rounded-lg px-3 py-1.5 text-[15px] md:text-[18px] font-bold leading-tight text-white",
                        isFinishedReviewRequestColumn(order.column_name)
                          ? "bg-red-600"
                          : "bg-blue-600")}>
                        {order.column_name}
                      </span>
                    )}
                    {orderBoxes.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {orderBoxes.map((box) => (
                          <a
                            key={box.id}
                            href="/fulfillment/multiitem-box"
                            className={cn(
                              "inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[12px] font-semibold md:text-[13px]",
                              box.shippedAt
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-amber-200 bg-amber-50 text-amber-900"
                            )}
                            title={box.trackingNumber ? `Tracking ${box.trackingNumber}` : undefined}
                          >
                            <Package className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {box.shippedAt
                                ? `Shipped in ${box.name}${box.carrier ? ` · ${box.carrier}` : ""}${box.trackingNumber ? ` ${box.trackingNumber}` : ""}`
                                : `${box.status === "saved" ? "Packed in" : "Packing in"} ${box.name} · qty ${box.quantity}`}
                            </span>
                          </a>
                        ))}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      aria-label="Close order"
                      onClick={() => {
                        setOrder(null);
                        setQuery("");
                        setActionResult(null);
                        setLookupError(null);
                        openCamera();
                        window.dispatchEvent(new Event(SCAN_FOCUS_EVENT));
                      }}
                      className="absolute right-1.5 top-1.5 rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                  {/* Customer */}
                  <div className="flex min-w-0 flex-col justify-center gap-0.5 px-3 py-3">
                    <p className="truncate text-[13px] md:text-[15px] font-semibold text-slate-900">
                      {order.customer?.name ?? "Unknown customer"}
                    </p>
                    {order.customer?.email && (
                      <p className="truncate text-[11px] md:text-[13px] text-slate-500">{order.customer.email}</p>
                    )}
                    {order.customer?.phone && (
                      <p className="truncate text-[11px] md:text-[13px] text-slate-500">{formatPhoneDisplay(order.customer.phone)}</p>
                    )}
                  </div>
                  {/* Artwork thumbnail */}
                  {(order.thumbnail_url || order.sku_images?.length) ? (
                    <button type="button" aria-label="View artwork"
                      onClick={() => setLightboxUrl(order.sku_images?.[0]?.url ?? order.thumbnail_url ?? null)}
                      className="relative w-16 shrink-0 overflow-hidden bg-slate-100 md:w-20" style={{ minHeight: "4rem" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={order.sku_images?.[0]?.url ?? order.thumbnail_url ?? ""} alt="Artwork"
                        className="absolute inset-0 h-full w-full object-contain p-1" />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                {/* Owner + Designer */}
                <div className="grid grid-cols-2 divide-x divide-slate-100">
                  <div className="flex min-w-0 items-center gap-1.5 px-4 py-3">
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5 shrink-0 text-slate-400"><path d="M10 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3.465 14.493a1.5 1.5 0 0 0 .41 1.412A6.952 6.952 0 0 0 10 18c2.157 0 4.078-.965 5.373-2.486a1.5 1.5 0 0 0 .12-1.688A8.5 8.5 0 0 0 10 10.5a8.5 8.5 0 0 0-6.535 3.993Z" /></svg>
                    <p className="min-w-0 truncate text-[14px] text-slate-900">
                      <span className="font-medium text-slate-500">Owner:</span>{" "}
                      <span className="font-semibold">{order.owner_name ?? "—"}</span>
                    </p>
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 px-4 py-3">
                    <svg viewBox="0 0 20 20" fill="currentColor" className="h-3.5 w-3.5 shrink-0 text-slate-400"><path fillRule="evenodd" d="M7.84 1.804A1 1 0 0 1 8.82 1h2.36a1 1 0 0 1 .98.804l.331 1.652a6.993 6.993 0 0 1 1.929 1.115l1.598-.54a1 1 0 0 1 1.186.447l1.18 2.044a1 1 0 0 1-.205 1.251l-1.267 1.113a7.047 7.047 0 0 1 0 2.228l1.267 1.113a1 1 0 0 1 .205 1.251l-1.18 2.044a1 1 0 0 1-1.186.447l-1.598-.54a6.993 6.993 0 0 1-1.929 1.115l-.33 1.652a1 1 0 0 1-.98.804H8.82a1 1 0 0 1-.98-.804l-.331-1.652a6.993 6.993 0 0 1-1.929-1.115l-1.598.54a1 1 0 0 1-1.186-.447l-1.18-2.044a1 1 0 0 1 .205-1.251l1.267-1.113a7.048 7.048 0 0 1 0-2.228L1.821 8.513a1 1 0 0 1-.205-1.251l1.18-2.044a1 1 0 0 1 1.186-.447l1.598.54A6.993 6.993 0 0 1 7.51 3.456l.33-1.652ZM10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" clipRule="evenodd" /></svg>
                    <p className="min-w-0 truncate text-[14px] text-slate-900">
                      <span className="font-medium text-slate-500">Designer:</span>{" "}
                      <span className="font-semibold">{order.designer_name ?? "—"}</span>
                    </p>
                  </div>
                </div>

                {/* Billing is visible at the Receiver station only. */}
                {scanStation === "receiver" &&
                  order.billing &&
                  (order.billing.deposit != null ||
                    order.billing.balance != null) && (
                  <div className="grid grid-cols-2 divide-x divide-slate-100 border-t border-slate-100 bg-slate-50">
                    {order.billing.deposit != null ? (
                      <p className="min-w-0 truncate px-4 py-3 text-[14px]">
                        <span className="font-medium text-slate-500">Deposit:</span>{" "}
                        <span className="font-semibold text-emerald-600">${Math.abs(order.billing.deposit).toFixed(2)}</span>
                      </p>
                    ) : <div />}
                    {order.billing.balance != null ? (
                      <p className="min-w-0 truncate px-4 py-3 text-[14px]">
                        <span className="font-medium text-slate-500">Balance due:</span>{" "}
                        <span className={cn("font-semibold", order.billing.balance > 0 ? "text-red-600" : "text-slate-900")}>
                          ${order.billing.balance.toFixed(2)}
                        </span>
                      </p>
                    ) : <div />}
                  </div>
                )}
              </div>
            </div>
          )}

          {order && (() => {
            const orderColumn = columns.find((c) => c.id === order.column_id);
            // "Finished…" and "Fulfil…" columns are done-stage regardless of kind
            const isFinishedStage = /fulfil|^\s*finished\b/i.test(orderColumn?.name ?? "");
            const isShippingColumn =
              orderColumn?.kind === "ready_to_ship" ||
              (!isFinishedStage && orderColumn?.kind === "normal" && !!order.shipping_request);
            return (
              <div className="order-3 flex shrink-0 flex-col gap-4 px-4 pt-1 lg:px-0 lg:pt-0">
                {scanStation === "sender" || !isShippingColumn ? (
                  <ScanShippingSlipButtons
                    orderId={order.id}
                    orderNumber={order.order_number?.trim() || order.title}
                    groupSize={Math.max(1, order.main_item_count ?? 1)}
                    skuImages={order.sku_images}
                    totalQty={order.qty}
                    qtyPerSku={order.qty_per_sku}
                    cardSkuLines={order.card_sku_lines}
                    scanApiBase={scanApiBase}
                  />
                ) : (
                  <ShippingReminderSection
                    order={order}
                  />
                )}
              </div>
            );
          })()}

          <div className="order-5 flex flex-col gap-4 px-4 pb-4 pt-1 lg:px-0 lg:pb-0 lg:pt-0">

          {/* Actions */}
          <div>
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-[11px] md:text-[12px] font-semibold uppercase tracking-wide text-slate-400">
                Actions
              </p>
              <div className="flex items-center gap-2">
              {scanStation === "sender" ? (
                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 md:text-[12px]"
                >
                  <LineChart className="h-3.5 w-3.5" />
                  See history
                </button>
              ) : null}
              <div className="flex shrink-0 rounded-md border border-slate-200 bg-white p-0.5">
                <button
                  type="button"
                  aria-pressed={scanStation === "receiver"}
                  onClick={() => selectScanStation("receiver")}
                  className={cn(
                    "h-7 rounded px-2.5 text-[11px] font-medium",
                    scanStation === "receiver"
                      ? "bg-slate-900 text-white"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  Receiver
                </button>
                <button
                  type="button"
                  aria-pressed={scanStation === "sender"}
                  onClick={() => selectScanStation("sender")}
                  className={cn(
                    "h-7 rounded px-2.5 text-[11px] font-medium",
                    scanStation === "sender"
                      ? "bg-slate-900 text-white"
                      : "text-slate-500 hover:text-slate-800"
                  )}
                >
                  Sender
                </button>
              </div>
              </div>
            </div>
            <ScanDeliveryHistory
              open={historyOpen}
              onClose={() => setHistoryOpen(false)}
              apiUrl={`${scanBase}/history`}
              jobTicketUrl={`${scanBase}/job-ticket`}
              shareUrl={`${scanBase}/history/share`}
            />
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setPickupOpen(true)}
                onMouseDown={(event) => { if (!("ontouchstart" in window)) event.preventDefault(); }}
                disabled={
                  !order ||
                  actingOn !== null ||
                  actionFeedback?.phase === "loading"
                }
                className={cn(
                  "flex min-h-[4rem] w-full items-center gap-3 rounded-xl border px-4 py-4 text-left text-[13px] font-medium transition-colors md:text-[15px]",
                  order
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                    : "cursor-not-allowed border-slate-100 bg-slate-50 text-slate-400"
                )}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                  <MapPinCheck className="h-4 w-4" />
                </span>
                <span className="flex-1">
                  <span className="block">Pick Up</span>
                  <span className="block text-[11px] font-normal text-slate-500 md:text-[13px]">
                    Capture recipient name, date, and signature
                  </span>
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-emerald-400" />
              </button>
              {visibleScanButtons.map((button, index) => {
                const configured = !!button.columnId;
                const columnName =
                  columns.find((c) => c.id === button.columnId)?.name ?? null;
                // The order is already in this button's column: nothing to move.
                const isCurrent =
                  !!order && configured && button.columnId === order.column_id;
                const active = !!order && configured && !isCurrent;
                return (
                  <button
                    key={button.id}
                    type="button"
                    onClick={() => void handleAction(button)}
                    onMouseDown={(e) => { if (!("ontouchstart" in window)) e.preventDefault(); }}
                    disabled={
                      !active ||
                      actingOn !== null ||
                      actionFeedback?.phase === "loading"
                    }
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl border px-4 py-4 text-left text-[13px] md:text-[15px] font-medium transition-colors min-h-[4rem]",
                      active
                        ? "border-slate-200 bg-white hover:bg-slate-50 text-slate-800"
                        : "border-slate-100 bg-slate-50 text-slate-400 cursor-not-allowed"
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                        active
                          ? ACTION_ICON_COLORS[index % ACTION_ICON_COLORS.length]
                          : "bg-slate-100 text-slate-400"
                      )}
                    >
                      <ActionGlyph index={index} />
                    </span>
                    <span className="flex-1">
                      <span className="block">{button.label}</span>
                      <span className="block text-[11px] md:text-[13px] font-normal text-slate-500">
                        {!configured
                          ? "Not configured — set column in Configure columns"
                          : isCurrent
                            ? `Already in ${columnName ?? "this column"}`
                            : `Move to ${columnName ?? "column"}`}
                      </span>
                    </span>
                    {actingOn === button.id ? (
                      <span className="text-[11px] md:text-[13px] text-slate-400">…</span>
                    ) : isCurrent ? (
                      <Check className="h-5 w-5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-5 w-5 shrink-0 text-slate-300" />
                    )}
                  </button>
                );
              })}
              {visibleScanButtons.length === 0 ? (
                <p className="text-[12px] md:text-[14px] text-slate-400">
                  {scanButtons.length === 0
                    ? "No scan buttons. Add them in Configure columns."
                    : `No ${scanStation} buttons. Mark Receiver or Sender in Configure columns.`}
                </p>
              ) : null}
            </div>
          </div>
          </div>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function InfoRow({
  label,
  value,
  icon,
  danger,
}: {
  label: string;
  value: string;
  icon: string;
  danger?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5">
      <span className="flex items-center gap-1.5 text-[12px] md:text-[14px] text-slate-500">
        {icon === "user" && (
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="8" r="4" /><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" />
          </svg>
        )}
        {icon === "palette" && (
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" /><circle cx="9" cy="10" r="1.5" fill="currentColor" /><circle cx="15" cy="10" r="1.5" fill="currentColor" /><circle cx="12" cy="15" r="1.5" fill="currentColor" />
          </svg>
        )}
        {icon === "calendar" && (
          <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" />
          </svg>
        )}
        {label}
      </span>
      <span className={cn("text-[13px] md:text-[15px] font-medium", danger ? "text-red-600" : "text-slate-800")}>
        {value}
      </span>
    </div>
  );
}

function BalanceRow({
  label,
  value,
  positive,
  danger,
}: {
  label: string;
  value: number;
  positive?: boolean;
  danger?: boolean;
}) {
  const formatted = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value);
  return (
    <div className="flex items-center justify-between py-1">
      <span className="text-[13px] md:text-[15px] text-slate-500">{label}</span>
      <span
        className={cn(
          "text-[13px] md:text-[15px] font-semibold",
          positive && "text-emerald-600",
          danger && "text-red-600",
          !positive && !danger && "text-slate-800"
        )}
      >
        {positive ? "−" : ""}{formatted}
      </span>
    </div>
  );
}
