/**
 * Pure picker for designer auto-assign (Settings → Designers).
 *
 * Rule (unchanged): fewest open cards in Start / In Progress wins. Fix: a TIE
 * used to go to whoever was first in the pool every time (Har), so he got far
 * more orders (Nov 2026: Har 134 vs Marianna 88). Now a tie goes to the
 * designer given fewer orders recently; pool order only if that ties too.
 */
export type DesignerBalanceCandidate = {
  id: string;
  /** Open cards in the designer's Start / In Progress queue. */
  openQueue: number;
  /** Distinct orders assigned to this designer in the recent window. */
  recentOrders: number;
};

export function chooseBalancedDesigner(
  candidates: DesignerBalanceCandidate[]
): string | null {
  let best: DesignerBalanceCandidate | null = null;
  for (const c of candidates) {
    if (!c?.id) continue;
    if (
      !best ||
      c.openQueue < best.openQueue ||
      (c.openQueue === best.openQueue && c.recentOrders < best.recentOrders)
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
