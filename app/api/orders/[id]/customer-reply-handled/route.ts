import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { markCustomerReplyHandled } from "@/lib/customer-reply-alert.server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/** POST: a teammate answered the customer, so the red alert comes off the card. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: orderId } = await params;
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // The caller's own client: they can only close alerts on orders they can see.
  const supabase = await createClient();
  const { data: order } = await supabase
    .from("orders")
    .select("id")
    .eq("id", orderId)
    .eq("tenant_id", ctx.tenant.id)
    .maybeSingle();
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  await markCustomerReplyHandled(createAdminClient(), {
    tenantId: ctx.tenant.id,
    orderId,
    actor: ctx.userId,
    metadata: { via: "card" },
  });
  return NextResponse.json({ ok: true });
}
