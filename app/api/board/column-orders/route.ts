import { NextRequest, NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { enrichBoardOrders } from "@/lib/board-order-enrichment";
import {
  isColumnSortMode,
  type ColumnSortMode,
} from "@/lib/board-column-sort";
import type { CardNotificationBadge } from "@/lib/card-badges";
import type { BoardShippingSign } from "@/lib/board-shipping";
import type { DieAlert, DieBoardStatus } from "@/lib/die-request";
import type { BoardThumbnail } from "@/lib/card-image";
import type { OrderWithRelations } from "@/lib/types";
import { isDesignerQueueColumnName } from "@/lib/designer-queue-columns";
import { queueInputFromRow, rankDesignerQueue } from "@/lib/designer-queue-rank";
import { isPrepressColumnName, rankPrepressQueue } from "@/lib/prepress-queue";
import { groupingKeysForSiblingFetch } from "@/lib/group-orders";
import { onShippingOptSelected } from "@/lib/automation";
import { shouldAutoMoveReadyToShipSign } from "@/lib/ready-to-ship-shipping-filter";
import { isBoardHealthCutoffColumn } from "@/lib/board-health";
import { resolveShippingOptColumnId } from "@/lib/shipping-opt-column";
import {
  BOARD_ORDER_LIST_SELECT,
  BOARD_ORDER_LIST_SELECT_FALLBACK,
  asBoardOrders,
  isMissingRelationColumnError,
} from "@/lib/orders/load-with-relations";

export const PAGE_SIZE = 25;

/** Authenticated + Realtime; do not CDN-cache (would mix tenants). */
export const dynamic = "force-dynamic";

export interface ColumnOrdersResponse {
  orders: OrderWithRelations[];
  fieldValuesByOrder: Record<string, Record<string, unknown>>;
  thumbnailByOrder: Record<string, BoardThumbnail[]>;
  notificationBadgeByOrder: Record<string, CardNotificationBadge>;
  hasCustomerReplyByOrder: Record<string, boolean>;
  ownerNameByOrder: Record<string, string>;
  designerNameByOrder: Record<string, string>;
  shippingSignByOrder: Record<string, BoardShippingSign>;
  dieAlertByOrder: Record<string, DieAlert>;
  dieStatusByOrder: Record<string, DieBoardStatus>;
  approvalDateByOrder: Record<string, string>;
  hasMore: boolean;
  total: number;
  page: number;
  sort: ColumnSortMode;
  /**
   * Cards the board still shows in this column (sent as
   * `x-board-known-orders`) that are no longer in it → the column they are in
   * now, or null when removed.
   */
  leftColumn?: Record<string, string | null>;
}

function isTransientUpstreamError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const message =
    "message" in err && typeof err.message === "string" ? err.message : "";
  const cause =
    "cause" in err && err.cause && typeof err.cause === "object"
      ? (err.cause as { code?: string; message?: string })
      : null;
  const code = cause?.code ?? ("code" in err ? String(err.code) : "");
  return (
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "ENOTFOUND" ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    /fetch failed|Connect Timeout|ENOTFOUND|ECONNRESET|ETIMEDOUT/i.test(
      message
    ) ||
    /fetch failed|Connect Timeout|ENOTFOUND|ECONNRESET|ETIMEDOUT/i.test(
      cause?.message ?? ""
    )
  );
}

/** Apply DB order so pagination matches the column sort dropdown. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applySortToOrdersQuery(query: any, sort: ColumnSortMode) {
  switch (sort) {
    case "manual":
      return query.order("position", { ascending: true });
    case "created_desc":
      return query
        .order("created_at", { ascending: false })
        .order("position", { ascending: true });
    case "created_asc":
      return query
        .order("created_at", { ascending: true })
        .order("position", { ascending: true });
    case "due_asc":
      return query
        .order("due_date", { ascending: true, nullsFirst: true })
        .order("position", { ascending: true });
    case "due_desc":
      return query
        .order("due_date", { ascending: false, nullsFirst: true })
        .order("position", { ascending: true });
    case "title_asc":
      return query
        .order("title", { ascending: true })
        .order("position", { ascending: true });
    case "title_desc":
      return query
        .order("title", { ascending: false })
        .order("position", { ascending: true });
    case "priority_desc":
      return query
        .order("specs->priority_score", {
          ascending: false,
          nullsFirst: false,
        })
        .order("position", { ascending: true });
    case "priority_asc":
      return query
        .order("specs->priority_score", {
          ascending: true,
          nullsFirst: true,
        })
        .order("position", { ascending: true });
    case "moved_asc":
      return query
        .order("last_moved_at", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true })
        .order("position", { ascending: true });
    case "moved_desc":
    default:
      return query
        .order("last_moved_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .order("position", { ascending: true });
  }
}

export async function GET(req: NextRequest) {
  try {
    const ctx = await getTenantContext();
    if (!ctx) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = req.nextUrl;
    const columnId = searchParams.get("columnId");
    const columnNameHint = searchParams.get("columnName") ?? null;
    const page = Math.max(0, parseInt(searchParams.get("page") ?? "0", 10));
    const sortParam = searchParams.get("sort");
    const sort: ColumnSortMode = isColumnSortMode(sortParam)
      ? sortParam
      : "moved_desc";
    const groupSiblings =
      searchParams.get("groupSiblings") === "1" ||
      searchParams.get("groupSiblings") === "true";

    if (!columnId) {
      return NextResponse.json({ error: "columnId required" }, { status: 400 });
    }

    const supabase = await createClient();
    const tenantId = ctx.tenant.id;

    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    // Data query: no count window function (avoids full-table scan per page).
    const runColumnQuery = (select: string) => {
      let query = supabase
        .from("orders")
        .select(select)
        .eq("tenant_id", tenantId)
        .eq("column_id", columnId)
        .is("removed_at", null);

      // Designers only see cards assigned to them.
      if (ctx.role === "designer") {
        query = query.eq("specs->>designer_id", ctx.userId);
      }

      query = applySortToOrdersQuery(query, sort);
      return query.range(from, to);
    };

    // Count query: HEAD request — returns count via Content-Range header only,
    // no row data transferred. Uses the partial index and runs in parallel.
    const runCountQuery = () => {
      let q = supabase
        .from("orders")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("column_id", columnId)
        .is("removed_at", null);
      if (ctx.role === "designer") {
        q = q.eq("specs->>designer_id", ctx.userId);
      }
      return q;
    };

    let [
      { data: rawOrders, error: ordersError },
      { count },
      { data: columnRow },
    ] = await Promise.all([
      runColumnQuery(BOARD_ORDER_LIST_SELECT),
      runCountQuery(),
      supabase
        .from("board_columns")
        .select("id, name, kind")
        .eq("id", columnId)
        .eq("tenant_id", tenantId)
        .maybeSingle(),
    ]);

    if (ordersError && isMissingRelationColumnError(ordersError)) {
      console.warn(
        "[column-orders] list select missing a column; retrying broader select:",
        ordersError.message
      );
      ({ data: rawOrders, error: ordersError } = await runColumnQuery(
        BOARD_ORDER_LIST_SELECT_FALLBACK
      ));
    }

    if (ordersError) {
      console.error("[column-orders] Failed to fetch orders:", ordersError);
      const transient = isTransientUpstreamError(ordersError);
      return NextResponse.json(
        { error: "Failed to fetch orders", detail: ordersError.message },
        { status: transient ? 503 : 500 }
      );
    }

    const pageOrders = asBoardOrders(rawOrders);
    const total = count ?? 0;
    const hasMore = total > (page + 1) * PAGE_SIZE;
    const orders = groupSiblings
      ? await withSameColumnGroupSiblings(
          supabase,
          tenantId,
          columnId,
          ctx.role === "designer" ? ctx.userId : null,
          pageOrders
        )
      : pageOrders;

    const empty: ColumnOrdersResponse = {
      orders: [],
      fieldValuesByOrder: {},
      thumbnailByOrder: {},
      notificationBadgeByOrder: {},
      ownerNameByOrder: {},
      designerNameByOrder: {},
      shippingSignByOrder: {},
      dieAlertByOrder: {},
      dieStatusByOrder: {},
      approvalDateByOrder: {},
      hasCustomerReplyByOrder: {},
      hasMore: false,
      total,
      page,
      sort,
    };

    const knownIds = parseKnownOrderIds(req.headers.get("x-board-known-orders"));

    if (orders.length === 0) {
      return NextResponse.json({
        ...empty,
        leftColumn: await ordersThatLeftColumn(supabase, tenantId, columnId, knownIds),
      } satisfies ColumnOrdersResponse);
    }

    // Run enrichment and queue-rank in parallel — they touch different data.
    const [enrichment] = await Promise.all([
      enrichBoardOrders(supabase, orders),
      // Designer queue rank (#N badge): only for Start / In Progress columns.
      // Computed live so the badge works with zero stored data on any tenant.
      attachQueueRanks(supabase, tenantId, columnId, orders, columnNameHint),
    ]);

    let visibleOrders = orders;
    let visibleTotal = total;
    if (
      columnRow &&
      isBoardHealthCutoffColumn({
        id: columnRow.id as string,
        name: (columnRow.name as string | null) ?? "",
        kind: (columnRow.kind as string | null) ?? undefined,
      })
    ) {
      const chosen = orders.filter((o) =>
        shouldAutoMoveReadyToShipSign(enrichment.shippingSignByOrder[o.id])
      );
      if (chosen.length > 0) {
        const destId = await resolveShippingOptColumnId(supabase, tenantId);
        if (destId && destId !== columnId) {
          await Promise.all(
            chosen.map((o) =>
              onShippingOptSelected(supabase, {
                orderId: o.id,
                tenantId,
                choice: enrichment.shippingSignByOrder[o.id]?.choice,
              })
            )
          );
          const movedIds = new Set(chosen.map((o) => o.id));
          visibleOrders = orders.filter((o) => !movedIds.has(o.id));
          visibleTotal = Math.max(0, total - movedIds.size);
        }
      }
    }

    const visibleIds = new Set(visibleOrders.map((o) => o.id));
    const response: ColumnOrdersResponse = {
      orders: visibleOrders,
      ...enrichment,
      leftColumn: await ordersThatLeftColumn(
        supabase,
        tenantId,
        columnId,
        knownIds.filter((id) => !visibleIds.has(id))
      ),
      hasMore,
      total: visibleTotal,
      page,
      sort,
    };

    return NextResponse.json(response);
  } catch (err) {
    console.error("[column-orders] Unexpected error:", err);
    const transient = isTransientUpstreamError(err);
    return NextResponse.json(
      {
        error: transient
          ? "Upstream database temporarily unavailable"
          : "Failed to fetch column orders",
      },
      { status: transient ? 503 : 500 }
    );
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseKnownOrderIds(header: string | null): string[] {
  return (header ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => UUID_RE.test(id))
    .slice(0, 150);
}

/** Which of `ids` are not in the column any more, and where they went. */
async function ordersThatLeftColumn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  tenantId: string,
  columnId: string,
  ids: string[]
): Promise<Record<string, string | null>> {
  if (ids.length === 0) return {};
  const { data, error } = await supabase
    .from("orders")
    .select("id, column_id, removed_at")
    .eq("tenant_id", tenantId)
    .in("id", ids);
  // On any error say nothing: the board then keeps showing the cards as before.
  if (error || !data) return {};
  const left: Record<string, string | null> = {};
  for (const row of data as {
    id: string;
    column_id: string | null;
    removed_at: string | null;
  }[]) {
    if (row.removed_at) left[row.id] = null;
    else if (row.column_id !== columnId) left[row.id] = row.column_id;
  }
  return left;
}

function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/[%_,]/g, "\\$&");
}

/**
 * Pagination only returns PAGE_SIZE rows, so 129-1 can load without 129-2.
 * Pull other same-column parts for keys already on this page so Group view
 * can stack them.
 */
async function withSameColumnGroupSiblings(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  tenantId: string,
  columnId: string,
  designerId: string | null,
  pageOrders: OrderWithRelations[]
): Promise<OrderWithRelations[]> {
  if (pageOrders.length === 0) return pageOrders;
  const { webhookKeys, titlePrefixes } = groupingKeysForSiblingFetch(pageOrders);
  const orParts: string[] = [];
  for (const key of webhookKeys) {
    if (key.includes(",") || key.includes(")")) continue;
    orParts.push(`specs->>webhook_order_number.eq.${key}`);
  }
  for (const prefix of titlePrefixes) {
    if (prefix.includes(",") || prefix.includes(")")) continue;
    orParts.push(`title.ilike.${escapeIlike(prefix)}-%`);
  }
  if (orParts.length === 0) return pageOrders;

  const existingIds = new Set(pageOrders.map((o) => o.id));
  const runSiblingQuery = (select: string) => {
    let query = supabase
      .from("orders")
      .select(select)
      .eq("tenant_id", tenantId)
      .eq("column_id", columnId)
      .is("removed_at", null)
      .or(orParts.join(","))
      .limit(300);
    if (designerId) {
      query = query.eq("specs->>designer_id", designerId);
    }
    return query;
  };

  let { data, error } = await runSiblingQuery(BOARD_ORDER_LIST_SELECT);
  if (isMissingRelationColumnError(error)) {
    ({ data, error } = await runSiblingQuery(BOARD_ORDER_LIST_SELECT_FALLBACK));
  }
  if (error || !data) {
    if (error) {
      console.warn("[column-orders] group sibling fetch skipped:", error.message);
    }
    return pageOrders;
  }

  const extras = asBoardOrders(data).filter(
    (order) => !existingIds.has(order.id)
  );
  if (extras.length === 0) return pageOrders;
  return [...pageOrders, ...extras];
}

/**
 * Attach `queue_rank` for Start / In Progress (per designer) and Prepress
 * (shared queue matching `/queue/prepress`). Mutates `orders`.
 */
async function attachQueueRanks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  tenantId: string,
  columnId: string,
  orders: OrderWithRelations[],
  /** Column name passed by the client to skip an extra board_columns round-trip. */
  columnNameHint?: string | null
): Promise<void> {
  if (orders.length === 0) return;

  // Fast path: if the client told us the column name and it's not a queue
  // column, skip the board_columns fetch entirely (saves a DB round-trip on
  // every non-queue column, which is the majority of columns on the board).
  if (
    columnNameHint &&
    !isPrepressColumnName(columnNameHint) &&
    !isDesignerQueueColumnName(columnNameHint)
  ) {
    return;
  }

  const { data: cols } = await supabase
    .from("board_columns")
    .select("id, name")
    .eq("tenant_id", tenantId);
  const columnsById = new Map<string, string>(
    (cols ?? []).map((c: { id: string; name: string }) => [c.id, c.name])
  );
  const currentName = columnNameHint ?? columnsById.get(columnId);
  if (isPrepressColumnName(currentName)) {
    const prepressColumnIds = (cols ?? [])
      .filter((c: { name: string }) => isPrepressColumnName(c.name))
      .map((c: { id: string }) => c.id);
    if (prepressColumnIds.length === 0) return;
    const { data: rows } = await supabase
      .from("orders")
      .select("id, priority, due_date, specs")
      .eq("tenant_id", tenantId)
      .in("column_id", prepressColumnIds)
      .is("removed_at", null)
      .limit(4000);
    const rankByOrder = rankPrepressQueue(
      (rows ?? []).map(
        (r: {
          id: string;
          priority: string | null;
          due_date: string | null;
          specs: unknown;
        }) => {
          const specs = (r.specs ?? {}) as Record<string, unknown>;
          const posRaw = specs.prepress_queue_pos;
          const pos =
            typeof posRaw === "number"
              ? posRaw
              : Number.isFinite(Number(posRaw))
                ? Number(posRaw)
                : null;
          return {
            id: r.id,
            queuePos: pos,
            priority: r.priority,
            dueDate: r.due_date,
          };
        }
      )
    );
    for (const o of orders) {
      o.queue_rank = rankByOrder[o.id] ?? null;
    }
    return;
  }

  if (!isDesignerQueueColumnName(currentName)) return;

  const queueColumnIds = (cols ?? [])
    .filter((c: { name: string }) => isDesignerQueueColumnName(c.name))
    .map((c: { id: string }) => c.id);
  if (queueColumnIds.length === 0) return;

  const designerIds = Array.from(
    new Set(
      orders
        .map((o) => {
          const d = (o.specs as { designer_id?: unknown } | null)?.designer_id;
          return typeof d === "string" && d ? d : null;
        })
        .filter((d): d is string => Boolean(d))
    )
  );
  if (designerIds.length === 0) return;

  const { data: rows } = await supabase
    .from("orders")
    .select("id, priority, due_date, specs, last_moved_at, created_at")
    .eq("tenant_id", tenantId)
    .in("column_id", queueColumnIds)
    .in("specs->>designer_id", designerIds)
    .is("removed_at", null)
    .limit(4000);

  const rankByOrder = rankDesignerQueue(
    (rows ?? []).map((r: Parameters<typeof queueInputFromRow>[0]) =>
      queueInputFromRow(r)
    )
  );


  for (const o of orders) {
    o.queue_rank = rankByOrder[o.id] ?? null;
  }
}
