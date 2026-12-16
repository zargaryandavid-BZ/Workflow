import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { logActivity, onShippingOptSelected } from "@/lib/automation";
import { ensureFedExLabel } from "@/lib/fedex-label";
import { fetchFedExRates, friendlyFedExCustomerError } from "@/lib/fedex";
import { normalizeDeliveryAddress } from "@/lib/shipping-address";
import {
  coveredStaffSelection,
  isShippingCoveredAwaitingPick,
  setOrderShippingCovered,
  specsHaveShippingCovered,
} from "@/lib/shipping-covered";
import { loadShippingSettings } from "@/lib/shipping-settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type {
  FedExRateOption,
  ShippingBox,
  ShippingDeliveryAddress,
  ShippingRequest,
} from "@/lib/types";

export const runtime = "nodejs";

/**
 * "Shipping on us" (lib/shipping-covered.ts), staff side.
 *
 * POST { covered }                 → turn the flag on/off on the card.
 * GET                              → FedEx options (our account rates, no
 *                                    markup) for the address the customer sent.
 * PUT  { serviceType, deliveryDate } → staff pick: re-quoted on the server,
 *                                    saved, and the label is bought on our
 *                                    FedEx account (normal label flow).
 */

async function loadLatestShippingRequest(orderId: string, tenantId: string) {
  const supabase = await createClient();
  const { data } = await supabase
    .from("shipping_requests")
    .select("*")
    .eq("order_id", orderId)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as ShippingRequest | null) ?? null;
}

async function orderIsCovered(orderId: string, tenantId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("orders")
    .select("specs")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  return data ? specsHaveShippingCovered(data.specs) : false;
}

/** The covered request waiting for staff to choose a FedEx service. */
async function loadPickableRequest(orderId: string, tenantId: string) {
  const shipReq = await loadLatestShippingRequest(orderId, tenantId);
  if (!shipReq) return { error: "No shipping request for this order", status: 404 } as const;
  if (!(await orderIsCovered(orderId, tenantId))) {
    return { error: "Shipping on us is not turned on for this order.", status: 409 } as const;
  }
  if (shipReq.client_choice !== "delivery" || !isShippingCoveredAwaitingPick(shipReq.fedex_selection)) {
    return { error: "The customer has not sent their address yet, or a FedEx service was already picked.", status: 409 } as const;
  }
  const address = shipReq.delivery_address as ShippingDeliveryAddress | null;
  if (!address?.street?.trim() || !address?.city?.trim() || !address?.state?.trim() || !address?.zip?.trim()) {
    return { error: "Delivery address is missing.", status: 422 } as const;
  }
  const boxes = (Array.isArray(shipReq.boxes) ? shipReq.boxes : []) as ShippingBox[];
  if (boxes.length === 0) {
    return { error: "Box sizes are required for FedEx options. Add them with Ready to ship.", status: 422 } as const;
  }
  return { shipReq, address: normalizeDeliveryAddress(address), boxes } as const;
}

async function quoteForStaff(tenantId: string, boxes: ShippingBox[], address: ShippingDeliveryAddress) {
  const admin = createAdminClient();
  const settings = await loadShippingSettings(admin, tenantId);
  const rates = await fetchFedExRates({ boxes, deliveryAddress: address, settings });
  return rates
    .map((rate) => ({ ...rate, provider: "fedex" as const }))
    .filter((rate) => rate.serviceType && rate.totalCharge != null)
    .sort((a, b) => (a.totalCharge ?? Infinity) - (b.totalCharge ?? Infinity));
}

/** Ready to Ship → To be Shipped. Cards in any other column are left alone. */
async function moveOutOfReadyToShip(orderId: string, tenantId: string) {
  try {
    const admin = createAdminClient();
    const { data: order } = await admin
      .from("orders")
      .select("column_id")
      .eq("id", orderId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!order?.column_id) return;
    const { data: column } = await admin
      .from("board_columns")
      .select("kind")
      .eq("id", order.column_id)
      .maybeSingle();
    if (column?.kind !== "ready_to_ship") return;
    await onShippingOptSelected(admin, { orderId, tenantId, choice: "delivery" });
  } catch (err) {
    // The label is already bought — never fail the request over the move.
    console.error("[shipping-covered] move failed", err instanceof Error ? err.message : err);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { covered?: unknown };
  if (typeof body.covered !== "boolean") {
    return NextResponse.json({ error: "covered must be true or false" }, { status: 422 });
  }
  const supabase = await createClient();
  const result = await setOrderShippingCovered(supabase, {
    orderId,
    tenantId: ctx.tenant.id,
    covered: body.covered,
    actorName: ctx.fullName?.trim() || ctx.email?.trim() || null,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  await logActivity(supabase, {
    tenantId: ctx.tenant.id,
    orderId,
    actor: ctx.userId,
    action: "shipping_covered",
    metadata: { covered: body.covered, source: "card" },
  });
  return NextResponse.json({ ok: true, covered: body.covered });
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const pickable = await loadPickableRequest(orderId, ctx.tenant.id);
  if ("error" in pickable) {
    return NextResponse.json({ error: pickable.error }, { status: pickable.status });
  }
  try {
    const rates = await quoteForStaff(ctx.tenant.id, pickable.boxes, pickable.address);
    return NextResponse.json({ rates });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch FedEx rates";
    return NextResponse.json({ error: friendlyFedExCustomerError(message) }, { status: 502 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    serviceType?: unknown;
    deliveryDate?: unknown;
  };
  const serviceType = typeof body.serviceType === "string" ? body.serviceType.trim() : "";
  if (!serviceType) {
    return NextResponse.json({ error: "Pick a FedEx service." }, { status: 422 });
  }

  const pickable = await loadPickableRequest(orderId, ctx.tenant.id);
  if ("error" in pickable) {
    return NextResponse.json({ error: pickable.error }, { status: pickable.status });
  }

  // Re-quote on the server so the saved rate is FedEx's, not the browser's.
  let picked: FedExRateOption | null = null;
  try {
    const rates = await quoteForStaff(ctx.tenant.id, pickable.boxes, pickable.address);
    const same = rates.filter((r) => r.serviceType === serviceType);
    picked = same.find((r) => r.deliveryDate === body.deliveryDate) ?? same[0] ?? null;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch FedEx rates";
    return NextResponse.json({ error: friendlyFedExCustomerError(message) }, { status: 502 });
  }
  if (!picked) {
    return NextResponse.json(
      { error: "That FedEx service is no longer offered for this address. Refresh and pick again." },
      { status: 409 },
    );
  }

  const admin = createAdminClient();
  const selection = coveredStaffSelection(picked);
  const { data: saved, error: saveError } = await admin
    .from("shipping_requests")
    .update({ fedex_selection: selection })
    .eq("id", pickable.shipReq.id)
    .eq("tenant_id", ctx.tenant.id)
    // Only while still waiting for a pick — two clicks can't buy two labels.
    .eq("fedex_selection->>serviceType", "")
    .select("id")
    .maybeSingle();
  if (saveError) return NextResponse.json({ error: saveError.message }, { status: 500 });
  if (!saved) {
    return NextResponse.json({ error: "A FedEx service was already picked for this order." }, { status: 409 });
  }

  const supabase = await createClient();
  await logActivity(supabase, {
    tenantId: ctx.tenant.id,
    orderId,
    actor: ctx.userId,
    action: "shipping_covered",
    metadata: {
      covered: true,
      service: picked.serviceName || picked.serviceType,
      charge: picked.totalCharge,
    },
  });

  // Same label flow as a paid order: our FedEx account, tracking → card.
  const label = await ensureFedExLabel(admin, pickable.shipReq.id);
  // Normally the card already left Ready to Ship when the customer sent their
  // address. If it is still (or back) there, move it now.
  await moveOutOfReadyToShip(orderId, ctx.tenant.id);
  const refreshed = await loadLatestShippingRequest(orderId, ctx.tenant.id);
  if (!label.ok) {
    return NextResponse.json({ error: label.error, shipping_request: refreshed }, { status: 502 });
  }
  return NextResponse.json({
    ok: true,
    tracking_number: label.trackingNumber,
    shipping_request: refreshed,
  });
}
