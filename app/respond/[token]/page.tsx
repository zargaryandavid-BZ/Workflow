import { Suspense } from "react";
import {
  PortalFooterText,
  PoweredByFooter,
} from "@/components/portal/powered-by-footer";
import { Printer } from "lucide-react";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  RespondProof,
  RespondProofFallback,
} from "./respond-proof";
import {
  imagesBySkuId,
  buildRespondOrderRows,
  respondCustomerNote,
  skusForRespond,
  type RespondOrderAsset,
  type RespondOrderRow,
  type RespondSkuImage,
  type RespondFinalPdf,
} from "@/lib/respond-order";
import {
  fetchRespondOrderAssets,
  fetchRespondSkuImages,
} from "@/lib/respond-order-server";
import { OrderReview } from "@/components/respond/order-review";
import { SkuDecisionProvider } from "@/components/respond/sku-decision-context";
import { orderMetaChips, type UploadSlot } from "@/lib/respond-page";
import { itemTitleFromSpecs } from "@/lib/notification-messages";
import {
  formatReadyToShipGroupLabel,
  formatReadyToShipNotifyLabel,
  groupMembersReadyInColumn,
  listOrderGroupMembers,
  type GroupOrderMember,
} from "@/lib/ready-to-ship-group";
import {
  buildApprovalGroupItem,
  listApprovalSiblingMembers,
  loadOrderFields as loadMemberFields,
  loadSiblingApprovalSummaries,
} from "@/lib/approval-group-items";
import { siblingApprovalState } from "@/lib/approval-siblings";
import { ApprovalGroupView } from "@/app/respond/g/[token]/approval-group-view";
import { approvalSeenKey, totalQuantity } from "@/lib/approval-lock";
import { loadApprovalLock, lockedProofPack } from "@/lib/approval-lock-server";
import { RespondForm } from "./respond-form";
import {
  PORTAL_PRODUCT_NAME,
} from "@/lib/portal-branding";
import type {
  CustomerResponse,
  NotificationStatus,
  NotificationType,
  OrderSpecs,
} from "@/lib/types";
import type { SkuItem } from "@/lib/skus";
import {
  decisionsBySkuId,
  imageDecisionsByKey,
  parseSkuApprovalNote,
  skuApprovalDisplayLines,
} from "@/lib/sku-approval";

interface NotificationRow {
  notification_id: string;
  order_id: string;
  type: NotificationType;
  status: NotificationStatus;
  token_expires_at: string | null;
  staff_note: string | null;
  customer_note: string | null;
  customer_response: CustomerResponse | null;
  order_title: string;
  order_description: string | null;
  order_specs: OrderSpecs;
  order_fields: Record<string, unknown>;
  tenant_name: string;
  responded_at: string | null;
}

type RespondPart = {
  id: string;
  title: string;
  rows: RespondOrderRow[];
  skus: SkuItem[];
  assets: RespondOrderAsset[];
  skuImages: Record<string, RespondSkuImage[]>;
  finalPdfs: Record<string, RespondFinalPdf>;
  customerNote: string | null;
};

function productFromFields(fields: Record<string, unknown>): string {
  const product = fields["Product"] ?? fields["product"];
  return product ? String(product) : "order";
}

async function loadOrderFields(
  admin: ReturnType<typeof createAdminClient>,
  orderId: string
): Promise<Record<string, unknown>> {
  const { data } = await admin
    .from("custom_field_values")
    .select("value, custom_fields(name)")
    .eq("order_id", orderId);

  const fields: Record<string, unknown> = {};
  for (const row of data ?? []) {
    const cf = row.custom_fields as { name?: string } | { name?: string }[] | null;
    const name = Array.isArray(cf) ? cf[0]?.name : cf?.name;
    if (name) fields[name] = row.value;
  }
  return fields;
}

async function buildRespondParts(
  members: GroupOrderMember[],
  primary: NotificationRow
): Promise<RespondPart[]> {
  const admin = createAdminClient();
  const parts: RespondPart[] = [];

  for (const member of members) {
    const isPrimary = member.id === primary.order_id;
    const fields = isPrimary
      ? primary.order_fields ?? {}
      : await loadOrderFields(admin, member.id);
    const description = isPrimary
      ? primary.order_description
      : member.description;
    const specs = isPrimary
      ? (primary.order_specs ?? {})
      : (member.specs ?? {});

    let assets: RespondOrderAsset[] = [];
    let skuImages: Record<string, RespondSkuImage[]> = {};
    try {
      [assets, skuImages] = await Promise.all([
        fetchRespondOrderAssets(member.id),
        fetchRespondSkuImages(member.id),
      ]);
    } catch {
      // non-critical
    }

    let finalPdfs: RespondPart["finalPdfs"] = {};
    let partSkus = skusForRespond(specs as Record<string, unknown>);

    parts.push({
      id: member.id,
      title: member.title,
      rows: buildRespondOrderRows(description, fields, specs),
      skus: partSkus,
      assets,
      skuImages,
      finalPdfs,
      customerNote: respondCustomerNote(description, specs as Record<string, unknown>),
    });
  }

  return parts;
}

/**
 * For a customer_approval round, load the frozen file snapshot captured when it
 * was sent (job_notifications.approval_files). Returns them as review assets
 * whose id is `snap:<index>` (served by /api/notifications/asset), or null when
 * the round has no snapshot.
 */
async function loadFrozenApprovalAssets(
  notification: NotificationRow
): Promise<RespondOrderAsset[] | null> {
  if (notification.type !== "customer_approval") return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("job_notifications")
    .select("approval_files")
    .eq("id", notification.notification_id)
    .maybeSingle();
  const files = (data as { approval_files?: unknown } | null)?.approval_files;
  if (!Array.isArray(files) || files.length === 0) return null;
  return files.map((f, i) => {
    const file = f as { file_name?: string; mime_type?: string | null; sku_key?: string | null };
    return {
      id: `snap:${i}`,
      file_name: file.file_name ?? `File ${i + 1}`,
      mime_type: file.mime_type ?? null,
      sku_key: file.sku_key ?? null,
      size: null,
    };
  });
}

/**
 * Group layout for a single-card approval link when the card's order has
 * other line items. Returns null for single-line orders (page unchanged) or
 * on any lookup error (falls back to the single-card view).
 */
async function loadSiblingApprovalView(
  notification: NotificationRow,
  token: string
): Promise<React.ReactElement | null> {
  try {
    const admin = createAdminClient();
    const members = await listApprovalSiblingMembers(
      admin,
      notification.order_id
    );
    if (members.length < 2) return null;

    const fieldByOrderId = new Map<string, Record<string, unknown>>();
    await Promise.all(
      members.map(async (m) => {
        fieldByOrderId.set(
          m.id,
          m.id === notification.order_id
            ? notification.order_fields ?? {}
            : await loadMemberFields(admin, m.id)
        );
      })
    );

    const nowMs = Date.now();
    const summaries = await loadSiblingApprovalSummaries(
      admin,
      members,
      fieldByOrderId,
      nowMs
    );
    // This link's own card: if its latest round isn't usable (e.g. a newer
    // round expired), fall back to the round this token belongs to.
    const ownState = siblingApprovalState(
      {
        id: notification.notification_id,
        token,
        status: notification.status,
        customer_response: notification.customer_response,
        token_expires_at: notification.token_expires_at,
      },
      nowMs
    );
    const items = await Promise.all(
      summaries.map((summary) => {
        const member = members.find((m) => m.id === summary.orderId)!;
        const s =
          summary.orderId === notification.order_id &&
          summary.status === "pending" &&
          ownState.token
            ? {
                ...summary,
                status: ownState.status,
                notificationToken: ownState.token,
                staffNote: notification.staff_note,
                customerNote: notification.customer_note,
                customerResponse: notification.customer_response,
                notificationStatus: notification.status,
                notificationId: notification.notification_id,
              }
            : summary;
        return buildApprovalGroupItem(
          s,
          member,
          fieldByOrderId.get(member.id) ?? {}
        );
      })
    );

    return (
      <ApprovalGroupView
        groupLabel={formatReadyToShipGroupLabel(members)}
        tenantName={notification.tenant_name}
        items={items}
        initialItem={notification.order_id}
      />
    );
  } catch (err) {
    console.error("[respond] sibling approval view failed:", err);
    return null;
  }
}

function RespondCard({
  orderTitle,
  children,
  footer,
}: {
  orderTitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#f8fafc] px-4 py-8">
      <div className="mx-auto w-full max-w-[1600px] overflow-hidden rounded-xl border border-[#e2e8f0] bg-white shadow-sm">
        <div className="flex items-center justify-between bg-[#1d4ed8] px-4 py-3 text-white">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/20">
              <Printer className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold">{PORTAL_PRODUCT_NAME}</span>
          </div>
          {orderTitle ? (
            <span className="text-sm text-white/90">Order {orderTitle}</span>
          ) : null}
        </div>
        <div className="p-6">{children}</div>
        {footer ? (
          <div className="border-t border-slate-100 px-6 py-4 text-center text-xs text-slate-400">
            {footer}
          </div>
        ) : null}
      </div>
      {footer ? null : <PoweredByFooter />}
    </div>
  );
}

export default async function RespondPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const supabase = createAdminClient();
  const { data } = await supabase.rpc("get_notification_by_token", {
    p_token: token,
  });

  const notification = (data as NotificationRow[] | null)?.[0] ?? null;
  const footer = notification ? <PortalFooterText /> : null;

  if (!notification) {
    return (
      <RespondCard>
        <div className="text-center">
          <h1 className="text-lg font-semibold text-slate-800">
            Link not found
          </h1>
          <p className="mt-2 text-sm text-slate-500">
            This link is invalid or has already been used.
          </p>
        </div>
      </RespondCard>
    );
  }

  const expiredByDate =
    notification.token_expires_at != null &&
    new Date(notification.token_expires_at).getTime() < Date.now();
  const expired =
    notification.status === "expired" ||
    (expiredByDate && notification.status !== "responded");
  const alreadyDone = notification.status === "responded";

  // Resend / new round marks the previous token expired. Send the customer
  // to the live proof instead of a dead "Link expired" page.
  if (expired && !alreadyDone) {
    const { data: live } = await supabase
      .from("job_notifications")
      .select("token")
      .eq("order_id", notification.order_id)
      .eq("type", notification.type)
      .in("status", ["pending", "sent"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (live?.token && live.token !== token) {
      redirect(`/respond/${live.token}`);
    }
  }
  // Multi-item order: the single-card link shows every line item of the same
  // order (same sub-items layout as /respond/g/), defaulting to this card.
  // Siblings without a live approval request are listed as "Not ready yet".
  if (notification.type === "customer_approval" && !(expired && !alreadyDone)) {
    const siblingView = await loadSiblingApprovalView(notification, token);
    if (siblingView) return siblingView;
  }

  const orderFields = notification.order_fields ?? {};
  const productLabel = productFromFields(orderFields);
  const metaChips = orderMetaChips(orderFields, notification.order_specs ?? {});

  // This part's own line-item title (each card is its own item).
  const itemTitle = itemTitleFromSpecs(
    notification.order_specs ?? {},
    productLabel,
    notification.order_title
  );

  // Titled per-SKU upload targets for the missing-info reply page. Each SKU
  // becomes its own labeled upload slot so the file is tagged to that SKU;
  // with no SKUs (legacy) we fall back to a single item-titled slot.
  const notifSkus = skusForRespond(notification.order_specs ?? {});
  let approvalSkus = notifSkus;
  let uploadSlots: UploadSlot[] =
    notification.type === "missing_info"
      ? notifSkus.length > 0
        ? notifSkus.map((sku, index) => ({
            skuKey: sku.id,
            label:
              notifSkus.length === 1
                ? itemTitle
                : sku.name.trim()
                  ? `SKU ${index + 1} — ${sku.name.trim()}`
                  : `SKU ${index + 1}`,
          }))
        : [{ skuKey: null, label: itemTitle }]
      : [];

  // Multi-part order: one Missing Info page collects files for every part
  // that also has an open Missing Info request (one link instead of one per
  // line, Hayk 2026-11-08 item 36). Each extra slot uploads to that part.
  if (
    notification.type === "missing_info" &&
    notification.status !== "responded"
  ) {
    try {
      const admin = createAdminClient();
      const { data: primaryOrder } = await admin
        .from("orders")
        .select("id, title, tenant_id, column_id, description, specs")
        .eq("id", notification.order_id)
        .maybeSingle();
      const members = primaryOrder
        ? await listOrderGroupMembers(admin, primaryOrder.tenant_id as string, {
            id: primaryOrder.id as string,
            title: primaryOrder.title as string,
            column_id: primaryOrder.column_id as string | null,
            description: primaryOrder.description as string | null,
            specs: (primaryOrder.specs ?? {}) as Record<string, unknown>,
          })
        : [];
      const siblings = members.filter((m) => m.id !== notification.order_id);
      if (siblings.length > 0) {
        const nowIso = new Date().toISOString();
        const { data: openRows } = await admin
          .from("job_notifications")
          .select("order_id, token, created_at")
          .in(
            "order_id",
            siblings.map((m) => m.id)
          )
          .eq("type", "missing_info")
          .in("status", ["pending", "sent"])
          .gt("token_expires_at", nowIso)
          .order("created_at", { ascending: false });
        const tokenByOrder = new Map<string, string>();
        for (const row of (openRows ?? []) as {
          order_id: string;
          token: string;
        }[]) {
          if (!tokenByOrder.has(row.order_id)) {
            tokenByOrder.set(row.order_id, row.token);
          }
        }
        const extraSlots: UploadSlot[] = [];
        for (const member of siblings) {
          const siblingToken = tokenByOrder.get(member.id);
          if (!siblingToken) continue;
          const specs = (member.specs ?? {}) as OrderSpecs;
          const partTitle = itemTitleFromSpecs(specs, productLabel, member.title);
          const skus = skusForRespond(specs);
          if (skus.length === 0) {
            extraSlots.push({ skuKey: null, label: partTitle, token: siblingToken });
          } else {
            skus.forEach((sku, index) => {
              extraSlots.push({
                skuKey: sku.id,
                label:
                  skus.length === 1
                    ? partTitle
                    : `${partTitle} — SKU ${index + 1}${sku.name.trim() ? ` — ${sku.name.trim()}` : ""}`,
                token: siblingToken,
              });
            });
          }
        }
        if (extraSlots.length > 0) {
          uploadSlots = [
            ...uploadSlots.map((slot) =>
              slot.label === itemTitle || !slot.skuKey
                ? slot
                : { ...slot, label: `${itemTitle} — ${slot.label}` }
            ),
            ...extraSlots,
          ];
        }
      }
    } catch (err) {
      console.error("[respond] missing-info group slots failed:", err);
    }
  }

  let headerTitle = notification.order_title;
  let orderReview: React.ReactNode = null;
  let reviewAssets: RespondOrderAsset[] = [];
  let reviewSkuImages: Record<string, RespondSkuImage[]> = {};
  let approvalPdfPageBySku: Record<string, number> = {};
  let approvalSeen: string | undefined;

  if (notification.type === "ready_to_ship") {
    const admin = createAdminClient();
    const { data: primaryOrder } = await admin
      .from("orders")
      .select("id, title, tenant_id, column_id, description, specs")
      .eq("id", notification.order_id)
      .maybeSingle();

    const members = primaryOrder
      ? await listOrderGroupMembers(admin, primaryOrder.tenant_id as string, {
          id: primaryOrder.id as string,
          title: primaryOrder.title as string,
          column_id: primaryOrder.column_id as string | null,
          description: primaryOrder.description as string | null,
          specs: (primaryOrder.specs ?? {}) as Record<string, unknown>,
        })
      : [];

    const readyMembers = groupMembersReadyInColumn(
      members,
      (primaryOrder?.column_id as string | null) ?? null
    );
    // Grouped layout whenever this is a multi-part order. Review cards stay
    // limited to parts currently in Ready to Ship so unready siblings are
    // not shown as part of this shipment.
    if (members.length > 1) {
      headerTitle = formatReadyToShipNotifyLabel(
        members,
        (primaryOrder?.column_id as string | null) ?? null
      );
      const parts = await buildRespondParts(readyMembers, notification);
      orderReview = (
        <div className="space-y-4">
          {parts.map((part) => (
            <OrderReview
              key={part.id}
              token={token}
              heading={part.title}
              rows={part.rows}
              skus={part.skus}
              assets={part.assets}
              skuImages={part.skuImages}
              orderId={part.id}
              finalPdfs={part.finalPdfs}
              customerNote={part.customerNote}
            />
          ))}
        </div>
      );
    }
  }

  if (!orderReview) {
    const skus = skusForRespond(notification.order_specs ?? {});
    let assets: RespondOrderAsset[] = [];
    let skuImages: Record<string, RespondSkuImage[]> = {};
    let approvalProof:
      | {
          skus: typeof skus;
          finalPdfs: Record<string, RespondFinalPdf>;
          layerPreviews: Record<
            string,
            import("@/lib/approval-layer-preview-paths").RespondLayerPreview
          >;
        }
      | undefined;
    // Already decided: show what they decided on, not the card as it is now.
    const lock =
      alreadyDone && notification.type === "customer_approval"
        ? await loadApprovalLock(createAdminClient(), {
            id: notification.notification_id,
          })
        : null;
    if (lock) {
      approvalProof = await lockedProofPack(lock);
    } else if (notification.type === "customer_approval") {
      try {
        const { loadRespondCustomerProofForOrderId } = await import(
          "@/lib/approval-layer-previews"
        );
        const { approvalPdfPageBySku: pagesFromPdfs } = await import(
          "@/lib/approval-proof-source"
        );
        approvalProof = await loadRespondCustomerProofForOrderId(
          notification.order_id,
          skus
        );
        approvalPdfPageBySku = pagesFromPdfs(approvalProof.finalPdfs);
      } catch (err) {
        console.error("[respond] production PDF proof failed:", err);
      }
    } else {
      const frozen = await loadFrozenApprovalAssets(notification);
      if (frozen) {
        assets = frozen;
        try {
          skuImages = await fetchRespondSkuImages(notification.order_id);
        } catch {
          // non-critical
        }
      } else {
        try {
          [assets, skuImages] = await Promise.all([
            fetchRespondOrderAssets(notification.order_id),
            fetchRespondSkuImages(notification.order_id),
          ]);
        } catch {
          // non-critical; proceed without assets
        }
      }
    }
    orderReview = (
      <Suspense fallback={<RespondProofFallback />}>
        <RespondProof
          token={token}
          orderId={notification.order_id}
          description={notification.order_description}
          fields={orderFields}
          specs={notification.order_specs ?? {}}
          locked={lock}
          assets={assets}
          skuImages={skuImages}
          skipDrivePdf
          pdfProofOnly={notification.type === "customer_approval"}
          proof={approvalProof}
        />
      </Suspense>
    );
    if (notification.type === "customer_approval" && !alreadyDone) {
      approvalSeen = approvalSeenKey(
        {
          rows: buildRespondOrderRows(
            notification.order_description,
            orderFields,
            notification.order_specs ?? {}
          ),
          quantity: totalQuantity(skus),
        },
        Object.values(approvalProof?.layerPreviews ?? {})[0] ?? null
      );
    }
    reviewAssets = assets;
    reviewSkuImages = skuImages;
    approvalSkus = approvalProof?.skus ?? skus;
  }

  if (expired && !alreadyDone) {
    return (
      <RespondCard orderTitle={headerTitle} footer={footer}>
        <div className="text-center">
          <h1 className="text-lg font-semibold text-slate-800">Link expired</h1>
          <p className="mt-2 text-sm text-slate-500">
            This link has expired. Please contact us directly.
          </p>
        </div>
      </RespondCard>
    );
  }

  if (alreadyDone) {
    const response = notification.customer_response;
    const isApproved = response === "approved";
    const isRejected = response === "changes_requested";
    const customerNote = notification.customer_note?.trim() || null;
    const staffNote = notification.staff_note?.trim() || null;
    const parsedSku = parseSkuApprovalNote(customerNote);
    const skuDecisionById = decisionsBySkuId(
      approvalSkus,
      parsedSku.entries,
      parsedSku.imageEntries
    );
    const imageByKey = imageDecisionsByKey(
      approvalSkus,
      imagesBySkuId(approvalSkus, reviewAssets, reviewSkuImages),
      parsedSku.imageEntries
    );
    const displayLines = skuApprovalDisplayLines(parsedSku);
    const mixed =
      displayLines.some((e) => e.decision === "approved") &&
      displayLines.some((e) => e.decision === "rejected");

    const statusTitle = mixed
      ? "Partial approval"
      : isApproved
        ? "Approved"
        : isRejected
          ? "Not approved"
          : "Response received";
    const statusBody = mixed
      ? "We recorded which SKUs were approved and which need changes. Our team will be in touch shortly."
      : isApproved
        ? "Your approval has been recorded. Thank you!"
        : isRejected
          ? "Your feedback was received. Our team will be in touch shortly."
          : "We already received your response. Thank you!";

    const reviewWithSkuStatus =
      displayLines.length > 0 ? (
        <SkuDecisionProvider
          mode="result"
          byId={skuDecisionById}
          byImageKey={imageByKey}
        >
          {orderReview}
        </SkuDecisionProvider>
      ) : (
        orderReview
      );

    return (
      <RespondCard orderTitle={headerTitle} footer={footer}>
        <div className="space-y-5">
          <div
            className={
              isApproved
                ? "rounded-lg bg-emerald-50 p-4 text-center text-emerald-800"
                : isRejected
                  ? "rounded-lg bg-red-50 p-4 text-center text-red-800"
                  : "rounded-lg bg-slate-50 p-4 text-center text-slate-800"
            }
          >
            <h1 className="text-lg font-semibold">{statusTitle}</h1>
            <p className="mt-1 text-sm opacity-90">{statusBody}</p>
            {displayLines.length > 0 ? (
              <ul className="mt-3 space-y-1.5 text-left">
                {displayLines.map((entry) => (
                  <li
                    key={entry.key}
                    className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm ${
                      entry.decision === "approved"
                        ? "bg-white/80 text-emerald-900"
                        : "bg-white/80 text-red-900"
                    }`}
                  >
                    <span className="min-w-0 truncate font-medium">
                      {entry.label}
                    </span>
                    <span className="shrink-0 text-xs font-semibold uppercase tracking-wide">
                      {entry.decision === "approved"
                        ? "Approved"
                        : "Not approved"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {parsedSku.comment ? (
              <div className="mt-3 rounded-md bg-white/70 px-3 py-2 text-left">
                <p className="text-[10px] font-semibold uppercase tracking-wide opacity-70">
                  {isRejected ? "Reason for rejection" : "Your note"}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm">
                  &ldquo;{parsedSku.comment}&rdquo;
                </p>
              </div>
            ) : null}
          </div>

          {staffNote ? (
            <div className="rounded-r-lg border-l-[3px] border-[#1d4ed8] bg-[#f0f9ff] px-4 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#1d4ed8]">
                Note from our team
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
                {staffNote}
              </p>
            </div>
          ) : null}

          {reviewWithSkuStatus}
        </div>
      </RespondCard>
    );
  }

  return (
    <RespondCard orderTitle={headerTitle} footer={footer}>
      <RespondForm
        token={token}
        type={notification.type}
        productLabel={productLabel}
        orderNumber={headerTitle}
        itemTitle={itemTitle}
        uploadSlots={uploadSlots}
        staffNote={notification.staff_note}
        metaChips={metaChips}
        tenantName={notification.tenant_name}
        orderReview={orderReview}
        approvalSkus={
          notification.type === "customer_approval" ? approvalSkus : undefined
        }
        approvalAssets={
          notification.type === "customer_approval"
            ? reviewAssets.filter(
                (a) =>
                  Boolean(a.sku_key) &&
                  approvalSkus.some((s) => s.id === a.sku_key)
              )
            : undefined
        }
        approvalSkuGallery={
          notification.type === "customer_approval" ? reviewSkuImages : undefined
        }
        approvalPdfPageBySku={
          notification.type === "customer_approval"
            ? approvalPdfPageBySku
            : undefined
        }
        approvalSeen={approvalSeen}
      />
    </RespondCard>
  );
}
