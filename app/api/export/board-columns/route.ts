import { NextRequest, NextResponse } from "next/server";
import { holdAfterApprovalLateChip } from "@/lib/due-date";
import { hasStaffDueStamp } from "@/lib/due-resync";
import { isApprovalClockColumn } from "@/lib/waiting-approval-column";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  findWebhookConfigBySecret,
  touchWebhookLastUsed,
} from "@/lib/webhook-config";
import { secretsMatch } from "@/lib/webhook-order";
import { respondUrl } from "@/lib/notification-messages";
import { boardExportDetails } from "@/lib/board-export-details";
import type { ApprovalRow } from "@/lib/reorder-source";
import { exportBoxes, storedPickupFromSpecs, type ExportBox } from "@/lib/pickup-location-store";
import { shipTogetherId } from "@/lib/ship-together";

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;
const APPROVAL_CHUNK = 200;

type OrderRow = {
  id: string;
  title: string;
  column_id: string;
  position: number;
  updated_at: string | null;
  created_at: string;
  due_date: string | null;
  last_moved_at: string | null;
  specs: Record<string, unknown> | null;
};

/** Hold / Missing-info columns: the export carries the reason staff typed. */
function isHoldLikeColumn(name: string | null | undefined): boolean {
  if (typeof name !== "string") return false;
  const key = name.toLowerCase();
  return /\bhold\b/.test(key) || key.includes("missing") || key.includes("needs info");
}

type ColumnRow = {
  id: string;
  name: string;
  position: number;
};

function resolveOrderNumber(order: OrderRow): string {
  const fromSpecs =
    typeof order.specs?.webhook_order_number === "string"
      ? order.specs.webhook_order_number.trim()
      : "";
  if (fromSpecs) return fromSpecs;
  return order.title?.trim() || order.id;
}

function readSecret(request: NextRequest): string | null {
  const header = request.headers.get("x-webhook-secret")?.trim();
  if (header) return header;
  const query = request.nextUrl.searchParams.get("secret")?.trim();
  return query || null;
}

/**
 * CRM board export — GET /api/export/board-columns
 *
 * Returns every active board card with its current column name.
 *
 * Auth (same secret as inbound order webhook):
 *   Header: x-webhook-secret: wh_live_…
 *   or query: ?secret=wh_live_…  (prefer header; query may appear in logs)
 *
 * Optional query:
 *   limit  — max rows (default 2000, max 5000)
 *   offset — pagination offset (default 0)
 *
 * Each order row also carries OPTIONAL detail fields (additive, may be null):
 *   item_index, item_title, design_folder_url, production_notes,
 *   approval_url + approval_status (newest non-expired customer approval round:
 *   approved | rejected | pending), is_reorder, reorder_of,
 *   due_date (the card's production due date, YYYY-MM-DD, or null — Bazaar's
 *   board poller shows it as the portal "Due" date),
 *   hold_reason (newest Hold / Missing-info reason while the card sits in such a
 *   column, else null — the portal shows it as "We need: …"),
 *   pickup_location + pickup_hours (where the order waits for pickup: the address
 *   the customer was told when staff marked it ready — 16th St or 306 Boyd St;
 *   null until it is marked ready),
 *   box_count + boxes (the boxes staff entered in the Ready to Ship popup — size
 *   and weight per box — from the newest shipping request; null when none),
 *   ready_marked_at (when staff last completed the Ready to Ship popup — pickup
 *   or ship, boxes or not; null when never). When the card has none, the
 *   newest mark and saved pickup address of the same order's other cards, then
 *   of its "ship together" jobs, fill in;
 *   ship_together_with lists the other linked job titles (null when none).
 */
/**
 * Card due date for the Bazaar portal. Hayk 2026-11-26: the portal must follow
 * the same rule as the board — "N working days after approval" starts at the
 * customer's approval. While the card is still before approval and its date is
 * only the CRM / portal order-time estimate, send null so the portal shows
 * "N business days after proof approval" instead of a wrong date. A date staff
 * set by hand, a fixed date, or an approval-anchored date is sent as-is.
 */
function exportDueDate(
  order: { due_date: string | null; specs: Record<string, unknown> | null },
  col: { name?: string | null; kind?: string | null } | null
): string | null {
  const due =
    typeof order.due_date === "string" && order.due_date
      ? order.due_date.slice(0, 10)
      : null;
  if (!due) return null;
  if (hasStaffDueStamp(order.specs)) return due;
  if (holdAfterApprovalLateChip(due, order.specs, isApprovalClockColumn(col))) {
    return null;
  }
  return due;
}

export async function GET(request: NextRequest) {
  const secret = readSecret(request);
  if (!secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let adminClient: ReturnType<typeof createAdminClient>;
  try {
    adminClient = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }

  const webhookConfig = await findWebhookConfigBySecret(adminClient, secret);
  if (!webhookConfig || !secretsMatch(secret, webhookConfig.secret_key)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limitRaw = Number.parseInt(
    request.nextUrl.searchParams.get("limit") ?? "",
    10
  );
  const offsetRaw = Number.parseInt(
    request.nextUrl.searchParams.get("offset") ?? "",
    10
  );
  const limit = Number.isFinite(limitRaw)
    ? Math.min(MAX_LIMIT, Math.max(1, limitRaw))
    : DEFAULT_LIMIT;
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;

  const tenantId = webhookConfig.tenant_id;

  const [{ data: tenant }, { data: columns, error: columnsError }] =
    await Promise.all([
      adminClient
        .from("tenants")
        .select("id, name")
        .eq("id", tenantId)
        .maybeSingle(),
      adminClient
        .from("board_columns")
        .select("id, name, position, kind")
        .eq("tenant_id", tenantId)
        .order("position", { ascending: true }),
    ]);

  if (columnsError) {
    return NextResponse.json(
      { error: "Failed to load columns", detail: columnsError.message },
      { status: 500 }
    );
  }

  const columnById = new Map<string, ColumnRow>(
    ((columns ?? []) as ColumnRow[]).map((c) => [c.id, c])
  );

  // Optional (additive): ?column_names=Prepress,In Production — only cards in
  // those columns (Pulse reads just its three columns; the full board was ~5 s).
  // Without the param the export is unchanged. Unknown names match nothing.
  const wantNames = (request.nextUrl.searchParams.get("column_names") ?? "")
    .split(",")
    .map((n) => n.trim().toLowerCase())
    .filter(Boolean);
  const onlyColumnIds = wantNames.length
    ? ((columns ?? []) as ColumnRow[])
        .filter((c) => wantNames.includes(String(c.name ?? "").trim().toLowerCase()))
        .map((c) => c.id)
    : null;

  const baseOrders = () =>
    adminClient
      .from("orders")
      .select("id, title, column_id, position, updated_at, created_at, due_date, last_moved_at, specs", {
        count: "exact",
      })
      .eq("tenant_id", tenantId)
      .is("removed_at", null);

  const {
    data: orders,
    error: ordersError,
    count,
  } = await (onlyColumnIds
    ? baseOrders().in("column_id", onlyColumnIds.length ? onlyColumnIds : ["00000000-0000-0000-0000-000000000000"])
    : baseOrders()
  )
    .order("column_id", { ascending: true })
    .order("position", { ascending: true })
    // Tie-breaker: many cards share a position inside a column, so without a
    // unique last key offset pages could repeat one card and skip another.
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1);

  if (ordersError) {
    return NextResponse.json(
      { error: "Failed to load orders", detail: ordersError.message },
      { status: 500 }
    );
  }

  void touchWebhookLastUsed(adminClient, webhookConfig.id);

  // Optional per-card details (additive): newest non-expired customer approval
  // round per card, read in chunks. A failure here never fails the export — the
  // rows just carry null approval fields.
  const approvalsByOrder = new Map<string, ApprovalRow[]>();
  const orderIds = ((orders ?? []) as OrderRow[]).map((o) => o.id);
  for (let i = 0; i < orderIds.length; i += APPROVAL_CHUNK) {
    const chunk = orderIds.slice(i, i + APPROVAL_CHUNK);
    try {
      const { data: notes } = await adminClient
        .from("job_notifications")
        .select(
          "order_id, token, status, customer_response, channel, token_expires_at, created_at"
        )
        .eq("tenant_id", tenantId)
        .eq("type", "customer_approval")
        .in("order_id", chunk)
        .in("status", ["pending", "sent", "responded"]);
      for (const n of (notes ?? []) as (ApprovalRow & { order_id: string })[]) {
        const list = approvalsByOrder.get(n.order_id) ?? [];
        list.push(n);
        approvalsByOrder.set(n.order_id, list);
      }
    } catch (err) {
      console.error(
        "[export/board-columns] approval lookup failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  // Optional (additive): the newest Hold / Missing-info reason for cards sitting
  // in such a column, recorded since the card entered it (hold_reason activity).
  // A failure here never fails the export — the rows just carry null.
  const holdReasonByOrder = new Map<string, string>();
  const heldRows = ((orders ?? []) as OrderRow[]).filter((o) =>
    isHoldLikeColumn(columnById.get(o.column_id)?.name)
  );
  for (let i = 0; i < heldRows.length; i += APPROVAL_CHUNK) {
    const chunk = heldRows.slice(i, i + APPROVAL_CHUNK);
    try {
      const { data: acts } = await adminClient
        .from("activity_log")
        .select("order_id, metadata, created_at")
        .eq("tenant_id", tenantId)
        .eq("action", "hold_reason")
        .in("order_id", chunk.map((o) => o.id))
        .order("created_at", { ascending: false });
      const movedAt = new Map(chunk.map((o) => [o.id, o.last_moved_at]));
      for (const a of (acts ?? []) as {
        order_id: string;
        metadata: { reason?: unknown } | null;
        created_at: string;
      }[]) {
        if (holdReasonByOrder.has(a.order_id)) continue;
        const since = movedAt.get(a.order_id);
        // Allow a small clock slack: the reason is typed right after the move.
        if (since && Date.parse(a.created_at) < Date.parse(since) - 5_000) continue;
        const reason =
          typeof a.metadata?.reason === "string" ? a.metadata.reason.trim() : "";
        if (reason) holdReasonByOrder.set(a.order_id, reason.slice(0, 500));
      }
    } catch (err) {
      console.error(
        "[export/board-columns] hold reason lookup failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  // Optional (additive): pickup address per card — ONLY the address saved on the
  // card when staff marked it ready (Ready-to-Ship popup / ready-to-ship scan:
  // 16th St when picked there, 306 Boyd St when marked / scanned at Boyd).
  // Hayk 2026-12-14: no default address for cards that merely sit in a Ready /
  // Pickups column — until it is marked ready the portal keeps showing
  // "Production complete (QC)" with no location. A failure never fails the export.
  const pickupByOrder = new Map<string, { location: string; hours: string | null }>();
  try {
    for (const o of (orders ?? []) as OrderRow[]) {
      const saved = storedPickupFromSpecs(o.specs);
      if (saved) {
        pickupByOrder.set(o.id, { location: saved.pickupLocation, hours: saved.pickupHours || null });
      }
    }
  } catch (err) {
    console.error(
      "[export/board-columns] pickup location lookup failed:",
      err instanceof Error ? err.message : err
    );
  }

  // Optional (additive): boxes staff entered in the Ready to Ship popup (newest
  // shipping request per card). A failure here never fails the export.
  const boxesByOrder = new Map<string, ExportBox[]>();
  // When staff last completed the Ready to Ship popup for the card (newest
  // shipping request, pickup or ship, with or without boxes). A "pickup" choice
  // saves no boxes and may save no address, so without this the Bazaar portal
  // could not tell the card was marked ready (Hayk 2026-12-18, BZ-827).
  const readyMarkedByOrder = new Map<string, string>();
  for (let i = 0; i < orderIds.length; i += APPROVAL_CHUNK) {
    const chunk = orderIds.slice(i, i + APPROVAL_CHUNK);
    try {
      const { data: reqs } = await adminClient
        .from("shipping_requests")
        .select("order_id, boxes, created_at")
        .eq("tenant_id", tenantId)
        .in("order_id", chunk)
        .order("created_at", { ascending: false });
      for (const r of (reqs ?? []) as { order_id: string; boxes: unknown; created_at?: string | null }[]) {
        if (r.created_at && !readyMarkedByOrder.has(r.order_id)) {
          readyMarkedByOrder.set(r.order_id, r.created_at);
        }
        if (boxesByOrder.has(r.order_id)) continue;
        const boxes = exportBoxes(r.boxes);
        if (boxes.length) boxesByOrder.set(r.order_id, boxes);
      }
    } catch (err) {
      console.error(
        "[export/board-columns] shipping boxes lookup failed:",
        err instanceof Error ? err.message : err
      );
    }
  }

  // Optional (additive): share the Ready to Ship mark + pickup address inside a
  // group of cards (Hayk 2026-12-18 / 12-21). Staff complete the Ready to Ship
  // popup on ONE card; the other cards get no shipping request and no saved
  // pickup address, so the Bazaar portal kept them (and, via the least-advanced
  // line, the whole order) on "Production complete (QC)". Groups:
  //   • the other cards of the SAME order (BZ-768-1/-2/-3: same
  //     webhook_order_number, else same crm_order_number), and
  //   • "ship together" jobs (specs.ship_together_id).
  // A card's own mark / address always wins; then its order's; then its
  // ship-together group's. The Bazaar portal only uses a ready mark while the
  // card ITSELF sits in a Ready / Pickups column, so a card still in Prepress /
  // In Production keeps showing its own stage. Members may be on another export
  // page, so groups are looked up tenant-wide. A failure never fails the export.
  type GroupShare = {
    ready: Map<string, string>;
    pickup: Map<string, { location: string; hours: string | null }>;
    titles: Map<string, { id: string; title: string }[]>;
  };
  const specString = (specs: Record<string, unknown> | null, key: string): string | null => {
    const v = specs?.[key];
    return typeof v === "string" && v.trim() ? v.trim() : null;
  };
  const shareAcross = async (
    specKey: string,
    keyOf: (specs: Record<string, unknown> | null) => string | null
  ): Promise<GroupShare> => {
    const out: GroupShare = { ready: new Map(), pickup: new Map(), titles: new Map() };
    try {
      const groupIds = [
        ...new Set(
          ((orders ?? []) as OrderRow[])
            .map((o) => keyOf(o.specs))
            .filter((g): g is string => Boolean(g))
        ),
      ];
      for (let i = 0; i < groupIds.length; i += APPROVAL_CHUNK) {
        const chunk = groupIds.slice(i, i + APPROVAL_CHUNK);
        const { data: members } = await adminClient
          .from("orders")
          .select("id, title, specs")
          .eq("tenant_id", tenantId)
          .is("removed_at", null)
          .in(`specs->>${specKey}`, chunk);
        const memberRows = (members ?? []) as { id: string; title: string; specs: Record<string, unknown> | null }[];
        const groupOf = new Map<string, string>();
        for (const m of memberRows) {
          const g = keyOf(m.specs);
          if (!g) continue;
          groupOf.set(m.id, g);
          const list = out.titles.get(g) ?? [];
          list.push({ id: m.id, title: m.title });
          out.titles.set(g, list);
        }
        const memberIds = [...groupOf.keys()];
        const markedAt = new Map<string, string>();
        for (let j = 0; j < memberIds.length; j += APPROVAL_CHUNK) {
          const { data: reqs } = await adminClient
            .from("shipping_requests")
            .select("order_id, created_at")
            .eq("tenant_id", tenantId)
            .in("order_id", memberIds.slice(j, j + APPROVAL_CHUNK))
            .order("created_at", { ascending: false });
          for (const r of (reqs ?? []) as { order_id: string; created_at: string | null }[]) {
            if (r.created_at && !markedAt.has(r.order_id)) markedAt.set(r.order_id, r.created_at);
          }
        }
        // Newest mark wins; its card's saved pickup address is preferred.
        const newestMember = new Map<string, string>();
        for (const [memberId, at] of markedAt) {
          const g = groupOf.get(memberId);
          if (!g) continue;
          const cur = out.ready.get(g);
          if (!cur || at > cur) {
            out.ready.set(g, at);
            newestMember.set(g, memberId);
          }
        }
        for (const m of memberRows) {
          const g = groupOf.get(m.id);
          if (!g) continue;
          const saved = storedPickupFromSpecs(m.specs);
          if (!saved) continue;
          const entry = { location: saved.pickupLocation, hours: saved.pickupHours || null };
          if (!out.pickup.has(g) || newestMember.get(g) === m.id) out.pickup.set(g, entry);
        }
      }
    } catch (err) {
      console.error(
        `[export/board-columns] ${specKey} group lookup failed:`,
        err instanceof Error ? err.message : err
      );
    }
    return out;
  };
  const sameOrderKey = (specs: Record<string, unknown> | null) =>
    specString(specs, "webhook_order_number");
  const sameCrmKey = (specs: Record<string, unknown> | null) =>
    specString(specs, "webhook_order_number") ? null : specString(specs, "crm_order_number");
  const [byOrder, byCrm, byShipTogether] = await Promise.all([
    shareAcross("webhook_order_number", sameOrderKey),
    shareAcross("crm_order_number", sameCrmKey),
    shareAcross("ship_together_id", (specs) => shipTogetherId(specs)),
  ]);
  const groupKeys = (specs: Record<string, unknown> | null) => [
    { share: byOrder, key: sameOrderKey(specs) },
    { share: byCrm, key: sameCrmKey(specs) },
    { share: byShipTogether, key: shipTogetherId(specs) },
  ];

  const rows = ((orders ?? []) as OrderRow[]).map((order) => {
    const col = columnById.get(order.column_id);
    const groups = groupKeys(order.specs);
    let pickup = pickupByOrder.get(order.id);
    let readyMarkedAt = readyMarkedByOrder.get(order.id);
    for (const { share, key } of groups) {
      if (!key) continue;
      pickup = pickup ?? share.pickup.get(key);
      readyMarkedAt = readyMarkedAt ?? share.ready.get(key);
    }
    const shipGroup = shipTogetherId(order.specs);
    const linked = shipGroup
      ? (byShipTogether.titles.get(shipGroup) ?? [])
          .filter((m) => m.id !== order.id)
          .map((m) => m.title)
          .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }))
      : [];
    const details = boardExportDetails(
      order.specs,
      approvalsByOrder.get(order.id) ?? [],
      respondUrl
    );
    return {
      order_id: order.id,
      order_number: resolveOrderNumber(order),
      title: order.title,
      column_id: order.column_id,
      column_name: col?.name ?? null,
      column_position: col?.position ?? null,
      card_position: order.position,
      updated_at: order.updated_at,
      created_at: order.created_at,
      due_date: exportDueDate(order, col ?? null),
      // Why the card is held (Hold / Missing info), or null — the Bazaar portal
      // shows it to the partner as "We need: …".
      hold_reason: holdReasonByOrder.get(order.id) ?? null,
      // Where the order waits for pickup (address + hours), or null.
      // Own saved address, else the same order's other cards', else the
      // ship-together group's.
      pickup_location: pickup?.location ?? null,
      pickup_hours: pickup?.hours ?? null,
      // Boxes from the Ready to Ship popup (count + size/weight), or null.
      box_count: boxesByOrder.get(order.id)?.length ?? null,
      boxes: boxesByOrder.get(order.id) ?? null,
      // When the Ready to Ship popup was last completed for the card, or null.
      // Own mark, else the same order's newest mark, else the ship-together
      // group's newest mark.
      ready_marked_at: readyMarkedAt ?? null,
      // Titles of the other jobs marked to ship / be picked up with this one.
      ship_together_with: linked.length ? linked : null,
      ...details,
    };
  });

  const total = count ?? rows.length;
  const nextOffset = offset + rows.length < total ? offset + rows.length : null;

  return NextResponse.json({
    tenant_id: tenantId,
    tenant_name: (tenant as { name?: string } | null)?.name ?? null,
    exported_at: new Date().toISOString(),
    count: rows.length,
    total,
    limit,
    offset,
    next_offset: nextOffset,
    columns: ((columns ?? []) as ColumnRow[]).map((c) => ({
      id: c.id,
      name: c.name,
      position: c.position,
    })),
    orders: rows,
  });
}
