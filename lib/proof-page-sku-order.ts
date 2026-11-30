/**
 * Proof page ↔ SKU name check (Hayk 2026-11-30, BZ-569).
 *
 * A multi-SKU proof shows PDF page 1 under SKU 1, page 2 under SKU 2 … When a
 * designer saves the pages in a different order than the SKU list, names and
 * pictures don't match (BZ-569: SKU "Beetroot" showed the Black Walnut label).
 *
 * Before the proof is built we read the words printed on each page and look
 * for each SKU's name:
 *  - every SKU found on exactly one page, all different → "reordered" (or "ok"
 *    when already in order): the proof follows the words on the pages;
 *  - some SKU clearly found on a different page than its position → "mismatch":
 *    keep page order, flag the card so the designer checks it;
 *  - nothing readable (text turned into shapes, generic names "SKU 1") →
 *    "unreadable" / "ok": unchanged.
 *
 * Pure + dependency-free so it runs under the node test runner.
 */

export type ProofPageCheckStatus = "ok" | "reordered" | "mismatch" | "unreadable";

export interface ProofPageCheck {
  status: ProofPageCheckStatus;
  /** For each SKU position (0-based): the page index (0-based) shown for it. */
  pageForSku: number[];
  /** Human lines for staff, e.g. 'SKU 1 "Beetroot" is on page 2'. */
  notes: string[];
  checkedAt?: string;
}

const STOP = new Set([
  "sku", "the", "and", "with", "for", "label", "labels", "front", "back",
  "version", "v", "oz", "ml", "mg", "g", "ct", "pack", "box", "bag",
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);
}

/** Squashed n-grams (1–4 consecutive words) on a page: "beet root" → "beetroot". */
function pageGrams(text: string): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i < w.length; i++) {
    let acc = "";
    for (let n = 0; n < 4 && i + n < w.length; n++) {
      acc += w[i + n];
      out.add(acc);
    }
  }
  return out;
}

/** The SKU name as one squashed key, or null when it carries no real words. */
function nameKey(name: string): string | null {
  const w = words(name).filter((x) => !STOP.has(x) && !/^\d+$/.test(x));
  if (w.length === 0) return null;
  const key = w.join("");
  return key.length >= 3 ? key : null;
}

export function matchSkusToPages(
  skuNames: string[],
  pageTexts: (string | null | undefined)[]
): ProofPageCheck {
  const n = skuNames.length;
  const identity = Array.from({ length: n }, (_, i) => i);
  if (n < 2 || pageTexts.length < 2) {
    return { status: "ok", pageForSku: identity, notes: [] };
  }
  const readable = pageTexts.filter((t) => (t ?? "").replace(/\s+/g, "").length >= 3).length;
  if (readable === 0) {
    return { status: "unreadable", pageForSku: identity, notes: [] };
  }
  const grams = pageTexts.map((t) => pageGrams(t ?? ""));

  // For each SKU: the single page whose words contain its name, else null.
  const found: (number | null)[] = skuNames.map((name) => {
    const key = nameKey(name);
    if (!key) return null;
    const hits = grams.map((g, p) => (g.has(key) ? p : -1)).filter((p) => p >= 0);
    return hits.length === 1 ? hits[0]! : null;
  });

  const confident = found.filter((p): p is number => p !== null);
  const distinct = new Set(confident).size === confident.length;
  const notes: string[] = [];
  skuNames.forEach((name, i) => {
    const p = found[i];
    if (p !== null && p !== undefined && p !== i) {
      notes.push(`SKU ${i + 1} "${name.trim()}" is on page ${p + 1}`);
    }
  });

  if (notes.length === 0) {
    return { status: "ok", pageForSku: identity, notes: [] };
  }
  // Every SKU found on its own page and pages cover the PDF → follow the words.
  if (
    confident.length === n &&
    distinct &&
    n === pageTexts.length
  ) {
    return { status: "reordered", pageForSku: found as number[], notes };
  }
  return { status: "mismatch", pageForSku: identity, notes };
}

/** Apply a check to an aligned SKU list: returns SKUs in PAGE order. */
export function skusInPageOrder<T>(skus: T[], check: ProofPageCheck): T[] {
  if (check.status !== "reordered") return skus;
  const out: T[] = new Array(skus.length);
  check.pageForSku.forEach((page, skuIndex) => {
    out[page] = skus[skuIndex]!;
  });
  return out.every((x) => x !== undefined) ? out : skus;
}
