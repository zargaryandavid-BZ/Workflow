import { NextResponse } from "next/server";
import { getTenantContext } from "@/lib/auth";
import { remember } from "@/lib/cache";
import { pulseStagesByTitle, type PulseShareJob, type PulseStage } from "@/lib/pulse-stage";

/**
 * GET → { stages: { "<card title>": { label, tone } } }
 *
 * Where each job is in Pulse, read from Pulse's read-only Dashboard share board
 * (job number, status and machine steps only — no customer data). Hayk
 * 2026-11-30. Needs PULSE_SHARE_TOKEN (the token from Pulse → Dashboard →
 * Share link). Without it this returns no stages and no tags show.
 * Remembered 45 s so the whole team's boards share one Pulse call.
 */

// Pulse's public project URL + anon key (same values Pulse ships in
// js/pulse-config.js). The share token is what grants read access.
const PULSE_URL =
  process.env.PULSE_SUPABASE_URL?.trim() || "https://gkyupebgulpgwugsbvny.supabase.co";
const PULSE_ANON_KEY =
  process.env.PULSE_SUPABASE_ANON_KEY?.trim() ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdreXVwZWJndWxwZ3d1Z3Nidm55Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkzNzQxNDMsImV4cCI6MjA5NDk1MDE0M30.Tr__QcnnbQs7sF4JyMn2FZ9LllgT_0-5zisS_cT7bAA";

export async function GET() {
  const ctx = await getTenantContext();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = process.env.PULSE_SHARE_TOKEN?.trim() ?? "";
  // Accept the whole share link or just its token (…dashboard-share.html?t=XYZ).
  const token = (/[?&]t=([^&#\s]+)/.exec(raw)?.[1] ?? raw).trim();
  if (!token) return NextResponse.json({ stages: {}, configured: false });

  try {
    const stages = await remember<Record<string, PulseStage>>(
      "wf:pulse-stages:v1",
      45,
      async () => {
        const res = await fetch(`${PULSE_URL}/rest/v1/rpc/dashboard_share_board`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: PULSE_ANON_KEY,
            Authorization: `Bearer ${PULSE_ANON_KEY}`,
          },
          body: JSON.stringify({ p_token: token }),
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return {};
        const jobs = (await res.json().catch(() => null)) as PulseShareJob[] | null;
        return pulseStagesByTitle(Array.isArray(jobs) ? jobs : []);
      }
    );
    return NextResponse.json({ stages, configured: true });
  } catch {
    return NextResponse.json({ stages: {}, configured: true });
  }
}
