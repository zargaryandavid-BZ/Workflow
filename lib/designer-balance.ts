/**
 * Pure picker for designer auto-assign (Settings → Designers).
 *
 * Why: "least busy" used to mean only "fewest cards in Start / In Progress".
 * A designer who moves cards out of Start quickly (to Hold, Waiting Approval,
 * Prepress…) always looked less busy, and ties went to whoever was first in
 * the pool — so one designer got far more new orders (Har 134 vs Marianna 88
 * orders, Nov 2026). Now the main rule is fairness: the designer who has been
 * given the FEWEST orders recently gets the next one. Open queue size only
 * breaks ties, then pool order.
 */
export type DesignerBalanceCandidate = {
  id: string;
  /** Distinct orders assigned to this designer in the recent window. */
  recentOrders: number;
  /** Open cards in the designer's Start / In Progress queue. */
  openQueue: number;
};

export function chooseBalancedDesigner(
  candidates: DesignerBalanceCandidate[]
): string | null {
  let best: DesignerBalanceCandidate | null = null;
  for (const c of candidates) {
    if (!c?.id) continue;
    if (
      !best ||
      c.recentOrders < best.recentOrders ||
      (c.recentOrders === best.recentOrders && c.openQueue < best.openQueue)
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
