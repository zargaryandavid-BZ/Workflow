import { NextResponse } from "next/server";
import { resolveFloorTenant } from "@/lib/kiosk-token";
import { scanProductionNotesResponse } from "@/lib/scan-production-notes.server";

export const runtime = "nodejs";

/** No-login floor Scan: production + Pulse operator notes. */
export async function GET(request: Request) {
  const floor = await resolveFloorTenant();
  if (!floor) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return scanProductionNotesResponse(
    floor.supabase,
    floor.tenantId,
    new URL(request.url).searchParams.get("order_id")
  );
}
