import "server-only";

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAutomaticNote, parseNoteHistoryWithIds } from "@/lib/note-history";
import { parseNoteFlags, visibleNoteEntries, type NoteThread } from "@/lib/note-visibility";
import { callPulseRpc, pulseShareToken } from "@/lib/pulse-share";
import {
  pulseOrderNotes,
  sortScanNotes,
  type ScanNote,
  type ScanProductionNotes,
} from "@/lib/scan-production-notes";

const asText = (v: unknown): string | null =>
  typeof v === "string" ? v : v == null ? null : JSON.stringify(v);

/**
 * Notes for the Scan page: the card's production notes (plus internal /
 * designer notes an admin marked "for production", never hidden ones) and the
 * job's Pulse story (operator comments, step notes, status reasons, steps).
 */
export async function loadScanProductionNotes(
  supabase: SupabaseClient,
  tenantId: string,
  orderId: string
): Promise<ScanProductionNotes | { error: string; status: number }> {
  const { data: order, error } = await supabase
    .from("orders")
    .select("id, title, specs, internal_note, note_flags")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) return { error: error.message, status: 500 };
  if (!order) return { error: "Order not found", status: 404 };

  const row = order as {
    title: string | null;
    specs: Record<string, unknown> | null;
    internal_note: string | null;
    note_flags: unknown;
  };
  const specs = row.specs ?? {};
  const flags = parseNoteFlags(row.note_flags);
  // The production floor view: production thread in full, other threads only
  // entries marked "for production"; hidden entries never.
  const viewer = { role: "prepress", columnName: "In Production" } as const;

  const notes: ScanNote[] = [];
  const threads: [NoteThread, string | null][] = [
    ["production", asText(specs.production_notes)],
    ["internal", row.internal_note],
    ["designer", asText(specs.designer_notes)],
  ];
  for (const [thread, raw] of threads) {
    const entries = visibleNoteEntries(parseNoteHistoryWithIds(raw), thread, flags, viewer);
    for (const e of entries) {
      if (!e.text?.trim() || isAutomaticNote(e)) continue;
      notes.push({
        kind: "production",
        author: e.author ?? "",
        text: e.text.trim(),
        at: e.date && !Number.isNaN(Date.parse(e.date)) ? new Date(e.date).toISOString() : "",
      });
    }
  }

  const token = pulseShareToken();
  const title = (row.title ?? "").trim();
  let pulse = pulseOrderNotes(null);
  if (token && title) {
    pulse = pulseOrderNotes(
      await callPulseRpc("dashboard_share_order_notes", { p_token: token, p_order_id: title })
    );
  }

  return {
    notes: sortScanNotes([...notes, ...pulse.notes]),
    steps: pulse.steps,
    pulseStatus: pulse.status,
    pulseConfigured: Boolean(token),
    pulseFound: pulse.found,
  };
}

export async function scanProductionNotesResponse(
  supabase: SupabaseClient,
  tenantId: string,
  orderId: string | null
): Promise<NextResponse> {
  const id = orderId?.trim() ?? "";
  if (!id) return NextResponse.json({ error: "order_id is required" }, { status: 400 });
  const result = await loadScanProductionNotes(supabase, tenantId, id);
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
