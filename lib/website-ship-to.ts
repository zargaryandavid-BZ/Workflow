import type { ShippingDeliveryAddress } from "./types.ts";

/**
 * Address + shipping choice typed at website checkout (Hayk 2026-12-15).
 * Sent on the order webhook as `ship_to_address` / `shipping_note` and saved on
 * the card under these spec keys. Only used to prefill an EMPTY customer
 * shipping link and to show staff a line; never replaces a saved address.
 */
export const WEBSITE_SHIP_TO_SPEC_KEY = "website_ship_to";
export const WEBSITE_SHIPPING_NOTE_SPEC_KEY = "website_shipping_note";

const text = (v: unknown, max = 200): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

/** A complete US address, or null when any needed part is missing. */
export function parseWebsiteShipTo(raw: unknown): ShippingDeliveryAddress | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const street = text(r.street);
  const city = text(r.city, 100);
  const state = text(r.state, 50);
  const zip = text(r.zip, 20);
  if (!street || !city || !state || !zip) return null;
  const name = text(r.name, 100);
  const phone = text(r.phone, 40);
  return {
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    street,
    city,
    state,
    zip,
    country: "US",
  } as ShippingDeliveryAddress;
}

/** Spec keys to add to a new card; empty when the website sent nothing. */
export function websiteShipToSpecs(address: unknown, note: unknown): Record<string, unknown> {
  const parsed = parseWebsiteShipTo(address);
  const line = text(note, 300);
  return {
    ...(parsed ? { [WEBSITE_SHIP_TO_SPEC_KEY]: parsed } : {}),
    ...(line ? { [WEBSITE_SHIPPING_NOTE_SPEC_KEY]: line } : {}),
  };
}

export function websiteShippingNote(specs: unknown): string {
  if (!specs || typeof specs !== "object") return "";
  return text((specs as Record<string, unknown>)[WEBSITE_SHIPPING_NOTE_SPEC_KEY], 300);
}

type AdminLike = { from: (table: string) => any };

/** The address from website checkout for the order behind a shipping link. */
export async function websiteShipToForOrder(
  admin: AdminLike,
  orderId: string | null | undefined,
): Promise<ShippingDeliveryAddress | null> {
  if (!orderId) return null;
  const { data } = await admin.from("orders").select("specs").eq("id", orderId).maybeSingle();
  return parseWebsiteShipTo(
    (data?.specs as Record<string, unknown> | null)?.[WEBSITE_SHIP_TO_SPEC_KEY],
  );
}
