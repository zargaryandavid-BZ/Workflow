import { isOrderSizeDimensionField, ORDER_FORM_PRINT_FIELD_NAMES, orderFormFieldLabel } from "./order-form.ts";
import type { RespondOrderRow } from "./respond-order.ts";
import type { OrderMetaChip } from "./respond-page.ts";
import type { SkuItem } from "./skus.ts";

/** Which stored proof pictures were on the page. Pictures are kept per file + rev. */
export type ApprovalLockProof = {
  fileId: string;
  fileName: string;
  rev: string;
  layers: { id: string; name: string }[];
  pages: number[];
  bySku: Record<string, { fileId: string; fileName: string; page?: number }>;
};

/** One approval round exactly as the customer decided it. */
export type ApprovalLock = {
  v: 1;
  lockedAt: string;
  rows: RespondOrderRow[];
  /** Total across the ticket's SKUs. */
  quantity: number;
  skus: SkuItem[];
  customerNote: string | null;
  metaChips: OrderMetaChip[];
  itemTitle: string;
  productLabel: string;
  proof: ApprovalLockProof | null;
};

export type ApprovalChange = { label: string; from: string; to: string };

/** Card fields that don't change what gets printed, or that staff fill in later. */
const NOT_COMPARED = new Set(["category", "need a design", "die"]);

const COMPARED_LABELS = new Set(
  [
    ...ORDER_FORM_PRINT_FIELD_NAMES.filter(
      (name) => !NOT_COMPARED.has(name.toLowerCase())
    ).map(orderFormFieldLabel),
    "Size",
  ].map((label) => label.trim().toLowerCase())
);

function norm(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

type Specs = Pick<ApprovalLock, "rows" | "quantity">;

export function totalQuantity(skus: SkuItem[]): number {
  return skus.reduce((sum, sku) => sum + (Number(sku.qty) || 0), 0);
}

function comparableSpecs({ rows, quantity }: Specs): Map<string, { label: string; value: string }> {
  const out = new Map<string, { label: string; value: string }>();
  for (const row of rows) {
    const key = norm(row.label);
    if (!COMPARED_LABELS.has(key) && !isOrderSizeDimensionField(row.label)) continue;
    if (!out.has(key)) out.set(key, { label: row.label, value: row.value.trim() });
  }
  if (quantity > 0) {
    out.set("quantity", { label: "Quantity", value: String(quantity) });
  }
  return out;
}

/** Print specs that differ between the decided round and the card today. */
export function approvalChanges(locked: Specs, current: Specs): ApprovalChange[] {
  const before = comparableSpecs(locked);
  const now = comparableSpecs(current);
  const changes: ApprovalChange[] = [];
  for (const key of new Set([...before.keys(), ...now.keys()])) {
    const a = before.get(key);
    const b = now.get(key);
    // "Die Cut" is hidden from the page once a die is picked — not a change.
    if (key === "die cut" && (!a || !b)) continue;
    if (norm(a?.value ?? "") === norm(b?.value ?? "")) continue;
    changes.push({
      label: (a ?? b)!.label,
      from: a?.value || "not set",
      to: b?.value || "not set",
    });
  }
  return changes;
}

const changeKey = (c: ApprovalChange) => norm(c.label);

/** Changes in `next` that weren't already there (same field, same new value). */
export function newApprovalChanges(
  previous: ApprovalChange[],
  next: ApprovalChange[]
): ApprovalChange[] {
  const had = new Set(previous.map((c) => `${changeKey(c)}=${norm(c.to)}`));
  return next.filter((c) => !had.has(`${changeKey(c)}=${norm(c.to)}`));
}

/**
 * For approvals with no saved copy: add this edit to the changes already on the
 * card, keeping the first value and dropping a field that was changed back.
 */
export function mergeApprovalChanges(
  previous: ApprovalChange[],
  edit: ApprovalChange[]
): ApprovalChange[] {
  const out = new Map(previous.map((c) => [changeKey(c), c]));
  for (const c of edit) {
    const first = out.get(changeKey(c));
    const from = first?.from ?? c.from;
    if (norm(from) === norm(c.to)) out.delete(changeKey(c));
    else out.set(changeKey(c), { label: c.label, from, to: c.to });
  }
  return [...out.values()];
}

/** Changes made after approval, as kept on the card (`specs.approval_changed`). */
export function parseApprovalChanges(raw: unknown): ApprovalChange[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (c): c is ApprovalChange =>
      !!c &&
      typeof c.label === "string" &&
      typeof c.from === "string" &&
      typeof c.to === "string"
  );
}

/**
 * Short key of what a page showed. The approve form sends it back, so an
 * approval can't land on specs or a proof the customer never saw.
 */
export function approvalSeenKey(
  specs: Specs,
  proof: Pick<ApprovalLockProof, "fileId" | "rev"> | null
): string {
  const text = [...comparableSpecs(specs).entries()]
    .map(([key, { value }]) => `${key}=${norm(value)}`)
    .sort()
    .join("\n");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return `${hash.toString(36)}|${proof ? `${proof.fileId}@${proof.rev}` : ""}`;
}

/** False when the page's specs or proof picture were replaced since it opened. */
export function approvalSeenMatches(seen: string, current: string): boolean {
  const [seenSpecs, seenProof] = splitKey(seen);
  const [nowSpecs, nowProof] = splitKey(current);
  if (seenSpecs !== nowSpecs) return false;
  // Pictures may finish loading after the page opened: no proof = can't tell.
  return !seenProof || !nowProof || seenProof === nowProof;
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf("|");
  return at < 0 ? [key, ""] : [key.slice(0, at), key.slice(at + 1)];
}

export function parseApprovalLock(raw: unknown): ApprovalLock | null {
  if (!raw || typeof raw !== "object") return null;
  const lock = raw as Partial<ApprovalLock>;
  if (lock.v !== 1 || !Array.isArray(lock.rows) || !Array.isArray(lock.skus)) {
    return null;
  }
  return lock as ApprovalLock;
}
