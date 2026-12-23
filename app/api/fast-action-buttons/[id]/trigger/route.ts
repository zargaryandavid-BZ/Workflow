import { after, NextResponse } from "next/server";
import { materializeDueOnProductionMove } from "@/lib/due-date-on-move.server";
import { createClient } from "@/lib/supabase/server";
import { getTenantContext } from "@/lib/auth";
import { prepressReleaseBlocked } from "@/lib/prepress-release-guard.server";
import { logActivity } from "@/lib/automation";
import {
  appendNoteEntry,
  parseNoteHistory,
  serializeNoteHistory,
} from "@/lib/note-history";
import { fireNotificationRules } from "@/lib/fire-notification-rules";
import { isInvoiceTriggerStage, notifyCrmOrderFulfilled } from "@/lib/net-terms-fulfill";
import { notifyCustomerOrderFinished } from "@/lib/finished-order-sms";
import type { Order } from "@/lib/types";
import {
  maybeStopPrepressTimersOnColumnLeave,
  maybeStopWorkTimersOnColumnEnter,
} from "@/lib/stop-order-timers";

export const maxDuration = 300;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    order_id?: string;
    /** Reprint button: what was the problem (required). */
    reason?: string;
  };
  const orderId = body.order_id?.trim();
  if (!orderId) {
    return NextResponse.json({ error: "order_id is required" }, { status: 400 });
  }

  const supabase = await createClient();
  const tenantId = ctx.tenant.id;

  // Load the button (RLS ensures it belongs to the user's tenant).
  const { data: button } = await supabase
    .from("fast_action_buttons")
    .select("*")
    .eq("id", id)
    .eq("tenant_id", tenantId)
    .eq("enabled", true)
    .maybeSingle();

  if (!button?.destination_column_id) {
    return NextResponse.json(
      { error: "Button not found or has no destination column" },
      { status: 404 }
    );
  }
  const destColumnId = button.destination_column_id as string;

  // Verify the order exists and belongs to this tenant.
  const { data: order } = await supabase
    .from("orders")
    .select("id, column_id, removed_at, specs")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (order.removed_at) {
    return NextResponse.json(
      { error: "Removed orders cannot be moved" },
      { status: 400 }
    );
  }

  // Reprint button: tag the card Reprint and save the problem in Production
  // notes (author + time) — the same tag and note thread the card already uses.
  const isReprint = (button as { reprint?: boolean }).reprint === true;
  const reprintReason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";
  if (isReprint) {
    if (!reprintReason) {
      return NextResponse.json(
        { error: "Please write what the problem was." },
        { status: 400 }
      );
    }
    const specs =
      order.specs && typeof order.specs === "object" && !Array.isArray(order.specs)
        ? (order.specs as Record<string, unknown>)
        : {};
    const author = ctx.fullName?.trim() || ctx.email?.trim() || "Someone";
    const productionNotes = serializeNoteHistory(
      appendNoteEntry(
        parseNoteHistory(
          typeof specs.production_notes === "string" ? specs.production_notes : null
        ),
        `Reprint: ${reprintReason}`,
        author
      )
    );
    const { error: reprintError } = await supabase
      .from("orders")
      .update({
        specs: { ...specs, reprint: true, production_notes: productionNotes },
      })
      .eq("id", orderId)
      .eq("tenant_id", tenantId);
    if (reprintError) {
      return NextResponse.json({ error: reprintError.message }, { status: 500 });
    }
    await logActivity(supabase, {
      tenantId,
      orderId,
      actor: ctx.userId,
      action: "reprint_requested",
      metadata: { reason: reprintReason, button: button.name },
    });
  }

  // No-op if already in the destination column.
  if (order.column_id === destColumnId) {
    return NextResponse.json({ ok: true, alreadyThere: true });
  }

  // Prepress has to time his work before a job leaves Prepress (Hayk 2026-11-30).
  if (ctx.role === "prepress" && order.column_id) {
    const { data: fromCol } = await supabase
      .from("board_columns")
      .select("name")
      .eq("id", order.column_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    const blocked = await prepressReleaseBlocked(supabase, {
      role: ctx.role, tenantId, orderId, fromColumnName: (fromCol as { name?: string | null } | null)?.name,
    });
    if (blocked) return NextResponse.json({ error: blocked }, { status: 403 });
  }

  const { error: moveError } = await supabase
    .from("orders")
    .update({
      column_id: destColumnId,
      last_moved_at: new Date().toISOString(),
    })
    .eq("id", orderId)
    .eq("tenant_id", tenantId);

  if (moveError) {
    return NextResponse.json({ error: moveError.message }, { status: 500 });
  }

  // After-approval jobs moved past approval start their deadline clock now.
  await materializeDueOnProductionMove(supabase, {
    tenantId,
    orderId,
    fromColumnId: order.column_id as string | null,
    toColumnId: destColumnId,
  });

  const { data: destCol } = await supabase
    .from("board_columns")
    .select("kind, name")
    .eq("id", destColumnId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const { data: sourceCol } = await supabase
    .from("board_columns")
    .select("name")
    .eq("id", order.column_id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  await maybeStopWorkTimersOnColumnEnter({
    tenantId,
    orderId,
    column: {
      kind: (destCol as { kind?: string } | null)?.kind,
      name: (destCol as { name?: string } | null)?.name,
    },
  });
  await maybeStopPrepressTimersOnColumnLeave({
    tenantId,
    orderId,
    fromColumn: { name: (sourceCol as { name?: string } | null)?.name },
    toColumn: { name: (destCol as { name?: string } | null)?.name },
  });

  after(async () => {
    // Record the move in the card history like a board drag does — button
    // moves used to leave no "moved" entry, so a card could sit in Waiting
    // Approval with no trace of who put it there or when.
    try {
      await logActivity(supabase, {
        tenantId,
        orderId,
        actor: ctx.userId,
        action: "moved",
        metadata: {
          from: order.column_id,
          to: destColumnId,
          fromName: (sourceCol as { name?: string } | null)?.name ?? null,
          toName: (destCol as { name?: string } | null)?.name ?? null,
          via: "fast_action_button",
          button: button.name,
        },
      });
    } catch (err: unknown) {
      console.error(
        "[FastActionBtn] logActivity failed:",
        err instanceof Error ? err.message : err
      );
    }
    try {
      const { data: previewOrder } = await supabase
        .from("orders")
        .select("id, title, tenant_id, specs")
        .eq("id", orderId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (previewOrder) {
        const { generateApprovalLayerPreviewsIfWaitingColumn } = await import(
          "@/lib/approval-layer-previews"
        );
        await generateApprovalLayerPreviewsIfWaitingColumn(
          previewOrder as Pick<Order, "id" | "title" | "tenant_id" | "specs">,
          destCol
        );
      }
    } catch (err: unknown) {
      console.error(
        "[FastActionBtn] approval layer previews:",
        err instanceof Error ? err.message : err
      );
    }
    if (button.notification_rule_id) {
      try {
        await fireNotificationRules(orderId, destColumnId, tenantId);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[FastActionBtn] notification error:", message);
      }
    }
  });

  // Portal → Bazaar status (fire-and-forget).
  void (async () => {
    try {
      const { data: fullOrder } = await supabase
        .from("orders")
        .select("id, title, webhook_source, specs")
        .eq("id", orderId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      const { data: col } = await supabase
        .from("board_columns")
        .select("name")
        .eq("id", destColumnId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (!fullOrder || !col?.name) return;
      const { notifyBazaarPortalStatus } = await import(
        "@/lib/bazaar-portal-sync"
      );
      await notifyBazaarPortalStatus({
        client: supabase,
        tenantId,
        order: {
          id: fullOrder.id as string,
          title: String(fullOrder.title ?? ""),
          webhook_source:
            (fullOrder.webhook_source as string | null | undefined) ?? null,
          specs:
            (fullOrder.specs as Record<string, unknown> | null | undefined) ??
            {},
        },
        columnName: col.name as string,
      });
      // Net-terms invoice on ship — a button move into a Fulfilled/Finished
      // column must fire the CRM fulfill ping too (not only drag via /api/orders/move).
      if (isInvoiceTriggerStage(col.name as string)) {
        try {
          await notifyCrmOrderFulfilled(fullOrder as unknown as Order, col.name as string);
        } catch (e) {
          console.error("[FastActionBtn] net-terms-fulfill:", e instanceof Error ? e.message : e);
        }
        try {
          await notifyCustomerOrderFinished(
            fullOrder as unknown as Order,
            col.name as string
          );
        } catch (e) {
          console.error(
            "[FastActionBtn] finished-sms:",
            e instanceof Error ? e.message : e
          );
        }
      }
    } catch (err: unknown) {
      console.error(
        "[FastActionBtn] bazaar-portal-sync:",
        err instanceof Error ? err.message : err
      );
    }
  })();

  return NextResponse.json({ ok: true });
}
