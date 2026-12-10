/**
 * "Does this card need a designer?" — one answer for every order origin
 * (CRM, broker portal, website). Hayk 2026-12-09: any order with a design
 * service shows a clear "Design" tag on its Workflow card.
 *
 * Signals (any one is enough):
 *   specs.need_a_design === true       ← set at intake from the webhook line
 *   "Need a Design" custom field true  ← older CRM cards
 *   specs.design_source = needs_design ← CRM design capture ("we design it")
 *   specs.design_fee > 0 / design_price
 *   any specs.skus[i].need_a_design / design_fee > 0
 *
 * Pure — no React / Supabase imports, so it runs in node tests.
 */

const DESIGN_SOURCES = new Set(["needs_design", "design", "we_design"]);

function truthy(v: unknown): boolean {
  if (v === true) return true;
  if (typeof v === "number") return v === 1;
  if (typeof v === "string") {
    return ["true", "yes", "1", "on", "checked"].includes(v.trim().toLowerCase());
  }
  return false;
}

function positiveMoney(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v) && v > 0;
  if (typeof v === "string") {
    const n = Number(v.replace(/[$,\s]/g, ""));
    return Number.isFinite(n) && n > 0;
  }
  return false;
}

/** Website/portal artwork type that means "we design it". */
export function isDesignArtworkType(v: unknown): boolean {
  return typeof v === "string" && /^DESIGN_/i.test(v.trim());
}

/** Webhook line (item + order fallback) carries a design service. */
export function webhookLineNeedsDesign(
  order: Record<string, unknown> | object | null | undefined,
  item: Record<string, unknown> | object | null | undefined
): boolean {
  const o = (order ?? {}) as Record<string, unknown>;
  const i = (item ?? {}) as Record<string, unknown>;
  if (i.need_a_design === true) return true;
  if (i.need_a_design === undefined && o.need_a_design === true) return true;
  if (positiveMoney(i.design_fee)) return true;
  if (isDesignArtworkType(i.artwork_type) || isDesignArtworkType(o.artwork_type)) {
    return true;
  }
  const source = typeof o.design_source === "string" ? o.design_source.trim().toLowerCase() : "";
  if (DESIGN_SOURCES.has(source)) return true;
  const skus = Array.isArray(i.skus) ? (i.skus as Record<string, unknown>[]) : [];
  return skus.some((s) => s && (s.need_a_design === true || positiveMoney(s.design_fee)));
}

/** Card / order specs say a design service is on this job. */
export function orderNeedsDesign(
  specs: Record<string, unknown> | null | undefined,
  needDesignFieldValue?: unknown
): boolean {
  if (truthy(needDesignFieldValue)) return true;
  const s = specs ?? {};
  if (s.need_a_design === true) return true;
  const source = typeof s.design_source === "string" ? s.design_source.trim().toLowerCase() : "";
  if (DESIGN_SOURCES.has(source)) return true;
  if (positiveMoney(s.design_fee) || positiveMoney(s.design_price)) return true;
  const skus = Array.isArray(s.skus) ? (s.skus as Record<string, unknown>[]) : [];
  return skus.some(
    (k) => k && typeof k === "object" && (k.need_a_design === true || positiveMoney(k.design_fee))
  );
}
