import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runTimerAutoStop } from "@/lib/timer-auto-stop.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  if (header === `Bearer ${secret}`) return true;
  return req.nextUrl.searchParams.get("secret") === secret;
}

/**
 * Cron: stop forgotten designer / Prepress timers. A timer is ended at closing
 * time of the day it started (designer 5:30pm Mon–Sat, Prepress 4pm Mon–Fri,
 * shop time) or 3 h after an after-hours start, once 30 min past that.
 * Rules: lib/timer-auto-stop.ts. Auth: Bearer $CRON_SECRET. Schedule in vercel.json.
 */
export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await runTimerAutoStop(createAdminClient());
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron/timer-auto-stop]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
