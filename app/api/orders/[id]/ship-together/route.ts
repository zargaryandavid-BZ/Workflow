import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { logActivity } from "@/lib/automation";
import { isOrderArchived } from "@/lib/board-order-filters";
import {
  isShippedOrFinishedColumnName,
  planShipTogether,
  SHIP_TOGETHER_SPEC_KEY,
  shipTogetherId,
} from "@/lib/ship-together";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/**
 * "Ship together" (lib/ship-together.ts).
 *
 * GET               → the customer's other open orders, and which are linked.
 * PUT { orderIds }  → exactly these ship with this order.
 */

interface OrderRow {
  id: string;
  title: string;
  column_id: string | null;
  customer_id: string | null;
  specs: Record<string, unknown> | null;
}

type Db = Awaited<ReturnType<typeof createClient>>;

async function loadOrders(supabase: Db, orderId: string, tenantId: string) {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, title, column_id, customer_id, specs")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .is("removed_at", null)
    .maybeSingle();
  if (error) return { error: error.message, status: 500 } as const;
  if (!order) return { error: "Order not found", status: 404 } as const;

  const { data: columns, error: columnsError } = await supabase
    .from("board_columns")
    .select("id, name")
    .eq("tenant_id", tenantId);
  if (columnsError) return { error: columnsError.message, status: 500 } as const;
  const columnName = new Map(
    ((columns ?? []) as { id: string; name: string | null }[]).map((c) => [c.id, (c.name ?? "").trim()])
  );

  let others: OrderRow[] = [];
  if (order.customer_id) {
    const { data, error: othersError } = await supabase
      .from("orders")
      .select("id, title, column_id, customer_id, specs")
      .eq("tenant_id", tenantId)
      .eq("customer_id", order.customer_id)
      .is("removed_at", null)
      .neq("id", orderId)
      .limit(1000);
    if (othersError) return { error: othersError.message, status: 500 } as const;
    const shipment = shipTogetherId(order.specs);
    others = ((data ?? []) as OrderRow[]).filter(
      (o) =>
        // Already linked cards stay listed even after they ship.
        (shipment && shipTogetherId(o.specs) === shipment) ||
        (!isOrderArchived(o) &&
          !isShippedOrFinishedColumnName(columnName.get(o.column_id ?? "")))
    );
    others.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  }
  return { order: order as OrderRow, others, columnName } as const;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = await createClient();
  const loaded = await loadOrders(supabase, orderId, ctx.tenant.id);
  if ("error" in loaded) return NextResponse.json({ error: loaded.error }, { status: loaded.status });

  const shipment = shipTogetherId(loaded.order.specs);
  return NextResponse.json({
    orders: loaded.others.map((o) => {
      const other = shipTogetherId(o.specs);
      return {
        id: o.id,
        title: o.title,
        item: typeof o.specs?.webhook_item_title === "string" ? o.specs.webhook_item_title : null,
        column: loaded.columnName.get(o.column_id ?? "") ?? "",
        linked: Boolean(shipment && other === shipment),
        inOtherShipment: Boolean(other && other !== shipment),
      };
    }),
  });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { orderIds?: unknown };
  if (!Array.isArray(body.orderIds) || body.orderIds.some((x) => typeof x !== "string")) {
    return NextResponse.json({ error: "orderIds must be a list" }, { status: 422 });
  }
  const selectedIds = body.orderIds as string[];

  const supabase = await createClient();
  const loaded = await loadOrders(supabase, orderId, ctx.tenant.id);
  if ("error" in loaded) return NextResponse.json({ error: loaded.error }, { status: loaded.status });

  const changes = planShipTogether({
    order: loaded.order,
    candidates: loaded.others,
    selectedIds,
    newId: randomUUID,
  });
  const byId = new Map([loaded.order, ...loaded.others].map((o) => [o.id, o]));
  for (const change of changes) {
    const card = byId.get(change.id)!;
    const { error } = await supabase
      .from("orders")
      .update({
        specs: {
          ...(card.specs ?? {}),
          [SHIP_TOGETHER_SPEC_KEY]: change.shipTogetherId,
        },
      })
      .eq("id", change.id)
      .eq("tenant_id", ctx.tenant.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const selected = new Set(selectedIds);
  const linked = loaded.others.filter((o) => selected.has(o.id));
  const everyone = [loaded.order, ...linked];
  await Promise.all(
    changes.map((change) =>
      logActivity(supabase, {
        tenantId: ctx.tenant.id,
        orderId: change.id,
        actor: ctx.userId,
        action: "ship_together",
        metadata: {
          with: change.shipTogetherId
            ? everyone.filter((o) => o.id !== change.id).map((o) => o.title)
            : [],
        },
      })
    )
  );

  return NextResponse.json({
    ok: true,
    shipTogetherId:
      changes.find((c) => c.id === orderId)?.shipTogetherId ??
      (linked.length > 0 ? shipTogetherId(loaded.order.specs) : null),
  });
}
