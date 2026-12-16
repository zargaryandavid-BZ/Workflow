import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getTenantContext } from "@/lib/auth";
import {
  fetchOrderGroupSiblings,
  loadOrderExportData,
} from "@/lib/button-automation-order-data";
import { logActivity } from "@/lib/automation";
import { addOrderTag } from "@/lib/order-tags";
import {
  ensureShippingRequestForSend,
  parseShippingBoxes,
  sendPickupReadyNotifications,
  sendShippingPortalNotifications,
  shippingPortalPublicUrl,
} from "@/lib/shipping";
import { getMessageTemplates } from "@/lib/message-templates.server";
import { assignPickupCode } from "@/lib/pickup-code.server";
import { resolvePickupNotifyFields } from "@/lib/shipping-settings";
import {
  formatReadyToShipNotifyLabel,
  listOrderGroupMembers,
} from "@/lib/ready-to-ship-group";
import type {
  NotificationChannel,
  ShippingBox,
  ShippingDimUnit,
  ShippingWeightUnit,
} from "@/lib/types";

const CHANNELS: NotificationChannel[] = ["email", "sms", "both", "manual"];

/**
 * Ready-to-ship notify: creates a shipping portal link and sends one SMS/email.
 * - choose (default): box sizes required; customer picks pickup or delivery
 * - pickup: no boxes; pre-confirms pickup and sends a ready-for-pickup notice
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    channel?: NotificationChannel;
    boxes?: unknown;
    dimUnit?: ShippingDimUnit;
    weightUnit?: ShippingWeightUnit;
    fulfillment?: "choose" | "pickup";
    pickup_location_id?: string;
    toEmail?: string;
    toPhone?: string;
    subject?: string;
    messageBody?: string;
  };

  if (!body.channel || !CHANNELS.includes(body.channel)) {
    return NextResponse.json(
      { error: "channel must be email, sms, both, or manual" },
      { status: 422 }
    );
  }

  const pickupOnly = body.fulfillment === "pickup";

  const dimUnit: ShippingDimUnit = body.dimUnit === "cm" ? "cm" : "in";
  const weightUnit: ShippingWeightUnit =
    body.weightUnit === "kg" ? "kg" : "lbs";
  const parsedBoxes = pickupOnly
    ? { boxes: [] as ShippingBox[] }
    : parseShippingBoxes(body.boxes, dimUnit, weightUnit);
  if (!pickupOnly && parsedBoxes.error) {
    return NextResponse.json({ error: parsedBoxes.error }, { status: 422 });
  }

  const supabase = await createClient();
  const exportData = await loadOrderExportData(
    supabase,
    orderId,
    ctx.tenant.id,
    ctx.tenant.name
  );
  if (!exportData) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }

  const email =
    body.toEmail?.trim() || exportData.customerEmail?.trim() || null;
  const phone =
    body.toPhone?.trim() || exportData.customerPhone?.trim() || null;

  if (body.channel === "email" && !email) {
    return NextResponse.json(
      { error: "Customer email is required." },
      { status: 422 }
    );
  }
  if (body.channel === "sms" && !phone) {
    return NextResponse.json(
      { error: "Customer phone number is required." },
      { status: 422 }
    );
  }
  // "both" = notify by email AND SMS together; send to whichever destinations exist.
  if (body.channel === "both" && !email && !phone) {
    return NextResponse.json(
      { error: "Customer email or phone number is required." },
      { status: 422 }
    );
  }

  const ensured = await ensureShippingRequestForSend(supabase, {
    tenantId: ctx.tenant.id,
    orderId,
    boxes: parsedBoxes.boxes,
    pickupOnly,
  });
  if (!ensured.ok) {
    return NextResponse.json(
      { error: ensured.error },
      { status: ensured.status ?? 500 }
    );
  }
  const { shippingReq, reused } = ensured;

  const portalUrl = await shippingPortalPublicUrl(
    supabase,
    ctx.tenant.id,
    shippingReq.token
  );

  let orderLabel =
    exportData.orderNumberDisplay || exportData.orderNumber || exportData.order.title;
  try {
    const members = await listOrderGroupMembers(supabase, ctx.tenant.id, {
      id: exportData.order.id,
      title: exportData.order.title,
      column_id: exportData.order.column_id,
      description: exportData.order.description,
      specs: (exportData.order.specs ?? {}) as Record<string, unknown>,
    });
    if (members.length > 1) {
      orderLabel = formatReadyToShipNotifyLabel(
        members,
        exportData.order.column_id
      );
    }
  } catch {
    // keep single-order label
  }

  // Parts this message covers share one 8-digit pickup code.
  const siblings = await fetchOrderGroupSiblings(
    supabase,
    ctx.tenant.id,
    exportData.order
  );
  const columnId = exportData.order.column_id;
  const siblingsInColumn = siblings.filter((s) => s.column_id === columnId);
  const allReady =
    siblings.length >= 2 && siblingsInColumn.length === siblings.length;
  let tagTargets: { id: string; specs: unknown }[] = allReady
    ? siblingsInColumn
    : [{ id: orderId, specs: exportData.order.specs }];

  let pickupCode: string | null = null;
  try {
    const assigned = await assignPickupCode(
      supabase,
      ctx.tenant.id,
      tagTargets.map((t) => t.id)
    );
    pickupCode = assigned.code;
    tagTargets = tagTargets.map((t) => ({
      id: t.id,
      specs: assigned.specsById.get(t.id) ?? t.specs,
    }));
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Could not create a pickup code";
    console.error("[ready-to-ship] pickup code failed", orderId, message);
    if (pickupOnly) {
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  let emailSent = false;
  let smsSent = false;

  if (body.channel !== "manual") {
    const templates = await getMessageTemplates(supabase, ctx.tenant.id);
    const emailOverrides =
      body.channel === "email" || body.channel === "both"
        ? {
            emailSubject: body.subject?.trim() || null,
            emailBody: body.messageBody?.trim() || null,
          }
        : {};
    const notify = pickupOnly
      ? await (async () => {
          const { pickupLocation, pickupHours } =
            await resolvePickupNotifyFields(
              supabase,
              ctx.tenant.id,
              body.pickup_location_id,
              [orderId],
              { save: true }
            );
          return sendPickupReadyNotifications({
            orderId: orderId,
            email: body.channel === "email" || body.channel === "both" ? email : null,
            phone: body.channel === "sms" || body.channel === "both" ? phone : null,
            customerName: exportData.customerName,
            orderNumber: orderLabel,
            portalUrl,
            pickupLocation,
            pickupHours,
            pickupCode,
            tenantName: ctx.tenant.name,
            templates,
            ...emailOverrides,
          });
        })()
      : await sendShippingPortalNotifications({
          orderId: orderId,
          email: body.channel === "email" || body.channel === "both" ? email : null,
          phone: body.channel === "sms" || body.channel === "both" ? phone : null,
          customerName: exportData.customerName,
          orderNumber: orderLabel,
          portalUrl,
          tenantName: ctx.tenant.name,
          templates,
          ...emailOverrides,
        });
    emailSent = notify.emailSent;
    smsSent = notify.smsSent;
    if (!notify.emailSent && !notify.smsSent) {
      return NextResponse.json(
        {
          error:
            notify.errors[0] ??
            "Could not send email or SMS. Check Gmail/Twilio configuration.",
          token: shippingReq.token,
          portalUrl,
        },
        { status: 502 }
      );
    }
  }

  // Remember where the order waits on EVERY mark-ready, not only on a "pickup
  // only" notice: the Bazaar portal shows "Pickup: <address>" from it (Hayk
  // 2026-12-16 — MJ Pak #746/#717 were marked ready via "customer chooses" and
  // the portal showed boxes but no address). 306 Boyd St unless staff picked
  // 16th St; an address already told to the customer is kept. Never fails the
  // request. The pickup-only + message path above already saved it.
  if (!pickupOnly || body.channel === "manual") {
    try {
      await resolvePickupNotifyFields(
        supabase,
        ctx.tenant.id,
        body.pickup_location_id,
        tagTargets.map((t) => t.id),
        { save: true }
      );
    } catch (err) {
      console.error(
        "[ready-to-ship] save pickup location failed",
        orderId,
        err instanceof Error ? err.message : err
      );
    }
  }

  // Track as ready_to_ship so the RTS popup "already sent" check still works.
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await supabase.from("job_notifications").insert({
    tenant_id: ctx.tenant.id,
    order_id: orderId,
    type: "ready_to_ship",
    channel: body.channel,
    token_expires_at: expiresAt,
    status: body.channel === "manual" ? "pending" : "sent",
    created_by: ctx.userId,
    staff_note: `portal:${shippingReq.token}`,
  });

  for (const target of tagTargets) {
    await addOrderTag(
      supabase,
      target.id,
      ctx.tenant.id,
      "Texted",
      (target.specs ?? {}) as Record<string, unknown>
    );
  }

  await logActivity(supabase, {
    tenantId: ctx.tenant.id,
    orderId,
    actor: ctx.userId,
    action: "shipping_link_sent",
    metadata: {
      source: "ready_to_ship",
      shippingRequestId: shippingReq.id,
      token: shippingReq.token,
      portalUrl,
      channel: body.channel,
      fulfillment: pickupOnly ? "pickup" : "choose",
      emailSent,
      smsSent,
      boxCount: parsedBoxes.boxes.length,
      taggedOrderIds: tagTargets.map((t) => t.id),
      reused,
      pickupCode,
    },
  });

  return NextResponse.json({
    ok: true,
    token: shippingReq.token,
    portalUrl,
    emailSent,
    smsSent,
    fulfillment: pickupOnly ? "pickup" : "choose",
    taggedCount: tagTargets.length,
    reused,
    pickupCode,
  });
}
