"use client";

import { orderNeedsDesign } from "@/lib/design-service";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useResizeTick } from "@/lib/use-resize-tick";
import { createPortal } from "react-dom";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { BoardThumbImage } from "./board-thumb-image";
import {
  AlertTriangle,
  Boxes,
  CalendarClock,
  Car,
  ChevronDown,
  ClipboardList,
  ChevronUp,
  Clock,
  CreditCard,
  Flag,
  Handshake,
  Info,
  Layers,
  Lock,
  MapPin,
  MessageSquare,
  MoveRight,
  Pencil,
  Play,
  RefreshCw,
  Square,
  Star,
  Tag,
  Truck,
  User,
  Factory,
  Link2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { parseApprovalChanges } from "@/lib/approval-lock";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import {
  FinalArtworkModal,
  SeeArtworkButton,
} from "@/components/board/final-artwork-modal";
import { fetchWithAuth } from "@/lib/fetch-with-auth";
import {
  CARD_IMAGE_CHANGED_EVENT,
  preferCardImage,
  type BoardThumbnail,
} from "@/lib/card-image";
import {
  CARD_BADGE_LABELS,
  CARD_BADGE_STYLES,
  type CardNotificationBadge,
} from "@/lib/card-badges";
import { DIE_ALERT_CLASS, DIE_BOARD_STATUS_CLASS, type DieAlert, type DieBoardStatus } from "@/lib/die-request";
import {
  UNASSIGNED_DESIGNER_CARD_CLASS,
  PRIORITY_STYLES,
} from "@/lib/constants";
import type { ColumnKind, DailyPriorityBucket, PressType } from "@/lib/types";
import {
  cardOrderQty,
  cardSkuCount,
  findOrderFormField,
} from "@/lib/order-form";
import {
  customerContactFromOrder,
  customerNameFromOrder,
} from "@/lib/notification-messages";
import {
  cn,
  dateInputValue,
  formatDateShort,
  localDateInputValue,
} from "@/lib/utils";
import { getComboStock, COMBO_STOCK_LABELS } from "@/lib/combo-stock";
import { dueDateStatus, isLateExemptColumn } from "@/lib/board-due-date";
import { ORDER_TAG_STYLES, orderTagsFromSpecs } from "@/lib/order-tags";
import { useGdriveFolderStatus } from "@/lib/use-gdrive-folder-has-files";
import { useOrderPdfCheck } from "@/lib/use-order-pdf-check";
import {
  DEFAULT_PROCESSING_DAYS,
  type DueDateMode,
} from "@/lib/due-date";
import {
  formatShortOrderNumber,
} from "./order-number-label";
import { PriorityScoreBadge } from "./priority-score-badge";
import { QueueRankBadge } from "./queue-rank-badge";
import { BrandChip, DesignFlagChip, SourceChannelChip } from "./design-reference";
import { isDesignerQueueColumnName } from "@/lib/designer-queue-columns";
import { isPrepressColumnName } from "@/lib/prepress-queue";
import { canControlPrepressTimer } from "@/lib/permissions";
import { columnStopsWorkTimer } from "@/lib/timer-stop-columns";
import {
  isApprovalClockColumn,
  isWaitingApprovalColumn,
} from "@/lib/waiting-approval-column";
import { useActiveTimer } from "@/components/time/active-timer-context";
import { CardTimerControl } from "./card-timer-control";
import { BoardWorkerChip } from "./board-worker-chip";
import { CardFooterFitText } from "./card-footer-fit-text";
import { CardDesignerWorkedBadge } from "./card-designer-worked-badge";
import { GroupPartLocationsDialog } from "./group-part-locations-dialog";
import { designerWorkedDisplaySeconds } from "@/lib/card-designer-worked";
import {
  getActiveWarning,
  CARD_WARNING_BORDER_COLORS,
} from "@/lib/card-warning-rules";
import {
  EMERGENCY_SEVERITY_BORDER,
  EMERGENCY_SEVERITY_LABEL,
  type EmergencySeverity,
} from "@/lib/emergency-view";
import type {
  ButtonAutomation,
  CardWarningRule,
  CustomField,
  Designer,
  OrderTagSummary,
  OrderWithRelations,
  Role,
  Tag as BoardTag,
} from "@/lib/types";
import {
  PRIORITY_SCORES,
  priorityScoreFromSpecs,
  type PriorityScore,
} from "@/lib/order-priority-score";
import { maskFedExAccountNumber } from "@/lib/client-fedex";
import {
  shippingCardBorderColor,
  shippingTagClass,
  type BoardShippingSign,
} from "@/lib/board-shipping";
import type { WebhookSourceStyles } from "@/lib/webhook-source-styles";
import {
  effectiveWebhookSource,
  webhookSourceCardBackground,
} from "@/lib/webhook-source-styles";
import { MoveMenuSections } from "./move-menu-sections";
import { partCardTitle, sourceLabelOrderTitle } from "@/lib/group-orders";
import { WebhookSourceLabel } from "./webhook-source-label";
import { OrderBillingGlobe } from "./order-billing-globe";
import { billingFromSpecs, hasBillingInfo } from "@/lib/order-billing";
import { getBrokerOrderInfo, brokerBadgeTitle } from "@/lib/order-broker";
import { ActionButton, type ActionButtonResult } from "./action-button";
import { OrderCardTimeChips } from "./order-card-time-chips";
import { ApplicationIcon } from "./application-icon";
import { RollDirectionThumb } from "./roll-direction-select";
import { isRollDirectionField } from "@/lib/roll-direction";
import { isApplicationEnabled } from "@/lib/order-application";
import { isRushOrder } from "@/lib/order-rush";
import { usePulseStage } from "@/lib/use-pulse-stages";
import type { PulseStageTone } from "@/lib/pulse-stage";

const PULSE_TONE_CLASS: Record<PulseStageTone, string> = {
  running: "border-emerald-200 bg-emerald-50 text-emerald-700",
  paused: "border-amber-200 bg-amber-50 text-amber-700",
  waiting: "border-slate-200 bg-slate-50 text-slate-600",
  hold: "border-red-200 bg-red-50 text-red-700",
  done: "border-sky-200 bg-sky-50 text-sky-700",
  prepress: "border-violet-200 bg-violet-50 text-violet-700",
};
import { isCancelledOrderSpecs } from "@/lib/order-cancelled";
import type { TimeChip } from "@/lib/time-chips";
import { formatDesignerLoadSuffix } from "@/lib/designer-load";
import { LinkedOrderNumbers } from "@/components/board/linked-order-numbers";
import { crmShortNumberBesideTitle } from "@/lib/order-linked-numbers";

interface ColumnOption {
  id: string;
  name: string;
  color: string | null;
}

interface OrderCardProps {
  order: OrderWithRelations;
  /** When false the card can be opened but not dragged. */
  canDrag?: boolean;
  customFields?: CustomField[];
  fieldValues?: Record<string, unknown>;
  /** Signed URLs of all image assets — shown as a gallery in compact mode. */
  thumbnails?: BoardThumbnail[];
  /** Persist which gallery picture is shown on this card. */
  onCardThumbnailsChange?: (
    orderId: string,
    thumbnails: BoardThumbnail[]
  ) => void;
  /** Resolved designer display name (from specs or team list). */
  designerName?: string;
  /** Designers with live load counts — enables admin right-click assign. */
  designers?: Designer[];
  /** Persist designer assignment immediately (admin / account manager). */
  onAssignDesigner?: (designer: {
    id: string | null;
    name: string | null;
  }) => void;
  /** Board tags for right-click Tag menu (admin / pre-prod). */
  tags?: BoardTag[];
  /** Persist board tag from right-click menu. */
  onSetTag?: (tag: OrderTagSummary | null) => void;
  /** Persist priority score 1–5 (or null to clear) from right-click menu. */
  onSetPriorityScore?: (score: PriorityScore | null) => void;
  /**
   * Add/move this order onto the shared daily Priority List from the board
   * (admin / pre-prod owner — same gate as the Priority List page). Setting
   * press+bucket together lets a card with no press yet be queued directly.
   */
  onSetDailyPriority?: (press: PressType, bucket: DailyPriorityBucket) => void;
  /** Take this order off the daily Priority List (keeps its press set). */
  onRemoveDailyPriority?: () => void;
  /** Toggle the Reprint mark on this order (right-click menu). */
  onSetReprint?: (on: boolean) => void;
  /** Toggle the Lock on this order (locked cards can't be moved). */
  onSetLocked?: (on: boolean) => void;
  /** Admin-only: set/clear the time budget for this card via right-click. */
  onSetTimeBudget?: (seconds: number | null) => void;
  /** Persist due date from right-click on the due chip. */
  onSetDueDate?: (update: {
    mode: DueDateMode;
    dueDate?: string | null;
    processingDays?: number | null;
  }) => void;
  /** Briefly emphasize this card after the detail modal closes. */
  highlighted?: boolean;
  notificationBadge?: CardNotificationBadge;
  /** Green chat on the card — only when the client has replied. */
  hasCustomerReply?: boolean;
  ownerName?: string;
  /** ISO timestamp when the customer last approved artwork. */
  approvalDate?: string | null;
  /** Client shipping choice after they responded on the portal. */
  shippingSign?: BoardShippingSign;
  /** Alarm when the confirmed die due date is at risk. */
  dieAlert?: DieAlert;
  /** Die request lifecycle from /die-order. */
  dieStatus?: DieBoardStatus;
  groupSize?: number;
  /** Every part of this order is in Ready to Ship — highlight to send shipping SMS. */
  readyToNotify?: boolean;
  warningRules?: CardWarningRule[];
  animateWarnings?: boolean;
  warningWorkingDays?: number[];
  /** Emergency-view severity for this card (amber/red/critical), or null. */
  emergencySeverity?: EmergencySeverity | null;
  /** Emergency reasons (worst first) shown in the corner-dot tooltip. */
  emergencyReasons?: string[];
  webhookSourceStyles?: WebhookSourceStyles;
  /** Column accent color (hex) — used to tint the customer name at 70% opacity. */
  columnColor?: string | null;
  /** Used to skip overdue badges in terminal (done) columns. */
  columnKind?: ColumnKind | null;
  /** Current board column name — used for column-specific card chrome. */
  columnName?: string | null;
  /**
   * When true, show van + date the card entered this column.
   * Prefer passing from Column; falls back to columnName matching.
   * Ignored when `timeChips` config is loaded.
   */
  showShippedEnteredDate?: boolean;
  /** Configurable time chips from Settings → Tags. */
  timeChips?: TimeChip[] | null;
  /** Columns the user is allowed to move this card to (pre-filtered by board). */
  availableColumns?: ColumnOption[];
  /** Next board column after this card — Move to list opens centered on it. */
  nextMoveColumnId?: string | null;
  /** Called when the user selects a column from the right-click menu. */
  onMoveToColumn?: (order: OrderWithRelations, targetColumnId: string) => void;
  /** Move EVERY line item of this order to the chosen column (whole-order move). */
  onMoveGroupToColumn?: (
    order: OrderWithRelations,
    targetColumnId: string
  ) => void;
  /** Admin-only automations visible for this card's column (shown by name). */
  actionButtons?: ButtonAutomation[];
  appUrl?: string;
  onActionComplete?: (
    order: OrderWithRelations,
    result: ActionButtonResult
  ) => void;
  onActionError?: (message: string) => void;
  onOpen: (
    order: OrderWithRelations,
    opts?: { tab?: "history" }
  ) => void;
  /** When badge is rejected — open approval resend flow. */
  onResendApproval?: (order: OrderWithRelations) => void;
  /** Used to gate admin-only UI (e.g. billing globe). */
  role?: Role;
}

// ─── Time budget helpers ────────────────────────────────────────────────────

function formatTimeBudget(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

function TimeBudgetPicker({
  currentSeconds,
  onSave,
  onClear,
}: {
  currentSeconds: number | null;
  onSave: (seconds: number) => void;
  onClear: () => void;
}) {
  const [hours, setHours] = useState(
    currentSeconds != null ? Math.floor(currentSeconds / 3600) : 0
  );
  const [minutes, setMinutes] = useState(
    currentSeconds != null ? Math.floor((currentSeconds % 3600) / 60) : 0
  );

  function handleSave() {
    const total = hours * 3600 + minutes * 60;
    if (total <= 0) return;
    onSave(total);
  }

  return (
    <div className="border-t border-slate-100 bg-slate-50/80 px-3 py-2 space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
            Hours
          </label>
          <input
            type="number"
            min={0}
            max={99}
            value={hours}
            onChange={(e) =>
              setHours(Math.max(0, Math.min(99, parseInt(e.target.value) || 0)))
            }
            className="w-14 rounded border border-slate-200 bg-white px-2 py-1 text-sm tabular-nums text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <span className="mt-4 text-slate-400 text-sm">:</span>
        <div className="flex flex-col gap-0.5">
          <label className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
            Min
          </label>
          <input
            type="number"
            min={0}
            max={59}
            value={minutes}
            onChange={(e) =>
              setMinutes(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))
            }
            className="w-14 rounded border border-slate-200 bg-white px-2 py-1 text-sm tabular-nums text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleSave}
          disabled={hours === 0 && minutes === 0}
          className="flex-1 rounded bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
        >
          Save
        </button>
        {currentSeconds != null ? (
          <button
            type="button"
            onClick={onClear}
            className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
          >
            Clear
          </button>
        ) : null}
      </div>
    </div>
  );
}

// ─── Inline timer chip for employees ────────────────────────────────────────

function fmtSec(s: number): string {
  const abs = Math.abs(Math.floor(s));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const sec = abs % 60;
  const sign = s < 0 ? "+" : "";
  if (h > 0)
    return `${sign}${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${sign}${m}:${String(sec).padStart(2, "0")}`;
}

function elapsedSec(entry: {
  started_at: string;
  paused_seconds: number;
  paused_at: string | null;
}): number {
  const raw = (Date.now() - new Date(entry.started_at).getTime()) / 1000;
  const frozenPause = entry.paused_at
    ? (Date.now() - new Date(entry.paused_at).getTime()) / 1000
    : 0;
  return Math.max(0, raw - entry.paused_seconds - frozenPause);
}

interface RunningEntry {
  id: string;
  started_at: string;
  paused_seconds: number;
  paused_at: string | null;
}

function CardTimer({
  orderId,
  timeBudgetSeconds,
}: {
  orderId: string;
  timeBudgetSeconds: number | null;
}) {
  const [entry, setEntry] = useState<RunningEntry | null | undefined>(
    undefined
  );
  const [, setTick] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/time-entries?order_id=${orderId}&running=true`)
      .then((r) => r.json())
      .then((json: { entries?: RunningEntry[] }) => {
        if (!cancelled) setEntry(json.entries?.[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setEntry(null);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  useEffect(() => {
    if (!entry || entry.paused_at) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [entry]);

  if (entry === undefined) return null;

  if (!entry) {
    return (
      <button
        type="button"
        disabled={loading}
        onClick={(e) => {
          e.stopPropagation();
          setLoading(true);
          void fetch("/api/time-entries", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order_id: orderId, activity_type: "Design" }),
          })
            .then((r) => r.json())
            .then((json: { entry?: RunningEntry }) => {
              setEntry(json.entry ?? null);
            })
            .finally(() => setLoading(false));
        }}
        className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-semibold bg-slate-100 text-slate-500 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50"
        title="Start timer"
      >
        <Play className="h-2.5 w-2.5" />
        {timeBudgetSeconds != null ? formatTimeBudget(timeBudgetSeconds) : "Start"}
      </button>
    );
  }

  const elapsed = elapsedSec(entry);
  const paused = Boolean(entry.paused_at);
  const remaining =
    timeBudgetSeconds != null ? timeBudgetSeconds - elapsed : null;
  const overBudget = remaining != null && remaining < 0;

  const displayText = paused
    ? `${fmtSec(elapsed)} ⏸`
    : remaining != null
      ? overBudget
        ? `+${fmtSec(-remaining)}`
        : fmtSec(remaining)
      : fmtSec(elapsed);

  const colorClass =
    paused
      ? "bg-amber-100 text-amber-700"
      : overBudget
        ? "bg-red-100 text-red-700"
        : "bg-blue-100 text-blue-700";

  return (
    <button
      type="button"
      disabled={loading}
      onClick={(e) => {
        e.stopPropagation();
        setLoading(true);
        void fetch(`/api/time-entries/${entry.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ended_at: new Date().toISOString() }),
        })
          .then(() => setEntry(null))
          .finally(() => setLoading(false));
      }}
      className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-semibold ${colorClass} disabled:opacity-50`}
      title="Stop timer"
    >
      <Square className="h-2.5 w-2.5" />
      {displayText}
    </button>
  );
}

// ─── Main card component ────────────────────────────────────────────────────

function NoProductionPdfBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span
      className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-md ring-1 ring-white"
      title="No PDF file in production"
    >
      <AlertTriangle className="h-3 w-3" />
      NO PDF
    </span>
  );
}

function PdfSpecWarningBadge({
  show,
  pdfCheck,
}: {
  show: boolean;
  pdfCheck: { hasLayers: boolean; isLinearized: boolean };
}) {
  if (!show) return null;
  const reasons = [
    !pdfCheck.hasLayers ? "Missing Acrobat layers" : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span
      className="pointer-events-auto inline-flex items-center gap-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow-md ring-1 ring-white"
      title={reasons || "Missing Acrobat layers"}
    >
      <AlertTriangle className="h-3 w-3" />
      LAYERS
    </span>
  );
}

function PdfSpecWarningOverlay({
  show,
  pdfCheck,
  showNoProductionPdf,
}: {
  show: boolean;
  pdfCheck: { hasLayers: boolean; isLinearized: boolean };
  showNoProductionPdf?: boolean;
}) {
  if (!show && !showNoProductionPdf) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-end justify-end p-1">
      {showNoProductionPdf ? (
        <NoProductionPdfBadge show />
      ) : (
        <PdfSpecWarningBadge show pdfCheck={pdfCheck} />
      )}
    </div>
  );
}

export function OrderCard({
  order,
  canDrag = true,
  customFields = [],
  fieldValues = {},
  thumbnails,
  onCardThumbnailsChange,
  designerName: designerNameProp,
  designers = [],
  onAssignDesigner,
  tags = [],
  onSetTag,
  onSetPriorityScore,
  onSetDailyPriority,
  onRemoveDailyPriority,
  onSetReprint,
  onSetLocked,
  onSetTimeBudget,
  onSetDueDate,
  highlighted = false,
  notificationBadge,
  hasCustomerReply = false,
  ownerName,
  approvalDate = null,
  shippingSign,
  dieAlert,
  dieStatus,
  groupSize,
  readyToNotify = false,
  emergencySeverity = null,
  emergencyReasons = [],
  warningRules = [],
  animateWarnings = true,
  warningWorkingDays = [1, 2, 3, 4, 5],
  webhookSourceStyles,
  columnColor,
  columnKind = null,
  columnName = null,
  showShippedEnteredDate,
  timeChips = null,
  availableColumns = [],
  nextMoveColumnId = null,
  onMoveToColumn,
  onMoveGroupToColumn,
  actionButtons = [],
  appUrl = "",
  onActionComplete,
  onActionError,
  onOpen,
  onResendApproval,
  role,
}: OrderCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: order.id,
    disabled: !canDrag || order.specs?.locked === true,
  });
  const [pdfCardThumb, setPdfCardThumb] = useState<BoardThumbnail | null>(null);

  const orderQty = cardOrderQty(customFields, fieldValues, order.specs);
  const skuCount = cardSkuCount(order.specs);
  const changedSinceApproval =
    notificationBadge === "approved"
      ? parseApprovalChanges(
          (order.specs as Record<string, unknown> | null)?.approval_changed
        )
      : [];
  // Any design service on the job (CRM / portal / website) → "Design" tag.
  const needDesignField = findOrderFormField(customFields, "Need a Design");
  const needsDesign = orderNeedsDesign(
    order.specs as Record<string, unknown> | null | undefined,
    needDesignField ? fieldValues[needDesignField.id] : undefined
  );
  const designFee = needsDesign
    ? (typeof order.specs?.design_fee === "number" ? order.specs.design_fee : 0)
    : 0;
  const customerName = customerNameFromOrder(
    order,
    fieldValues,
    customFields
  );
  const displayCustomerName =
    customerName === "there" ? null : customerName;
  // Contact person at the company (CRM first + last name), shown beside it.
  const rawPersonName =
    typeof order.specs?.customer_person_name === "string"
      ? order.specs.customer_person_name.trim()
      : "";
  const customerPersonName =
    rawPersonName &&
    rawPersonName.toLowerCase() !== (displayCustomerName ?? "").toLowerCase()
      ? rawPersonName
      : null;
  const { email, phone } = customerContactFromOrder(
    order,
    fieldValues,
    customFields
  );

  const productField = findOrderFormField(customFields, "Product");
  const productName = productField
    ? String(fieldValues[productField.id] ?? "").trim()
    : "";

  const materialsField = findOrderFormField(customFields, "Materials");
  const materialsName = materialsField
    ? String(fieldValues[materialsField.id] ?? "").trim()
    : "";

  const finishingField = findOrderFormField(customFields, "Finishing");
  const finishingName = finishingField
    ? String(fieldValues[finishingField.id] ?? "").trim()
    : "";

  const specialEffectsField = findOrderFormField(
    customFields,
    "Special effects"
  );
  const specialEffectsName = specialEffectsField
    ? String(fieldValues[specialEffectsField.id] ?? "").trim()
    : "";

  const driveStatus = useGdriveFolderStatus(order.id);
  const folderHasFiles = driveStatus.hasFiles;
  const hasFinalPdf = driveStatus.hasFinalPdf;
  const pdfCheck = useOrderPdfCheck(order.id, hasFinalPdf);
  const showPdfWarning =
    hasFinalPdf && pdfCheck.checked && !pdfCheck.hasLayers;
  const showNoProductionPdf =
    driveStatus.loaded &&
    !hasFinalPdf &&
    Boolean(driveStatus.finalUrl || driveStatus.designerUrl);

  useEffect(() => {
    setPdfCardThumb(null);
  }, [order.id]);

  const cardPdfRev =
    typeof order.specs?.card_pdf_rev === "string"
      ? order.specs.card_pdf_rev.trim()
      : "";
  const needsArtworkCard =
    driveStatus.loaded &&
    hasFinalPdf &&
    !cardPdfRev.endsWith(":artwork");

  useEffect(() => {
    if ((thumbnails?.length ?? 0) > 0 && !needsArtworkCard) return;
    let cancelled = false;
    void fetchWithAuth(`/api/orders/${order.id}/card-image`)
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json() as Promise<{
          id?: string;
          url?: string;
          source?: string;
        }>;
      })
      .then((json) => {
        if (cancelled || !json?.id || !json.url) return;
        const thumb: BoardThumbnail = {
          url: json.url,
          id: json.id,
          source: json.source === "asset" ? "asset" : "sku_image",
        };
        setPdfCardThumb(thumb);
        window.dispatchEvent(
          new CustomEvent(CARD_IMAGE_CHANGED_EVENT, {
            detail: {
              orderId: order.id,
              id: thumb.id,
              source: thumb.source,
              url: thumb.url,
            },
          })
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [order.id, thumbnails, needsArtworkCard]);

  const displayThumbs = pdfCardThumb
    ? [
        pdfCardThumb,
        ...(thumbnails ?? []).filter((thumb) => thumb.id !== pdfCardThumb.id),
      ]
    : thumbnails && thumbnails.length > 0
      ? thumbnails
      : [];

  const designerName =
    designerNameProp?.trim() ||
    (typeof order.specs?.designer_name === "string"
      ? order.specs.designer_name.trim()
      : "") ||
    null;

  // Designer queue (Start / In Progress) or Prepress queue (#N).
  const designerId =
    typeof order.specs?.designer_id === "string"
      ? order.specs.designer_id
      : null;
  const isPrepressCard = isPrepressColumnName(columnName);
  const queueKind: "designer" | "prepress" | null = isPrepressCard
    ? "prepress"
    : designerId && isDesignerQueueColumnName(columnName)
      ? "designer"
      : null;
  const queueRank = (() => {
    if (!queueKind) return null;
    // Designer queue is auto-ordered (rush → longest in column) — the server
    // rank is the truth; the stored slot is only a snapshot.
    if (queueKind === "designer" && typeof order.queue_rank === "number") {
      return order.queue_rank;
    }
    const key =
      queueKind === "prepress" ? "prepress_queue_pos" : "designer_queue_pos";
    const v = (order.specs as Record<string, unknown> | null)?.[key];
    const n = typeof v === "number" ? v : Number(v);
    if (Number.isFinite(n)) return n + 1;
    return typeof order.queue_rank === "number" ? order.queue_rank : null;
  })();
  const canEditPrepressQueue =
    role === "admin" ||
    role === "preprod_owner" ||
    role === "prepress" ||
    role === "account_manager";

  const isOwnerUnassigned = !order.created_by;

  const orderTags = orderTagsFromSpecs(order.specs);
  const hasApplication = isApplicationEnabled(
    order.specs,
    customFields,
    fieldValues
  );
  const rollDirectionField = customFields.find((f) => isRollDirectionField(f));
  const rollDirectionValue = rollDirectionField
    ? fieldValues[rollDirectionField.id]
    : null;
  const isRush = isRushOrder(order);
  const isHighPriority =
    order.priority === "high" || order.priority === "urgent";
  const showRushChip = isRush || isHighPriority;
  const isReprint = order.specs?.reprint === true;
  const isLocked = order.specs?.locked === true;
  const isKeyAccount = order.specs?.is_key_account === true;
  // Bazaar reorder (reprint) — label + born-from, from additive webhook specs.
  const isReorder = order.specs?.is_reorder === true;
  const reorderOf =
    typeof order.specs?.reorder_of === "string" ? order.specs.reorder_of.trim() : "";
  const reorderLabel = (() => {
    if (!isReorder) return "";
    const tags = order.specs?.reorder_tags;
    if (Array.isArray(tags)) {
      const first = tags.find((t) => typeof t === "string" && t.trim());
      if (typeof first === "string" && first.trim()) return first.trim();
    }
    return order.specs?.no_proof_needed === true
      ? "Reorder — no approval needed"
      : "Reorder / files approved";
  })();
  const comboStock = getComboStock(order);
  // Broker / partner (white-label portal) order — surfaced as an additive badge
  // so production instantly tells a broker order apart from a retail website one.
  const brokerInfo = getBrokerOrderInfo(order);
  const isDesignerUnassigned = !designerName;
  const activeWarning = getActiveWarning(order, warningRules, warningWorkingDays);
  const shippingBorderColor =
    !activeWarning ? shippingCardBorderColor(shippingSign) : null;
  const webhookSourceKey = effectiveWebhookSource(order);
  const webhookCardBg = webhookSourceCardBackground(
    webhookSourceKey,
    webhookSourceStyles
  );

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
    ...(webhookCardBg && !hasCustomerReply
      ? { backgroundColor: webhookCardBg }
      : {}),
    // Emergency severity (if any) always wins the border color; else animated
    // warnings set border-color in keyframes so avoid an inline color fighting them.
    ...(emergencySeverity
      ? { borderColor: EMERGENCY_SEVERITY_BORDER[emergencySeverity] }
      : activeWarning && !animateWarnings
        ? { borderColor: CARD_WARNING_BORDER_COLORS[activeWarning.rule.color] }
        : !activeWarning && shippingBorderColor
          ? { borderColor: shippingBorderColor }
          : {}),
  };

  // Derive a 70%-opacity version of the column accent colour for the title.
  const titleColor = (() => {
    if (!columnColor) return undefined;
    const hex = columnColor.replace("#", "");
    if (hex.length !== 6) return undefined;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r},${g},${b},0.7)`;
  })();

  // Right-click context menu (move / actions)
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });
  // When on, "Move to" moves EVERY line item of this order (multi-part orders).
  const [moveWholeOrder, setMoveWholeOrder] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [artworkOpen, setArtworkOpen] = useState(false);
  const [groupLocationsOpen, setGroupLocationsOpen] = useState(false);
  const [cardImageBusy, setCardImageBusy] = useState(false);

  // Right-click on designer chip (admin / account manager)
  const [designerMenuOpen, setDesignerMenuOpen] = useState(false);
  const [designerMenuPos, setDesignerMenuPos] = useState({ x: 0, y: 0 });
  const designerMenuRef = useRef<HTMLDivElement>(null);

  // Right-click on due date chip
  const [dueMenuOpen, setDueMenuOpen] = useState(false);
  const [dueMenuPos, setDueMenuPos] = useState({ x: 0, y: 0 });
  const [dueExactOpen, setDueExactOpen] = useState(false);
  const [dueExactValue, setDueExactValue] = useState("");
  const dueMenuRef = useRef<HTMLDivElement>(null);
  const dueExactChangedAtRef = useRef(0);

  async function showPicOnCard(index: number) {
    const list =
      displayThumbs.length > 0 ? displayThumbs : (thumbnails ?? []);
    const picked = list[index];
    if (!picked?.id || !onCardThumbnailsChange) return;
    const previous = list;
    const next = preferCardImage(list, {
      source: picked.source,
      id: picked.id,
    });
    onCardThumbnailsChange(order.id, next);
    setLightboxOpen(false);
    setCardImageBusy(true);
    try {
      const res = await fetchWithAuth(`/api/orders/${order.id}/card-image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: picked.source, id: picked.id }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "Failed to set card picture");
      }
    } catch {
      onCardThumbnailsChange(order.id, previous);
    } finally {
      setCardImageBusy(false);
    }
  }

  const hasMoveMenu =
    availableColumns.length > 0 && Boolean(onMoveToColumn);
  const hasActionMenu = actionButtons.length > 0;
  const canAssignDesigner = Boolean(onAssignDesigner) && designers.length > 0;
  const canSetTag = Boolean(onSetTag) && tags.length > 0;
  const canSetPriorityScore = Boolean(onSetPriorityScore);
  const canSetDailyPriority = Boolean(onSetDailyPriority);
  const canSetTimeBudget = Boolean(onSetTimeBudget);
  const canSetDueDate = Boolean(onSetDueDate);
  const canResendApproval =
    notificationBadge === "rejected" && Boolean(onResendApproval);
  const hasContextMenu =
    hasMoveMenu ||
    hasActionMenu ||
    canAssignDesigner ||
    canSetTag ||
    canSetPriorityScore ||
    canSetDailyPriority ||
    Boolean(onSetReprint) ||
    Boolean(onSetLocked) ||
    canResendApproval ||
    canSetTimeBudget;
  const [designerSubOpen, setDesignerSubOpen] = useState(false);
  const [tagSubOpen, setTagSubOpen] = useState(false);
  const [prioritySubOpen, setPrioritySubOpen] = useState(false);
  const [dailyPrioritySubOpen, setDailyPrioritySubOpen] = useState(false);
  const [timeBudgetSubOpen, setTimeBudgetSubOpen] = useState(false);
  const currentPriorityScore = priorityScoreFromSpecs(order.specs);
  const currentTimeBudgetSeconds =
    typeof order.specs?.time_budget_seconds === "number"
      ? order.specs.time_budget_seconds
      : null;

  const dueExactOpenRef = useRef(false);
  dueExactOpenRef.current = dueExactOpen;

  useEffect(() => {
    if (!menuOpen && !designerMenuOpen && !dueMenuOpen)
      return;
    function closeDueMenu() {
      setDueMenuOpen(false);
      setDueExactOpen(false);
    }
    function isOutsideDueMenu(target: EventTarget | null) {
      return (
        Boolean(dueMenuRef.current) &&
        target instanceof Node &&
        !dueMenuRef.current!.contains(target)
      );
    }
    function handleClose(e: MouseEvent | KeyboardEvent) {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") {
          setMenuOpen(false);
          setDesignerMenuOpen(false);
          closeDueMenu();
        }
        return;
      }
      const target = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(target)) {
        setMenuOpen(false);
      }
      if (
        designerMenuRef.current &&
        !designerMenuRef.current.contains(target)
      ) {
        setDesignerMenuOpen(false);
      }
      if (isOutsideDueMenu(target)) {
        // While Exact date is open, ignore mousedown — the native date
        // calendar is outside the menu DOM and would dismiss the picker.
        // Real "click away" is handled on click below.
        if (dueExactOpenRef.current) return;
        closeDueMenu();
      }
    }
    function handleDueClickAway(e: MouseEvent) {
      if (!dueExactOpenRef.current || !isOutsideDueMenu(e.target)) return;
      // Picking a day in the native calendar can synthesize a document click;
      // ignore those that land right after the input's onChange.
      if (Date.now() - dueExactChangedAtRef.current < 500) return;
      closeDueMenu();
    }
    document.addEventListener("mousedown", handleClose);
    document.addEventListener("keydown", handleClose);
    // click (not mousedown) so native date-picker day selection can finish
    document.addEventListener("click", handleDueClickAway, true);
    return () => {
      document.removeEventListener("mousedown", handleClose);
      document.removeEventListener("keydown", handleClose);
      document.removeEventListener("click", handleDueClickAway, true);
    };
  }, [menuOpen, designerMenuOpen, dueMenuOpen]);

  // Keep menus fully on-screen (flip up / shift left when near edges).
  // menuResizeTick re-runs this when the menu grows (a Move-to group opened).
  const menuResizeTick = useResizeTick(menuRef, menuOpen);
  useLayoutEffect(() => {
    if (!menuOpen || !menuRef.current) return;
    const el = menuRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let x = menuPos.x;
    let y = menuPos.y;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (x !== menuPos.x || y !== menuPos.y) {
      setMenuPos({ x, y });
    }
  }, [
    menuOpen,
    menuResizeTick,
    menuPos.x,
    menuPos.y,
    hasActionMenu,
    hasMoveMenu,
    canAssignDesigner,
    canSetTag,
    canSetPriorityScore,
    canSetDailyPriority,
    canSetTimeBudget,
    canResendApproval,
    designerSubOpen,
    tagSubOpen,
    prioritySubOpen,
    dailyPrioritySubOpen,
    timeBudgetSubOpen,
    actionButtons.length,
    availableColumns.length,
    designers.length,
    tags.length,
  ]);

  useLayoutEffect(() => {
    if (!designerMenuOpen || !designerMenuRef.current) return;
    const el = designerMenuRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let x = designerMenuPos.x;
    let y = designerMenuPos.y;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (x !== designerMenuPos.x || y !== designerMenuPos.y) {
      setDesignerMenuPos({ x, y });
    }
  }, [designerMenuOpen, designerMenuPos.x, designerMenuPos.y, designers.length]);

  useLayoutEffect(() => {
    if (!dueMenuOpen || !dueMenuRef.current) return;
    const el = dueMenuRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let x = dueMenuPos.x;
    let y = dueMenuPos.y;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (x !== dueMenuPos.x || y !== dueMenuPos.y) {
      setDueMenuPos({ x, y });
    }
  }, [dueMenuOpen, dueExactOpen, dueMenuPos.x, dueMenuPos.y]);

  function handleContextMenu(e: React.MouseEvent) {
    if (!hasContextMenu) return;
    e.preventDefault();
    e.stopPropagation();
    setDesignerMenuOpen(false);
    setDueMenuOpen(false);
    setDueExactOpen(false);
    setDesignerSubOpen(false);
    setTagSubOpen(false);
    setPrioritySubOpen(false);
    setDailyPrioritySubOpen(false);
    setTimeBudgetSubOpen(false);
    setMenuPos({ x: e.clientX, y: e.clientY });
    setMenuOpen(true);
  }

  function handleDetailsClick(e: React.MouseEvent) {
    if (!hasContextMenu) return;
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest("button, a, input, [role='button']")
    ) {
      return;
    }
    handleContextMenu(e);
  }

  function handleDesignerContextMenu(e: React.MouseEvent) {
    if (!canAssignDesigner) return;
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen(false);
    setDueMenuOpen(false);
    setDueExactOpen(false);
    setDesignerMenuPos({ x: e.clientX, y: e.clientY });
    setDesignerMenuOpen(true);
  }

  function handleDueContextMenu(e: React.MouseEvent) {
    if (!canSetDueDate) return;
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen(false);
    setDesignerMenuOpen(false);
    setDueExactOpen(false);
    setDueExactValue(
      dateInputValue(order.due_date) || localDateInputValue()
    );
    setDueMenuPos({ x: e.clientX, y: e.clientY });
    setDueMenuOpen(true);
  }

  function applyDueUpdate(update: {
    mode: DueDateMode;
    dueDate?: string | null;
    processingDays?: number | null;
  }) {
    onSetDueDate?.(update);
    setDueMenuOpen(false);
    setDueExactOpen(false);
  }

  // The card's own line-item title (falls back to product for untitled parts).
  const cardTitle = partCardTitle(order, productName);
  const shortOrderNumber = formatShortOrderNumber(order.title);
  // Drop empty and placeholder ("None"/"N/A") spec values so their separators
  // aren't rendered either.
  const cleanSpec = (value: string | null | undefined): string | null => {
    const trimmed = (value ?? "").trim();
    return trimmed && !/^(none|n\/a)$/i.test(trimmed) ? trimmed : null;
  };
  // One clean detail line: material · lamination · special effects · qty · SKU.
  const detailParts = [
    cleanSpec(materialsName),
    cleanSpec(finishingName),
    cleanSpec(specialEffectsName),
    orderQty != null ? `qty ${orderQty}` : null,
    skuCount > 0 ? `${skuCount} SKU` : null,
  ].filter(Boolean) as string[];

  const awaitingCustomerApproval = isWaitingApprovalColumn({
    kind: columnKind,
    name: columnName,
  });
  // Proof build status so the team can see at a glance whether the customer
  // proof is ready. `card_pdf_rev` is written to specs once the light proof
  // images have been rasterized (see approval-layer-previews).
  const proofBuilt =
    typeof (order.specs as { card_pdf_rev?: unknown } | null)?.card_pdf_rev ===
      "string" &&
    ((order.specs as { card_pdf_rev?: string }).card_pdf_rev ?? "").trim()
      .length > 0;
  const proofBuilding = awaitingCustomerApproval && !proofBuilt;
  // Show proof status on every Waiting-Approval card, independent of any other
  // badge (a "Waiting"/pending notification badge used to suppress this, which
  // hid the proof status the team relies on).
  const proofReady = awaitingCustomerApproval && proofBuilt;
  // Where the job is in Pulse (Hayk 2026-11-30) — keyed by card title.
  const pulseStage = usePulseStage(order.title);
  // Proof page ↔ SKU name check (BZ-569): flag before the job reaches production.
  const proofPageCheck = (() => {
    const c = (order.specs as Record<string, unknown> | null)?.proof_page_check as
      | { status?: string; notes?: string[] }
      | undefined;
    if (!c || (c.status !== "mismatch" && c.status !== "reordered")) return null;
    if (!isApprovalClockColumn({ kind: columnKind, name: columnName })) return null;
    return c as { status: "mismatch" | "reordered"; notes?: string[] };
  })();
  const dueStatus = dueDateStatus(order.due_date, {
    inDoneColumn: isLateExemptColumn(columnName),
    specs: order.specs,
    // Design stages before approval too — the clock hasn't started there.
    awaitingCustomerApproval: isApprovalClockColumn({
      kind: columnKind,
      name: columnName,
    }),
  });
  const dueLabel = order.due_date
    ? formatDateShort(order.due_date)
    : dueStatus.kind === "pending_approval"
      ? dueStatus.label
      : "—";

  // Live work timer for this card (this user). Only an actively-running timer
  // colors the card green; paused (jumped to another job) leaves it colorless
  // so the board shows at a glance what's actually being worked on right now.
  const activeTimer = useActiveTimer();
  const timerKind = isPrepressCard ? "prepress" : "designer";
  const showPrepressTimer =
    isPrepressCard && role != null && canControlPrepressTimer(role);
  const orderTimer = activeTimer.forOrder(order.id, timerKind);
  const workedSeconds = activeTimer.workedTotalForOrder(order.id, timerKind);
  // Any user actively working this card (shown to everyone who can see it).
  const boardTimer = activeTimer.boardActiveForOrder(order.id, timerKind);
  const otherWorker = boardTimer && !boardTimer.isMine ? boardTimer : null;
  // Only admins can pause/stop another person's timer (Sales is view-only).
  const canControlOthers = role === "admin";
  const timersOff = columnStopsWorkTimer({
    kind: columnKind,
    name: columnName,
  });
  const canStartDesignerTimer =
    role !== "preprod_owner" && role !== "prepress";
  const timerRunning =
    (!timersOff || showPrepressTimer) &&
    ((orderTimer?.running ?? false) || (otherWorker?.running ?? false));
  const designerWorkedSeconds = designerWorkedDisplaySeconds({
    boardTotal: activeTimer.boardWorkedTotalForOrder(order.id, timerKind),
    myTotal: workedSeconds,
    liveElapsed: orderTimer?.running
      ? orderTimer.elapsedSeconds
      : otherWorker?.running
        ? otherWorker.elapsedSeconds
        : 0,
  });

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...(canDrag ? listeners : {})}
      onClick={() => onOpen(order)}
      onContextMenu={handleContextMenu}
      className={cn(
        "group relative @container shrink-0 overflow-hidden rounded-md border-2",
        activeWarning && animateWarnings && !highlighted
          ? ""
          : "shadow-sm transition-shadow hover:shadow-md",
        isDesignerUnassigned && !webhookCardBg
          ? UNASSIGNED_DESIGNER_CARD_CLASS
          : isDesignerUnassigned
            ? "border-amber-300 hover:border-amber-400"
            : webhookCardBg
              ? ""
              : readyToNotify
                ? ""
                : "bg-white",
        !emergencySeverity &&
        !shippingBorderColor &&
        !activeWarning &&
        !readyToNotify
          ? "border-slate-200"
          : "",
        canDrag ? "cursor-pointer" : "cursor-default",
        activeWarning && animateWarnings && !highlighted
          ? `warning-${activeWarning.rule.color}`
          : "",
        highlighted && "card-just-closed",
        readyToNotify &&
          !timerRunning &&
          "border-emerald-400 bg-emerald-50 ring-2 ring-emerald-400 ring-offset-1",
        hasCustomerReply &&
          !timerRunning &&
          !readyToNotify &&
          "!border-emerald-600 !bg-emerald-200 ring-2 ring-emerald-500 ring-offset-1",
        // Only an actively-running timer colors the card; paused stays neutral.
        timerRunning && "!border-emerald-500 !bg-emerald-100 ring-2 ring-emerald-300"
      )}
      data-order-card=""
      data-order-id={order.id}
    >
      {/* padded content wrapper */}
      <div className={cn("px-3 py-3.5", designerWorkedSeconds > 0 && "pr-[5.75rem]")}>
      {(timersOff || !canStartDesignerTimer) && !showPrepressTimer ? null : (
        <>
          {/* Someone else is (or was) working this card — show their chip. */}
          {otherWorker ? (
            <BoardWorkerChip
              workerName={otherWorker.workerName}
              running={otherWorker.running}
              elapsedSeconds={otherWorker.elapsedSeconds}
              canControl={canControlOthers}
              busy={activeTimer.busyOrderId === order.id}
              onPause={() => void activeTimer.pause(otherWorker.entryId)}
              onResume={() => void activeTimer.resume(otherWorker.entryId)}
              onStop={() => void activeTimer.stop(otherWorker.entryId)}
            />
          ) : null}
          {/* Always give THIS user their own Start/timer control, even when
              another designer left a paused timer on the card — otherwise a
              reassigned designer had no way to start working on it. */}
          <CardTimerControl
            orderId={order.id}
            timer={orderTimer}
            workedSeconds={workedSeconds}
            timerKind={timerKind}
            busy={activeTimer.busyOrderId === order.id}
            onStart={() => void activeTimer.start(order.id, timerKind)}
            onPause={(reason) =>
              orderTimer && void activeTimer.pause(orderTimer.entry.id, reason)
            }
            onResume={() =>
              orderTimer && void activeTimer.resume(orderTimer.entry.id)
            }
            onStop={() =>
              orderTimer && void activeTimer.stop(orderTimer.entry.id)
            }
          />
        </>

      )}
      <div className="absolute right-2 top-1.5 z-10 flex items-center gap-1.5">
        <CardDesignerWorkedBadge
          orderId={order.id}
          seconds={designerWorkedSeconds}
        />
        {hasCustomerReply ? (
          <button
            type="button"
            title="Customer replied — open Com. History"
            aria-label="Open communication history"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-emerald-600 text-white shadow-sm ring-2 ring-white hover:bg-emerald-700"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpen(order, { tab: "history" });
            }}
          >
            <MessageSquare className="h-4 w-4" strokeWidth={2.5} />
          </button>
        ) : null}
        {emergencySeverity ? (
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white"
            style={{ backgroundColor: EMERGENCY_SEVERITY_BORDER[emergencySeverity] }}
            title={`${EMERGENCY_SEVERITY_LABEL[emergencySeverity]}${
              emergencyReasons.length ? " — " + emergencyReasons.join(" · ") : ""
            }`}
          />
        ) : activeWarning ? (
          <span
            className={`warning-dot-${activeWarning.rule.color} h-2.5 w-2.5 shrink-0 rounded-full`}
            title={`${activeWarning.rule.name}: card hasn't moved in ${activeWarning.daysSinceMoved} working day${activeWarning.daysSinceMoved === 1 ? "" : "s"}`}
          />
        ) : null}
      </div>
      {/* Top row: thumbnail + header info — always keep the artwork box */}
      <div className="flex items-start gap-3">
        <div className="flex w-28 shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="relative h-28 w-28 shrink-0 overflow-hidden">
            {displayThumbs.length > 0 ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightboxOpen(true);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                className="h-28 w-28 overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                aria-label={`View pictures for ${order.title}`}
              >
                <BoardThumbImage url={displayThumbs[0].url} size={112} className="h-28 w-28 object-cover" />
              </button>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setArtworkOpen(true);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                className="flex h-28 w-28 items-center justify-center bg-slate-50 text-slate-300 hover:bg-slate-100 hover:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                aria-label={`View artwork pages and layers for ${order.title}`}
              >
                <Layers className="h-8 w-8" aria-hidden />
              </button>
            )}
            {displayThumbs.length > 1 ? (
              <span className="pointer-events-none absolute bottom-0.5 left-0.5 z-10 rounded bg-black/65 px-1 py-px text-[9px] font-semibold tabular-nums text-white">
                {displayThumbs.length}
              </span>
            ) : null}
            <span className="pointer-events-none absolute left-0.5 top-0.5 max-w-[calc(100%-4px)] truncate rounded bg-black/70 px-1 py-px text-[10px] font-bold leading-tight tabular-nums text-white">
              {formatShortOrderNumber(order.title)}
              {(() => {
                const crmShort = crmShortNumberBesideTitle(order.title, order.specs);
                return crmShort ? ` · ${crmShort}` : "";
              })()}
              {groupSize != null && groupSize >= 2 ? ` (${groupSize})` : ""}
            </span>
            <PdfSpecWarningOverlay
              show={showPdfWarning}
              pdfCheck={pdfCheck}
              showNoProductionPdf={showNoProductionPdf}
            />
          </div>
          <SeeArtworkButton onClick={() => setArtworkOpen(true)} />
        </div>

        <div
          className="min-w-0 flex-1"
          onClick={hasContextMenu ? handleDetailsClick : undefined}
        >
          {/* 1) Order/part # + item title  2) Customer  3) Spec detail */}
          <div className="min-w-0 w-full text-left">
            <WebhookSourceLabel
              webhookSource={webhookSourceKey}
              sourceStyles={webhookSourceStyles}
              orderTitle={sourceLabelOrderTitle(order, cardTitle)}
            />
            <div className="mb-0.5 flex w-full min-w-0 flex-col gap-0.5 text-left">
              <div className="flex min-w-0 flex-wrap items-center justify-start gap-1.5">
              <span
                className={cn(
                  "inline-flex shrink-0 items-center justify-start gap-1.5 text-left text-[15px] font-bold leading-none",
                  folderHasFiles ? "text-emerald-600" : "text-slate-900"
                )}
                title={
                  folderHasFiles
                    ? `Final production folder has files (${order.title})`
                    : showNoProductionPdf
                      ? `No PDF file in production (${order.title})`
                      : order.title
                }
              >
                {currentPriorityScore != null ? (
                  <PriorityScoreBadge score={currentPriorityScore} />
                ) : null}
                {queueRank != null && queueKind ? (
                  <QueueRankBadge
                    orderId={order.id}
                    rank={queueRank}
                    canEdit={
                      queueKind === "prepress"
                        ? canEditPrepressQueue
                        : canAssignDesigner
                    }
                    queue={queueKind}
                  />
                ) : null}
                <DesignFlagChip specs={order.specs} />
                <BrandChip specs={order.specs} />
                <SourceChannelChip specs={order.specs} />
                {brokerInfo.isBroker ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-teal-300 bg-teal-100 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-teal-700"
                    title={brokerBadgeTitle(brokerInfo)}
                  >
                    <Handshake className="h-2.5 w-2.5" aria-hidden />
                    Broker
                    {brokerInfo.company ? (
                      <span className="max-w-[9rem] truncate font-semibold normal-case tracking-normal">
                        {" · "}
                        {brokerInfo.company}
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {readyToNotify ? (
                  <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold leading-none text-white">
                    Send ready
                  </span>
                ) : null}
                {!(displayThumbs.length > 0) &&
                shortOrderNumber &&
                shortOrderNumber !== cardTitle ? (
                  <span className="truncate leading-snug">
                    {shortOrderNumber}
                    {groupSize != null && groupSize >= 2 ? (
                      <span
                        className={cn(
                          "font-normal",
                          folderHasFiles
                            ? "text-emerald-500/80"
                            : "text-slate-400"
                        )}
                      >
                        {" "}
                        ({groupSize})
                      </span>
                    ) : null}
                  </span>
                ) : null}
                {groupSize != null && groupSize >= 2 ? (
                  <button
                    type="button"
                    title="Show all order items and their columns"
                    aria-label="Show all order items and their columns"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      setGroupLocationsOpen(true);
                    }}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-blue-200 bg-blue-50 text-blue-600 hover:bg-blue-100 hover:text-blue-800"
                  >
                    <Info className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                {hasApplication ? (
                  <ApplicationIcon
                    className="h-3.5 w-3.5 shrink-0 text-slate-500"
                    title="Application"
                  />
                ) : null}
                {rollDirectionValue ? (
                  <RollDirectionThumb
                    value={rollDirectionValue}
                    className="text-[10px] font-semibold text-slate-600"
                  />
                ) : null}
                {isRush ? (
                  <span
                    className="inline-flex shrink-0 items-center"
                    title="Rush order"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  </span>
                ) : null}
                {isCancelledOrderSpecs(order.specs) ? (
                  <span
                    className="shrink-0 rounded bg-red-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-red-700"
                    title="Order was cancelled (website, portal or CRM)"
                  >
                    Cancelled
                  </span>
                ) : null}
                {isReprint ? (
                  <span
                    className="shrink-0 rounded bg-amber-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-amber-700"
                    title="Reprint"
                  >
                    Reprint
                  </span>
                ) : null}
                {isReorder ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-violet-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-violet-700"
                    title={
                      reorderOf
                        ? `${reorderLabel} · Reorder of #${reorderOf}`
                        : reorderLabel
                    }
                  >
                    <RefreshCw className="h-2.5 w-2.5" />
                    {reorderLabel}
                    {reorderOf ? ` · #${reorderOf}` : ""}
                  </span>
                ) : null}
                {isLocked ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-red-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-red-700"
                    title="Locked — can't be moved"
                  >
                    <Lock className="h-2.5 w-2.5" />
                    Locked
                  </span>
                ) : null}
                {isKeyAccount ? (
                  <span
                    className="inline-flex shrink-0 items-center"
                    title="Key account"
                  >
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                  </span>
                ) : null}
                {order.daily_priority_bucket ? (
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-indigo-700"
                    title="On the Priority List"
                  >
                    <ClipboardList className="h-2.5 w-2.5" />
                    {order.daily_priority_bucket === "today" ? "Today" : "Tomorrow"}
                    {order.press ? ` · ${order.press}` : ""}
                  </span>
                ) : null}
                {comboStock ? (
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[9px] font-bold uppercase tracking-wide",
                      comboStock.status === "in_stock" &&
                        "bg-emerald-100 text-emerald-700",
                      comboStock.status === "ordered" &&
                        "bg-blue-100 text-blue-700",
                      comboStock.status === "pending" &&
                        "bg-amber-100 text-amber-700",
                      comboStock.status === "cant_get" &&
                        "bg-red-100 text-red-700"
                    )}
                    title={COMBO_STOCK_LABELS[comboStock.status]}
                  >
                    <Boxes className="h-2.5 w-2.5" />
                    {comboStock.status === "in_stock"
                      ? "In stock"
                      : comboStock.status === "ordered"
                        ? "Ordered"
                        : comboStock.status === "cant_get"
                          ? "No stock"
                          : "Stock?"}
                  </span>
                ) : null}
              </span>
              <LinkedOrderNumbers title={order.title} specs={order.specs} />
              </div>
              {cardTitle ? (
                <span className="min-w-0 w-full whitespace-normal break-words text-left text-[15px] font-bold leading-snug text-slate-900">
                  {cardTitle}
                </span>
              ) : null}
            </div>
            {displayCustomerName ? (
              <span className="inline-flex max-w-full items-center justify-start text-left text-[15px] font-bold leading-snug text-slate-900">
                <span className="min-w-0 truncate">{displayCustomerName}</span>
              </span>
            ) : null}
            {customerPersonName ? (
              <span className="block max-w-full truncate text-left text-[12.5px] font-medium leading-snug text-slate-600">
                {customerPersonName}
              </span>
            ) : null}
            {detailParts.length > 0 ||
            (role === "admin" &&
              hasBillingInfo(billingFromSpecs(order.specs))) ? (
              <p
                lang="en"
                className="mt-1 w-full pr-1 text-left text-[11.5px] font-medium leading-snug text-slate-700 [hyphens:auto] [overflow-wrap:break-word] [word-break:normal]"
              >
                {detailParts.length > 0 ? (
                  <span>
                    {detailParts.join(" · ")}
                    {role === "admin" &&
                    hasBillingInfo(billingFromSpecs(order.specs)) ? (
                      <>
                        {" "}
                        <OrderBillingGlobe
                          specs={order.specs}
                          role={role}
                          className="inline-flex align-middle"
                        />
                      </>
                    ) : null}
                  </span>
                ) : (
                  <OrderBillingGlobe
                    specs={order.specs}
                    role={role}
                    className="inline-flex align-middle"
                  />
                )}
              </p>
            ) : null}
          </div>

          {/* Staff meta — due / rush / die. Owner & designer live in the footer chips. */}
          <p className="mt-1.5 w-full text-left text-[11px] leading-snug text-slate-600">
            <span>
              <span className="font-medium text-slate-500">Due:</span>{" "}
              {dueLabel}
            </span>
            {showRushChip ? (
              <>
                <span className="text-slate-300"> · </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-semibold",
                    isHighPriority
                      ? PRIORITY_STYLES[order.priority]
                      : "bg-amber-100 text-amber-800"
                  )}
                >
                  <AlertTriangle className="h-3 w-3" />
                  Rush
                  {isHighPriority ? ` · ${order.priority}` : ""}
                </span>
              </>
            ) : null}
            {dieStatus ? (
              <>
                <span className="text-slate-300"> · </span>
                <span
                  className={cn(
                    "inline-flex items-center rounded-full px-1.5 py-px text-[10px] font-semibold",
                    DIE_BOARD_STATUS_CLASS[dieStatus.status]
                  )}
                  title={
                    dieStatus.status === "ordered"
                      ? `${dieStatus.label} delivery date`
                      : dieStatus.label
                  }
                >
                  {dieStatus.label}
                </span>
              </>
            ) : null}
            {dieAlert ? (
              <>
                <span className="text-slate-300"> · </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-semibold",
                    DIE_ALERT_CLASS[dieAlert.level]
                  )}
                  title={`Confirmed die due ${dieAlert.confirmedDueDate}`}
                >
                  <AlertTriangle className="h-3 w-3" />
                  {dieAlert.label}
                </span>
              </>
            ) : null}
            {needsDesign ? (
              <>
                <span className="text-slate-300"> · </span>
                <span
                  className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-bold uppercase tracking-wide bg-fuchsia-600 text-white"
                  title={designFee > 0 ? `Design service — fee $${designFee.toFixed(2)}` : "Design service — a designer needs to make the artwork"}
                >
                  <Pencil className="h-3 w-3" />
                  Design
                </span>
              </>
            ) : null}
            {/* Time budget pill (admin) or live timer chip (employee) */}
            {canSetTimeBudget ? (
              currentTimeBudgetSeconds != null ? (
                <>
                  <span className="text-slate-300"> · </span>
                  <span
                    className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-semibold bg-slate-100 text-slate-500"
                    title="Time budget"
                  >
                    <Clock className="h-2.5 w-2.5" />
                    {formatTimeBudget(currentTimeBudgetSeconds)}
                  </span>
                </>
              ) : null
            ) : canStartDesignerTimer ? (
              <>
                <span className="text-slate-300"> · </span>
                <CardTimer
                  orderId={order.id}
                  timeBudgetSeconds={currentTimeBudgetSeconds}
                />
              </>
            ) : null}
          </p>

          {order.ship_together_titles?.length ? (
            <div className="mt-1.5">
              <span
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800"
                title={`Same box as ${order.ship_together_titles.join(", ")}`}
              >
                <Link2 className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  Ships with {order.ship_together_titles.join(", ")}
                </span>
              </span>
            </div>
          ) : null}

          {(shippingSign || order.customer?.fedex_account_number) ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {shippingSign ? (
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                  shippingTagClass(shippingSign)
                )}
                title={shippingSign.title}
              >
                {shippingSign.kind === "awaiting" ? (
                  <Clock className="h-3 w-3" />
                ) : shippingSign.kind === "payment_pending" ? (
                  <CreditCard className="h-3 w-3" />
                ) : shippingSign.kind === "pickup" ? (
                  <MapPin className="h-3 w-3" />
                ) : shippingSign.kind === "label_ready" ? (
                  <Tag className="h-3 w-3" />
                ) : shippingSign.kind === "uber" ||
                  shippingSign.kind === "curri" ? (
                  <Car className="h-3 w-3" />
                ) : (
                  <Truck className="h-3 w-3" />
                )}
                {shippingSign.label}
              </span>
              ) : null}
              {order.customer?.fedex_account_number &&
              shippingSign?.kind !== "client_fedex" ? (
                <span
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-purple-50 px-2 py-0.5 text-[10px] font-semibold text-purple-800"
                  title={`Deliver on client FedEx ${maskFedExAccountNumber(order.customer.fedex_account_number)}`}
                >
                  <Truck className="h-3 w-3" />
                  Self FedEx
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Divider — full card width */}
      <div className="mt-2.5 border-t border-slate-100" />

      {pulseStage ? (
        <div className="mt-2 flex">
          <span
            className={cn(
              "inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[10px] font-semibold",
              PULSE_TONE_CLASS[pulseStage.tone]
            )}
            title="Where this job is in Pulse right now"
          >
            <Factory className="h-3 w-3 shrink-0" aria-hidden />
            <span className="truncate">Pulse: {pulseStage.label}</span>
          </span>
        </div>
      ) : null}

      {/* Dates + priority — configurable time chips */}
      <OrderCardTimeChips
        order={order}
        columnId={order.column_id}
        columnName={columnName}
        columnKind={columnKind}
        chips={timeChips}
        approvalDate={approvalDate}
        warningWorkingDays={warningWorkingDays}
        showShippedEnteredDate={showShippedEnteredDate}
        onDueContextMenu={canSetDueDate ? handleDueContextMenu : undefined}
      />

      </div>{/* end padded content wrapper */}

      {/* Footer — full card width (not inset by content padding / timer gutter). */}
      <div className="flex w-full min-w-0 items-stretch overflow-hidden text-[clamp(8px,2.8cqi,11px)]">
        {proofBuilding ? (
          <span className="flex min-w-0 flex-1 items-center justify-center gap-1 bg-amber-100 px-1 py-1 font-medium text-amber-800">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
            <CardFooterFitText>Proof building…</CardFooterFitText>
          </span>
        ) : proofReady ? (
          <span className="flex min-w-0 flex-1 items-center justify-center gap-1 bg-emerald-100 px-1 py-1 font-medium text-emerald-700">
            <CardFooterFitText>Proof ready</CardFooterFitText>
          </span>
        ) : null}
        {proofPageCheck ? (
          <span
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center gap-1 px-1 py-1 font-semibold",
              proofPageCheck.status === "mismatch"
                ? "bg-red-100 text-red-700"
                : "bg-sky-100 text-sky-700"
            )}
            title={
              (proofPageCheck.status === "mismatch"
                ? "Proof pages and SKU names don't line up — check the page order before sending.\n"
                : "Proof pages were matched to SKU names by the words on each page.\n") +
              (proofPageCheck.notes ?? []).join("\n")
            }
          >
            <CardFooterFitText>
              {proofPageCheck.status === "mismatch" ? "Check page order" : "Pages matched to SKUs"}
            </CardFooterFitText>
          </span>
        ) : null}
        {changedSinceApproval.length > 0 ? (
          <span
            className="flex min-w-0 flex-1 items-center justify-center bg-red-600 px-1 py-1 font-medium text-white"
            title={changedSinceApproval
              .map((c) => `${c.label}: approved ${c.from}, now ${c.to}`)
              .join("\n")}
          >
            <CardFooterFitText>⚠️ Changed, not approved</CardFooterFitText>
          </span>
        ) : null}
        {notificationBadge && changedSinceApproval.length === 0 && orderTags.length === 0 ? (
          <span
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center px-1 py-1 font-medium",
              CARD_BADGE_STYLES[notificationBadge]
            )}
          >
            <CardFooterFitText>
              {CARD_BADGE_LABELS[notificationBadge]}
            </CardFooterFitText>
          </span>
        ) : null}
        {orderTags.map((tag) => (
          <span
            key={tag}
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center px-1 py-1 font-medium",
              ORDER_TAG_STYLES[tag] ?? "bg-slate-100 text-slate-600"
            )}
          >
            <CardFooterFitText>{tag}</CardFooterFitText>
          </span>
        ))}
        {!isDesignerUnassigned ? (
          <span
            className={cn(
              "flex min-w-0 flex-1 items-center justify-center gap-0.5 px-1 py-1 font-semibold",
              "bg-[var(--primary)]/10 text-[var(--primary)]",
              canAssignDesigner && "cursor-context-menu"
            )}
            title={
              canAssignDesigner
                ? "Right-click to assign designer"
                : designerName
            }
            onContextMenu={handleDesignerContextMenu}
            onPointerDown={(e) => {
              if (canAssignDesigner) e.stopPropagation();
            }}
          >
            <User className="h-[1em] w-[1em] shrink-0 text-[var(--primary)]" />
            <CardFooterFitText>{designerName ?? ""}</CardFooterFitText>
          </span>
        ) : null}
        {!isOwnerUnassigned && ownerName ? (
          <span
            className="flex min-w-0 flex-1 items-center justify-center gap-0.5 bg-slate-100 px-1 py-1 font-semibold text-slate-500"
            title={ownerName}
          >
            <User className="h-[1em] w-[1em] shrink-0 text-slate-400" />
            <CardFooterFitText>{ownerName}</CardFooterFitText>
          </span>
        ) : null}
      </div>

      {/* Cancelled at the source → full-width red bar (tag bar below stays). */}
      {isCancelledOrderSpecs(order.specs) ? (
        <div
          className="flex h-[16px] w-full min-w-0 items-center justify-center overflow-hidden bg-red-600 px-1 text-[10.4px] font-bold uppercase leading-none tracking-wider text-white"
          title="Order was cancelled (website, portal or CRM)"
        >
          Cancelled
        </div>
      ) : null}

      {/* Full-width tag footer bar — bar height fixed; font −20% from 13px */}
      {order.tag ? (
        <div
          style={{ backgroundColor: order.tag.color ?? "#e2e8f0" }}
          className="flex h-[14.3px] w-full min-w-0 items-center justify-center overflow-hidden px-1 text-[10.4px] font-medium leading-none tracking-wide text-white"
        >
          <CardFooterFitText>{order.tag.name}</CardFooterFitText>
        </div>
      ) : null}

      {groupLocationsOpen && groupSize != null && groupSize >= 2 ? (
        <GroupPartLocationsDialog
          orderId={order.id}
          columnId={order.column_id}
          groupSize={groupSize}
          onClose={() => setGroupLocationsOpen(false)}
        />
      ) : null}

      {/* Right-click: actions / assign designer / move (portaled — card has overflow + dnd transform) */}
      {menuOpen && hasContextMenu
        ? createPortal(
            <div
              ref={menuRef}
              style={{
                top: menuPos.y,
                left: menuPos.x,
                maxHeight: "calc(100dvh - 16px)",
              }}
              className="fixed z-[80] flex min-w-[12rem] max-w-[min(18rem,calc(100vw-16px))] flex-col overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white shadow-xl"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              {canResendApproval ? (
                <div
                  className={cn(
                    "shrink-0 py-1",
                    (hasActionMenu ||
                      hasMoveMenu ||
                      canAssignDesigner ||
                      canSetTag ||
                      canSetPriorityScore ||
                      canSetDailyPriority) &&
                      "border-b border-slate-100"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onResendApproval?.(order);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1 whitespace-nowrap">
                      Resend Approve Request
                    </span>
                  </button>
                </div>
              ) : null}
              {hasActionMenu ? (
                <div className="shrink-0 border-b border-slate-100 py-1">
                  {actionButtons.map((btn) => (
                    <ActionButton
                      key={`${btn.id}:${btn.action_type}`}
                      appearance="menu"
                      button={btn}
                      orderId={order.id}
                      orderNumber={order.title}
                      appUrl={appUrl}
                      groupSize={groupSize}
                      customerEmail={email ?? order.customer?.email}
                      customerPhone={phone ?? order.customer?.phone}
                      productLabel={productName || null}
                      onRequestApproval={
                        onResendApproval
                          ? () => {
                              onResendApproval(order);
                              setMenuOpen(false);
                            }
                          : undefined
                      }
                      onComplete={(result) => {
                        setMenuOpen(false);
                        onActionComplete?.(order, result);
                      }}
                      onError={(message) => onActionError?.(message)}
                    />
                  ))}
                </div>
              ) : null}
              {canAssignDesigner ? (
                <div
                  className={cn(
                    "shrink-0 py-1",
                    (hasMoveMenu ||
                      hasActionMenu ||
                      canSetTag ||
                      canSetPriorityScore ||
                      canSetDailyPriority) &&
                      "border-b border-slate-100"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDesignerSubOpen((v) => !v);
                      setTagSubOpen(false);
                      setPrioritySubOpen(false);
                      setDailyPrioritySubOpen(false);
                      setTimeBudgetSubOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <User className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1 whitespace-nowrap">
                      Assign designer
                    </span>
                    {designerSubOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                  </button>
                  {designerSubOpen ? (
                    <div className="max-h-48 overflow-y-auto border-t border-slate-100 bg-slate-50/80 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          onAssignDesigner?.({ id: null, name: null });
                          setMenuOpen(false);
                          setDesignerSubOpen(false);
                        }}
                        className="flex w-full px-3 py-1.5 pl-8 text-left text-sm text-slate-600 hover:bg-slate-100"
                      >
                        Unassigned
                      </button>
                      {designers.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => {
                            onAssignDesigner?.({ id: d.id, name: d.name });
                            setMenuOpen(false);
                            setDesignerSubOpen(false);
                          }}
                          className="flex w-full items-center justify-between gap-2 px-3 py-1.5 pl-8 text-left text-sm text-slate-700 hover:bg-slate-100"
                        >
                          <span className="truncate">{d.name}</span>
                          <span className="shrink-0 tabular-nums text-slate-400">
                            {formatDesignerLoadSuffix(d.load, d.skuCount)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {canSetTag ? (
                <div
                  className={cn(
                    "shrink-0 py-1",
                    (hasMoveMenu || canSetPriorityScore || canSetDailyPriority) &&
                      "border-b border-slate-100"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setTagSubOpen((v) => !v);
                      setDesignerSubOpen(false);
                      setPrioritySubOpen(false);
                      setDailyPrioritySubOpen(false);
                      setTimeBudgetSubOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <Tag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1 whitespace-nowrap">Tag</span>
                    {order.tag?.name ? (
                      <span className="max-w-[6rem] truncate text-xs text-slate-400">
                        {order.tag.name}
                      </span>
                    ) : null}
                    {tagSubOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                  </button>
                  {tagSubOpen ? (
                    <div className="max-h-48 overflow-y-auto border-t border-slate-100 bg-slate-50/80 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSetTag?.(null);
                          setMenuOpen(false);
                          setTagSubOpen(false);
                        }}
                        className={cn(
                          "flex w-full px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                          !order.tag_id
                            ? "font-medium text-slate-900"
                            : "text-slate-600"
                        )}
                      >
                        None
                      </button>
                      {tags.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            onSetTag?.({
                              id: t.id,
                              name: t.name,
                              color: t.color,
                            });
                            setMenuOpen(false);
                            setTagSubOpen(false);
                          }}
                          className={cn(
                            "flex w-full items-center gap-2 px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                            order.tag_id === t.id
                              ? "font-medium text-slate-900"
                              : "text-slate-700"
                          )}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full border border-slate-200"
                            style={{ backgroundColor: t.color ?? "#e2e8f0" }}
                          />
                          <span className="truncate">{t.name}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {canSetPriorityScore ? (
                <div
                  className={cn(
                    "shrink-0 py-1",
                    hasMoveMenu && "border-b border-slate-100"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPrioritySubOpen((v) => !v);
                      setDesignerSubOpen(false);
                      setTagSubOpen(false);
                      setTimeBudgetSubOpen(false);
                      setDailyPrioritySubOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <Flag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1 whitespace-nowrap">Priority</span>
                    {currentPriorityScore != null ? (
                      <span className="tabular-nums text-xs text-slate-400">
                        {currentPriorityScore}
                      </span>
                    ) : null}
                    {prioritySubOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                  </button>
                  {prioritySubOpen ? (
                    <div className="max-h-48 overflow-y-auto border-t border-slate-100 bg-slate-50/80 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          onSetPriorityScore?.(null);
                          setMenuOpen(false);
                          setPrioritySubOpen(false);
                        }}
                        className={cn(
                          "flex w-full px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                          currentPriorityScore == null
                            ? "font-medium text-slate-900"
                            : "text-slate-600"
                        )}
                      >
                        None
                      </button>
                      {PRIORITY_SCORES.map((score) => (
                        <button
                          key={score}
                          type="button"
                          onClick={() => {
                            onSetPriorityScore?.(score);
                            setMenuOpen(false);
                            setPrioritySubOpen(false);
                          }}
                          className={cn(
                            "flex w-full px-3 py-1.5 pl-8 text-left text-sm tabular-nums hover:bg-slate-100",
                            currentPriorityScore === score
                              ? "font-medium text-slate-900"
                              : "text-slate-700"
                          )}
                        >
                          {score}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {canSetDailyPriority ? (
                <div className="shrink-0 border-b border-slate-100 py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setDailyPrioritySubOpen((v) => !v);
                      setDesignerSubOpen(false);
                      setTagSubOpen(false);
                      setPrioritySubOpen(false);
                      setTimeBudgetSubOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <ClipboardList className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="flex-1 whitespace-nowrap">Daily Priority</span>
                    {order.daily_priority_bucket ? (
                      <span className="max-w-[7rem] truncate text-xs text-slate-400">
                        {order.daily_priority_bucket === "today" ? "Today" : "Tomorrow"}
                        {order.press ? ` · ${order.press}` : ""}
                      </span>
                    ) : null}
                    {dailyPrioritySubOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                  </button>
                  {dailyPrioritySubOpen ? (
                    <div className="max-h-48 overflow-y-auto border-t border-slate-100 bg-slate-50/80 py-1">
                      {(["today", "tomorrow"] as DailyPriorityBucket[]).map((bucket) =>
                        (["6K", "15K"] as PressType[]).map((press) => {
                          const isCurrent =
                            order.daily_priority_bucket === bucket &&
                            order.press === press;
                          return (
                            <button
                              key={`${bucket}-${press}`}
                              type="button"
                              onClick={() => {
                                onSetDailyPriority?.(press, bucket);
                                setMenuOpen(false);
                                setDailyPrioritySubOpen(false);
                              }}
                              className={cn(
                                "flex w-full px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                                isCurrent
                                  ? "font-medium text-slate-900"
                                  : "text-slate-700"
                              )}
                            >
                              {bucket === "today" ? "Today" : "Tomorrow"} · {press}
                            </button>
                          );
                        })
                      )}
                      {order.daily_priority_bucket ? (
                        <button
                          type="button"
                          onClick={() => {
                            onRemoveDailyPriority?.();
                            setMenuOpen(false);
                            setDailyPrioritySubOpen(false);
                          }}
                          className="flex w-full px-3 py-1.5 pl-8 text-left text-sm text-red-600 hover:bg-slate-100"
                        >
                          Remove from Priority List
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {onSetReprint ? (
                <button
                  type="button"
                  onClick={() => {
                    onSetReprint(!isReprint);
                    setMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100"
                >
                  <RefreshCw className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  {isReprint ? "Remove reprint mark" : "Mark as reprint"}
                </button>
              ) : null}
              {onSetLocked ? (
                <button
                  type="button"
                  onClick={() => {
                    onSetLocked(!isLocked);
                    setMenuOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100"
                >
                  <Lock className="h-3.5 w-3.5 shrink-0 text-red-600" />
                  {isLocked ? "Unlock card" : "Lock card (no move)"}
                </button>
              ) : null}
              {canSetTimeBudget ? (
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      setTimeBudgetSubOpen((v) => !v);
                      setDesignerSubOpen(false);
                      setTagSubOpen(false);
                      setPrioritySubOpen(false);
                      setDailyPrioritySubOpen(false);
                    }}
                    className="flex w-full items-center gap-2 bg-sky-50 px-3 py-1.5 text-left text-sm font-medium text-sky-900 hover:bg-sky-100"
                  >
                    <Clock className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                    <span className="flex-1 whitespace-nowrap">
                      Set time budget
                      {currentTimeBudgetSeconds != null ? (
                        <span className="ml-1 text-xs font-normal text-sky-700/80">
                          ({formatTimeBudget(currentTimeBudgetSeconds)})
                        </span>
                      ) : null}
                    </span>
                    <span className="text-sky-500">▶</span>
                  </button>
                  {timeBudgetSubOpen ? (
                    <TimeBudgetPicker
                      currentSeconds={currentTimeBudgetSeconds}
                      onSave={(seconds) => {
                        onSetTimeBudget?.(seconds);
                        setMenuOpen(false);
                        setTimeBudgetSubOpen(false);
                      }}
                      onClear={() => {
                        onSetTimeBudget?.(null);
                        setMenuOpen(false);
                        setTimeBudgetSubOpen(false);
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
              {hasMoveMenu ? (
                <>
                  <p className="flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    <MoveRight className="h-3 w-3" />
                    Move to
                  </p>
                  {groupSize != null && groupSize >= 2 && onMoveGroupToColumn ? (
                    <label className="flex shrink-0 cursor-pointer items-center gap-2 px-3 pb-1.5 text-xs font-medium text-slate-600">
                      <input
                        type="checkbox"
                        checked={moveWholeOrder}
                        onChange={(e) => setMoveWholeOrder(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300"
                      />
                      Move all {groupSize} parts of this order
                    </label>
                  ) : null}
                  <div className="flex min-h-[9rem] flex-1 flex-col overflow-hidden py-1">
                    <MoveMenuSections
                      columns={availableColumns}
                      scrollToColumnId={nextMoveColumnId}
                      fromColumnName={columnName}
                      onSelect={(col) => {
                        if (moveWholeOrder && onMoveGroupToColumn) {
                          onMoveGroupToColumn(order, col.id);
                        } else {
                          onMoveToColumn?.(order, col.id);
                        }
                        setMoveWholeOrder(false);
                        setMenuOpen(false);
                      }}
                    />
                  </div>
                </>
              ) : null}
            </div>,
            document.body
          )
        : null}

      {/* Right-click designer chip: assign designer */}
      {designerMenuOpen && canAssignDesigner
        ? createPortal(
            <div
              ref={designerMenuRef}
              style={{ top: designerMenuPos.y, left: designerMenuPos.x }}
              className="fixed z-[80] max-h-[min(20rem,calc(100dvh-16px))] w-max min-w-[12rem] max-w-[min(18rem,calc(100vw-16px))] overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <p className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <User className="h-3 w-3" />
                Assign designer
              </p>
              <button
                type="button"
                onClick={() => {
                  onAssignDesigner?.({ id: null, name: null });
                  setDesignerMenuOpen(false);
                }}
                className="flex w-full px-3 py-1.5 text-left text-sm text-slate-600 hover:bg-slate-50"
              >
                Unassigned
              </button>
              {designers.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    onAssignDesigner?.({ id: d.id, name: d.name });
                    setDesignerMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                >
                  <span className="truncate">{d.name}</span>
                  <span className="shrink-0 tabular-nums text-slate-400">
                    {formatDesignerLoadSuffix(d.load, d.skuCount)}
                  </span>
                </button>
              ))}
            </div>,
            document.body
          )
        : null}

      {/* Right-click due chip: Fixed after approval / Exact date */}
      {dueMenuOpen && canSetDueDate
        ? createPortal(
            <div
              ref={dueMenuRef}
              style={{ top: dueMenuPos.y, left: dueMenuPos.x }}
              className="fixed z-[80] w-max min-w-[12rem] max-w-[min(18rem,calc(100vw-16px))] overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <p className="flex items-center gap-1.5 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <CalendarClock className="h-3 w-3" />
                Due date
              </p>
              <button
                type="button"
                onClick={() =>
                  applyDueUpdate({
                    mode: "after_approval",
                    dueDate: null,
                    processingDays: DEFAULT_PROCESSING_DAYS,
                  })
                }
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
              >
                Fixed {DEFAULT_PROCESSING_DAYS} days after approval
              </button>
              {!dueExactOpen ? (
                <button
                  type="button"
                  onClick={() => setDueExactOpen(true)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                >
                  Exact date…
                </button>
              ) : (
                <div className="space-y-2 border-t border-slate-100 px-3 py-2">
                  <input
                    type="date"
                    value={dueExactValue}
                    min={localDateInputValue()}
                    onChange={(e) => {
                      dueExactChangedAtRef.current = Date.now();
                      setDueExactValue(e.target.value);
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="w-full rounded-md border border-slate-200 px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-slate-400"
                    autoFocus
                  />
                  <button
                    type="button"
                    disabled={!dueExactValue.trim()}
                    onClick={() => {
                      if (!dueExactValue.trim()) return;
                      applyDueUpdate({
                        mode: "fixed",
                        dueDate: dueExactValue.trim(),
                      });
                    }}
                    className="w-full rounded-md bg-slate-800 px-2 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Set date
                  </button>
                </div>
              )}
            </div>,
            document.body
          )
        : null}

      {artworkOpen ? (
        <FinalArtworkModal
          orderId={order.id}
          orderTitle={order.title}
          onClose={() => setArtworkOpen(false)}
        />
      ) : null}

      {lightboxOpen && displayThumbs.length > 0 ? (
        <ImageLightbox
          images={displayThumbs.map((thumb, i) => ({
            src: thumb.url,
            label: `${order.title} · ${i + 1}/${displayThumbs.length}`,
          }))}
          initialIndex={0}
          onClose={() => setLightboxOpen(false)}
          onShowOnCard={
            onCardThumbnailsChange
              ? (index) => {
                  void showPicOnCard(index);
                }
              : undefined
          }
          showOnCardBusy={cardImageBusy}
          cardImageIndex={0}
        />
      ) : null}
    </div>
  );
}

