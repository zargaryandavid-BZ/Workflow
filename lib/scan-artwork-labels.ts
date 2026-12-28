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
  if (!perSku) return skuDisplayName(fallbackName) || fallbackName;
  const skuIndex = Math.floor(index / perSku);
  const name = skuDisplayName(skuNames[skuIndex]) || `SKU ${skuIndex + 1}`;
  return `${name} · label ${(index % perSku) + 1}/${perSku}`;
}

/**
 * Artwork pages grouped per job-card SKU: with several pages per SKU
 * (jar + lid), SKU i gets pages i·k … i·k+k−1; otherwise SKU i gets page i.
 */
export function artworkPagesForSku<T>(pages: T[], skuCount: number, skuIndex: number): T[] {
  const perSku = artworkPerSku(skuCount, pages.length);
  if (!perSku) return pages[skuIndex] !== undefined ? [pages[skuIndex]] : [];
  return pages.slice(skuIndex * perSku, skuIndex * perSku + perSku);
}

/**
 * Job cards from the website name SKUs "Design 1", "Design 2"… — shown as
 * "SKU 1", "SKU 2" on Scan and the packing slip (David 2026-12-28).
 * Real names ("Wedding Cake") stay as they are.
 */
export function skuDisplayName(name: string | null | undefined): string {
  const raw = (name ?? "").trim();
  const m = /^design\s*#?\s*(\d+)$/i.exec(raw);
  return m ? `SKU ${m[1]}` : raw;
}
