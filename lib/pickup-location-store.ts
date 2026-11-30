/**
 * Pickup location remembered on the card (Hayk 2026-11-30).
 *
 * The Bazaar portal must show partners WHERE a ready order is waiting. The
 * address Workflow puts in the "ready for pickup" message (staff's pick in the
 * Ready-to-Ship popup, or the 16th St / Boyd default rule) is saved on the card
 * as specs.pickup_location + specs.pickup_hours, and the board export hands it
 * to Bazaar. Additive spec keys only — nothing else on the card changes.
 */

export type StoredPickup = { pickupLocation: string; pickupHours: string };

/** Pure: the pickup saved on a card, or null. */
export function storedPickupFromSpecs(
  specs: Record<string, unknown> | null | undefined
): StoredPickup | null {
  const loc = typeof specs?.pickup_location === "string" ? specs.pickup_location.trim() : "";
  if (!loc) return null;
  const hours = typeof specs?.pickup_hours === "string" ? specs.pickup_hours.trim() : "";
  return { pickupLocation: loc, pickupHours: hours };
}

/** Pure: the spec keys to merge onto a card for this pickup. */
export function pickupSpecsPatch(p: StoredPickup, now: Date = new Date()): Record<string, unknown> {
  return {
    pickup_location: p.pickupLocation,
    pickup_hours: p.pickupHours || null,
    pickup_location_set_at: now.toISOString(),
  };
}

/** Board columns where the order is waiting to be picked up / ready to go out. */
export function isPickupReadyColumn(name: string | null | undefined): boolean {
  if (typeof name !== "string") return false;
  return /ready\s*to\s*ship|pick\s*-?\s*ups?\b|not\s+picked\s+up/i.test(name);
}
