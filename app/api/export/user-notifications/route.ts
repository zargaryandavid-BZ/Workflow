import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { findWebhookConfigBySecret } from "@/lib/webhook-config";
import { secretsMatch } from "@/lib/webhook-order";
import { formatShortOrderNumber } from "@/lib/order-number-tokens";

export const dynamic = "force-dynamic";

/**
 * Pulse reads a person's Workflow notifications (mentions, notes, holds…) so
 * Prepress / floor staff working in Pulse still see them (Hayk 2026-11-30).
 *
 * GET  /api/export/user-notifications?email=<person's email>&limit=30
 *      → { user: { id, name } | null, unread, notifications: [...] }
 * POST /api/export/user-notifications  { email, ids: string[] | "all" }
 *      → marks those notifications read (same as reading them in Workflow).
 *
 * Auth: same secret as /api/export/board-columns (x-webhook-secret header).
 * Scope: the tenant that owns the secret; only that one person's notifications.
 */
function readSecret(request: NextRequest): string | null {
  const header = request.headers.get("x-webhook-secret")?.trim();
  if (header) return header;
  return request.nextUrl.searchParams.get("secret")?.trim() || null;
}

type Admin = ReturnType<typeof createAdminClient>;

async function auth(request: NextRequest): Promise<{ admin: Admin; tenantId: string } | NextResponse> {
  const secret = readSecret(request);
  if (!secret) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let admin: Admin;
  try {
    admin = createAdminClient();
  } catch {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
  const cfg = await findWebhookConfigBySecret(admin, secret);
  if (!cfg || !secretsMatch(secret, cfg.secret_key)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return { admin, tenantId: cfg.tenant_id };
}

/** The Workflow user with this email who is a member of the tenant, or null. */
async function findMember(admin: Admin, tenantId: string, email: string): Promise<{ id: string; name: string } | null> {
  const want = email.trim().toLowerCase();
  if (!want) return null;
  let userId: string | null = null;
  for (let page = 1; page <= 10 && !userId; page++) {
    const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    const users = data?.users ?? [];
    const hit = users.find((u) => (u.email ?? "").toLowerCase() === want);
    if (hit) userId = hit.id;
    if (users.length < 200) break;
  }
  if (!userId) return null;
  const { data: m } = await admin
    .from("memberships")
    .select("user_id")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!m) return null;
  const { data: p } = await admin.from("profiles").select("full_name").eq("id", userId).maybeSingle();
  return { id: userId, name: ((p as { full_name?: string | null } | null)?.full_name ?? "").trim() || email };
}

export async function GET(request: NextRequest) {
  const a = await auth(request);
  if (a instanceof NextResponse) return a;
  const { admin, tenantId } = a;
  const email = request.nextUrl.searchParams.get("email") ?? "";
  const limit = Math.min(60, Math.max(1, Number(request.nextUrl.searchParams.get("limit")) || 30));
  const user = await findMember(admin, tenantId, email);
  if (!user) return NextResponse.json({ user: null, unread: 0, notifications: [] });

  const { data, error } = await admin
    .from("user_notifications")
    .select("id, type, title, body, order_id, actor_name, read_at, created_at")
    .eq("tenant_id", tenantId)
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const rows = (data ?? []) as {
    id: string; type: string; title: string; body: string | null; order_id: string | null;
    actor_name: string | null; read_at: string | null; created_at: string;
  }[];

  const orderIds = [...new Set(rows.map((r) => r.order_id).filter(Boolean))] as string[];
  const info = new Map<string, { order_number: string | null; customer_name: string | null }>();
  if (orderIds.length) {
    const { data: orders } = await admin
      .from("orders")
      .select("id, title, customer:customers(name)")
      .eq("tenant_id", tenantId)
      .in("id", orderIds);
    for (const o of (orders ?? []) as { id: string; title: string | null; customer: { name?: string | null } | null }[]) {
      info.set(o.id, {
        order_number: o.title ? formatShortOrderNumber(o.title) || o.title : null,
        customer_name: o.customer?.name?.trim() || null,
      });
    }
  }
  const notifications = rows.map((r) => ({ ...r, ...(r.order_id ? info.get(r.order_id) : {}) }));
  return NextResponse.json({
    user,
    unread: notifications.filter((n) => !n.read_at).length,
    notifications,
  });
}

export async function POST(request: NextRequest) {
  const a = await auth(request);
  if (a instanceof NextResponse) return a;
  const { admin, tenantId } = a;
  const body = (await request.json().catch(() => ({}))) as { email?: string; ids?: string[] | "all" };
  const user = await findMember(admin, tenantId, body.email ?? "");
  if (!user) return NextResponse.json({ ok: false, error: "No Workflow user with that email" }, { status: 404 });
  let q = admin
    .from("user_notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("tenant_id", tenantId)
    .eq("user_id", user.id)
    .is("read_at", null);
  if (Array.isArray(body.ids)) {
    const ids = body.ids.filter((x) => typeof x === "string").slice(0, 200);
    if (!ids.length) return NextResponse.json({ ok: true });
    q = q.in("id", ids);
  } else if (body.ids !== "all") {
    return NextResponse.json({ ok: false, error: "ids must be an array or \"all\"" }, { status: 400 });
  }
  const { error } = await q;
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
