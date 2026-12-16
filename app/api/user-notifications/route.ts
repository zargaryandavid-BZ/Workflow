import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getTenantContext } from "@/lib/auth";
import type { UserNotification } from "@/lib/user-notifications";
import { formatShortOrderNumber } from "@/lib/order-number-tokens";

const SELECT =
  "id, tenant_id, user_id, type, title, body, order_id, actor_id, actor_name, read_at, created_at";

function tableMissing(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    (msg.includes("user_notifications") && msg.includes("does not exist"))
  );
}

async function withRecipientNames(
  rows: UserNotification[]
): Promise<UserNotification[]> {
  const ids = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
  if (ids.length === 0) return rows;
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("profiles")
      .select("id, full_name")
      .in("id", ids);
    const nameById = new Map(
      ((data ?? []) as { id: string; full_name: string | null }[]).map((p) => [
        p.id,
        p.full_name?.trim() || "Unnamed",
      ])
    );
    return rows.map((r) => ({
      ...r,
      recipient_name: nameById.get(r.user_id) ?? "Unnamed",
    }));
  } catch {
    return rows;
  }
}

/**
 * Notification center (Hayk 2026-11-29): each item shows the job's number,
 * customer and a small card picture. Read-only lookups, admin client (the
 * caller is already scoped to their own notifications above).
 */
async function withOrderInfo(
  tenantId: string,
  rows: UserNotification[]
): Promise<UserNotification[]> {
  const orderIds = [...new Set(rows.map((r) => r.order_id).filter(Boolean))] as string[];
  if (orderIds.length === 0) return rows;
  try {
    const admin = createAdminClient();
    const { data: orders } = await admin
      .from("orders")
      .select("id, title, column_id, specs->card_image, customer:customers(name)")
      .eq("tenant_id", tenantId)
      .in("id", orderIds);
    const orderRows = (orders ?? []) as {
      id: string;
      title: string | null;
      column_id: string | null;
      card_image: { id?: string } | null;
      customer: { name?: string | null } | null;
    }[];
    const { data: images } = await admin
      .from("order_sku_images")
      .select("id, order_id, storage_path, position")
      .in("order_id", orderIds)
      .order("position", { ascending: true });
    const imgRows = (images ?? []) as {
      id: string;
      order_id: string;
      storage_path: string;
    }[];
    const byId = new Map(imgRows.map((i) => [i.id, i]));
    const firstByOrder = new Map<string, string>();
    for (const i of imgRows) {
      if (!firstByOrder.has(i.order_id) && /\.(png|jpe?g|webp)$/i.test(i.storage_path)) {
        firstByOrder.set(i.order_id, i.storage_path);
      }
    }
    const info = new Map(
      orderRows.map((o) => {
        const pinned = o.card_image?.id ? byId.get(o.card_image.id)?.storage_path : null;
        const path = pinned ?? firstByOrder.get(o.id) ?? null;
        return [
          o.id,
          {
            order_title: o.title ? formatShortOrderNumber(o.title) || o.title : null,
            customer_name: o.customer?.name?.trim() || null,
            thumb_url:
              path && path.startsWith(`${tenantId}/`)
                ? `/api/thumb?w=112&p=${encodeURIComponent(path)}`
                : null,
          },
        ];
      })
    );
    return rows.map((r) => (r.order_id && info.has(r.order_id) ? { ...r, ...info.get(r.order_id) } : r));
  } catch {
    return rows;
  }
}

export async function GET(request?: Request) {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Mention pop-up (Hayk 2026-12-10): every one of MY unread @mentions from the
  // last 30 days, whatever else is in the inbox. The general list below is capped
  // at the newest 80–120 rows of all types, so an older unread mention could fall
  // off it and never pop up again.
  const params = request ? new URL(request.url).searchParams : null;
  if (params?.get("unread_mentions") === "1") {
    const own = await createClient();
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const { data: mentionRows, error: mentionError } = await own
      .from("user_notifications")
      .select(SELECT)
      .eq("tenant_id", ctx.tenant.id)
      .eq("user_id", ctx.userId)
      .in("type", ["note_mention", "customer_reply"])
      .is("read_at", null)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .limit(50);
    if (mentionError) {
      if (tableMissing(mentionError)) return NextResponse.json({ notifications: [] });
      return NextResponse.json({ error: mentionError.message }, { status: 500 });
    }
    return NextResponse.json({ notifications: (mentionRows ?? []) as UserNotification[] });
  }

  const isAdmin = ctx.role === "admin";
  const supabase = isAdmin ? createAdminClient() : await createClient();
  let query = supabase
    .from("user_notifications")
    .select(SELECT)
    .eq("tenant_id", ctx.tenant.id)
    .order("created_at", { ascending: false })
    .limit(isAdmin ? 120 : 80);

  if (!isAdmin) {
    query = query.eq("user_id", ctx.userId);
  }

  const { data, error } = await query;

  if (error) {
    if (tableMissing(error)) {
      return NextResponse.json({ notifications: [] });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const rows = (data ?? []) as UserNotification[];
  const named = isAdmin ? await withRecipientNames(rows) : rows;
  const notifications = await withOrderInfo(ctx.tenant.id, named);

  return NextResponse.json({ notifications });
}

export async function PATCH() {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // "Mark all read" clears only the caller's own notifications — an admin
  // clicking it used to mark every teammate's notifications read too.
  const supabase = await createClient();
  const query = supabase
    .from("user_notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("tenant_id", ctx.tenant.id)
    .eq("user_id", ctx.userId)
    .is("read_at", null);

  const { error } = await query;

  if (error) {
    if (tableMissing(error)) {
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
