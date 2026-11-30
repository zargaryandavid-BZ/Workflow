import type { SupabaseClient } from "@supabase/supabase-js";
import { emailBrandFromSpecs } from "@/lib/email-brand";
import { ACTIVITY_LOG_LIMIT } from "@/lib/constants";
import { isColumnMoveActivity } from "@/lib/activity";
import {
  anchorDueAtApproval,
  mergeDueSpecsIntoOrderSpecs,
} from "@/lib/due-date";
import { materializeDueOnProductionMove } from "@/lib/due-date-on-move.server";
import { sendApprovalEmail } from "@/lib/email";
import { ensureShortCustomerUrl } from "@/lib/short-link";
import { notifyRuleApprovalTarget, isApprovalRejection } from "@/lib/notify-rule-approval-target";
import type {
  ApprovalStatus,
  BoardColumn,
  Order,
  ShippingClientChoice,
} from "@/lib/types";
import {
  maybeStopPrepressTimersOnColumnLeave,
  maybeStopWorkTimersOnColumnEnter,
} from "@/lib/stop-order-timers";
import { isHoldColumn } from "@/lib/hold-column";
import { notifyApprovalDecision, notifyHoldWatchers } from "@/lib/user-notifications";
import { resolveShippingChoiceColumnId } from "@/lib/shipping-opt-column";
import type { CustomerReferenceFile } from "@/lib/customer-references";
import {
  isOutsourceAfterApprovalProduct,
  isOutsourceColumnName,
} from "@/lib/outsource-after-approval";

type Client = SupabaseClient;

async function trimActivityLog(client: Client, orderId: string) {
  while (true) {
    const { data: stale } = await client
      .from("activity_log")
      .select("id, action, metadata")
      .eq("order_id", orderId)
      .order("created_at", { ascending: false })
      .range(ACTIVITY_LOG_LIMIT, ACTIVITY_LOG_LIMIT + 200);

    if (!stale?.length) break;

    const toDelete = stale.filter((row) => !isColumnMoveActivity(row as { action: string; metadata: Record<string, unknown> }));
    if (toDelete.length > 0) {
      await client
        .from("activity_log")
        .delete()
        .in(
          "id",
          toDelete.map((row) => row.id as string)
        );
    }

    if (stale.length <= 200 || toDelete.length === 0) break;
  }
}

export async function logActivity(
  client: Client,
  params: {
    tenantId: string;
    orderId: string | null;
    actor: string | null;
    action: string;
    metadata?: Record<string, unknown>;
  }
) {
  await client.from("activity_log").insert({
    tenant_id: params.tenantId,
    order_id: params.orderId,
    actor: params.actor,
    action: params.action,
    metadata: params.metadata ?? {},
  });

  if (params.orderId) {
    await trimActivityLog(client, params.orderId);
  }
}

/**
 * Creates a pending approval for an order and dispatches the approval link.
 * Returns the created approval (or the existing pending one).
 */
export async function createApprovalForOrder(
  client: Client,
  order: Order,
  tenantName: string
) {
  // Reuse an existing pending approval if one is already open.
  const { data: existing } = await client
    .from("approvals")
    .select("*")
    .eq("order_id", order.id)
    .eq("status", "pending")
    .maybeSingle();

  let approval = existing;

  if (!approval) {
    let customerEmail: string | null = null;
    if (order.customer_id) {
      const { data: customer } = await client
        .from("customers")
        .select("email")
        .eq("id", order.customer_id)
        .maybeSingle();
      customerEmail = (customer as { email: string | null } | null)?.email ?? null;
    }

    const { data: inserted, error } = await client
      .from("approvals")
      .insert({
        tenant_id: order.tenant_id,
        order_id: order.id,
        customer_email: customerEmail,
        status: "pending",
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    approval = inserted;
  }

  const approvalUrl = await ensureShortCustomerUrl(
    client,
    order.tenant_id,
    `/approve/${approval.token}`
  );

  if (approval.customer_email) {
    await sendApprovalEmail({
      to: approval.customer_email,
      orderTitle: order.title,
      tenantName,
      approvalUrl,
      brand: emailBrandFromSpecs(order.specs),
    });
  } else {
    console.info(`[approval-link] ${tenantName}: ${approvalUrl}`);
  }

  return { approval, approvalUrl };
}

/**
 * Runs automation when an order enters a column. Today: when entering an
 * approval-kind column, open a customer approval. Generic on_enter_column rules
 * are also honored (single hop, no chaining to avoid loops).
 */
export async function onEnterColumn(
  client: Client,
  order: Order,
  column: BoardColumn,
  tenantName: string,
  actorId?: string | null
) {
  await maybeStopWorkTimersOnColumnEnter({
    tenantId: order.tenant_id,
    orderId: order.id,
    column,
  });
  if (isHoldColumn(column)) {
    try {
      await notifyHoldWatchers({
        client,
        tenantId: order.tenant_id,
        orderId: order.id,
        orderTitle: order.title,
        ownerId: order.created_by,
        columnName: column.name,
        actorId: actorId ?? null,
      });
    } catch (err) {
      console.error(
        "[hold-watch] notify failed:",
        err instanceof Error ? err.message : err
      );
    }
  }
  if (column.kind === "approval") {
    // Customer approval is handled via the drop popup (Email / SMS / Manual).
    return;
  }
}

/**
 * Returns the enabled notify automation rule for a column, optionally filtered
 * by notification type.
 */
export async function getEnabledNotifyRule(
  client: Client,
  tenantId: string,
  columnId: string,
  notifyType?: string
) {
  const { data: rules } = await client
    .from("automation_rules")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("trigger", "on_enter_column")
    .eq("from_column", columnId)
    .eq("enabled", true);

  return (
    (rules ?? []).find((r) => {
      const cfg = r.config as { action?: string; notify_type?: string };
      if (cfg?.action !== "notify") return false;
      if (notifyType && cfg.notify_type !== notifyType) return false;
      return true;
    }) ?? null
  );
}

/**
 * #28 — gift bags / wrapping paper / gift wrap rolls are bought from a vendor.
 * On approval they go to the tenant's "Outsource" column. Returns null (normal
 * routing) when the product doesn't match or the tenant has no such column.
 */
async function outsourceColumnForApprovedOrder(
  client: Client,
  order: Order
): Promise<string | null> {
  const specs = (order.specs ?? {}) as Record<string, unknown>;
  const texts: Array<string | null | undefined> = [
    order.title,
    typeof specs.webhook_item_title === "string" ? specs.webhook_item_title : null,
  ];
  const { data: values } = await client
    .from("custom_field_values")
    .select("value, custom_fields!inner(name)")
    .eq("order_id", order.id);
  for (const row of (values ?? []) as Array<{
    value: unknown;
    custom_fields: { name?: string } | { name?: string }[] | null;
  }>) {
    const cf = Array.isArray(row.custom_fields)
      ? row.custom_fields[0]
      : row.custom_fields;
    const name = (cf?.name ?? "").trim().toLowerCase();
    if (name !== "product" && name !== "category") continue;
    if (row.value != null) texts.push(String(row.value));
  }
  if (!isOutsourceAfterApprovalProduct(texts)) return null;

  const { data: columns } = await client
    .from("board_columns")
    .select("id, name")
    .eq("tenant_id", order.tenant_id);
  const col = (columns ?? []).find((c) =>
    isOutsourceColumnName(c.name as string | null)
  );
  return (col?.id as string | undefined) ?? null;
}

/**
 * Resolves where an order should move after a customer approval decision.
 * Prefers the per-column notify rule (Settings → Automations → Customer
 * notifications), then falls back to global on_approval_result rules.
 */
export async function approvalTargetColumn(
  client: Client,
  order: Order,
  result: ApprovalStatus
): Promise<string | null> {
  if (result === "approved") {
    const outsource = await outsourceColumnForApprovedOrder(client, order).catch(
      () => null
    );
    if (outsource) return outsource;
  }

  const { data: notifyRules } = await client
    .from("automation_rules")
    .select("*")
    .eq("tenant_id", order.tenant_id)
    .eq("trigger", "on_enter_column")
    .eq("enabled", true);

  const approvalNotifyRules = (notifyRules ?? []).filter(
    (r) =>
      (r.config as { action?: string; notify_type?: string })?.action ===
        "notify" &&
      (r.config as { notify_type?: string })?.notify_type ===
        "customer_approval"
  );
  const notifyRule =
    approvalNotifyRules.find((r) => r.from_column === order.column_id) ??
    approvalNotifyRules[0] ??
    null;

  const fromNotify = notifyRuleApprovalTarget(notifyRule, result);
  if (fromNotify) return fromNotify;

  const { data: rules } = await client
    .from("automation_rules")
    .select("*")
    .eq("tenant_id", order.tenant_id)
    .eq("trigger", "on_approval_result")
    .eq("enabled", true);

  const rule = (rules ?? []).find((r) => {
    const cfgResult = (r.config as { result?: string })?.result;
    if (isApprovalRejection(result)) {
      return isApprovalRejection(cfgResult);
    }
    return cfgResult === result;
  });
  return (rule?.to_column as string | null) ?? null;
}

/**
 * Finds an enabled on_job_created movement rule matching the given product
 * and returns the target column. First matching enabled rule wins.
 * Product match is case-insensitive after trim.
 */
export async function resolveColumnForNewJobByProduct(
  client: Client,
  tenantId: string,
  product: string | null | undefined
): Promise<{
  columnId: string;
  columnName: string | null;
  product: string;
} | null> {
  const productKey = typeof product === "string" ? product.trim() : "";
  if (!productKey) return null;

  const { data: rules } = await client
    .from("automation_rules")
    .select("to_column, config")
    .eq("tenant_id", tenantId)
    .eq("trigger", "on_job_created")
    .eq("enabled", true)
    .order("created_at", { ascending: true });

  if (!rules?.length) return null;

  const needle = productKey.toLowerCase();
  const match = rules.find((r) => {
    const cfg = r.config as { product?: unknown };
    return (
      typeof cfg?.product === "string" &&
      cfg.product.trim().toLowerCase() === needle &&
      typeof r.to_column === "string" &&
      Boolean(r.to_column)
    );
  });

  if (!match?.to_column) return null;

  const columnId = match.to_column as string;
  const { data: column } = await client
    .from("board_columns")
    .select("id, name")
    .eq("id", columnId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (!column) return null;

  return {
    columnId: column.id as string,
    columnName: (column.name as string | null) ?? null,
    product: productKey,
  };
}

/**
 * Applies the configured automation when an approval is decided and moves the
 * order to the resolved target column.
 */
export async function onApprovalResult(
  client: Client,
  params: {
    tenantId: string;
    orderId: string;
    result: ApprovalStatus;
    /** Customer rejection note from /respond (optional). */
    note?: string | null;
    /** Reference images attached to a rejection on /respond (optional). */
    referenceFiles?: CustomerReferenceFile[];
  }
) {
  const { data: order } = await client
    .from("orders")
    .select("*")
    .eq("id", params.orderId)
    .maybeSingle();

  const target = order
    ? await approvalTargetColumn(client, order as Order, params.result)
    : null;

  const updates: Record<string, unknown> = {};
  const fromColumnId = (order as Order | null)?.column_id ?? null;
  const willMove = Boolean(target && target !== fromColumnId);
  if (willMove && target) {
    updates.column_id = target;
    updates.last_moved_at = new Date().toISOString();
  }

  if (params.result === "approved" && order) {
    // Clock starts at the customer's approval (Hayk 2026-11-24, order 15815).
    const materialized = anchorDueAtApproval(
      (order as Order).specs,
      (order as Order).due_date,
      new Date()
    );
    if (materialized) {
      updates.due_date = materialized.dueDate;
      updates.specs = mergeDueSpecsIntoOrderSpecs(
        (order as Order).specs,
        materialized.specs
      );
    }
  }

  if (Object.keys(updates).length > 0) {
    await client.from("orders").update(updates).eq("id", params.orderId);
  }

  let fromName: string | null = null;
  let toName: string | null = null;
  if (willMove && target && order) {
    const ids = [fromColumnId, target].filter(Boolean) as string[];
    const { data: cols } = await client
      .from("board_columns")
      .select("id, name, kind")
      .in("id", ids);
    const nameById = new Map(
      ((cols ?? []) as { id: string; name: string | null }[]).map((c) => [
        c.id,
        c.name,
      ])
    );
    const targetCol = ((cols ?? []) as {
      id: string;
      name: string | null;
      kind: string | null;
    }[]).find((c) => c.id === target);
    fromName = fromColumnId ? nameById.get(fromColumnId) ?? null : null;
    toName = nameById.get(target) ?? null;
    await maybeStopWorkTimersOnColumnEnter({
      tenantId: params.tenantId,
      orderId: params.orderId,
      column: { kind: targetCol?.kind, name: targetCol?.name },
    });
    await maybeStopPrepressTimersOnColumnLeave({
      tenantId: params.tenantId,
      orderId: params.orderId,
      fromColumn: { name: fromName },
      toColumn: { name: toName },
    });
    await logActivity(client, {
      tenantId: params.tenantId,
      orderId: params.orderId,
      actor: null,
      action: "moved",
      metadata: {
        via: "customer",
        from: fromColumnId,
        to: target,
        fromName,
        toName,
      },
    });
    try {
      const { fireNotificationRules } = await import(
        "@/lib/fire-notification-rules"
      );
      await fireNotificationRules(params.orderId, target, params.tenantId);
    } catch (err) {
      console.error(
        "[approval] notification rules failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  await logActivity(client, {
    tenantId: params.tenantId,
    orderId: params.orderId,
    actor: null,
    action: params.result === "approved" ? "approved" : "rejected",
    metadata: {
      via: "customer",
      from: fromColumnId,
      to: target,
      movedTo: target,
      fromName,
      toName,
      ...(params.note?.trim() ? { note: params.note.trim() } : {}),
      ...(params.referenceFiles && params.referenceFiles.length > 0
        ? { reference_files: params.referenceFiles }
        : {}),
      ...(updates.due_date
        ? { due_date_materialized: updates.due_date }
        : {}),
    },
  });

  // Notification center: tell the designer + owner the customer answered.
  if ((params.result === "approved" || params.result === "rejected") && order) {
    try {
      const o = order as Order;
      const specs = (o.specs ?? {}) as Record<string, unknown>;
      await notifyApprovalDecision({
        client,
        tenantId: params.tenantId,
        orderId: params.orderId,
        orderTitle: String(o.title ?? "order"),
        designerId: typeof specs.designer_id === "string" ? specs.designer_id : null,
        ownerId: o.created_by ?? null,
        decision: params.result,
        note: params.note ?? null,
      });
    } catch (err) {
      console.error(
        "[approval] notification failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  // Tell the Bazaar broker portal the outcome (and where the card now is) so it
  // shows Approved / Rejected instead of a perpetual "approve proof" prompt.
  // Every proof decision (customer /respond, staff manual-approve, legacy
  // approvals/decide) funnels through here. Additive + opt-in: a no-op unless
  // the card is Bazaar-portal sourced and portal sync is enabled. Runs after
  // the response is sent and can never fail or slow the approval itself.
  if (params.result === "approved" || params.result === "rejected") {
    try {
      const { scheduleBazaarPortalApprovalDecision } = await import(
        "@/lib/bazaar-portal-sync"
      );
      scheduleBazaarPortalApprovalDecision({
        tenantId: params.tenantId,
        orderId: params.orderId,
        decision: params.result,
      });
    } catch (err) {
      console.error(
        "[bazaar-portal-sync] approval decision schedule failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  return target;
}

/**
 * Fired when a client selects their shipping option on the portal.
 * Looks up any enabled `on_shipping_opt_selected` automation rule and moves
 * the order to the configured target column.
 */
export async function onShippingOptSelected(
  client: Client,
  {
    orderId,
    tenantId,
    choice,
  }: {
    orderId: string;
    tenantId: string;
    /** Customer's choice — pickup routes to a Pickup column, delivery/FedEx/
     *  Uber/Curri to a Shipping column, else the shared Ship Opt column. */
    choice?: ShippingClientChoice | null;
  }
): Promise<void> {
  const toColumnId = await resolveShippingChoiceColumnId(
    client,
    tenantId,
    choice
  );
  if (!toColumnId) {
    console.warn(
      "[onShippingOptSelected] No Ship Opt destination. Add a “When client selects shipping option” rule, or a column named Ship Opt / Pickup / Shipping."
    );
    return;
  }

  // Fetch current column so we can log fromName → toName
  const { data: order } = await client
    .from("orders")
    .select("column_id")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (!order || order.column_id === toColumnId) return;

  // Never pull a card BACK once it has moved past the shipping-choice columns
  // (Shipped Customer, Finished, …). A customer re-opening / re-submitting the
  // shipping link (or a Stripe retry) used to drag shipped cards back into
  // "To be Shipped" (W446-1 bounced 5 times, Nov 2026).
  {
    const [pickupColId, deliveryColId] = await Promise.all([
      resolveShippingChoiceColumnId(client, tenantId, "pickup"),
      resolveShippingChoiceColumnId(client, tenantId, "delivery"),
    ]);
    const ids = [
      ...new Set(
        [order.column_id, toColumnId, pickupColId, deliveryColId].filter(
          (x): x is string => typeof x === "string" && x !== ""
        )
      ),
    ];
    const { data: posRows } = await client
      .from("board_columns")
      .select("id, position")
      .in("id", ids);
    const posById = new Map(
      ((posRows ?? []) as { id: string; position: number | null }[]).map((c) => [
        c.id,
        Number(c.position),
      ])
    );
    const curPos = posById.get(order.column_id as string);
    const shipPositions = [toColumnId, pickupColId, deliveryColId]
      .map((id) => (id ? posById.get(id) : undefined))
      .filter((n): n is number => typeof n === "number" && Number.isFinite(n));
    if (
      typeof curPos === "number" &&
      Number.isFinite(curPos) &&
      shipPositions.length > 0 &&
      curPos > Math.max(...shipPositions)
    ) {
      return;
    }
  }

  const { data: moveColumns } = await client
    .from("board_columns")
    .select("id, name")
    .in("id", [order.column_id, toColumnId]);
  const moveNameById = new Map(
    ((moveColumns ?? []) as { id: string; name: string | null }[]).map((col) => [
      col.id,
      col.name,
    ])
  );

  const { error: moveError } = await client
    .from("orders")
    .update({ column_id: toColumnId, last_moved_at: new Date().toISOString() })
    .eq("id", orderId)
    .eq("tenant_id", tenantId);
  if (moveError) {
    console.error("[onShippingOptSelected] move failed", moveError);
    return;
  }

  // After-approval jobs that jump straight to shipping start their clock now.
  await materializeDueOnProductionMove(client, {
    tenantId,
    orderId,
    fromColumnId: order.column_id as string | null,
    toColumnId: toColumnId,
  });

  await maybeStopPrepressTimersOnColumnLeave({
    tenantId,
    orderId,
    fromColumn: { name: moveNameById.get(order.column_id) },
    toColumn: { name: moveNameById.get(toColumnId) },
  });

  await maybeStopWorkTimersOnColumnEnter({
    tenantId,
    orderId,
    column: { name: moveNameById.get(toColumnId) ?? null },
  });

  await logActivity(client, {
    tenantId,
    orderId,
    actor: null,
    action: "column_moved",
    metadata: {
      trigger: "on_shipping_opt_selected",
      from: order.column_id,
      to: toColumnId,
      fromName: moveNameById.get(order.column_id) ?? undefined,
      toName: moveNameById.get(toColumnId) ?? undefined,
    },
  });

  // Bazaar partner portal: report the card's new column (portal cards only;
  // runs after the response, never throws).
  try {
    const { scheduleBazaarPortalCurrentColumn } = await import("@/lib/bazaar-portal-sync");
    scheduleBazaarPortalCurrentColumn({ tenantId: tenantId, orderIds: [orderId] });
  } catch (err) {
    console.error("[bazaar-portal-sync] schedule failed:", err instanceof Error ? err.message : err);
  }
}
