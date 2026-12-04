/**
 * Pure picker for designer auto-assign (Settings → Designers).
 *
 * Rule: the LEAST BUSY designer gets the next order. "Busy" used to mean only
 * cards in Start / In Progress, so a designer who moved cards out of Start
 * (to Hold, Missing Info, Waiting Approval…) looked free while still holding
 * that work — and ties went to whoever was first in the pool. Result Nov 2026:
 * Har 134 orders vs Marianna 88. Now busy = every open ORDER the designer still
 * owns in the design stages below (counted by order, not card). Ties go to the
 * designer given fewer orders recently, then pool order.
 */
export type DesignerBalanceCandidate = {
  id: string;
  /** Open orders still with the designer (design-stage columns). */
  openOrders: number;
  /** Distinct orders assigned to this designer in the recent window. */
  recentOrders: number;
};

const LOAD_KEYS = new Set([
  "start create order",
  "start",
  "in progress",
  "hold",
  "missing info changes",
  "customer replied",
  "waiting approval",
]);

function key(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/** Columns where an order is still the designer's open work. */
export function isDesignerLoadColumnName(name: string | null | undefined): boolean {
  return !!name && LOAD_KEYS.has(key(name));
}

export function chooseBalancedDesigner(
  candidates: DesignerBalanceCandidate[]
): string | null {
  let best: DesignerBalanceCandidate | null = null;
  for (const c of candidates) {
    if (!c?.id) continue;
    if (
      !best ||
      c.openOrders < best.openOrders ||
      (c.openOrders === best.openOrders && c.recentOrders < best.recentOrders)
    ) {
      best = c;
    }
  }
  return best?.id ?? null;
}

/** Order key used to count orders, not cards (one order = one assignment). */
export function designerOrderKey(
  specs: Record<string, unknown> | null | undefined,
  id: string
): string {
  const n = specs?.webhook_order_number;
  return typeof n === "string" && n ? `o:${n}` : `c:${id}`;
}
