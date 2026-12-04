import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chooseBalancedDesigner,
  designerOrderKey,
  isDesignerLoadColumnName,
} from "@/lib/designer-balance";

/** Window used to keep new-order counts even between pool designers. */
export const DESIGNER_BALANCE_WINDOW_DAYS = 7;

/**
 * Tenant config for automatic designer assignment, stored as columns on
 * `tenants` (same pattern as emergency_balance / warning_* settings). Editable
 * in Settings → Designers. Defaults are inert (disabled, empty pool, no stale
 * timer) so nothing changes until an admin turns it on.
 */
export type DesignerAssignmentSettings = {
  /** Auto-assign the least-busy pool designer to incoming orders with no designer. */
  enabled: boolean;
  /** Designer user ids that participate (e.g. Marianna, Har). */
  pool: string[];
  /** Business-hours a card may sit with one designer before it auto-transfers to
   *  the next-least-busy pool designer. 0 = stale transfer off. */
  staleHours: number;
  /** Working days counted for the stale timer (0=Sun … 6=Sat). */
  workingDays: number[];
};

export const DEFAULT_DESIGNER_ASSIGNMENT: DesignerAssignmentSettings = {
  enabled: false,
  pool: [],
  staleHours: 0,
  workingDays: [1, 2, 3, 4, 5],
};

/** Shape raw tenant columns into settings (tolerant of missing migration). */
export function normalizeDesignerAssignment(
  row: Record<string, unknown> | null | undefined
): DesignerAssignmentSettings {
  if (!row) return { ...DEFAULT_DESIGNER_ASSIGNMENT };
  const poolRaw = row.designer_pool;
  const pool = Array.isArray(poolRaw)
    ? [...new Set(poolRaw.filter((x): x is string => typeof x === "string" && x.trim() !== ""))]
    : [];
  const wdRaw = row.designer_working_days;
  const workingDays = Array.isArray(wdRaw)
    ? [
        ...new Set(
          wdRaw
            .map((n) => Math.round(Number(n)))
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
        ),
      ].sort((a, b) => a - b)
    : [];
  const staleRaw = Number(row.designer_stale_hours);
  const staleHours = Number.isFinite(staleRaw) ? Math.max(0, Math.round(staleRaw)) : 0;
  return {
    enabled: row.designer_autoassign_enabled === true,
    pool,
    staleHours,
    workingDays: workingDays.length ? workingDays : DEFAULT_DESIGNER_ASSIGNMENT.workingDays,
  };
}

export async function getDesignerAssignmentSettings(
  client: SupabaseClient,
  tenantId: string
): Promise<DesignerAssignmentSettings> {
  const { data } = await client
    .from("tenants")
    .select(
      "designer_autoassign_enabled, designer_pool, designer_stale_hours, designer_working_days"
    )
    .eq("id", tenantId)
    .maybeSingle();
  return normalizeDesignerAssignment(data as Record<string, unknown> | null);
}

/** IDs of the columns where an order is still the designer's open work. */
async function designerLoadColumnIds(
  client: SupabaseClient,
  tenantId: string
): Promise<string[]> {
  const { data: cols } = await client
    .from("board_columns")
    .select("id, name")
    .eq("tenant_id", tenantId);
  return ((cols ?? []) as { id: string; name: string | null }[])
    .filter((c) => isDesignerLoadColumnName(c.name))
    .map((c) => c.id);
}

/** Distinct open orders one designer still holds in the load columns. */
async function openOrderCount(
  client: SupabaseClient,
  tenantId: string,
  columnIds: string[],
  designerId: string
): Promise<number> {
  if (columnIds.length === 0) return 0;
  const { data } = await client
    .from("orders")
    .select("id, specs")
    .eq("tenant_id", tenantId)
    .eq("specs->>designer_id", designerId)
    .in("column_id", columnIds)
    .is("removed_at", null)
    .limit(5000);
  const keys = new Set<string>();
  for (const r of (data ?? []) as { id: string; specs: Record<string, unknown> | null }[]) {
    keys.add(designerOrderKey(r.specs, r.id));
  }
  return keys.size;
}

/** Distinct orders given to one designer in the recent balance window. */
async function recentOrderCount(
  client: SupabaseClient,
  tenantId: string,
  designerId: string,
  sinceIso: string
): Promise<number> {
  const { data } = await client
    .from("orders")
    .select("id, specs")
    .eq("tenant_id", tenantId)
    .eq("specs->>designer_id", designerId)
    .gte("created_at", sinceIso)
    .limit(5000);
  const keys = new Set<string>();
  for (const r of (data ?? []) as { id: string; specs: Record<string, unknown> | null }[]) {
    keys.add(designerOrderKey(r.specs, r.id));
  }
  return keys.size;
}

/**
 * The least-busy pool designer: fewest open orders still in their hands
 * (Start, Hold, Missing Info, Customer Replied, Waiting Approval — by order,
 * not card). Ties: fewer orders given in the last DESIGNER_BALANCE_WINDOW_DAYS
 * days, then pool order.
 * `excludeId` lets the stale-transfer skip the current designer. Returns null
 * when the pool is empty.
 */
export async function pickLeastBusyDesigner(
  client: SupabaseClient,
  tenantId: string,
  settings: DesignerAssignmentSettings,
  opts?: { excludeId?: string | null }
): Promise<string | null> {
  const pool = settings.pool.filter((id) => id && id !== opts?.excludeId);
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0] ?? null;

  const columnIds = await designerLoadColumnIds(client, tenantId);
  const sinceIso = new Date(
    Date.now() - DESIGNER_BALANCE_WINDOW_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const candidates = await Promise.all(
    pool.map(async (id) => ({
      id,
      openOrders: await openOrderCount(client, tenantId, columnIds, id),
      recentOrders: await recentOrderCount(client, tenantId, id, sinceIso),
    }))
  );
  return chooseBalancedDesigner(candidates);
}
