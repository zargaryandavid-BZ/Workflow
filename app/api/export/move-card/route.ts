import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  findWebhookConfigBySecret,
  touchWebhookLastUsed,
} from "@/lib/webhook-config";
import { secretsMatch } from "@/lib/webhook-order";
import { performOrderMove } from "@/lib/orders/move-order.server";
import { appendInternalNote } from "@/lib/orders/internal-note.server";
import { notifySentBackFromPrepress } from "@/lib/user-notifications";
import { isHoldColumn } from "@/lib/hold-column";
import { logActivity } from "@/lib/automation";
import { appendNoteEntry, parseNoteHistory, serializeNoteHistory } from "@/lib/note-history";
import {
  decideIntegrationMove,
  findColumnByName,
  parseMoveCardBody,
} from "@/lib/orders/move-card-request";

export const dynamic = "force-dynamic";

function readSecret(request: NextRequest): string | null {
  const header = request.headers.get("x-webhook-secret")?.trim();
  return header || null;
}

/**
 * Card move for integrations — POST /api/export/move-card
 *
 * Used by Pulse: "Approve to Production" moves the card Prepress → In Production, and
 * "Bring back to Prepress" moves it In Production → Prepress. Same checks and side effects as dragging the card on the board
 * (required fields, lock, activity log, column automations, notifications, portal status).
 *
 * Auth: header `x-webhook-secret: wh_live_…` (same secret as the other /api/export routes).
 * Body: { "order_id": "<card uuid>", "to_column": "In Production" | "Prepress" | "Hold" | "Production Completed",
 *          "note": { "text": "…", "author": "Pulse user", "date": "<ISO>" }   // optional, Hold only }
 *
 * Only Prepress ⇄ In Production, Prepress → Hold, and In Production / Outsource → Production Completed
 * (Pulse "Packed") are accepted — plus Pulse "Reprint": with
 * "reprint": { "text": "<what was the problem>", "author": "…" } a card in any column goes back to Prepress, gets the
 * Reprint tag and a "Reprint: …" Production note (same result as the board's Reprint Fast button). A Hold note is added to the card's
 * Internal notes (author + time) like the board's Hold-reason popup. Responses:
 *   200 { ok: true, moved: true }                      — moved
 *   200 { ok: true, moved: false, already: true }      — card already in the target column
 *   422 { ok: false, error, missing_fields: [...] }    — card is missing required fields
 *   409 / 403 / 404 / 423                               — wrong source column / wrong target / unknown card / locked
 */
export async function POST(request: NextRequest) {
  const secret = readSecret(request);
  if (!secret) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let adminClient: ReturnType<typeof createAdminClient>;
  try {
    adminClient = createAdminClient();
  } catch {
    return NextResponse.json({ ok: false, error: "Server error" }, { status: 500 });
  }

  const webhookConfig = await findWebhookConfigBySecret(adminClient, secret);
  if (!webhookConfig || !secretsMatch(secret, webhookConfig.secret_key)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseMoveCardBody(await request.json().catch(() => null));
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  }
  const { orderId, toColumn } = parsed.value;
  const tenantId = webhookConfig.tenant_id;

  const [{ data: tenant }, { data: columns, error: columnsError }, { data: order }] =
    await Promise.all([
      adminClient.from("tenants").select("id, name").eq("id", tenantId).maybeSingle(),
      adminClient
        .from("board_columns")
        .select("id, name")
        .eq("tenant_id", tenantId),
      adminClient
        .from("orders")
        .select("id, column_id, removed_at, specs")
        .eq("id", orderId)
        .eq("tenant_id", tenantId)
        .maybeSingle(),
    ]);
  if (columnsError) {
    return NextResponse.json(
      { ok: false, error: "Failed to load columns", detail: columnsError.message },
      { status: 500 }
    );
  }
  if (!order || order.removed_at) {
    return NextResponse.json({ ok: false, error: "Order not found" }, { status: 404 });
  }

  const columnList = (columns ?? []) as { id: string; name: string }[];
  const target = findColumnByName(columnList, toColumn);
  if (!target) {
    return NextResponse.json({ ok: false, error: `Column "${toColumn}" not found` }, { status: 404 });
  }
  const current = columnList.find((c) => c.id === order.column_id);

  const reprint = parsed.value.reprint;
  const decision = decideIntegrationMove(current?.name ?? "", target.name, { reprint: !!reprint });
  if (!decision.allowed) {
    return NextResponse.json({ ok: false, error: decision.error }, { status: decision.status });
  }
  void touchWebhookLastUsed(adminClient, webhookConfig.id);

  // Pulse "Reprint": tag the card Reprint and add the problem to Production notes before it moves back to Prepress
  // (the same tag + note thread as the board's Reprint Fast button).
  if (reprint) {
    const specs =
      order.specs && typeof order.specs === "object" && !Array.isArray(order.specs)
        ? (order.specs as Record<string, unknown>)
        : {};
    const productionNotes = serializeNoteHistory(
      appendNoteEntry(
        parseNoteHistory(typeof specs.production_notes === "string" ? specs.production_notes : null),
        `Reprint: ${reprint.text}`,
        reprint.author,
        reprint.date
      )
    );
    const { error: reprintError } = await adminClient
      .from("orders")
      .update({ specs: { ...specs, reprint: true, production_notes: productionNotes } })
      .eq("id", orderId)
      .eq("tenant_id", tenantId);
    if (reprintError) {
      return NextResponse.json({ ok: false, error: reprintError.message }, { status: 500 });
    }
    await logActivity(adminClient, {
      tenantId,
      orderId,
      actor: null,
      action: "reprint_requested",
      metadata: { reason: reprint.text, by: reprint.author, source: "Pulse", from_column: current?.name ?? null },
    });
  }

  if (decision.already) {
    return NextResponse.json({ ok: true, moved: false, already: true });
  }

  const result = await performOrderMove(adminClient, {
    tenantId,
    tenantName: tenant?.name ?? "",
    actorUserId: null,
    actorRole: null,
    orderId,
    toColumnId: target.id,
    // The route already restricted the moves (Prepress ⇄ In Production, Hold, Production Completed, Reprint → Prepress), so the board's drop-role check is skipped.
    skipDropPermission: true,
    // Parking a card on Hold must not be blocked by missing fields.
    skipRequiredFields: isHoldColumn(target),
  });

  if (result.status >= 200 && result.status < 300) {
    let noteSaved: boolean | undefined;
    if (parsed.value.note && isHoldColumn(target)) {
      const note = await appendInternalNote(adminClient, {
        tenantId,
        orderId,
        actorUserId: null,
        author: parsed.value.note.author,
        text: `Sent back from Prepress: ${parsed.value.note.text}`,
        date: parsed.value.note.date,
        // Internal notes only: no activity-log copy of the reason (the board export reads hold reasons from there).
      });
      noteSaved = note.ok;
      if (!note.ok) console.error("[move-card] hold note failed:", note.error);
      // Pop the reason up for the account manager + designer (must-acknowledge, like an @mention).
      try {
        await notifySentBackFromPrepress({
          client: adminClient,
          tenantId,
          orderId,
          author: parsed.value.note.author,
          reason: parsed.value.note.text,
        });
      } catch (err) {
        console.error("[move-card] sent-back notify failed:", err instanceof Error ? err.message : err);
      }
    }
    return NextResponse.json({ ok: true, moved: true, ...(noteSaved === undefined ? {} : { note_saved: noteSaved }) });
  }
  return NextResponse.json({ ok: false, ...result.body }, { status: result.status });
}
