/**
 * Pages of the Final PDF that belong to each job-card SKU, for the Pulse
 * order-card export (David 2026-12-29, 16177-1).
 *
 * A double-sided (or jar + lid…) job has several pages per SKU: 5 SKUs, 10
 * pages → SKU 1 = pages 1–2, SKU 2 = pages 3–4 … The export used to give SKU N
 * page N, so Pulse showed SKU 2 "Cherry Pop" with the back of "Blue Nerds".
 * Same grouping as the Scan page (artworkPagesForSku). With one page per SKU
 * nothing changes: the SKU's own page, else page N.
 *
 * PURE — no "@/" imports (node --test).
 */
import { artworkPerSku } from "./scan-artwork-labels.ts";

export function skuPageGroups<P extends { page: number }>(
  skus: { id: string }[],
  previews: Record<string, P>,
): Map<string, P[]> {
  const out = new Map<string, P[]>();
  const byPage = [...new Map(Object.values(previews).map((p) => [p.page, p] as const)).values()]
    .sort((a, b) => a.page - b.page);
  const perSku = artworkPerSku(skus.length, byPage.length);
  skus.forEach((sku, i) => {
    if (perSku) {
      const pages = byPage.slice(i * perSku, i * perSku + perSku);
      if (pages.length) out.set(sku.id, pages);
      return;
    }
    const own = previews[sku.id] ?? byPage[i];
    if (own) out.set(sku.id, [own]);
  });
  return out;
}
