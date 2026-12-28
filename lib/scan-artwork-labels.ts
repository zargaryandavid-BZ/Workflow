/**
 * Combos (jar + lid label, bag + label…): the Final PDF has several pages per
 * SKU, side by side (16052-1: page 1 = Design 1 jar, page 2 = Design 1 lid).
 * The Scan page used to name page N after job-card SKU N, so the lid of
 * Design 1 read "Design 2" and pages 21–40 read "SKU 21…40".
 * PURE — no "@/" imports (node --test).
 */

/** Pages per SKU when the artwork is an exact multiple (≥ 2) of the job card's SKUs, else null. */
export function artworkPerSku(skuCount: number | null | undefined, artworkCount: number): number | null {
  if (!skuCount || skuCount < 1 || artworkCount <= skuCount) return null;
  return artworkCount % skuCount === 0 ? artworkCount / skuCount : null;
}

/**
 * Tile title for artwork page `index` (0-based). With several pages per SKU:
 * "Design 1 · label 2/2"; otherwise the name the page already has.
 */
export function artworkTileTitle(
  index: number,
  fallbackName: string,
  skuNames: string[],
  perSku: number | null
): string {
  if (!perSku) return fallbackName;
  const skuIndex = Math.floor(index / perSku);
  const name = skuNames[skuIndex]?.trim() || `SKU ${skuIndex + 1}`;
  return `${name} · label ${(index % perSku) + 1}/${perSku}`;
}
