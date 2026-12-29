import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getTenantContext } from "@/lib/auth";
import { logActivity } from "@/lib/automation";
import {
  approvedJobEdit,
  withApprovalChanged,
} from "@/lib/approval-lock-server";
import { parseApprovalChanges, type ApprovalChange } from "@/lib/approval-lock";
import { createAdminClient } from "@/lib/supabase/admin";
import { guardNoteHistoryPatch } from "@/lib/note-history";
import { canManageNoteFlags, type NoteThread } from "@/lib/note-visibility";
import { ORDER_QTY_FIELD_ALIASES } from "@/lib/constants";
import { isAccountManagerOwner } from "@/lib/order-owners";
import { linkCustomerFromOrderFields } from "@/lib/customers";
import { normalizeSkus, prepareSkusForSave, validateSkus, describeSkuActivityChanges } from "@/lib/skus";
import {
  buildStaffDueSpecs,
  mergeDueSpecsIntoOrderSpecs,
  readOrderDueSpecs,
  type DueDateMode,
} from "@/lib/due-date";
import { validateDueDate, validateOrderQtyFromPayload } from "@/lib/order-form";
import { pruneOrphanedSkuAssets } from "@/lib/sku-assets";
import {
  attachSignedUrlsToSkuImages,
  listSkuImagesForOrder,
  mergeSkuImagesWithAssets,
  pruneOrphanedSkuImages,
} from "@/lib/sku-images";
import { withCanonicalDesignerName } from "@/lib/order-designer";
import {
  appendDesignerQueuePos,
  resequenceDesignerQueue,
} from "@/lib/designer-queue.server";
import { preserveDesignTaskUrl } from "@/lib/design-task";
import { preserveCardImage } from "@/lib/card-image";
import { applyStaffSkuEdit } from "@/lib/sku-resync";
import { applyStaffDueEdit, preserveDueSyncKeys } from "@/lib/due-resync";
import { applyStaffRollEdit, describeRollActivityChanges } from "@/lib/roll-options";
import { SKU_TEXT_SPEC_KEY, sanitizeSkuText } from "@/lib/sku-paste";
import { preserveFinishedCustomerSms } from "@/lib/net-terms-fulfill";
import { preservePriorityScore } from "@/lib/order-priority-score";
import { loadOrderWithRelations } from "@/lib/orders/load-with-relations";
import {
  canEditOrderDetails,
  canEditOrderTitle,
  isManualCreatedOrder,
  orderPatchRequiresFormEdit,
} from "@/lib/permissions";
import {
  filterValidCustomFieldValues,
  staleCustomFieldsMessage,
} from "@/lib/custom-field-values.server";
import {
  loadOrderFieldValueMap,
  sendTagNotifications,
} from "@/lib/tag-notifications";
import type {
  Asset,
  CustomField,
  OrderWithRelations,
  ShippingRequest,
  Tag,
} from "@/lib/types";
import {
  notifyDesignerAssigned,
  notifyDesignerOfSalesNote,
  notifyMentionedInNotes,
} from "@/lib/user-notifications";

const ORDER_QTY_NAME_SET = new Set(
  ORDER_QTY_FIELD_ALIASES.map((n) => n.toLowerCase())
);

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** True when every payload field matches the stored snapshot (typical no-op save). */
function payloadCustomFieldsUnchanged(
  next: Array<{ customFieldId: string; value: unknown }>,
  previous: Array<{ custom_field_id: string; value: unknown }> | undefined
): boolean {
  const oldValById = new Map(
    (previous ?? []).map((v) => [v.custom_field_id, v.value])
  );
  return next.every((row) =>
    sameJson(oldValById.get(row.customFieldId) ?? null, row.value ?? null)
  );
}

/** Stable id set — do not use normalizeSkus (it mints ids for blank rows). */
function skuIdFingerprint(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((row) => {
      if (!row || typeof row !== "object") return "";
      const id = (row as { id?: unknown }).id;
      return typeof id === "string" ? id.trim() : "";
    })
    .filter(Boolean)
    .sort()
    .join("\0");
}

type AppSupabase = Awaited<ReturnType<typeof createClient>>;

async function recordSaveActivity(
  supabase: AppSupabase,
  params: {
    tenantId: string;
    userId: string;
    orderId: string;
    updates: Record<string, unknown>;
    existingOrder: Record<string, unknown>;
    customFieldValues?: Array<{ customFieldId: string; value: unknown }>;
    /** Snapshot taken before upsert — required so diffs see prior values. */
    previousCustomFieldValues?: Array<{
      custom_field_id: string;
      value: unknown;
    }>;
  }
): Promise<void> {
  const {
    tenantId,
    userId,
    orderId,
    updates,
    existingOrder,
    customFieldValues,
    previousCustomFieldValues,
  } = params;

  // Tag name lookup (only when tag changed)
  let oldTagName: string | null = null;
  let newTagName: string | null = null;
  if (
    updates.tag_id !== undefined &&
    updates.tag_id !== existingOrder.tag_id
  ) {
    const tagIdsToFetch = [
      existingOrder.tag_id as string | null,
      updates.tag_id as string | null,
    ].filter((tid): tid is string => !!tid);
    if (tagIdsToFetch.length > 0) {
      const { data: tagRows } = await supabase
        .from("tags")
        .select("id, name")
        .in("id", tagIdsToFetch);
      const tagMap = new Map(
        ((tagRows ?? []) as { id: string; name: string }[]).map((t) => [
          t.id,
          t.name,
        ])
      );
      oldTagName = existingOrder.tag_id
        ? (tagMap.get(existingOrder.tag_id as string) ?? null)
        : null;
      newTagName = updates.tag_id
        ? (tagMap.get(updates.tag_id as string) ?? null)
        : null;
    }
  }

  // Build a human-readable change list for the activity log.
  type ChangeEntry = { field: string; from?: unknown; to?: unknown };
  const changes: ChangeEntry[] = [];
  const existing = existingOrder as Record<string, unknown> & {
    specs?: Record<string, unknown>;
  };

  if (updates.title !== undefined && updates.title !== existing.title)
    changes.push({
      field: "Order number",
      from: existing.title,
      to: updates.title,
    });
  if (updates.priority !== undefined && updates.priority !== existing.priority)
    changes.push({
      field: "Priority",
      from: existing.priority,
      to: updates.priority,
    });
  if (
    updates.due_date !== undefined &&
    (updates.due_date ?? null) !== (existing.due_date ?? null)
  )
    changes.push({
      field: "Due date",
      from: existing.due_date ?? null,
      to: updates.due_date ?? null,
    });
  if (
    updates.description !== undefined &&
    (updates.description ?? "") !== (existing.description ?? "")
  )
    changes.push({
      field: "Description updated",
      from: existing.description ?? "",
      to: updates.description ?? "",
    });
  if (
    updates.created_by !== undefined &&
    updates.created_by !== existing.created_by
  )
    changes.push({ field: "Owner changed" });
  if (updates.tag_id !== undefined && updates.tag_id !== existing.tag_id)
    changes.push({ field: "Tag", from: oldTagName, to: newTagName });
  if (updates.press !== undefined && updates.press !== existing.press)
    changes.push({
      field: "Press",
      from: existing.press ?? null,
      to: updates.press ?? null,
    });
  if (
    updates.production_stage !== undefined &&
    updates.production_stage !== existing.production_stage
  )
    changes.push({
      field: "Production stage",
      from: existing.production_stage ?? null,
      to: updates.production_stage ?? null,
    });

  if (updates.specs !== undefined) {
    const oldSpecs = (existing.specs ?? {}) as Record<string, unknown>;
    const newSpecs = (updates.specs ?? {}) as Record<string, unknown>;
    const oldDesigner = (oldSpecs.designer_name as string | undefined) ?? null;
    const newDesigner = (newSpecs.designer_name as string | undefined) ?? null;
    if ((newSpecs.designer_id ?? null) !== (oldSpecs.designer_id ?? null))
      changes.push({ field: "Designer", from: oldDesigner, to: newDesigner });

    const oldDesignTask = (oldSpecs.design_task as string | undefined) ?? "";
    const newDesignTask = (newSpecs.design_task as string | undefined) ?? "";
    if (newDesignTask !== oldDesignTask)
      changes.push({ field: "Design task updated" });

    const oldSkus = Array.isArray(oldSpecs.skus) ? oldSpecs.skus : [];
    const newSkus = Array.isArray(newSpecs.skus) ? newSpecs.skus : [];
    const skuChanges = describeSkuActivityChanges(oldSkus, newSkus);
    if (skuChanges.length > 0) {
      changes.push(...skuChanges);
    }

    changes.push(
      ...describeRollActivityChanges(
        oldSpecs.spec_selections,
        newSpecs.spec_selections
      )
    );

    const oldSkuText =
      typeof oldSpecs.skus_text === "string" ? oldSpecs.skus_text : "";
    const newSkuText =
      typeof newSpecs.skus_text === "string" ? newSpecs.skus_text : "";
    if (oldSkuText !== newSkuText) {
      const clip = (t: string) =>
        t.length > 160 ? `${t.slice(0, 157)}...` : t;
      changes.push({
        field: "SKU list text",
        from: oldSkuText ? clip(oldSkuText) : "(empty)",
        to: newSkuText ? clip(newSkuText) : "(empty)",
      });
    }
  }

  if (customFieldValues && customFieldValues.length > 0) {
    const cfIds = customFieldValues.map((v) => v.customFieldId);
    const { data: cfDefs } = await supabase
      .from("custom_fields")
      .select("id, name")
      .in("id", cfIds);
    const nameById = new Map(
      ((cfDefs ?? []) as { id: string; name: string }[]).map((f) => [
        f.id,
        f.name,
      ])
    );
    const oldValById = new Map(
      (previousCustomFieldValues ?? []).map((v) => [
        v.custom_field_id,
        v.value,
      ])
    );
    const SKIP_CF = new Set(["customer name", "customer contact"]);
    const qtyAlreadyLogged = changes.some((c) => c.field === "Qty");
    for (const cfv of customFieldValues) {
      const name = nameById.get(cfv.customFieldId) ?? "";
      if (!name || SKIP_CF.has(name.toLowerCase())) continue;
      const isQtyField = ORDER_QTY_NAME_SET.has(name.toLowerCase());
      if (isQtyField && qtyAlreadyLogged) continue;
      const oldVal = oldValById.get(cfv.customFieldId) ?? null;
      const newVal = cfv.value ?? null;
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        const fieldLabel = isQtyField ? "Qty" : name;
        if (typeof newVal === "boolean")
          changes.push({ field: fieldLabel, to: newVal ? "Yes" : "No" });
        else if (oldVal !== null && oldVal !== "")
          changes.push({ field: fieldLabel, from: oldVal, to: newVal });
        else changes.push({ field: fieldLabel, to: newVal });
      }
    }
  }

  if (changes.length === 0) return;

  await logActivity(supabase, {
    tenantId,
    orderId,
    actor: userId,
    action: "updated",
    metadata: { changes },
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = await createClient();
  const tenantId = ctx.tenant.id;

  // Core detail only — activity / notifications / approvals load via /timeline.
  // Order + related rows run in parallel (id/tenant known from params/context).
  const [
    order,
    assetsResult,
    valuesResult,
    shippingResult,
    skuImagesSigned,
    notificationTypesResult,
  ] = await Promise.all([
    loadOrderWithRelations(supabase, id, tenantId),
    supabase
      .from("assets")
      .select("*")
      .eq("order_id", id)
      .order("created_at", { ascending: false }),
    supabase.from("custom_field_values").select("*").eq("order_id", id),
    supabase
      .from("shipping_requests")
      .select("*")
      .eq("order_id", id)
      .order("created_at", { ascending: false })
      .limit(1),
    // Chain signed-URL generation within the same parallel batch so it does
    // not block the response as an extra sequential round trip.
    listSkuImagesForOrder(supabase, id)
      .then((imgs) => attachSignedUrlsToSkuImages(supabase, imgs))
      .catch(() => []),
    supabase.from("job_notifications").select("type").eq("order_id", id),
  ]);

  if (!order) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const shippingRequest =
    shippingResult.error || !shippingResult.data?.[0]
      ? null
      : (shippingResult.data[0] as ShippingRequest);

  const assets = (assetsResult.data ?? []) as Asset[];

  const orderSkus = normalizeSkus(
    (order.specs as { skus?: unknown } | null)?.skus
  );
  const skuImages = mergeSkuImagesWithAssets(skuImagesSigned, assets, {
    soleSkuId: orderSkus.length === 1 ? orderSkus[0].id : null,
  });

  const notificationTypes = (notificationTypesResult.data ?? []) as {
    type: string;
  }[];
  const hasMissingInfo = notificationTypes.some((n) => n.type === "missing_info");
  const hasApproval = notificationTypes.some(
    (n) => n.type === "customer_approval"
  );

  return NextResponse.json({
    order,
    assets,
    skuImages,
    values: valuesResult.data ?? [],
    // Board already has field defs — avoid a redundant tenant-wide query.
    activity: [],
    approvals: [],
    missingInfo: [],
    approvalNotes: [],
    notifications: [],
    notes: [],
    shippingRequest,
    timelinePending: true,
    tabHints: { hasMissingInfo, hasApproval },
  });
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    title?: string;
    description?: string | null;
    internal_note?: string | null;
    priority?: string;
    ownerId?: string | null;
    dueDate?: string | null;
    dueDateMode?: DueDateMode | null;
    dueProcessingDays?: number | null;
    tagId?: string | null;
    specs?: Record<string, unknown>;
    customFieldValues?: { customFieldId: string; value: unknown }[];
    /** Which HP Indigo press this order runs on. null clears it. */
    press?: "6K" | "15K" | null;
    /** 5-step shop-floor status tag. null clears it (not started). */
    production_stage?:
      | "printing"
      | "lamination"
      | "uv"
      | "cutting"
      | "folding"
      | null;
    /** Staff confirmed changing specs the customer already approved. */
    confirmApprovedChange?: boolean;
  };

  const supabase = await createClient();
  const tenantId = ctx.tenant.id;

  const { data: existingOrder } = await supabase
    .from("orders")
    .select(
      "id, tenant_id, title, description, priority, due_date, specs, customer_id, created_by, tag_id, webhook_source, internal_note, press, production_stage"
    )
    .eq("id", id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!existingOrder) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const existingSpecs =
    ((existingOrder as { specs?: Record<string, unknown> }).specs ??
      {}) as Record<string, unknown>;

  if (
    orderPatchRequiresFormEdit(body, existingSpecs) &&
    !canEditOrderDetails(ctx.role, existingOrder)
  ) {
    return NextResponse.json(
      {
        error:
          "Only Admin, Sales (Account Manager), Pre-prod, and Designer can edit order details.",
      },
      { status: 403 }
    );
  }

  // CRM / webhook order numbers are immutable.
  if (
    body.title !== undefined &&
    String(body.title).trim() !== String(existingOrder.title ?? "").trim() &&
    !canEditOrderTitle(ctx.role, existingOrder)
  ) {
    return NextResponse.json(
      {
        error: isManualCreatedOrder(existingOrder)
          ? "You don’t have permission to change the order number."
          : "CRM / webhook order numbers can’t be changed.",
      },
      { status: 403 }
    );
  }

  const existingDue = readOrderDueSpecs(existingSpecs);
  const dueFieldsTouched =
    body.dueDate !== undefined ||
    body.dueDateMode !== undefined ||
    body.dueProcessingDays !== undefined;

  let staffDue: ReturnType<typeof buildStaffDueSpecs> | null = null;
  if (dueFieldsTouched) {
    const mode: DueDateMode =
      body.dueDateMode === "after_approval" ||
      body.dueDateMode === "fixed"
        ? body.dueDateMode
        : existingDue.due_date_mode === "after_approval"
          ? "after_approval"
          : "fixed";
    staffDue = buildStaffDueSpecs({
      mode,
      dueDate:
        body.dueDate !== undefined
          ? body.dueDate
          : (existingOrder as { due_date?: string | null }).due_date,
      processingDays:
        body.dueProcessingDays !== undefined
          ? body.dueProcessingDays
          : existingDue.due_processing_days,
      previousSpecs: existingSpecs,
    });
    if (mode === "fixed") {
      const dueDateError = validateDueDate(
        staffDue.dueDate,
        (existingOrder as { due_date?: string | null }).due_date
      );
      if (dueDateError) {
        return NextResponse.json({ error: dueDateError }, { status: 400 });
      }
    } else if (
      staffDue.specs.due_processing_days == null ||
      staffDue.specs.due_processing_days < 1
    ) {
      return NextResponse.json(
        { error: "Working days after approval must be at least 1." },
        { status: 400 }
      );
    }
  } else if (body.dueDate !== undefined) {
    const dueDateError = validateDueDate(
      body.dueDate,
      (existingOrder as { due_date?: string | null }).due_date
    );
    if (dueDateError) {
      return NextResponse.json({ error: dueDateError }, { status: 400 });
    }
  }

  // Notes are append-only for everyone except admins: a PATCH that drops or
  // rewrites existing entries (stale tab, hand-edited payload) keeps the stored
  // entries and only appends the new ones. Admin removals are allowed but
  // written to the activity log with the removed text.
  const notesAllowEdits = canManageNoteFlags(ctx.role);
  const removedNotes: {
    thread: NoteThread;
    author: string;
    date: string;
    text: string;
  }[] = [];
  const guardNotes = (
    thread: NoteThread,
    prevRaw: unknown,
    nextRaw: string | null | undefined
  ): string | null => {
    const out = guardNoteHistoryPatch(
      typeof prevRaw === "string" ? prevRaw : null,
      nextRaw,
      { allowEdits: notesAllowEdits }
    );
    for (const e of out.removed) {
      removedNotes.push({ thread, author: e.author, date: e.date, text: e.text });
    }
    return out.raw;
  };
  if (body.internal_note !== undefined) {
    body.internal_note = guardNotes(
      "internal",
      (existingOrder as { internal_note?: unknown }).internal_note,
      body.internal_note
    );
  }
  if (body.specs !== undefined) {
    if (typeof body.specs.production_notes === "string" || body.specs.production_notes === null) {
      body.specs = {
        ...body.specs,
        production_notes: guardNotes(
          "production",
          existingSpecs.production_notes,
          body.specs.production_notes as string | null
        ),
      };
    }
    if (typeof body.specs.designer_notes === "string" || body.specs.designer_notes === null) {
      body.specs = {
        ...body.specs,
        designer_notes: guardNotes(
          "designer",
          existingSpecs.designer_notes,
          body.specs.designer_notes as string | null
        ),
      };
    }
  }

  const updates: Record<string, unknown> = {};
  if (body.title !== undefined) updates.title = body.title;
  if (body.description !== undefined) updates.description = body.description;
  if (body.internal_note !== undefined) updates.internal_note = body.internal_note;
  if (body.priority !== undefined) updates.priority = body.priority;
  if (body.tagId !== undefined) updates.tag_id = body.tagId ?? null;
  if (body.press !== undefined) {
    if (body.press !== null && body.press !== "6K" && body.press !== "15K") {
      return NextResponse.json({ error: "Invalid press value" }, { status: 400 });
    }
    updates.press = body.press;
  }
  if (body.production_stage !== undefined) {
    const validStages = ["printing", "lamination", "uv", "cutting", "folding"];
    if (
      body.production_stage !== null &&
      !validStages.includes(body.production_stage)
    ) {
      return NextResponse.json(
        { error: "Invalid production stage value" },
        { status: 400 }
      );
    }
    updates.production_stage = body.production_stage;
  }
  if (body.ownerId !== undefined) {
    if (body.ownerId) {
      const ownerUnchanged =
        body.ownerId ===
        ((existingOrder as { created_by?: string | null }).created_by ?? null);
      if (!ownerUnchanged) {
        const valid = await isAccountManagerOwner(
          supabase,
          tenantId,
          body.ownerId
        );
        if (!valid) {
          return NextResponse.json(
            { error: "Owner must be an account manager or admin" },
            { status: 400 }
          );
        }
      }
      updates.created_by = body.ownerId;
    } else {
      updates.created_by = null;
    }
  }
  if (staffDue) {
    updates.due_date = staffDue.dueDate;
  } else if (body.dueDate !== undefined) {
    updates.due_date = body.dueDate || null;
  }
  if (body.specs !== undefined) {
    const rawSkus = body.specs.skus;
    let nextSpecs: Record<string, unknown>;
    if (rawSkus !== undefined) {
      const normalizedSkus = normalizeSkus(rawSkus);
      const skuError = validateSkus(normalizedSkus);
      if (skuError) {
        return NextResponse.json({ error: skuError }, { status: 400 });
      }
      nextSpecs = {
        ...existingSpecs,
        ...body.specs,
        skus: prepareSkusForSave(normalizedSkus),
      };
    } else {
      nextSpecs = { ...existingSpecs, ...body.specs };
    }
    updates.specs = staffDue
      ? mergeDueSpecsIntoOrderSpecs(nextSpecs, staffDue.specs)
      : nextSpecs;
    updates.specs = preservePriorityScore(
      existingSpecs,
      preserveFinishedCustomerSms(
        existingSpecs,
        preserveCardImage(
          existingSpecs,
          preserveDesignTaskUrl(
            existingSpecs,
            updates.specs as Record<string, unknown>
          )
        )
      )
    );
    // SKU sync keys are server-owned; stamp a staff SKU edit only when the
    // SKU rows/names/qty actually changed (CRM/website re-sync rule).
    updates.specs = applyStaffSkuEdit(
      existingSpecs,
      updates.specs as Record<string, unknown>,
      { userId: ctx.userId }
    );
    // Labels per roll: same staff-edit-wins-until-source-changes rule.
    updates.specs = applyStaffRollEdit(
      existingSpecs,
      updates.specs as Record<string, unknown>,
      { userId: ctx.userId }
    );
    // Raw free-form SKU list text (string, capped); empty → key removed.
    if (
      Object.prototype.hasOwnProperty.call(body.specs, SKU_TEXT_SPEC_KEY)
    ) {
      const specsOut = { ...(updates.specs as Record<string, unknown>) };
      const text = sanitizeSkuText(body.specs[SKU_TEXT_SPEC_KEY]);
      if (text) specsOut[SKU_TEXT_SPEC_KEY] = text;
      else delete specsOut[SKU_TEXT_SPEC_KEY];
      updates.specs = specsOut;
    }
  } else if (staffDue) {
    updates.specs = mergeDueSpecsIntoOrderSpecs(existingSpecs, staffDue.specs);
  }

  // Due-date re-sync bookkeeping is server-owned (lib/due-resync.ts): ignore
  // client values, then stamp a staff due-date edit so CRM / website re-syncs
  // never clear or replace it. Clearing the date removes the stamp.
  if (updates.specs !== undefined) {
    updates.specs = preserveDueSyncKeys(
      existingSpecs,
      updates.specs as Record<string, unknown>
    );
  }
  if (updates.due_date !== undefined) {
    const prevDue =
      typeof (existingOrder as { due_date?: string | null }).due_date === "string"
        ? String((existingOrder as { due_date?: string | null }).due_date).slice(0, 10)
        : null;
    const nextDue =
      typeof updates.due_date === "string" && updates.due_date
        ? String(updates.due_date).slice(0, 10)
        : null;
    if (prevDue !== nextDue) {
      updates.specs = applyStaffDueEdit(
        (updates.specs as Record<string, unknown> | undefined) ?? existingSpecs,
        nextDue,
        { userId: ctx.userId }
      );
    }
  }

  let designerChangedFrom: string | null = null;
  if (updates.specs && typeof updates.specs === "object") {
    const nextSpecs = updates.specs as Record<string, unknown>;
    const prevDesigner =
      (existingSpecs.designer_id as string | null | undefined) ?? null;
    const nextDesigner =
      (nextSpecs.designer_id as string | null | undefined) ?? null;
    if (prevDesigner !== nextDesigner) {
      updates.specs = await withCanonicalDesignerName(supabase, nextSpecs);
      // (Re)assigned → real slot at the END of the new designer's queue.
      if (nextDesigner) {
        const queuePos = await appendDesignerQueuePos(
          supabase,
          tenantId,
          nextDesigner
        );
        if (queuePos != null) {
          updates.specs = {
            ...(updates.specs as Record<string, unknown>),
            designer_queue_pos: queuePos,
          };
        }
      }
      designerChangedFrom = prevDesigner;
    }
  }

  // The customer already approved these specs: changing them needs a clear yes.
  let approvedChangesAdded: ApprovalChange[] = [];
  if (updates.specs !== undefined || body.customFieldValues?.length) {
    const nextSpecs = (updates.specs as Record<string, unknown> | undefined) ?? existingSpecs;
    let edit: Awaited<ReturnType<typeof approvedJobEdit>> = null;
    try {
      edit = await approvedJobEdit(createAdminClient(), id, {
        specs: nextSpecs,
        fieldValues: body.customFieldValues,
      });
    } catch (err) {
      console.error("[approval-lock] edit check failed:", err);
    }
    if (edit && edit.added.length > 0 && body.confirmApprovedChange !== true) {
      return NextResponse.json(
        {
          code: "customer_approved",
          changes: edit.added,
          error:
            "The customer already approved this job. Open the card and confirm the change.",
        },
        { status: 409 }
      );
    }
    if (edit) {
      approvedChangesAdded = edit.added;
      if (edit.changes.length > 0 || existingSpecs.approval_changed || nextSpecs.approval_changed) {
        updates.specs = withApprovalChanged(nextSpecs, edit.changes);
      }
    } else if (updates.specs !== undefined) {
      // A card left open must not bring back or drop the mark.
      updates.specs = withApprovalChanged(
        nextSpecs,
        parseApprovalChanges(existingSpecs.approval_changed)
      );
    }
  }

  let previousCustomFieldValues:
    | Array<{ custom_field_id: string; value: unknown }>
    | undefined;

  if (body.customFieldValues && body.customFieldValues.length > 0) {
    const cfIds = [
      ...new Set(body.customFieldValues.map((v) => v.customFieldId)),
    ];
    const orFilter = ORDER_QTY_FIELD_ALIASES.map(
      (n) => `name.ilike."${n}"`
    ).join(",");

    const [validResult, oldCfvResult, orderQtyFieldsResult] = await Promise.all(
      [
        filterValidCustomFieldValues(
          supabase,
          tenantId,
          body.customFieldValues
        ),
        supabase
          .from("custom_field_values")
          .select("custom_field_id, value")
          .eq("order_id", id)
          .in("custom_field_id", cfIds),
        supabase
          .from("custom_fields")
          .select("id")
          .eq("tenant_id", tenantId)
          .or(orFilter)
          .limit(1),
      ]
    );

    const { valid, invalidIds } = validResult;
    if (invalidIds.length > 0) {
      return NextResponse.json(
        { error: staleCustomFieldsMessage(invalidIds) },
        { status: 400 }
      );
    }

    previousCustomFieldValues = (oldCfvResult.data ?? []) as Array<{
      custom_field_id: string;
      value: unknown;
    }>;

    const firstQty = (orderQtyFieldsResult.data ?? [])[0] as
      | { id?: string }
      | undefined;
    const orderQtyFieldId =
      firstQty && typeof firstQty.id === "string" ? firstQty.id : undefined;
    const skusForQty =
      body.specs?.skus !== undefined
        ? normalizeSkus(body.specs.skus)
        : normalizeSkus(
            (existingOrder as { specs?: { skus?: unknown } }).specs?.skus
          );
    const orderQtyError = validateOrderQtyFromPayload(
      orderQtyFieldId,
      body.customFieldValues,
      skusForQty
    );
    if (orderQtyError) {
      return NextResponse.json({ error: orderQtyError }, { status: 400 });
    }

    const fieldsUnchanged = payloadCustomFieldsUnchanged(
      valid,
      previousCustomFieldValues
    );
    const existingCustomerId =
      (existingOrder as { customer_id?: string | null }).customer_id ?? null;

    // Customer lookup (email/phone/id) is several round-trips — skip when
    // the order is already linked and name/contact did not change.
    if (!fieldsUnchanged || !existingCustomerId) {
      try {
        const customerId = await linkCustomerFromOrderFields(
          supabase,
          ctx.tenant.id,
          valid,
          existingCustomerId,
          id
        );
        if (customerId) updates.customer_id = customerId;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to save customer";
        return NextResponse.json({ error: message }, { status: 400 });
      }
    }

    if (!fieldsUnchanged) {
      const rows = valid.map((v) => ({
        order_id: id,
        custom_field_id: v.customFieldId,
        value: v.value,
      }));
      const { error } = await supabase
        .from("custom_field_values")
        .upsert(rows, { onConflict: "order_id,custom_field_id" });
      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
    }
  }

  if (Object.keys(updates).length > 0) {
    const { error } = await supabase
      .from("orders")
      .update(updates)
      .eq("id", id)
      .eq("tenant_id", tenantId);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
  }

  // Notification center: tell the new designer a job was assigned to them.
  {
    const nextDesigner =
      updates.specs && typeof updates.specs === "object"
        ? ((updates.specs as Record<string, unknown>).designer_id as string | null | undefined)
        : undefined;
    const prevDesigner = (existingSpecs.designer_id as string | null | undefined) ?? null;
    if (typeof nextDesigner === "string" && nextDesigner && nextDesigner !== prevDesigner) {
      void notifyDesignerAssigned({
        client: supabase,
        tenantId,
        orderId: id,
        orderTitle: String(
          (updates.title as string | undefined) ?? existingOrder.title ?? "order"
        ),
        designerId: nextDesigner,
        actorId: ctx.userId,
        actorName: ctx.fullName?.trim() || ctx.email || null,
      }).catch((err) => console.error("[user-notifications]", err));
    }
  }

  // Card left its previous designer's queue → close the gap in their numbers.
  if (designerChangedFrom) {
    await resequenceDesignerQueue(supabase, tenantId, designerChangedFrom).catch(
      (err: unknown) =>
        console.warn("[orders PATCH] resequence previous designer failed:", err)
    );
  }

  if (updates.specs && Array.isArray((updates.specs as { skus?: unknown }).skus)) {
    const savedSkus = (updates.specs as { skus: ReturnType<typeof prepareSkusForSave> })
      .skus;
    const skuSetChanged =
      skuIdFingerprint(existingSpecs.skus) !== skuIdFingerprint(savedSkus);
    if (skuSetChanged) {
      await Promise.all([
        pruneOrphanedSkuAssets(supabase, id, savedSkus),
        pruneOrphanedSkuImages(supabase, id, savedSkus).catch(() => {
          // order_sku_images table may not exist yet
        }),
      ]);
    }
  }

  if (updates.specs && typeof updates.specs === "object") {
    void notifyDesignerOfSalesNote({
      client: supabase,
      tenantId,
      orderId: id,
      orderTitle: String(
        (updates.title as string | undefined) ?? existingOrder.title ?? "order"
      ),
      actorId: ctx.userId,
      actorName: ctx.fullName?.trim() || ctx.email || "Sales",
      actorRole: ctx.role,
      previousSpecs: existingSpecs,
      nextSpecs: updates.specs as Record<string, unknown>,
    }).catch((err) => console.error("[user-notifications]", err));
  }

  const nextSpecsForMentions =
    updates.specs && typeof updates.specs === "object"
      ? (updates.specs as Record<string, unknown>)
      : existingSpecs;
  const nextInternalForMentions =
    updates.internal_note !== undefined
      ? (updates.internal_note as string | null)
      : ((existingOrder as { internal_note?: string | null }).internal_note ??
        null);
  // Fire-and-forget — do not await; mention notifications are non-critical
  void notifyMentionedInNotes({
    client: supabase,
    tenantId,
    orderId: id,
    orderTitle: String(
      (updates.title as string | undefined) ?? existingOrder.title ?? "order"
    ),
    actorId: ctx.userId,
    actorName: ctx.fullName?.trim() || ctx.email || "Someone",
    previousInternalNote:
      (existingOrder as { internal_note?: string | null }).internal_note ??
      null,
    nextInternalNote: nextInternalForMentions,
    previousSpecs: existingSpecs,
    nextSpecs: nextSpecsForMentions,
  }).catch((err) => console.error("[user-notifications]", err));

  // Fire-and-forget — do not await; client doesn't need activity log data
  void recordSaveActivity(supabase, {
    tenantId,
    userId: ctx.userId,
    orderId: id,
    updates: updates as Record<string, unknown>,
    existingOrder: existingOrder as Record<string, unknown>,
    customFieldValues: body.customFieldValues,
    previousCustomFieldValues,
  }).catch((err) => console.error("[activity-log]", err));

  if (approvedChangesAdded.length > 0) {
    void logActivity(supabase, {
      tenantId,
      orderId: id,
      actor: ctx.userId,
      action: "changed_after_approval",
      metadata: { changes: approvedChangesAdded },
    }).catch((err) => console.error("[activity-log]", err));
  }

  if (removedNotes.length > 0) {
    // Admin removed/edited existing note entries — keep the old text on record.
    void logActivity(supabase, {
      tenantId,
      orderId: id,
      actor: ctx.userId,
      action: "note_entries_removed",
      metadata: {
        entries: removedNotes.map((n) => ({
          ...n,
          text: n.text.length > 500 ? `${n.text.slice(0, 497)}...` : n.text,
        })),
      },
    }).catch((err) => console.error("[activity-log]", err));
  }

  // Build a minimal order object from what we already have in memory.
  // The client only reads `error` and `tagNotifyWarning` — it does NOT
  // use the returned `order` in the normal save path (see card-detail-modal.tsx).
  // Optional `?reload=true` keeps a fully-joined order for rare callers.
  const url = new URL(request.url);
  const forceReload = url.searchParams.get("reload") === "true";
  const order = forceReload
    ? await loadOrderWithRelations(supabase, id, tenantId)
    : ({
        ...(existingOrder as Record<string, unknown>),
        ...updates,
        id,
      } as OrderWithRelations);

  let tagNotifyWarning: string | null = null;
  // Fire when the order's tag is newly set or changed to a different tag.
  const previousTagId =
    (existingOrder as { tag_id?: string | null }).tag_id ?? null;
  const nextTagId =
    body.tagId !== undefined ? body.tagId || null : previousTagId;
  if (nextTagId && nextTagId !== previousTagId) {
    try {
      const { data: tagRow } = await supabase
        .from("tags")
        .select("*")
        .eq("id", nextTagId)
        .eq("tenant_id", tenantId)
        .maybeSingle();

      if (tagRow && (tagRow as Tag).notify_enabled && order) {
        // Fetch custom fields and field values in parallel — neither depends on the other.
        const [{ data: customFields }, fieldValues] = await Promise.all([
          supabase
            .from("custom_fields")
            .select("*")
            .eq("tenant_id", tenantId)
            .order("position", { ascending: true }),
          loadOrderFieldValueMap(supabase, id),
        ]);
        const result = await sendTagNotifications({
          client: supabase,
          tenantId,
          orderId: id,
          tag: tagRow as Tag,
          order: order as OrderWithRelations,
          customFields: (customFields ?? []) as CustomField[],
          fieldValues,
        });

        if (result.warnings.length > 0) {
          tagNotifyWarning = result.warnings.join(" ");
        }
      }
    } catch (err) {
      console.error("[tag-notify]", err);
      tagNotifyWarning =
        err instanceof Error
          ? err.message
          : "Tag notification failed.";
    }
  }

  return NextResponse.json({
    order,
    ...(tagNotifyWarning ? { tagNotifyWarning } : {}),
  });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admins only" }, { status: 403 });
  }

  const supabase = await createClient();
  const tenantId = ctx.tenant.id;

  const { data: existingOrder } = await supabase
    .from("orders")
    .select("id, removed_at")
    .eq("id", id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!existingOrder) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (existingOrder.removed_at) {
    return NextResponse.json({ error: "Order is already removed" }, { status: 400 });
  }

  const removedAt = new Date().toISOString();
  const { error } = await supabase
    .from("orders")
    .update({
      removed_at: removedAt,
      removed_by: ctx.userId,
    })
    .eq("id", id)
    .eq("tenant_id", tenantId);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }

  await logActivity(supabase, {
    tenantId: ctx.tenant.id,
    orderId: id,
    actor: ctx.userId,
    action: "removed",
  });

  return NextResponse.json({ ok: true, removedAt });
}
