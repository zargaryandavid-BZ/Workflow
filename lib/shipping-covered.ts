import type { FedExRateOption } from "./types.ts";

/**
 * "Shipping on us" (Hayk 2026-12-11): free reprints, comps, remakes, or any
 * order where Bazaar pays for shipping.
 *
 * - Staff turn it on per order (switch on the card at any stage, or the card's Shipping
 *   tab); CRM / portal / website can also send `shipping_covered_by_bazaar`
 *   on the order webhook. Saved on the card as
 *   `orders.specs.shipping_covered_by_bazaar = true`.
 * - The customer shipping link then says "Your shipping is covered — just
 *   enter your address". No rates, no payment.
 * - The customer's answer is stored like other delivery choices:
 *   client_choice = "delivery" with a marker selection whose serviceType is
 *   EMPTY, so nothing buys a label automatically.
 * - Staff open the card's Shipping tab, see the FedEx options for that
 *   address, pick one, and the label is bought on the shop's own FedEx
 *   account through the normal label flow (tracking → card as usual).
 */
export const SHIPPING_COVERED_SPEC_KEY = "shipping_covered_by_bazaar";
export const SHIPPING_COVERED_SERVICE_NAME = "Shipping covered by Bazaar — staff to pick FedEx service";

export function specsHaveShippingCovered(specs: unknown): boolean {
  return Boolean(
    specs &&
      typeof specs === "object" &&
      (specs as Record<string, unknown>)[SHIPPING_COVERED_SPEC_KEY] === true,
  );
}

/** Marker selection saved when the customer submits their address. */
export function shippingCoveredSelection(): FedExRateOption {
  return {
    serviceType: "",
    serviceName: SHIPPING_COVERED_SERVICE_NAME,
    totalCharge: 0,
    currency: "USD",
    deliveryDate: null,
    transitDays: null,
    provider: "fedex",
    freeShipping: true,
    shippingCovered: true,
  };
}

/** True when the customer answered a covered link and staff still need to pick a service. */
export function isShippingCoveredAwaitingPick(rate: FedExRateOption | null | undefined): boolean {
  return Boolean(rate && rate.shippingCovered === true && !String(rate.serviceType ?? "").trim());
}

/** Staff's pick: the real FedEx rate, marked as covered (customer charged $0). */
export function coveredStaffSelection(rate: FedExRateOption): FedExRateOption {
  return {
    ...rate,
    provider: "fedex",
    clientAccountNumber: null,
    clientServiceType: null,
    ownLabel: false,
    freeShipping: true,
    shippingCovered: true,
  };
}

type AdminLike = { from: (table: string) => any };

/** Reads the "shipping on us" flag from the order card behind a shipping request. */
export async function orderHasShippingCovered(
  admin: AdminLike,
  orderId: string | null | undefined,
): Promise<boolean> {
  if (!orderId) return false;
  const { data } = await admin.from("orders").select("specs").eq("id", orderId).maybeSingle();
  return data ? specsHaveShippingCovered(data.specs) : false;
}

/**
 * Turn the flag on/off on the card. Additive: only this key (plus who/when)
 * changes; every other spec is kept as-is.
 */
export async function setOrderShippingCovered(
  db: AdminLike,
  args: { orderId: string; tenantId: string; covered: boolean; actorName?: string | null },
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data: order, error } = await db
    .from("orders")
    .select("id, specs")
    .eq("id", args.orderId)
    .eq("tenant_id", args.tenantId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message, status: 500 };
  if (!order) return { ok: false, error: "Order not found", status: 404 };
  const specs = { ...((order.specs ?? {}) as Record<string, unknown>) };
  if (specsHaveShippingCovered(specs) === args.covered) return { ok: true };
  specs[SHIPPING_COVERED_SPEC_KEY] = args.covered;
  specs.shipping_covered_updated_at = new Date().toISOString();
  if (args.actorName) specs.shipping_covered_updated_by = args.actorName;
  const { error: updateError } = await db
    .from("orders")
    .update({ specs })
    .eq("id", args.orderId)
    .eq("tenant_id", args.tenantId);
  if (updateError) return { ok: false, error: updateError.message, status: 500 };
  return { ok: true };
}
