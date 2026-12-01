/**
 * Pickup location remembered on the card (Hayk 2026-11-30).
 *
 * The Bazaar portal must show partners WHERE a ready order is waiting. The
 * address Workflow puts in the "ready for pickup" message (staff's pick in the
 * Ready-to-Ship popup, or the 16th St / Boyd default rule) is saved on the card
 * as specs.pickup_location + specs.pickup_hours, and the board export hands it
 * to Bazaar. Additive spec keys only — nothing else on the card changes.
 */

export type StoredPickup = {
  pickupLocation: string;
  pickupHours: string;
  /** Staff picked a non-Boyd address in the Ready to Ship popup. */
  explicit?: boolean;
};

/** Pure: the pickup saved on a card, or null. */
export function storedPickupFromSpecs(
  specs: Record<string, unknown> | null | undefined
): StoredPickup | null {
  const loc = typeof specs?.pickup_location === "string" ? specs.pickup_location.trim() : "";
  if (!loc) return null;
  // Hayk 2026-12-01: orders past Production Completed are at 306 Boyd St. A saved
  // non-Boyd address only counts when staff picked it on purpose — older cards
  // saved 1025 E 16th St from the wrong default, and those must say Boyd.
  if (!/\bboyd\b/i.test(loc) && specs?.pickup_location_explicit !== true) return null;
  const hours = typeof specs?.pickup_hours === "string" ? specs.pickup_hours.trim() : "";
  return { pickupLocation: loc, pickupHours: hours };
}

/** Pure: the spec keys to merge onto a card for this pickup. */
export function pickupSpecsPatch(p: StoredPickup, now: Date = new Date()): Record<string, unknown> {
  return {
    pickup_location: p.pickupLocation,
    pickup_hours: p.pickupHours || null,
    pickup_location_set_at: now.toISOString(),
    ...(p.explicit ? { pickup_location_explicit: true } : {}),
  };
}

/** Board columns where the order is waiting to be picked up / ready to go out. */
export function isPickupReadyColumn(name: string | null | undefined): boolean {
  if (typeof name !== "string") return false;
  return /ready\s*to\s*ship|pick\s*-?\s*ups?\b|not\s+picked\s+up/i.test(name);
}

export type ExportBox = {
  length: number | null;
  width: number | null;
  height: number | null;
  dim_unit: string | null;
  weight: number | null;
  weight_unit: string | null;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const unit = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Pure: the boxes staff entered in the Ready to Ship popup (shipping_requests.boxes). */
export function exportBoxes(raw: unknown): ExportBox[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b) => b && typeof b === "object" && !Array.isArray(b))
    .map((b) => {
      const r = b as Record<string, unknown>;
      return {
        length: num(r.length),
        width: num(r.width),
        height: num(r.height),
        dim_unit: unit(r.dimUnit ?? r.dim_unit),
        weight: num(r.weight),
        weight_unit: unit(r.weightUnit ?? r.weight_unit),
      };
    });
}
