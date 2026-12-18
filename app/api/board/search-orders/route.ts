import { NextRequest, NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { enrichBoardOrders } from "@/lib/board-order-enrichment";
import { attachQueueRanksForOrders } from "@/lib/board-queue-ranks.server";
import {
  businessDateString,
  isOrderNumberQuery,
  nextCalendarDate,
  orderMatchesBoardFilters,
} from "@/lib/board-order-filters";
import { preferExactOrderNumberHits } from "@/lib/order-number-tokens";
import { columnIdsForQuickFilter } from "@/lib/emergency-quick-filters";
import { isApprovalClockColumn } from "@/lib/waiting-approval-column";
import {
  CRM_CANCELLED_AT_SPEC,
  isCancelledSearchTerm,
} from "@/lib/order-cancelled";
import {
  MANUAL_WEBHOOK_SOURCE_FILTER,
  OTHER_WEBHOOK_SOURCE_FILTER,
  UNASSIGNED_OWNER_FILTER,
} from "@/lib/constants";
import type { CardNotificationBadge } from "@/lib/card-badges";
import type { BoardShippingSign } from "@/lib/board-shipping";
import type { DieAlert, DieBoardStatus } from "@/lib/die-request";
import type { BoardThumbnail } from "@/lib/card-image";
import type { BoardColumn, CustomField, OrderWithRelations } from "@/lib/types";
import {
  BOARD_ORDER_LIST_SELECT,
  BOARD_ORDER_LIST_SELECT_FALLBACK,
  asBoardOrders,
  isMissingRelationColumnError,
} from "@/lib/orders/load-with-relations";

export interface SearchOrdersResponse {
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
}

/** PostgREST default max is 1000; page explicitly so filters cover every column. */
const FETCH_PAGE = 1000;

/** Escape `%`, `_`, and `,` for PostgREST `or` / `ilike` filter strings. */
function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/[%_,]/g, "\\$&");
}

const emptyResponse = (): SearchOrdersResponse => ({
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
});

export async function GET(req: NextRequest) {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = req.nextUrl;
  const q = (searchParams.get("q") ?? "").trim().replace(/^#/, "");
  // Designers are locked to their own assignments (ignore client designerId),
  // except an order-number search, which finds any designer's job.
  const designerId =
    ctx.role === "designer"
      ? q && isOrderNumberQuery(q)
        ? ""
        : ctx.userId
      : (searchParams.get("designerId") ?? "");
  const ownerId = searchParams.get("ownerId") ?? "";
  const webhookSource = (searchParams.get("webhookSource") ?? "").trim();
  const knownWebhookSourceKeys = (searchParams.get("knownSources") ?? "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  const overdueOnly =
    searchParams.get("overdueOnly") === "1" ||
    searchParams.get("overdueOnly") === "true";
  const dueTodayOnly =
    searchParams.get("dueTodayOnly") === "1" ||
    searchParams.get("dueTodayOnly") === "true";
  const throughColumnId = (searchParams.get("throughColumnId") ?? "").trim() || null;

  if (
    !q &&
    !designerId &&
    !ownerId &&
    !webhookSource &&
    !overdueOnly &&
    !dueTodayOnly
  ) {
    return NextResponse.json(emptyResponse());
  }

  const supabase = await createClient();
  const tenantId = ctx.tenant.id;

  const fieldsRes = await supabase
    .from("custom_fields")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("position", { ascending: true });

  const customFields = (fieldsRes.data ?? []) as CustomField[];

  // Narrow at the DB instead of loading every order then filtering in JS.
  let matchedCustomerIds: string[] = [];
  let matchedOrderIdsFromFields: string[] = [];

  if (q && !isOrderNumberQuery(q)) {
    const terms = q.split(/\s+/).filter(Boolean);
    // For each term, collect matched customer IDs and order IDs from field values.
    // The DB casts a wide net (OR across terms); post-filter enforces AND.
    const customerIdSets: Set<string>[] = [];
    const orderIdSets: Set<string>[] = [];

    for (const term of terms) {
      const termPattern = `%${escapeIlike(term)}%`;
      const allFieldIds = customFields.map((f) => f.id);

      const custRes = await supabase
        .from("customers")
        .select("id")
        .eq("tenant_id", tenantId)
        .or(
          [
            `name.ilike.${termPattern}`,
            `email.ilike.${termPattern}`,
            `phone.ilike.${termPattern}`,
            `company.ilike.${termPattern}`,
          ].join(",")
        )
        .limit(200);
      customerIdSets.push(
        new Set(((custRes.data ?? []) as { id: string }[]).map((c) => c.id))
      );

      if (allFieldIds.length > 0) {
        const { data: cfRows } = await supabase
          .from("custom_field_values")
          .select("order_id")
          .in("custom_field_id", allFieldIds)
          .filter("value::text", "ilike", termPattern)
          .limit(500);
        orderIdSets.push(
          new Set(
            ((cfRows ?? []) as { order_id: string }[]).map((r) => r.order_id)
          )
        );
      } else {
        orderIdSets.push(new Set<string>());
      }
    }

    // Union customers and order IDs across all terms for the broad DB pre-filter.
    // (AND enforcement happens in orderMatchesBoardFilters post-filter.)
    matchedCustomerIds = [...new Set(customerIdSets.flatMap((s) => [...s]))];
    matchedOrderIdsFromFields = [
      ...new Set(orderIdSets.flatMap((s) => [...s])),
    ];
  }

  let listSelect = BOARD_ORDER_LIST_SELECT;
  const allOrders: OrderWithRelations[] = [];
  for (let from = 0; ; from += FETCH_PAGE) {
    let query = supabase
      .from("orders")
      .select(listSelect)
      .eq("tenant_id", tenantId)
      .is("removed_at", null)
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + FETCH_PAGE - 1);

    if (ownerId === UNASSIGNED_OWNER_FILTER) {
      query = query.is("created_by", null);
    } else if (ownerId) {
      query = query.eq("created_by", ownerId);
    }
    if (designerId) {
      query = query.eq("specs->>designer_id", designerId);
    }
    if (webhookSource === MANUAL_WEBHOOK_SOURCE_FILTER) {
      query = query.is("webhook_source", null);
    } else if (webhookSource === OTHER_WEBHOOK_SOURCE_FILTER) {
      query = query.not("webhook_source", "is", null);
      if (knownWebhookSourceKeys.length > 0) {
        query = query.not(
          "webhook_source",
          "in",
          `(${knownWebhookSourceKeys.join(",")})`
        );
      }
    } else if (webhookSource) {
      query = query.eq("webhook_source", webhookSource.toLowerCase());
    }
    if (overdueOnly) {
      // Same calendar rule as Board health Late (America/Los_Angeles).
      const today = businessDateString();
      query = query.not("due_date", "is", null).lt("due_date", today);
    }
    if (dueTodayOnly) {
      const today = businessDateString();
      query = query
        .not("due_date", "is", null)
        .gte("due_date", today)
        .lt("due_date", nextCalendarDate(today));
    }

    if (q) {
      const terms = q.split(/\s+/).filter(Boolean);
      const orParts: string[] = [];
      for (const term of terms) {
        const termPattern = `%${escapeIlike(term)}%`;
        orParts.push(`title.ilike.${termPattern}`);
        orParts.push(`description.ilike.${termPattern}`);
        // Renamed card titles still match via CRM order number in specs.
        orParts.push(`specs->>webhook_order_number.ilike.${termPattern}`);
        orParts.push(`specs->>webhook_item_title.ilike.${termPattern}`);
        // Same order's number in the other system (CRM ORD-… / portal BZ-…).
        orParts.push(`specs->>crm_order_number.ilike.${termPattern}`);
        orParts.push(`specs->>portal_order_number.ilike.${termPattern}`);
        // Contact person at the customer (CRM first + last name).
        orParts.push(`specs->>customer_person_name.ilike.${termPattern}`);
        if (isCancelledSearchTerm(term)) {
          orParts.push(`specs->>${CRM_CANCELLED_AT_SPEC}.not.is.null`);
        }
      }
      if (matchedCustomerIds.length > 0) {
        orParts.push(`customer_id.in.(${matchedCustomerIds.join(",")})`);
      }
      // Cards with no linked customer (a handful) can only match on their
      // Customer Name / Contact fields — always hand them to the exact
      // post-filter below so a name search still finds them (order 16037).
      if (!isOrderNumberQuery(q)) orParts.push("customer_id.is.null");
      if (matchedOrderIdsFromFields.length > 0) {
        orParts.push(`id.in.(${matchedOrderIdsFromFields.join(",")})`);
      }
      query = query.or(orParts.join(","));
    }

    let ordersRes = await query;
    if (
      ordersRes.error &&
      isMissingRelationColumnError(ordersRes.error) &&
      listSelect !== BOARD_ORDER_LIST_SELECT_FALLBACK
    ) {
      console.warn(
        "[search-orders] list select missing a column; retrying broader select:",
        ordersRes.error.message
      );
      listSelect = BOARD_ORDER_LIST_SELECT_FALLBACK;
      from -= FETCH_PAGE;
      continue;
    }
    if (ordersRes.error) {
      console.error("[search-orders]", ordersRes.error);
      return NextResponse.json(
        { error: "Failed to fetch orders" },
        { status: 500 }
      );
    }

    const page = asBoardOrders(ordersRes.data);
    allOrders.push(...page);
    if (page.length < FETCH_PAGE) break;
  }

  if (allOrders.length === 0) {
    return NextResponse.json(emptyResponse());
  }

  // Only load field values for the narrowed candidate set (enrich also loads
  // them; we need them here for orderMatchesBoardFilters accuracy).
  const fieldValuesByOrder: Record<string, Record<string, unknown>> = {};
  const orderIds = allOrders.map((o) => o.id);
  const VALUE_CHUNK = 200;
  for (let i = 0; i < orderIds.length; i += VALUE_CHUNK) {
    const chunk = orderIds.slice(i, i + VALUE_CHUNK);
    const { data: valueRows } = await supabase
      .from("custom_field_values")
      .select("order_id, custom_field_id, value")
      .in("order_id", chunk);

    for (const v of (valueRows ?? []) as {
      order_id: string;
      custom_field_id: string;
      value: unknown;
    }[]) {
      (fieldValuesByOrder[v.order_id] ??= {})[v.custom_field_id] = v.value;
    }
  }

  let doneColumnIds: Set<string> | undefined;
  let activePipelineColumnIds: Set<string> | undefined;
  let waitingApprovalColumnIds: Set<string> | undefined;
  if (overdueOnly || dueTodayOnly) {
    const { data: cols } = await supabase
      .from("board_columns")
      .select("id, name, kind, position")
      .eq("tenant_id", tenantId)
      .order("position", { ascending: true });
    const columns = (cols ?? []) as Pick<
      BoardColumn,
      "id" | "name" | "kind" | "position"
    >[];
    doneColumnIds = new Set(
      columns.filter((c) => c.kind === "done").map((c) => c.id)
    );
    waitingApprovalColumnIds = new Set(
      columns.filter((c) => isApprovalClockColumn(c)).map((c) => c.id)
    );
    activePipelineColumnIds = columnIdsForQuickFilter(columns, throughColumnId);
  }

  const filters = {
    q,
    personFilter: designerId,
    ownerFilter: ownerId,
    webhookSourceFilter: webhookSource,
    knownWebhookSourceKeys,
    overdueOnly,
    dueTodayOnly,
    doneColumnIds,
    waitingApprovalColumnIds,
    activePipelineColumnIds,
  };
  const matched = allOrders.filter((order) =>
    orderMatchesBoardFilters(
      order,
      fieldValuesByOrder[order.id] ?? {},
      customFields,
      filters
    )
  );
  // "610" should land on job 610 (0610-1 / W610-1), not on a product titled
  // "PO 261006" that happens to contain the digits.
  const orders =
    q && isOrderNumberQuery(q) ? preferExactOrderNumberHits(matched, q) : matched;

  // #N queue badge for every designer card in Start / In Progress (and
  // Prepress) — the filtered view never had ranks before.
  const [enrichment] = await Promise.all([
    enrichBoardOrders(supabase, orders),
    attachQueueRanksForOrders(supabase, tenantId, orders),
  ]);

  return NextResponse.json({
    orders,
    ...enrichment,
  } satisfies SearchOrdersResponse);
}
