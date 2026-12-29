import "server-only";

import type { createAdminClient } from "@/lib/supabase/admin";
import {
  approvalChanges,
  mergeApprovalChanges,
  newApprovalChanges,
  parseApprovalChanges,
  parseApprovalLock,
  totalQuantity,
  type ApprovalChange,
  type ApprovalLock,
  type ApprovalLockProof,
} from "@/lib/approval-lock";
import { itemTitleFromSpecs } from "@/lib/notification-messages";
import {
  buildRespondOrderRows,
  respondCustomerNote,
  skusForRespond,
  type RespondFinalPdf,
} from "@/lib/respond-order";
import { orderMetaChips } from "@/lib/respond-page";
import type { RespondLayerPreview } from "@/lib/approval-layer-preview-paths";
import type { SkuItem } from "@/lib/skus";

type Admin = ReturnType<typeof createAdminClient>;

export type ApprovalEdit = {
  specs?: Record<string, unknown>;
  fieldValues?: { customFieldId: string; value: unknown }[];
};

/** The order's specs and proof pictures as the customer page shows them now. */
export async function buildApprovalLock(
  admin: Admin,
  orderId: string,
  opts: {
    withProof?: boolean;
    /** An edit that isn't saved yet. */
    edit?: ApprovalEdit;
  } = {}
): Promise<ApprovalLock | null> {
  const [{ data: order }, { data: values }] = await Promise.all([
    admin
      .from("orders")
      .select("id, title, description, specs")
      .eq("id", orderId)
      .maybeSingle(),
    admin
      .from("custom_field_values")
      .select("value, custom_fields(name)")
      .eq("order_id", orderId),
  ]);
  if (!order) return null;

  const fields: Record<string, unknown> = {};
  for (const row of values ?? []) {
    const cf = row.custom_fields as { name?: string } | { name?: string }[] | null;
    const name = Array.isArray(cf) ? cf[0]?.name : cf?.name;
    if (name) fields[name] = row.value;
  }
  const edited = opts.edit?.fieldValues ?? [];
  if (edited.length > 0) {
    const { data: names } = await admin
      .from("custom_fields")
      .select("id, name")
      .in("id", edited.map((v) => v.customFieldId));
    const nameById = new Map((names ?? []).map((f) => [f.id, f.name as string]));
    for (const v of edited) {
      const name = nameById.get(v.customFieldId);
      if (name) fields[name] = v.value;
    }
  }
  const specs = (opts.edit?.specs ?? order.specs ?? {}) as Record<string, unknown>;
  const description = (order.description as string | null) ?? null;
  const product = fields["Product"] ?? fields["product"];
  const productLabel = product ? String(product) : "order";

  let skus: SkuItem[] = skusForRespond(specs);
  const quantity = totalQuantity(skus);
  let proof: ApprovalLockProof | null = null;
  if (opts.withProof !== false) {
    const { expandRespondPreviewIndex, loadRespondPreviewIndex } = await import(
      "@/lib/approval-layer-previews"
    );
    const { alignSkusToPdfPages } = await import("@/lib/shared-pdf-pages");
    const index = await loadRespondPreviewIndex(orderId);
    if (index) {
      proof = expandRespondPreviewIndex(index, skus);
      skus = alignSkusToPdfPages(skus, proof.pages?.length ?? 0);
    }
  }

  return {
    v: 1,
    lockedAt: new Date().toISOString(),
    rows: buildRespondOrderRows(description, fields, specs),
    quantity,
    skus,
    customerNote: respondCustomerNote(description, specs),
    metaChips: orderMetaChips(fields, specs),
    itemTitle: itemTitleFromSpecs(specs, productLabel, String(order.title ?? "")),
    productLabel,
    proof,
  };
}

/** Best-effort: a failed save must never block the customer's decision. */
export async function saveApprovalLock(
  admin: Admin,
  notificationId: string,
  lock: ApprovalLock
): Promise<void> {
  const { error } = await admin
    .from("job_notifications")
    .update({ approval_lock: lock })
    .eq("id", notificationId);
  if (error) console.error("[approval-lock] save failed:", error.message);
}

/** The locked round, or null when it isn't decided or predates the lock. */
export async function loadApprovalLock(
  admin: Admin,
  by: { id: string } | { token: string }
): Promise<ApprovalLock | null> {
  const query = admin
    .from("job_notifications")
    .select("approval_lock")
    .eq("type", "customer_approval")
    .eq("status", "responded");
  const { data, error } = await ("id" in by
    ? query.eq("id", by.id)
    : query.eq("token", by.token)
  ).maybeSingle();
  if (error) {
    console.error("[approval-lock] load failed:", error.message);
    return null;
  }
  return parseApprovalLock(
    (data as { approval_lock?: unknown } | null)?.approval_lock
  );
}

/**
 * What an edit does to a job the customer already approved. Null when the
 * latest round isn't an approval (nothing approved, or already sent again).
 */
export async function approvedJobEdit(
  admin: Admin,
  orderId: string,
  edit: ApprovalEdit
): Promise<{ changes: ApprovalChange[]; added: ApprovalChange[] } | null> {
  const { data: round } = await admin
    .from("job_notifications")
    .select("id, status, customer_response")
    .eq("order_id", orderId)
    .eq("type", "customer_approval")
    .neq("status", "expired")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (round?.status !== "responded" || round.customer_response !== "approved") {
    return null;
  }
  const [lock, before, after, { data: order }] = await Promise.all([
    loadApprovalLock(admin, { id: round.id as string }),
    buildApprovalLock(admin, orderId, { withProof: false }),
    buildApprovalLock(admin, orderId, { withProof: false, edit }),
    admin.from("orders").select("specs").eq("id", orderId).maybeSingle(),
  ]);
  if (!before || !after) return null;
  if (lock) {
    const changes = approvalChanges(lock, after);
    return { changes, added: newApprovalChanges(approvalChanges(lock, before), changes) };
  }
  const known = parseApprovalChanges(
    (order?.specs as Record<string, unknown> | null)?.approval_changed
  );
  const changes = mergeApprovalChanges(known, approvalChanges(before, after));
  return { changes, added: newApprovalChanges(known, changes) };
}

/** Keep the card's "changed, not approved" mark true after a save or approval. */
export async function syncApprovalChanged(
  admin: Admin,
  orderId: string,
  /** The customer (or staff for them) just approved the card as it is. */
  approvedNow = false
): Promise<void> {
  try {
    const state = approvedNow
      ? { changes: [] as ApprovalChange[] }
      : await approvedJobEdit(admin, orderId, {});
    if (!state) return;
    const { data: order } = await admin
      .from("orders")
      .select("specs")
      .eq("id", orderId)
      .maybeSingle();
    if (!order) return;
    const specs = (order.specs ?? {}) as Record<string, unknown>;
    const known = parseApprovalChanges(specs.approval_changed);
    if (JSON.stringify(known) === JSON.stringify(state.changes)) return;
    await admin
      .from("orders")
      .update({ specs: withApprovalChanged(specs, state.changes) })
      .eq("id", orderId);
  } catch (err) {
    console.error("[approval-lock] mark failed:", err);
  }
}

export function withApprovalChanged(
  specs: Record<string, unknown>,
  changes: ApprovalChange[]
): Record<string, unknown> {
  const { approval_changed: _old, ...rest } = specs;
  return changes.length > 0 ? { ...rest, approval_changed: changes } : rest;
}

export async function lockedProofPack(lock: ApprovalLock): Promise<{
  skus: SkuItem[];
  finalPdfs: Record<string, RespondFinalPdf>;
  layerPreviews: Record<string, RespondLayerPreview>;
}> {
  if (!lock.proof) return { skus: lock.skus, finalPdfs: {}, layerPreviews: {} };
  const { respondProofFromIndex } = await import("@/lib/approval-layer-previews");
  return { skus: lock.skus, ...respondProofFromIndex(lock.proof) };
}
