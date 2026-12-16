import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { replyAlertSendsLive, runCustomerReplyFollowUps } from "@/lib/customer-reply-alert.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  if (req.headers.get("authorization") === `Bearer ${secret}`) return true;
  return req.nextUrl.searchParams.get("secret") === secret;
}

/**
 * Cron, every 15 minutes: closes customer-reply alerts that JustCall shows were
 * answered by phone, and tells Hayk about a "call me" left 2 open hours.
 * ?dry=1 only reports. Texts/emails to staff need CUSTOMER_REPLY_ALERTS_LIVE=true.
 */
export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const dry = req.nextUrl.searchParams.get("dry") === "1";
    const results = await runCustomerReplyFollowUps(createAdminClient(), { dry });
    return NextResponse.json({ ok: true, dry, sendsLive: replyAlertSendsLive(), results });
  } catch (err) {
    console.error("[cron/customer-reply-follow-up]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
