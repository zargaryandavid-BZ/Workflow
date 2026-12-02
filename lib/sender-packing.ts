/**
 * Sender packing data: the box sizes and weights the Sender typed into the
 * Scan packing-slip window, saved on the order (`orders.specs.sender_packing`)
 * so the Ready to Ship popup can reuse them when the order was not repacked.
 * Pure (no `@/` imports) so it runs under `node --test`.
 */
import { presetBoxDimensions } from "./box-size-presets.ts";

export const SENDER_PACKING_SPEC_KEY = "sender_packing";

export type SenderPackedBox = {
  boxNumber: number;
  /** "12×10×8 in", a custom "5×8×5 in", or "Bag". */
  sizeLabel?: string;
  weightLbs?: number;
};

export type SenderPacking = {
  boxes: SenderPackedBox[];
  savedAt: string;
};

/** Ready to Ship box form row (strings, like the inputs). */
export type SenderBoxDraft = {
  length: string;
  width: string;
  height: string;
  weight: string;
};

/**
 * What to store from the slip's boxes. Null when the Sender entered no size
 * and no weight (nothing worth reusing — keep any earlier saved data).
 */
export function senderPackingFromSlipBoxes(
  boxes: { boxNumber: number; sizeLabel?: string; weightLbs?: number }[] | undefined,
  now: Date = new Date()
): SenderPacking | null {
  if (!Array.isArray(boxes) || boxes.length === 0) return null;
  const clean: SenderPackedBox[] = boxes.map((box, index) => {
    const out: SenderPackedBox = { boxNumber: box.boxNumber || index + 1 };
    if (box.sizeLabel?.trim()) out.sizeLabel = box.sizeLabel.trim();
    if (typeof box.weightLbs === "number" && box.weightLbs > 0) {
      out.weightLbs = box.weightLbs;
    }
    return out;
  });
  if (!clean.some((b) => b.sizeLabel || b.weightLbs)) return null;
  return { boxes: clean, savedAt: now.toISOString() };
}

/** Saved sender packing on an order, or null. */
export function readSenderPacking(
  specs: Record<string, unknown> | null | undefined
): SenderPacking | null {
  const raw = specs?.[SENDER_PACKING_SPEC_KEY] as Partial<SenderPacking> | undefined;
  if (!raw || !Array.isArray(raw.boxes) || raw.boxes.length === 0) return null;
  const boxes = raw.boxes
    .filter((b): b is SenderPackedBox => Boolean(b) && typeof b === "object")
    .map((b, i) => ({
      boxNumber: typeof b.boxNumber === "number" ? b.boxNumber : i + 1,
      sizeLabel: typeof b.sizeLabel === "string" ? b.sizeLabel : undefined,
      weightLbs:
        typeof b.weightLbs === "number" && b.weightLbs > 0 ? b.weightLbs : undefined,
    }));
  if (!boxes.some((b) => b.sizeLabel || b.weightLbs)) return null;
  return { boxes, savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "" };
}

/**
 * Ready to Ship form rows from the sender's boxes. Sizes become L/W/H when the
 * label has them ("Bag" leaves them blank to fill in); weight carries over.
 */
export function senderBoxDrafts(packing: SenderPacking): SenderBoxDraft[] {
  return packing.boxes.slice(0, 20).map((box) => {
    const dims = box.sizeLabel ? presetBoxDimensions(box.sizeLabel) : null;
    return {
      length: dims?.length ?? "",
      width: dims?.width ?? "",
      height: dims?.height ?? "",
      weight: box.weightLbs != null ? String(box.weightLbs) : "",
    };
  });
}

/** The one size every box shares (to pre-select the size list), else "". */
export function sharedSenderSize(packing: SenderPacking): string {
  const labels = new Set(packing.boxes.map((b) => b.sizeLabel ?? ""));
  return labels.size === 1 ? [...labels][0] : "";
}

/** "3 boxes · 12×10×8 in · 22, 22, 18 lbs" for the popup. */
export function senderPackingSummary(packing: SenderPacking): string {
  const n = packing.boxes.length;
  const sizes = [...new Set(packing.boxes.map((b) => b.sizeLabel).filter(Boolean))];
  const weights = packing.boxes
    .map((b) => b.weightLbs)
    .filter((w): w is number => w != null);
  const parts = [`${n} box${n === 1 ? "" : "es"}`];
  if (sizes.length) parts.push(sizes.join(", "));
  if (weights.length) parts.push(`${weights.join(", ")} lbs`);
  return parts.join(" · ");
}
