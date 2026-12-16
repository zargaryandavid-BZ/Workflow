import type { SupabaseClient } from "@supabase/supabase-js";
import {
  notificationToCardBadge,
  isSoftNotificationBadge,
  type CardNotificationBadge,
} from "@/lib/card-badges";
import { isVisibleCustomerReplyActivity } from "@/lib/activity";
import {
  openReplyAlert,
  REPLY_ESCALATED_ACTION,
  REPLY_HANDLED_ACTION,
  type ReplyLogRow,
} from "@/lib/customer-reply-alert";
import { getCachedProfilesByIds } from "@/lib/profiles-name-cache";
import { getCachedFieldValues } from "@/lib/field-values-cache";
import {
  boardThumbnailsByOrder,
  designerNamesByOrder,
  type OrderAssetPreviewRow,
} from "@/lib/board-card-previews";
import {
  parseCardImageRef,
  preferCardImage,
  type BoardThumbnail,
} from "@/lib/card-image";
import type {
  CustomerResponse,
  FedExRateOption,
  NotificationChannel,
  NotificationStatus,
  NotificationType,
  OrderWithRelations,
  ShippingClientChoice,
  ShippingRequestStatus,
} from "@/lib/types";
import {
  boardShippingSignFromRequest,
  type BoardShippingSign,
} from "@/lib/board-shipping";
import { dieBoardStateByOrder } from "@/lib/die-requests.server";
import type { DieAlert, DieBoardStatus } from "@/lib/die-request";
import { orderGroupKey } from "@/lib/ready-to-ship-group";

/** Module-level cache for Supabase signed URLs (1-hour expiry, reused across polls). */
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

export interface BoardOrderEnrichment {
  fieldValuesByOrder: Record<string, Record<string, unknown>>;
  thumbnailByOrder: Record<string, BoardThumbnail[]>;
  notificationBadgeByOrder: Record<string, CardNotificationBadge>;
  ownerNameByOrder: Record<string, string>;
  designerNameByOrder: Record<string, string>;
  /** Latest shipping portal state for the order. */
  shippingSignByOrder: Record<string, BoardShippingSign>;
  /** Confirmed die due-date alarms. */
  dieAlertByOrder: Record<string, DieAlert>;
  /** Die request lifecycle on the card (requested / waiting / ordered). */
  dieStatusByOrder: Record<string, DieBoardStatus>;
  /** ISO date when customer last approved (customer_approval + approved). */
  approvalDateByOrder: Record<string, string>;
  /** True when Com. History has a client reply (inbound SMS or customer response). */
  hasCustomerReplyByOrder: Record<string, boolean>;
}

const emptyEnrichment = (): BoardOrderEnrichment => ({
  fieldValuesByOrder: {},
  thumbnailByOrder: {},
  notificationBadgeByOrder: {},
  ownerNameByOrder: {},
  designerNameByOrder: {},
  shippingSignByOrder: {},
  dieAlertByOrder: {},
  dieStatusByOrder: {},
  approvalDateByOrder: {},
  hasCustomerReplyByOrder: {},
});

const THUMB_ID_CHUNK = 150;

/** Cardboard main picture first (`specs.card_image`), then SKU/asset gallery. */
export async function orderCardThumbnails(
  supabase: SupabaseClient,
  orders: { id: string; specs?: unknown }[]
): Promise<Record<string, BoardThumbnail[]>> {
  if (orders.length === 0) return {};
  const orderIds = orders.map((o) => o.id);

  // Chunk the id list: the filtered board (designer / owner / search) can
  // pass hundreds of orders, and one huge `in (...)` URL can fail outright,
  // leaving every thumbnail blank. All rows of one order stay in one chunk,
  // so per-order ordering is unchanged.
  const chunks: string[][] = [];
  for (let i = 0; i < orderIds.length; i += THUMB_ID_CHUNK) {
    chunks.push(orderIds.slice(i, i + THUMB_ID_CHUNK));
  }
  const parts = await Promise.all(
    chunks.map((ids) =>
      Promise.all([
        supabase
          .from("order_sku_images")
          .select(
            "id, order_id, storage_path, file_name, mime_type, position, created_at"
          )
          .in("order_id", ids)
          .order("position", { ascending: true }),
        supabase
          .from("assets")
          .select(
            "id, order_id, storage_path, external_url, file_name, mime_type, created_at"
          )
          .in("order_id", ids)
          .order("created_at", { ascending: true }),
      ])
    )
  );
  for (const [skuPart, assetPart] of parts) {
    if (skuPart.error) {
      console.warn("[enrichment] sku image thumbnails failed:", skuPart.error.message);
    }
    if (assetPart.error) {
      console.warn("[enrichment] asset thumbnails failed:", assetPart.error.message);
    }
  }
  const skuImagesRes = { data: parts.flatMap(([r]) => r.data ?? []) };
  const assetsRes = { data: parts.flatMap(([, r]) => r.data ?? []) };

  const skuRows = (skuImagesRes.data ?? []).map((r) => ({
    id: r.id as string,
    source: "sku_image" as const,
    order_id: r.order_id as string,
    storage_path: r.storage_path as string | null,
    external_url: null,
    file_name: r.file_name as string,
    mime_type: r.mime_type as string | null,
    created_at: r.created_at as string,
  })) as OrderAssetPreviewRow[];
  const assetRows = (assetsRes.data ?? []).map((r) => ({
    ...(r as OrderAssetPreviewRow),
    id: r.id as string,
    source: "asset" as const,
  }));
  // CRM webhook assets first so split line cards show the matching
  // catalog pic, not a shared Drive dieline/VDP thumbnail.
  const combined = [...assetRows, ...skuRows];
  const thumbs = await boardThumbnailsByOrder(combined, async (paths) => {
    const now = Date.now();
    const result = new Map<string, string>();
    const toFetch: string[] = [];

    for (const p of paths) {
      const cached = signedUrlCache.get(p);
      // Keep cached URL if it has more than 5 minutes remaining.
      if (cached && cached.expiresAt > now + 5 * 60 * 1000) {
        result.set(p, cached.url);
      } else {
        toFetch.push(p);
      }
    }

    if (toFetch.length > 0) {
      const { data: signed } = await supabase.storage
        .from("order-assets")
        .createSignedUrls(toFetch, 3600);
      for (const s of (
        (signed ?? []) as { path: string | null; signedUrl: string }[]
      ).filter((s) => s.path)) {
        signedUrlCache.set(s.path as string, {
          url: s.signedUrl,
          expiresAt: now + 3600 * 1000,
        });
        result.set(s.path as string, s.signedUrl);
      }
    }

    return result;
  });
  for (const order of orders) {
    thumbs[order.id] = preferCardImage(
      thumbs[order.id] ?? [],
      parseCardImageRef(order.specs)
    );
  }
  return thumbs;
}

/**
 * Red "customer replied" block: only orders with an alert-marked reply cost one
 * extra lookup (did someone text back or press "I answered them" since?).
 */
async function attachReplyAlerts(
  supabase: SupabaseClient,
  orders: OrderWithRelations[],
  replies: (ReplyLogRow & { order_id: string })[]
): Promise<void> {
  const rows = replies.filter((r) => r.action === "customer_replied" && r.metadata?.alert);
  for (const order of orders) order.reply_alert = null;
  if (rows.length === 0) return;
  const { data, error } = await supabase
    .from("activity_log")
    .select("order_id, action, metadata, created_at")
    .in("order_id", [...new Set(rows.map((r) => r.order_id))])
    .in("action", ["texted", REPLY_HANDLED_ACTION, REPLY_ESCALATED_ACTION]);
  // Unsure whether it was answered: no false alarm, the next refresh retries.
  if (error) return;
  const all = [...rows, ...((data ?? []) as (ReplyLogRow & { order_id: string })[])];
  for (const order of orders) {
    order.reply_alert = openReplyAlert(all.filter((r) => r.order_id === order.id));
  }
}

export async function enrichBoardOrders(
  supabase: SupabaseClient,
  orders: OrderWithRelations[]
): Promise<BoardOrderEnrichment> {
  if (orders.length === 0) return emptyEnrichment();

  const orderIds = orders.map((o) => o.id);

  const creatorIds = [
    ...new Set(
      orders.map((o) => o.created_by).filter((id): id is string => Boolean(id))
    ),
  ];
  const uniqueDesignerIds = [
    ...new Set(
      orders
        .map((o) => {
          const id = (o.specs as Record<string, unknown> | null)?.designer_id;
          return typeof id === "string" ? id.trim() : "";
        })
        .filter(Boolean)
    ),
  ];

  const [
    valuesRes,
    thumbnailByOrder,
    notifRes,
    ownerProfiles,
    designerProfiles,
    shippingRes,
    dieState,
    inboundSmsRes,
    replyActivityRes,
  ] =
    await Promise.all([
      // Cached (30s) per-order custom-field values — the highest total-time
      // query in the DB. Same `{ data }` shape; see lib/field-values-cache.
      getCachedFieldValues(supabase, orderIds),

      orderCardThumbnails(supabase, orders),

      supabase
        .from("job_notifications")
        .select(
          "order_id, type, channel, status, customer_response, responded_at, created_at"
        )
        .in("order_id", orderIds)
        .in("status", ["pending", "sent", "responded"])
        .order("created_at", { ascending: false }),

      // Cached (60s) team-member name lookups — `profiles` is a ~20-row static
      // table that was being queried on every board refresh (the #1 query in the
      // whole DB). Same `{ data }` shape as before; see lib/profiles-name-cache.
      creatorIds.length > 0
        ? getCachedProfilesByIds(supabase, creatorIds)
        : Promise.resolve({
            data: [] as { id: string; full_name: string | null }[],
          }),

      uniqueDesignerIds.length > 0
        ? getCachedProfilesByIds(supabase, uniqueDesignerIds)
        : Promise.resolve({
            data: [] as { id: string; full_name: string | null }[],
          }),

      supabase
        .from("shipping_requests")
        .select("order_id, status, client_choice, fedex_selection, fedex_tracking_number, fedex_shipment_status, created_at")
        .in("order_id", orderIds)
        .order("created_at", { ascending: false }),

      dieBoardStateByOrder(supabase, orderIds),

      supabase
        .from("order_sms_messages")
        .select("order_id")
        .in("order_id", orderIds)
        .eq("direction", "inbound"),

      supabase
        .from("activity_log")
        .select("order_id, action, metadata, created_at")
        .in("order_id", orderIds)
        .in("action", [
          "approved",
          "rejected",
          "info_submitted",
          "customer_replied",
          "combo_stock_reply",
        ]),
    ]);

  const fieldValuesByOrder: Record<string, Record<string, unknown>> = {};
  for (const v of (valuesRes.data ?? []) as {
    order_id: string;
    custom_field_id: string;
    value: unknown;
  }[]) {
    (fieldValuesByOrder[v.order_id] ??= {})[v.custom_field_id] = v.value;
  }

  const notificationBadgeByOrder: Record<string, CardNotificationBadge> = {};
  const softBadgeByOrder: Record<string, CardNotificationBadge> = {};
  const approvalDateByOrder: Record<string, string> = {};
  for (const row of (notifRes.data ?? []) as {
    order_id: string;
    type: NotificationType;
    channel: NotificationChannel;
    status: NotificationStatus;
    customer_response: CustomerResponse | null;
    responded_at: string | null;
  }[]) {
    if (
      !approvalDateByOrder[row.order_id] &&
      row.type === "customer_approval" &&
      row.status === "responded" &&
      row.customer_response === "approved" &&
      row.responded_at
    ) {
      approvalDateByOrder[row.order_id] = row.responded_at;
    }
    if (notificationBadgeByOrder[row.order_id]) continue;
    const badge = notificationToCardBadge(
      row.type,
      row.status,
      row.channel,
      row.customer_response
    );
    if (!badge) continue;
    // Newest→oldest: don't let a Manual follow-up hide an older Approved tag.
    if (isSoftNotificationBadge(badge)) {
      if (!softBadgeByOrder[row.order_id]) softBadgeByOrder[row.order_id] = badge;
      continue;
    }
    notificationBadgeByOrder[row.order_id] = badge;
  }
  for (const [orderId, soft] of Object.entries(softBadgeByOrder)) {
    if (!notificationBadgeByOrder[orderId]) {
      notificationBadgeByOrder[orderId] = soft;
    }
  }

  // Same group + same column share the SMS / Manual request tag.
  const groupColumnIds = new Map<string, string[]>();
  for (const order of orders) {
    const key = orderGroupKey(order);
    if (!key || !order.column_id) continue;
    const bucket = `${order.column_id}::${key}`;
    const list = groupColumnIds.get(bucket);
    if (list) list.push(order.id);
    else groupColumnIds.set(bucket, [order.id]);
  }
  for (const ids of groupColumnIds.values()) {
    if (ids.length < 2) continue;
    const shared =
      ids
        .map((id) => notificationBadgeByOrder[id])
        .find((b) => b === "waiting_approval") ??
      ids
        .map((id) => notificationBadgeByOrder[id])
        .find((b) => b === "waiting") ??
      ids
        .map((id) => notificationBadgeByOrder[id])
        .find((b) => b === "manual");
    if (!shared) continue;
    for (const id of ids) {
      const current = notificationBadgeByOrder[id];
      if (
        current === "approved" ||
        current === "rejected" ||
        current === "responded"
      ) {
        continue;
      }
      notificationBadgeByOrder[id] = shared;
    }
  }

  const ownerNameByOrder: Record<string, string> = {};
  const ownerNameById = new Map(
    (
      (ownerProfiles as { data: { id: string; full_name: string | null }[] | null })
        .data ?? []
    ).map((p) => [p.id, p.full_name?.trim() || "Staff member"])
  );
  for (const o of orders) {
    if (o.created_by) {
      const name = ownerNameById.get(o.created_by);
      if (name) {
        ownerNameByOrder[o.id] = name;
        continue;
      }
    }
    const specName =
      typeof (o.specs as Record<string, unknown> | null)?.request_owner_name ===
      "string"
        ? (
            (o.specs as Record<string, unknown>).request_owner_name as string
          ).trim()
        : "";
    if (specName) ownerNameByOrder[o.id] = specName;
  }

  const designerNameById = new Map(
    (
      (
        designerProfiles as {
          data: { id: string; full_name: string | null }[] | null;
        }
      ).data ?? []
    ).map((p) => [p.id, p.full_name?.trim() || "Designer"])
  );
  const designerNameByOrder = designerNamesByOrder(orders, designerNameById);

  const shippingSignByOrder: Record<string, BoardShippingSign> = {};
  // Table may be missing until migration 0044 is applied.
  if (!shippingRes.error) {
    for (const row of (shippingRes.data ?? []) as {
      order_id: string;
      status: ShippingRequestStatus;
      client_choice: ShippingClientChoice | null;
      fedex_selection: FedExRateOption | null;
      fedex_tracking_number: string | null;
      fedex_shipment_status: string | null;
    }[]) {
      if (shippingSignByOrder[row.order_id]) continue;
      const sign = boardShippingSignFromRequest(row);
      if (sign) shippingSignByOrder[row.order_id] = sign;
    }
  }

  const { dieAlertByOrder, dieStatusByOrder } = dieState;

  const hasCustomerReplyByOrder: Record<string, boolean> = {};
  for (const id of orderIds) hasCustomerReplyByOrder[id] = false;
  if (!inboundSmsRes.error) {
    for (const row of (inboundSmsRes.data ?? []) as { order_id: string }[]) {
      hasCustomerReplyByOrder[row.order_id] = true;
    }
  }
  if (!replyActivityRes.error) {
    for (const row of (replyActivityRes.data ?? []) as {
      order_id: string;
      action: string;
      metadata: Record<string, unknown> | null;
    }[]) {
      if (
        isVisibleCustomerReplyActivity({
          action: row.action,
          metadata: row.metadata ?? {},
        })
      ) {
        hasCustomerReplyByOrder[row.order_id] = true;
      }
    }
  }

  await attachReplyAlerts(
    supabase,
    orders,
    (replyActivityRes.data ?? []) as (ReplyLogRow & { order_id: string })[]
  );

  return {
    fieldValuesByOrder,
    thumbnailByOrder,
    notificationBadgeByOrder,
    ownerNameByOrder,
    designerNameByOrder,
    shippingSignByOrder,
    dieAlertByOrder,
    dieStatusByOrder,
    approvalDateByOrder,
    hasCustomerReplyByOrder,
  };
}
