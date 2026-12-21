import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { remember } from "@/lib/cache";
import { pulseStagesByTitle, type PulseShareJob, type PulseStage } from "@/lib/pulse-stage";
import { callPulseRpc, pulseShareToken } from "@/lib/pulse-share";

/**
 * GET → { stages: { "<card title>": { label, tone } } }
 *
 * Where each job is in Pulse, read from Pulse's read-only Dashboard share board
 * (job number, status and machine steps only — no customer data). Hayk
 * 2026-11-30. Needs PULSE_SHARE_TOKEN (the token from Pulse → Dashboard →
 * Share link). Without it this returns no stages and no tags show.
 * Remembered 45 s so the whole team's boards share one Pulse call.
 */

export async function GET() {
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const token = pulseShareToken();
  if (!token) return NextResponse.json({ stages: {}, configured: false });

  try {
    const stages = await remember<Record<string, PulseStage>>(
      "wf:pulse-stages:v1",
      45,
      async () => {
        const jobs = (await callPulseRpc("dashboard_share_board", { p_token: token })) as
          | PulseShareJob[]
          | null;
        return pulseStagesByTitle(Array.isArray(jobs) ? jobs : []);
      }
    );
    return NextResponse.json({ stages, configured: true });
  } catch {
    return NextResponse.json({ stages: {}, configured: true });
  }
}
