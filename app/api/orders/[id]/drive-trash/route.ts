import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadOrderTrashedDriveFolder } from "@/lib/drive-trashed-folder.server";

export const dynamic = "force-dynamic";

/**
 * GET — is this order's Drive folder in the Trash? The card asks when an
 * approval is held for its proof, so staff see why instead of "waiting".
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getTenantContext();
  if (!ctx) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id: orderId } = await params;
  const admin = createAdminClient();
  const { data: order } = await admin
    .from("orders")
    .select("tenant_id, specs")
    .eq("id", orderId)
    .eq("tenant_id", ctx.tenant.id)
    .maybeSingle();
  if (!order) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const trashed = await loadOrderTrashedDriveFolder(admin, order);
  return NextResponse.json({ trashed });
}
