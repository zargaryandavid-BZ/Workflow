import { getTenantContext } from "@/lib/auth";
import { requireFulfillmentApi } from "@/lib/fulfillment-access";
import { scanProductionNotesResponse } from "@/lib/scan-production-notes.server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/** GET /api/fulfillment/scan/production-notes?order_id= — production + Pulse operator notes. */
export async function GET(request: Request) {
  const auth = requireFulfillmentApi(await getTenantContext());
  if ("error" in auth) return auth.error;
  return scanProductionNotesResponse(
    await createClient(),
    auth.ctx.tenant.id,
    new URL(request.url).searchParams.get("order_id")
  );
}
