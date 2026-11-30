import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/types";
import { prepressMustReleaseFromPulse, PREPRESS_RELEASE_IN_PULSE_MESSAGE } from "@/lib/permissions";

/**
 * Hayk 2026-11-30: Prepress has to time his work. A Prepress login may move a card out of the Prepress column
 * (drag or fast-action button) only after a Prepress timer ran on that job — Start Prepress in Workflow, or Start in
 * Pulse (Pulse's own release moves the card through the export API and is not checked here).
 * Returns the refusal message, or null when the move is allowed.
 */
export async function prepressReleaseBlocked(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  args: { role: Role | null; tenantId: string; orderId: string; fromColumnName: string | null | undefined }
): Promise<string | null> {
  if (!args.role || !prepressMustReleaseFromPulse(args.role, { name: args.fromColumnName ?? null })) return null;
  const { data } = await supabase
    .from("time_entries")
    .select("id")
    .eq("tenant_id", args.tenantId)
    .eq("order_id", args.orderId)
    .eq("activity_type", "Prepress")
    .or("notes.is.null,notes.neq.Quick check")   // a quick check is not prepress work
    .limit(1);
  return (data ?? []).length ? null : PREPRESS_RELEASE_IN_PULSE_MESSAGE;
}
