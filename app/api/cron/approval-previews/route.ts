import { NextRequest, NextResponse } from "next/server";
import { generateApprovalLayerPreviewsForWaitingOrders } from "@/lib/approval-layer-previews";
import { deliverQueuedApprovalsWhenReady } from "@/lib/notifications";
import { cacheInvalidate, cacheTryLock } from "@/lib/cache";

// One run at a time (Hayk 2026-11-30: runs every 2 min but a heavy proof build
// takes up to 5 min, so 2–3 runs piled up and slowed the whole app).
const CRON_LOCK_KEY = "wf:cron:approval-previews:lock";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  if (header === `Bearer ${secret}`) return true;
  const q = req.nextUrl.searchParams.get("secret");
  return q === secret;
}

/**
 * Cron entrypoint: pre-build the lightweight approval layer previews for every
 * order sitting in Waiting Approval (or with a pending/sent approval request)
 * that doesn't already have them. This is what makes the customer proof load
 * instantly — the heavy rasterization of the Final PDF happens here in the
 * background instead of inside the move click or, worse, when the customer
 * opens the link.
 *
 * Idempotent: `generateApprovalLayerPreviewsForWaitingOrders` skips orders whose
 * previews are already built and unchanged, and only rebuilds when the Final PDF
 * on Drive changes (e.g. a new version after a rejection). So once a proof is
 * built it stays built — no repeated work, no background noise.
 *
 * Auth: Authorization: Bearer $CRON_SECRET (or ?secret=). Schedule in vercel.json.
 */
export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await cacheTryLock(CRON_LOCK_KEY, 290))) {
    return NextResponse.json({ ok: true, skipped: "previous run still going" });
  }

  try {
    // Deliver any held approval links whose proof is ALREADY built FIRST, before
    // the (potentially minutes-long, ~1GB) rebuild below. Otherwise a single
    // heavy build can eat the whole cron time budget and the send step never
    // runs — which left proofs built but their link never auto-sent.
    let queuedSend = { delivered: 0, checked: 0 };
    try {
      queuedSend = await deliverQueuedApprovalsWhenReady();
    } catch (err) {
      console.error("[cron/approval-previews] pre-build queued send failed:", err);
    }

    const results = await generateApprovalLayerPreviewsForWaitingOrders(undefined, {
      fromCron: true,
      // Stop starting new builds near the end of the 300 s budget.
      deadlineMs: Date.now() + 200_000,
    });
    const built = results.filter((r) => !r.error && r.skus > 0).length;
    const failed = results.filter((r) => r.error);

    // Beta: send any approval links whose proof just finished building this run
    // (no-op unless a tenant is opted into PROOF_GATE_SEND_TENANTS).
    try {
      const after = await deliverQueuedApprovalsWhenReady();
      queuedSend = {
        delivered: queuedSend.delivered + after.delivered,
        checked: queuedSend.checked + after.checked,
      };
    } catch (err) {
      console.error("[cron/approval-previews] post-build queued send failed:", err);
    }

    return NextResponse.json({
      ok: true,
      orders_checked: results.length,
      orders_built: built,
      queued_sent: queuedSend.delivered,
      queued_checked: queuedSend.checked,
      failed: failed.map((r) => ({ orderId: r.orderId, title: r.title, error: r.error })),
      ran_at: new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/approval-previews] failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    await cacheInvalidate(CRON_LOCK_KEY);
  }
}
