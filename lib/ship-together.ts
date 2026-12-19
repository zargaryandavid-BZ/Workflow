/**
 * "Ship together" (Hayk 2026-12-16): staff mark which of a customer's open
 * orders go in the same box / on the same FedEx label.
 *
 * Saved on each linked card as `orders.specs.ship_together_id` (same id = same
 * shipment). Additive: no other spec is touched, and un-ticking only clears
 * this key.
 */
export const SHIP_TOGETHER_SPEC_KEY = "ship_together_id";

export function shipTogetherId(specs: unknown): string | null {
  if (!specs || typeof specs !== "object") return null;
  const value = (specs as Record<string, unknown>)[SHIP_TOGETHER_SPEC_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Columns where staff pick which other orders ship / get picked up together:
 * Ready to Ship, Pickups, Not Picked Up, To be Shipped (Hayk 2026-12-18 — the
 * checkboxes only belong at the ready-to-ship stage, not in design columns).
 */
export function isShipTogetherStageColumn(name: string | null | undefined): boolean {
  if (typeof name !== "string") return false;
  return /ready\s*to\s*ship|pick\s*-?\s*ups?\b|not\s+picked\s+up|to\s+be\s+shipped/i.test(name);
}

/** Columns after which an order no longer needs shipping. */
export function isShippedOrFinishedColumnName(name: string | null | undefined): boolean {
  return /shipped\s+(to\s+)?customer|finished/i.test(name ?? "");
}

export interface ShipTogetherMember {
  id: string;
  title: string;
  specs?: unknown;
}

/** For each card in a shipment, the titles of the OTHER cards in it. */
export function shipTogetherTitles(
  members: ShipTogetherMember[]
): Record<string, string[]> {
  const byShipment = new Map<string, ShipTogetherMember[]>();
  for (const m of members) {
    const key = shipTogetherId(m.specs);
    if (!key) continue;
    const list = byShipment.get(key);
    if (list) list.push(m);
    else byShipment.set(key, [m]);
  }
  const out: Record<string, string[]> = {};
  for (const list of byShipment.values()) {
    if (list.length < 2) continue;
    for (const m of list) {
      out[m.id] = list
        .filter((o) => o.id !== m.id)
        .map((o) => o.title)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
  }
  return out;
}

export interface ShipTogetherChange {
  id: string;
  /** New shipment id, or null to clear it. */
  shipTogetherId: string | null;
}

/**
 * Which cards to write so that exactly `selectedIds` ship with `orderId`.
 * `candidates` are the customer's other open orders.
 */
export function planShipTogether(args: {
  order: ShipTogetherMember;
  candidates: ShipTogetherMember[];
  selectedIds: string[];
  newId: () => string;
}): ShipTogetherChange[] {
  const selected = new Set(args.selectedIds);
  const current = shipTogetherId(args.order.specs);
  const changes: ShipTogetherChange[] = [];
  const picked = args.candidates.filter((c) => selected.has(c.id));
  const target = picked.length > 0 ? (current ?? args.newId()) : null;

  if (current !== target) changes.push({ id: args.order.id, shipTogetherId: target });
  for (const c of args.candidates) {
    const was = shipTogetherId(c.specs);
    if (selected.has(c.id)) {
      if (was !== target) changes.push({ id: c.id, shipTogetherId: target });
    } else if (was && was === current) {
      changes.push({ id: c.id, shipTogetherId: null });
    }
  }
  return changes;
}
