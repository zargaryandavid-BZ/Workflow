"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useResizeTick } from "@/lib/use-resize-tick";
import { BoardThumbImage } from "./board-thumb-image";
import {
  Clock,
  CreditCard,
  Car,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Flag,
  MapPin,
  MoveRight,
  RefreshCw,
  Tag,
  Truck,
  User,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { LinkedOrderNumbers } from "@/components/board/linked-order-numbers";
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
  CARD_BADGE_LABELS,
  CARD_BADGE_STYLES,
  type CardNotificationBadge,
} from "@/lib/card-badges";
import {
  PRIORITY_STYLES,
  UNASSIGNED_DESIGNER_TEXT_CLASS,
  UNASSIGNED_OWNER_TEXT_CLASS,
  ARTWORK_FIELD_NAME,
} from "@/lib/constants";
import { orderTagsFromSpecs } from "@/lib/order-tags";
import { CancelledBadge } from "./cancelled-badge";
import { getActiveWarning, CARD_WARNING_BORDER_COLORS } from "@/lib/card-warning-rules";
import { OrderBillingGlobe } from "./order-billing-globe";
import { OrderNumberLabel } from "./order-number-label";
import { ActionButton, type ActionButtonResult } from "./action-button";
import { filterButtonsForColumn } from "@/lib/button-automations";
import {
  canSetBoardTagAndPriority,
  canUseBoardActionButtons,
} from "@/lib/permissions";
import type {
  BoardColumn,
  ButtonAutomation,
  CardWarningRule,
  CustomField,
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
import type { BoardShippingSign } from "@/lib/board-shipping";
import {
  DIE_ALERT_CLASS,
  DIE_BOARD_STATUS_CLASS,
  type DieAlert,
  type DieBoardStatus,
} from "@/lib/die-request";
import { shippingTagClass } from "@/lib/board-shipping";
import { maskFedExAccountNumber } from "@/lib/client-fedex";
import type { WebhookSourceStyles } from "@/lib/webhook-source-styles";
import { OrderCardTimeChips } from "./order-card-time-chips";
import { MoveMenuSections } from "./move-menu-sections";
import { nextColumnIdAfter } from "@/lib/stage-groups";
import { partCardTitle } from "@/lib/group-orders";
import {
  COLUMN_SORT_OPTIONS,
  DEFAULT_COLUMN_SORT,
  getColumnSortMode,
  sortOrdersForColumn,
  type ColumnSortMap,
  type ColumnSortMode,
} from "@/lib/board-column-sort";
import { isPrepressColumn, isStartColumn } from "@/lib/board-columns";
import type { TimeChip } from "@/lib/time-chips";
import { firstThumbnailUrl, type BoardThumbnail } from "@/lib/card-image";

interface ColumnOption {
  id: string;
  name: string;
  color: string | null;
}

interface BoardTableProps {
  columns: BoardColumn[];
  hiddenColIds: Set<string>;
  onToggleColumnVisibility: (columnId: string) => void;
  orders: OrderWithRelations[];
  columnSortById: ColumnSortMap;
  onApplySortToAllColumns: (mode: ColumnSortMode) => void;
  customFields: CustomField[];
  fieldValuesByOrder: Record<string, Record<string, unknown>>;
  thumbnailByOrder: Record<string, BoardThumbnail[]>;
  designerNameByOrder: Record<string, string>;
  notificationBadgeByOrder: Record<string, CardNotificationBadge>;
  ownerNameByOrder: Record<string, string>;
  shippingSignByOrder?: Record<string, BoardShippingSign>;
  dieAlertByOrder?: Record<string, DieAlert>;
  dieStatusByOrder?: Record<string, DieBoardStatus>;
  approvalDateByOrder?: Record<string, string>;
  groupSizeByOrder?: Record<string, number>;
  warningRules?: CardWarningRule[];
  animateWarnings?: boolean;
  warningWorkingDays?: number[];
  webhookSourceStyles?: WebhookSourceStyles;
  timeChips?: TimeChip[];
  role: Role;
  getMoveableColumns: (fromColumnId: string) => ColumnOption[];
  onMoveToColumn: (order: OrderWithRelations, toColumnId: string) => void;
  buttonAutomations?: ButtonAutomation[];
  appUrl?: string;
  onActionComplete?: (
    order: OrderWithRelations,
    result: ActionButtonResult
  ) => void;
  onActionError?: (message: string) => void;
  onResendApproval?: (order: OrderWithRelations) => void;
  onOpenOrder: (order: OrderWithRelations) => void;
  onVisible: (columnId: string) => void;
  /** Order id to briefly highlight after closing the job ticket. */
  highlightedOrderId?: string | null;
  /** Board tags for right-click Tag menu (admin / pre-prod). */
  tags?: BoardTag[];
  onSetTag?: (
    order: OrderWithRelations,
    tag: OrderTagSummary | null
  ) => void;
  onSetPriorityScore?: (
    order: OrderWithRelations,
    score: PriorityScore | null
  ) => void;
}

interface MenuState {
  order: OrderWithRelations;
  x: number;
  y: number;
}

export function BoardTable({
  columns,
  hiddenColIds,
  onToggleColumnVisibility,
  orders,
  columnSortById,
  onApplySortToAllColumns,
  customFields,
  fieldValuesByOrder,
  thumbnailByOrder,
  designerNameByOrder,
  notificationBadgeByOrder,
  ownerNameByOrder,
  shippingSignByOrder = {},
  dieAlertByOrder = {},
  dieStatusByOrder = {},
  approvalDateByOrder = {},
  groupSizeByOrder = {},
  warningRules = [],
  animateWarnings = true,
  warningWorkingDays = [1, 2, 3, 4, 5],
  webhookSourceStyles,
  timeChips = [],
  role,
  getMoveableColumns,
  onMoveToColumn,
  buttonAutomations = [],
  appUrl = "",
  onActionComplete,
  onActionError,
  onResendApproval,
  onOpenOrder,
  onVisible,
  highlightedOrderId = null,
  tags = [],
  onSetTag,
  onSetPriorityScore,
}: BoardTableProps) {
  const [menuState, setMenuState] = useState<MenuState | null>(null);
  const [tagSubOpen, setTagSubOpen] = useState(false);
  const [prioritySubOpen, setPrioritySubOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const canManageTagPriority = canSetBoardTagAndPriority(role);
  const canSetTag = canManageTagPriority && Boolean(onSetTag) && tags.length > 0;
  const canSetPriorityScore =
    canManageTagPriority && Boolean(onSetPriorityScore);

  // ── Resizable Order column ────────────────────────────────────────────────
  const STORAGE_KEY = "board-table-order-col-width";
  const MIN_WIDTH = 140;
  const MAX_WIDTH = 480;

  const [orderColWidth, setOrderColWidth] = useState<number>(() => {
    if (typeof window === "undefined") return 220;
    const stored = localStorage.getItem(STORAGE_KEY);
    const parsed = stored ? parseInt(stored, 10) : NaN;
    return !isNaN(parsed) && parsed >= MIN_WIDTH && parsed <= MAX_WIDTH ? parsed : 220;
  });

  const dragStartX = useRef<number | null>(null);
  const dragStartWidth = useRef<number>(220);

  function onResizeMouseDown(e: React.MouseEvent) {
    e.preventDefault();
    dragStartX.current = e.clientX;
    dragStartWidth.current = orderColWidth;

    function onMouseMove(ev: MouseEvent) {
      if (dragStartX.current === null) return;
      const delta = ev.clientX - dragStartX.current;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, dragStartWidth.current + delta));
      setOrderColWidth(next);
    }

    function onMouseUp() {
      dragStartX.current = null;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      // Persist after drag ends
      setOrderColWidth((w) => {
        localStorage.setItem(STORAGE_KEY, String(w));
        return w;
      });
    }

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }

  // Hiding a column also filters out rows currently in that column.
  const filteredOrders =
    hiddenColIds.size === 0
      ? orders
      : orders.filter((o) => !hiddenColIds.has(o.column_id));

  const columnPosition = new Map(columns.map((c, i) => [c.id, i]));

  // Group by board column order, then apply each column's sort mode within.
  const visibleOrders: OrderWithRelations[] = [];
  const byColumn = new Map<string, OrderWithRelations[]>();
  for (const order of filteredOrders) {
    const list = byColumn.get(order.column_id) ?? [];
    list.push(order);
    byColumn.set(order.column_id, list);
  }
  const columnIds = [
    ...columns.map((c) => c.id),
    ...[...byColumn.keys()].filter((id) => !columnPosition.has(id)),
  ];
  for (const columnId of columnIds) {
    const list = byColumn.get(columnId);
    if (!list?.length) continue;
    visibleOrders.push(
      ...sortOrdersForColumn(
        list,
        getColumnSortMode(columnSortById, columnId, {
          isStartColumn: isStartColumn(columnId, columns),
          isPrepressColumn: isPrepressColumn(columnId, columns),
        })
      )
    );
  }

  const sharedSortMode = (() => {
    const modes = columns.map((c) =>
      getColumnSortMode(columnSortById, c.id, {
        isStartColumn: isStartColumn(c.id, columns),
        isPrepressColumn: isPrepressColumn(c.id, columns),
      })
    );
    if (modes.length === 0) return DEFAULT_COLUMN_SORT;
    const first = modes[0];
    return modes.every((m) => m === first) ? first : "";
  })();
  // Trigger lazy-load for all columns whenever table is shown / columns change.
  useEffect(() => {
    for (const col of columns) {
      onVisible(col.id);
    }
  }, [columns, onVisible]);

  // Close right-click menu on outside click or Escape.
  useEffect(() => {
    if (!menuState) return;
    function close(e: MouseEvent | KeyboardEvent) {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") setMenuState(null);
        return;
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuState(null);
      }
    }
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuState]);

  const menuActionCount =
    menuState && canUseBoardActionButtons(role)
      ? filterButtonsForColumn(
          buttonAutomations,
          menuState.order.column_id
        ).length
      : 0;
  const menuMoveCount = menuState
    ? getMoveableColumns(menuState.order.column_id).length
    : 0;

  // Keep the menu fully on-screen (flip up / shift left when near edges).
  const menuResizeTick = useResizeTick(menuRef, Boolean(menuState));
  useLayoutEffect(() => {
    if (!menuState || !menuRef.current) return;
    const el = menuRef.current;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let x = menuState.x;
    let y = menuState.y;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height > window.innerHeight - pad) {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    if (x !== menuState.x || y !== menuState.y) {
      setMenuState((prev) => (prev ? { ...prev, x, y } : prev));
    }
  }, [
    menuState,
    menuResizeTick,
    menuActionCount,
    menuMoveCount,
    canSetTag,
    canSetPriorityScore,
    tagSubOpen,
    prioritySubOpen,
    tags.length,
  ]);

  const productField = findOrderFormField(customFields, "Product");
  const materialsField = findOrderFormField(customFields, "Materials");
  const finishingField = findOrderFormField(customFields, "Finishing");
  const specialEffectsField = findOrderFormField(customFields, "Special effects");
  const artworkField = findOrderFormField(customFields, ARTWORK_FIELD_NAME);

  return (
    <div className="board-scroll min-h-0 flex-1 overflow-auto px-4 pb-4">
      <table className="border-collapse text-sm">
        {/* ── Sticky header ───────────────────────────────────── */}
        <thead>
          <tr>
            {/* Order info column — user-resizable */}
            <th
              scope="col"
              style={{ width: orderColWidth, minWidth: orderColWidth, maxWidth: orderColWidth }}
              className="sticky left-0 top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"
            >
              <div className="relative flex items-center gap-2">
                <span>Order</span>
                <select
                  value={sharedSortMode}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (!value) return;
                    onApplySortToAllColumns(value as ColumnSortMode);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px] font-medium normal-case tracking-normal text-slate-600"
                  title="Apply sort to all stages (same as Kanban column sorts)"
                >
                  {sharedSortMode === "" ? (
                    <option value="" disabled>
                      Mixed per stage…
                    </option>
                  ) : null}
                  {COLUMN_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {/* Resize handle */}
                <div
                  onMouseDown={onResizeMouseDown}
                  className="absolute -right-2 top-0 z-10 flex h-full w-4 cursor-col-resize items-center justify-center"
                  title="Drag to resize column"
                >
                  <div className="h-4 w-0.5 rounded-full bg-slate-300 transition-colors hover:bg-slate-500" />
                </div>
              </div>
            </th>
            {/* Tags / people column */}
            <th
              scope="col"
              className="sticky top-0 z-10 w-px border-b border-r border-slate-200 bg-slate-50 px-2 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 whitespace-nowrap"
            >
              Tags
            </th>
            {/* One column per kanban stage */}
            {columns.map((col) => {
              const isHidden = hiddenColIds.has(col.id);
              return (
                <th
                  key={col.id}
                  scope="col"
                  className={cn(
                    "group/th sticky top-0 z-10 border-b border-r border-slate-200 bg-slate-50 px-2 py-2.5 text-center text-xs font-semibold text-slate-600 transition-all",
                    isHidden ? "w-8" : "w-px"
                  )}
                >
                  {isHidden ? (
                    // Collapsed state — just the eye-off icon
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onToggleColumnVisibility(col.id); }}
                      title={`Show "${col.name}"`}
                      className="flex w-full items-center justify-center text-slate-300 hover:text-slate-600"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    // Visible state — name + eye icon on hover
                    <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: col.color ?? "#94a3b8" }}
                      />
                      <span className="truncate">{col.name}</span>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); onToggleColumnVisibility(col.id); }}
                        title={`Hide "${col.name}"`}
                        className="ml-0.5 shrink-0 rounded p-0.5 text-slate-300 opacity-0 transition-opacity group-hover/th:opacity-100 hover:text-slate-600"
                      >
                        <Eye className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </th>
              );
            })}
            {/* Filler — absorbs remaining horizontal space */}
            <th scope="col" className="sticky top-0 z-10 w-full border-b border-slate-200 bg-slate-50" />
          </tr>
        </thead>

        {/* ── Body ────────────────────────────────────────────── */}
        <tbody>
          {visibleOrders.length === 0 ? (
            <tr>
              <td
                colSpan={columns.filter(c => !hiddenColIds.has(c.id)).length + 2}
                className="py-12 text-center text-sm text-slate-400"
              >
                No orders match the current filters.
              </td>
            </tr>
          ) : null}

          {visibleOrders.map((order) => {
            const fieldValues = fieldValuesByOrder[order.id] ?? {};
            const thumbnail = firstThumbnailUrl(thumbnailByOrder[order.id]);
            const designerName =
              designerNameByOrder[order.id]?.trim() ||
              (typeof order.specs?.designer_name === "string"
                ? order.specs.designer_name.trim()
                : "") ||
              null;
            const notificationBadge = notificationBadgeByOrder[order.id];
            const ownerName = ownerNameByOrder[order.id];
            const isOwnerUnassigned = !order.created_by;
            const shippingSign = shippingSignByOrder[order.id];
            const dieAlert = dieAlertByOrder[order.id];
            const dieStatus = dieStatusByOrder[order.id];
            const column = columns.find((c) => c.id === order.column_id);
            const columnKind = column?.kind ?? null;
            const columnName = column?.name ?? null;
            const approvalDate = approvalDateByOrder[order.id] ?? null;

            const customerName = customerNameFromOrder(
              order,
              fieldValues,
              customFields
            );
            const displayCustomerName =
              customerName === "there" ? null : customerName;

            const productName = productField
              ? String(fieldValues[productField.id] ?? "").trim()
              : "";
            const cardTitle = partCardTitle(order, productName);
            const materialsName = materialsField
              ? String(fieldValues[materialsField.id] ?? "").trim()
              : "";
            const finishingName = finishingField
              ? String(fieldValues[finishingField.id] ?? "").trim()
              : "";
            const specialEffectsName = specialEffectsField
              ? String(fieldValues[specialEffectsField.id] ?? "").trim()
              : "";
            const orderQty = cardOrderQty(customFields, fieldValues, order.specs);
            const skuCount = cardSkuCount(order.specs);

            const orderTags = orderTagsFromSpecs(order.specs);
            const activeWarning = getActiveWarning(
              order,
              warningRules,
              warningWorkingDays
            );
            const isDesignerUnassigned = !designerName;

            const moveableColumns = getMoveableColumns(order.column_id);
            const moveableIds = new Set(moveableColumns.map((c) => c.id));

            // One clean spec line: material · lamination · special effects ·
            // qty · SKU. Empty/None values (and their separators) are dropped.
            const cleanSpec = (value: string): string | null => {
              const trimmed = value.trim();
              return trimmed && !/^(none|n\/a)$/i.test(trimmed) ? trimmed : null;
            };
            const summaryParts = [
              cleanSpec(materialsName),
              cleanSpec(finishingName),
              cleanSpec(specialEffectsName),
              orderQty != null ? `qty ${orderQty}` : null,
              skuCount > 0 ? `${skuCount} SKU` : null,
            ].filter(Boolean);

            const warningBorderStyle =
              activeWarning && !animateWarnings
                ? { borderLeftColor: CARD_WARNING_BORDER_COLORS[activeWarning.rule.color] }
                : undefined;

            return (
              <tr
                key={order.id}
                data-order-id={order.id}
                className={cn(
                  "cursor-pointer border-b border-slate-100 hover:bg-slate-50/60",
                  highlightedOrderId === order.id && "card-just-closed bg-blue-50/80"
                )}
                onClick={() => onOpenOrder(order)}
                onContextMenu={(e) => {
                  const hasMenu =
                    moveableColumns.length > 0 ||
                    canSetTag ||
                    canSetPriorityScore ||
                    (notificationBadgeByOrder[order.id] === "rejected" &&
                      Boolean(onResendApproval)) ||
                    (canUseBoardActionButtons(role) &&
                      filterButtonsForColumn(buttonAutomations, order.column_id)
                        .length > 0);
                  if (!hasMenu) return;
                  e.preventDefault();
                  setTagSubOpen(false);
                  setPrioritySubOpen(false);
                  setMenuState({ order, x: e.clientX, y: e.clientY });
                }}
              >
                {/* ── Order info cell (sticky left) ────────────── */}
                <td
                  className={cn(
                    "sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-1.5",
                    activeWarning && !animateWarnings ? "border-l-2" : "border-l-0"
                  )}
                  style={{ width: orderColWidth, minWidth: orderColWidth, maxWidth: orderColWidth, ...warningBorderStyle }}
                >
                  <div className="flex items-start gap-2">
                    {thumbnail ? (
                      <BoardThumbImage
                        url={thumbnail}
                        size={32}
                        className="h-8 w-8 shrink-0 rounded object-cover"
                      />
                    ) : null}

                    <div className="min-w-0 flex-1">
                      {/* Customer + order number + item title */}
                      <div className="flex items-baseline gap-1.5">
                        {displayCustomerName ? (
                          <span className="max-w-[45%] shrink-0 truncate text-sm font-bold leading-tight text-slate-800">
                            {displayCustomerName}
                          </span>
                        ) : null}
                        <span className="shrink-0 text-sm font-semibold leading-tight text-slate-700">
                          <OrderNumberLabel
                            orderId={order.id}
                            title={order.title}
                            groupSize={groupSizeByOrder[order.id]}
                            priorityScore={priorityScoreFromSpecs(order.specs)}
                            artworkUrl={
                              artworkField
                                ? String(fieldValues[artworkField.id] ?? "").trim()
                                : ""
                            }
                          />
                        </span>
                        <LinkedOrderNumbers title={order.title} specs={order.specs} />
                        <CancelledBadge specs={order.specs} className="self-center" />
                        {cardTitle ? (
                          <span
                            className="min-w-0 flex-1 whitespace-normal break-words text-[13px] font-semibold leading-snug text-slate-700"
                            title={cardTitle}
                          >
                            {cardTitle}
                          </span>
                        ) : null}
                      </div>

                      {/* Dates + spec summary */}
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <OrderCardTimeChips
                          order={order}
                          columnId={order.column_id}
                          columnName={columnName}
                          columnKind={columnKind}
                          chips={timeChips}
                          approvalDate={approvalDate}
                          warningWorkingDays={warningWorkingDays}
                          className="!mt-0 w-auto flex-none"
                          showPriority={false}
                        />
                        {summaryParts.length > 0 ? (
                          <span className="text-[10px] font-medium text-slate-700">
                            {summaryParts.join(" · ")}
                          </span>
                        ) : null}
                      </div>

                    </div>
                  </div>
                </td>

                {/* ── People / tags cell ────────────────────────── */}
                <td className="w-px border-r border-slate-200 px-2 py-1.5 align-top">
                  <div className="flex flex-col gap-1">
                    {notificationBadge ? (
                      <span
                        className={cn(
                          "inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[10px] font-medium",
                          CARD_BADGE_STYLES[notificationBadge]
                        )}
                      >
                        {CARD_BADGE_LABELS[notificationBadge]}
                      </span>
                    ) : null}
                    {orderTags.map((tag) => (
                      <span
                        key={tag}
                        className="inline-flex items-center whitespace-nowrap rounded-full border border-slate-200 bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-600"
                      >
                        {tag}
                      </span>
                    ))}
                    <span
                      className={cn(
                        "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold",
                        isDesignerUnassigned
                          ? UNASSIGNED_DESIGNER_TEXT_CLASS
                          : "bg-[var(--primary)]/10 text-[var(--primary)]"
                      )}
                    >
                      <User className="h-2.5 w-2.5 shrink-0" />
                      {designerName ?? "Unassigned"}
                    </span>
                    {isOwnerUnassigned || ownerName ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold",
                          isOwnerUnassigned
                            ? UNASSIGNED_OWNER_TEXT_CLASS
                            : "bg-slate-100 text-slate-500"
                        )}
                        title={
                          isOwnerUnassigned ? "No owner assigned" : "Order owner"
                        }
                      >
                        <User
                          className={cn(
                            "h-2.5 w-2.5 shrink-0",
                            isOwnerUnassigned ? "text-amber-600" : "text-slate-400"
                          )}
                        />
                        {isOwnerUnassigned ? "Unassigned" : ownerName}
                      </span>
                    ) : null}
                    {order.priority === "high" || order.priority === "urgent" ? (
                      <span
                        className={cn(
                          "inline-flex items-center whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-medium capitalize",
                          PRIORITY_STYLES[order.priority] ?? "bg-slate-100 text-slate-600"
                        )}
                      >
                        {order.priority}
                      </span>
                    ) : null}
                    {shippingSign ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold",
                          shippingTagClass(shippingSign)
                        )}
                        title={shippingSign.title}
                      >
                        {shippingSign.kind === "awaiting" ? (
                          <Clock className="h-2.5 w-2.5" />
                        ) : shippingSign.kind === "payment_pending" ? (
                          <CreditCard className="h-2.5 w-2.5" />
                        ) : shippingSign.kind === "pickup" ? (
                          <MapPin className="h-2.5 w-2.5" />
                        ) : shippingSign.kind === "uber" ||
                          shippingSign.kind === "curri" ? (
                          <Car className="h-2.5 w-2.5" />
                        ) : (
                          <Truck className="h-2.5 w-2.5" />
                        )}
                        {shippingSign.label}
                      </span>
                    ) : null}
                    {order.customer?.fedex_account_number &&
                    shippingSign?.kind !== "client_fedex" ? (
                      <span
                        className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-full bg-purple-50 px-1.5 py-px text-[10px] font-semibold text-purple-800"
                        title={`Deliver on client FedEx ${maskFedExAccountNumber(order.customer.fedex_account_number)}`}
                      >
                        <Truck className="h-2.5 w-2.5" />
                        Self FedEx
                      </span>
                    ) : null}
                    {dieStatus ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold",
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
                    ) : null}
                    {dieAlert ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-semibold",
                          DIE_ALERT_CLASS[dieAlert.level]
                        )}
                        title={`Confirmed die due ${dieAlert.confirmedDueDate}`}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {dieAlert.label}
                      </span>
                    ) : null}
                    <OrderBillingGlobe specs={order.specs} role={role} />
                  </div>
                </td>

                {/* ── One cell per kanban column ────────────────── */}
                {columns.map((col) => {
                  const isHidden = hiddenColIds.has(col.id);
                  const isCurrent = order.column_id === col.id;
                  const canMoveTo = !isCurrent && moveableIds.has(col.id);

                  // Collapsed column — just a narrow empty cell
                  if (isHidden) {
                    return (
                      <td
                        key={col.id}
                        className="w-8 border-r border-slate-200 bg-slate-50/40 p-0"
                      />
                    );
                  }

                  if (isCurrent) {
                    return (
                      <td
                        key={col.id}
                        className="w-px border-r border-slate-200 text-center align-middle"
                        style={{
                          backgroundColor: col.color
                            ? `${col.color}1a`
                            : "rgba(148,163,184,0.1)",
                          borderLeft: `3px solid ${col.color ?? "#94a3b8"}`,
                        }}
                      >
                        <span
                          className="inline-block h-3 w-3 rounded-full"
                          style={{
                            backgroundColor: col.color ?? "#94a3b8",
                          }}
                        />
                      </td>
                    );
                  }

                  if (canMoveTo) {
                    return (
                      <td
                        key={col.id}
                        className="w-px border-r border-slate-200 p-1"
                      />
                    );
                  }

                  return (
                    <td
                      key={col.id}
                      className="w-px border-r border-slate-200 p-1"
                    />
                  );
                })}
                {/* Filler cell */}
                <td className="border-slate-200" />
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Right-click context menu */}
      {menuState ? (
        <div
          ref={menuRef}
          style={{
            top: menuState.y,
            left: menuState.x,
            maxHeight: "calc(100dvh - 16px)",
          }}
          className="fixed z-50 flex min-w-[11rem] flex-col overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white shadow-xl"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(() => {
            const actionButtons =
              canUseBoardActionButtons(role)
                ? filterButtonsForColumn(
                    buttonAutomations,
                    menuState.order.column_id
                  )
                : [];
            const moveable = getMoveableColumns(menuState.order.column_id);
            const nextMoveColumnId = nextColumnIdAfter(
              menuState.order.column_id,
              columns.map((c) => c.id),
              moveable.map((c) => c.id)
            );
            const values =
              fieldValuesByOrder[menuState.order.id] ?? {};
            const contact = customerContactFromOrder(
              menuState.order,
              values,
              customFields
            );
            const productField = findOrderFormField(customFields, "Product");
            const productLabel = productField
              ? String(values[productField.id] ?? "").trim()
              : "";
            const currentPriorityScore = priorityScoreFromSpecs(
              menuState.order.specs
            );
            return (
              <>
                {notificationBadgeByOrder[menuState.order.id] === "rejected" &&
                onResendApproval ? (
                  <div
                    className={cn(
                      "shrink-0 py-1",
                      (actionButtons.length > 0 ||
                        moveable.length > 0 ||
                        canSetTag ||
                        canSetPriorityScore) &&
                        "border-b border-slate-100"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onResendApproval(menuState.order);
                        setMenuState(null);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      Resend Approve Request
                    </button>
                  </div>
                ) : null}
                {actionButtons.length > 0 ? (
                  <div className="shrink-0 border-b border-slate-100 py-1">
                    {actionButtons.map((btn) => (
                      <ActionButton
                        key={`${btn.id}:${btn.action_type}`}
                        appearance="menu"
                        button={btn}
                        orderId={menuState.order.id}
                        orderNumber={menuState.order.title}
                        appUrl={appUrl}
                        groupSize={groupSizeByOrder[menuState.order.id]}
                        customerEmail={
                          contact.email ?? menuState.order.customer?.email
                        }
                        customerPhone={
                          contact.phone ?? menuState.order.customer?.phone
                        }
                        productLabel={productLabel || null}
                        onRequestApproval={
                          onResendApproval
                            ? () => {
                                onResendApproval(menuState.order);
                                setMenuState(null);
                              }
                            : undefined
                        }
                        onComplete={(result) => {
                          onActionComplete?.(menuState.order, result);
                          setMenuState(null);
                        }}
                        onError={(message) => onActionError?.(message)}
                      />
                    ))}
                  </div>
                ) : null}
                {canSetTag ? (
                  <div
                    className={cn(
                      "shrink-0 py-1",
                      (moveable.length > 0 || canSetPriorityScore) &&
                        "border-b border-slate-100"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setTagSubOpen((v) => !v);
                        setPrioritySubOpen(false);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50"
                    >
                      <Tag className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="flex-1 whitespace-nowrap">Tag</span>
                      {menuState.order.tag?.name ? (
                        <span className="max-w-[6rem] truncate text-xs text-slate-400">
                          {menuState.order.tag.name}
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
                            onSetTag?.(menuState.order, null);
                            setMenuState(null);
                            setTagSubOpen(false);
                          }}
                          className={cn(
                            "flex w-full px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                            !menuState.order.tag_id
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
                              onSetTag?.(menuState.order, {
                                id: t.id,
                                name: t.name,
                                color: t.color,
                              });
                              setMenuState(null);
                              setTagSubOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2 px-3 py-1.5 pl-8 text-left text-sm hover:bg-slate-100",
                              menuState.order.tag_id === t.id
                                ? "font-medium text-slate-900"
                                : "text-slate-700"
                            )}
                          >
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full border border-slate-200"
                              style={{
                                backgroundColor: t.color ?? "#e2e8f0",
                              }}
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
                      moveable.length > 0 && "border-b border-slate-100"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setPrioritySubOpen((v) => !v);
                        setTagSubOpen(false);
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
                            onSetPriorityScore?.(menuState.order, null);
                            setMenuState(null);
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
                              onSetPriorityScore?.(menuState.order, score);
                              setMenuState(null);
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
                {moveable.length > 0 ? (
                  <>
                    <p className="flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <MoveRight className="h-3 w-3" />
                      Move to
                    </p>
                    <div className="flex min-h-0 flex-1 flex-col overflow-hidden py-1">
                      <MoveMenuSections
                        columns={moveable}
                        scrollToColumnId={nextMoveColumnId}
                        fromColumnName={
                          columns.find((c) => c.id === menuState.order.column_id)?.name ?? null
                        }
                        onSelect={(col) => {
                          onMoveToColumn(menuState.order, col.id);
                          setMenuState(null);
                        }}
                      />
                    </div>
                  </>
                ) : null}
              </>
            );
          })()}
        </div>
      ) : null}
    </div>
  );
}
