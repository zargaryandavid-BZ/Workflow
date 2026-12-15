import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { durationSeconds } from "@/lib/time-tracking";
import { AUTO_STOP_NOTE, autoStopEndedAt } from "@/lib/timer-auto-stop";

type OpenRow = {
  id: string;
  tenant_id: string;
  user_id: string;
  order_id: string | null;
  activity_type: string | null;
  started_at: string;
  paused_at: string | null;
  paused_seconds: number | null;
  notes: string | null;
};

export type TimerAutoStopResult = { checked: number; stopped: number; errors: number };

/**
 * Bank every open timer (all tenants) that is past its deadline + grace.
 * Ends it at the deadline, marks the note and logs "timer_stopped" with auto: true.
 */
export async function runTimerAutoStop(
  admin: SupabaseClient,
  nowMs: number = Date.now()
): Promise<TimerAutoStopResult> {
  const { data, error } = await admin
    .from("time_entries")
    .select(
      "id, tenant_id, user_id, order_id, activity_type, started_at, paused_at, paused_seconds, notes"
    )
    .is("ended_at", null)
    .limit(1000);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as OpenRow[];
  const { logActivity } = await import("@/lib/automation");
  let stopped = 0;
  let errors = 0;

  for (const row of rows) {
    const endedAt = autoStopEndedAt(row, nowMs);
    if (!endedAt) continue;

    const note = row.notes?.trim() ? row.notes : AUTO_STOP_NOTE;
    let update = admin
      .from("time_entries")
      .update({ ended_at: endedAt, paused_at: null, pause_reason: null, notes: note })
      .eq("id", row.id)
      .is("ended_at", null);
    // Skip if the person paused / resumed since we read it.
    update = row.paused_at ? update.eq("paused_at", row.paused_at) : update.is("paused_at", null);
    const { data: updated, error: updateError } = await update.select("id");
    if (updateError) {
      console.error("[timer-auto-stop] stop failed:", row.id, updateError.message);
      errors += 1;
      continue;
    }
    if (!updated?.length) continue;
    stopped += 1;

    if (row.order_id) {
      const seconds = durationSeconds(row.started_at, endedAt, nowMs, {
        pausedSeconds: Number(row.paused_seconds) || 0,
      });
      await logActivity(admin, {
        tenantId: row.tenant_id,
        orderId: row.order_id,
        actor: row.user_id,
        action: "timer_stopped",
        metadata: { seconds, auto: true },
      }).catch(() => {});
    }
  }

  return { checked: rows.length, stopped, errors };
}
