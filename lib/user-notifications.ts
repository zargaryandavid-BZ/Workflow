import { appendedNoteEntries } from "@/lib/note-history";
import { mentionedUserIds } from "@/lib/note-mentions";
import {
  holdNotificationRecipientIds,
  isHoldWatchTeammateName,
} from "@/lib/hold-column";
import { formatShortOrderNumber } from "@/lib/order-number-tokens";
import type { Role } from "@/lib/types";

export type UserNotificationType =
  | "designer_note"
  | "order_hold"
  | "note_mention"
  | "designer_assigned"
  | "approval_response";

export type UserNotification = {
  id: string;
  tenant_id: string;
  user_id: string;
  type: UserNotificationType | string;
  title: string;
  body: string | null;
  order_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  read_at: string | null;
  created_at: string;
  /** Recipient display name — filled for admin team inbox. */
  recipient_name?: string | null;
  /** Job info for the notification center (filled by GET). */
  order_title?: string | null;
  customer_name?: string | null;
  thumb_url?: string | null;
};

type NotifyClient = {
  // Supabase query builder — insert plus memberships/profiles lookups.
  from: (table: string) => {
    insert: (
      row: Record<string, unknown> | Record<string, unknown>[]
    ) => PromiseLike<{ error: { message: string } | null }>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    select: (cols: string) => any;
  };
};

const SALES_ROLES: Role[] = ["account_manager", "admin"];

export function isSalesRepRole(role: Role): boolean {
  return SALES_ROLES.includes(role);
}

function trimSnippet(text: string, max = 120): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1).trimEnd()}…`;
}

/**
 * When a sales rep (Account Manager / Admin) appends a Designer note, notify
 * the assigned designer. No-op if there is no assignee or they wrote it themselves.
 */
export async function notifyDesignerOfSalesNote(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  actorId: string;
  actorName: string;
  actorRole: Role;
  previousSpecs: Record<string, unknown>;
  nextSpecs: Record<string, unknown>;
}): Promise<void> {
  if (!isSalesRepRole(params.actorRole)) return;

  const designerId =
    typeof params.nextSpecs.designer_id === "string"
      ? params.nextSpecs.designer_id.trim()
      : typeof params.previousSpecs.designer_id === "string"
        ? params.previousSpecs.designer_id.trim()
        : "";
  if (!designerId || designerId === params.actorId) return;

  const added = appendedNoteEntries(
    typeof params.previousSpecs.designer_notes === "string"
      ? params.previousSpecs.designer_notes
      : null,
    typeof params.nextSpecs.designer_notes === "string"
      ? params.nextSpecs.designer_notes
      : null
  );
  if (added.length === 0) return;

  const latest = added[added.length - 1]!;
  const snippet = trimSnippet(latest.text);
  const title = snippet || `Designer note on ${params.orderTitle}`;
  const body = `${params.actorName} added a designer note on ${params.orderTitle}`;

  const { error } = await params.client.from("user_notifications").insert({
    tenant_id: params.tenantId,
    user_id: designerId,
    type: "designer_note",
    title,
    body,
    order_id: params.orderId,
    actor_id: params.actorId,
    actor_name: params.actorName,
  });
  if (error) {
    console.error("[user-notifications] designer note insert failed:", error.message);
  }
}

/**
 * When staff append notes that @mention teammates, write inbox rows
 * (`note_mention`) for each unique recipient except the author.
 */
export async function notifyMentionedInNotes(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  actorId: string;
  actorName: string;
  previousInternalNote: string | null | undefined;
  nextInternalNote: string | null | undefined;
  previousSpecs: Record<string, unknown>;
  nextSpecs: Record<string, unknown>;
}): Promise<void> {
  const chunks: string[] = [];
  for (const entry of appendedNoteEntries(
    params.previousInternalNote ?? null,
    params.nextInternalNote ?? null
  )) {
    chunks.push(entry.text);
  }
  for (const entry of appendedNoteEntries(
    typeof params.previousSpecs.production_notes === "string"
      ? params.previousSpecs.production_notes
      : null,
    typeof params.nextSpecs.production_notes === "string"
      ? params.nextSpecs.production_notes
      : null
  )) {
    chunks.push(entry.text);
  }
  for (const entry of appendedNoteEntries(
    typeof params.previousSpecs.designer_notes === "string"
      ? params.previousSpecs.designer_notes
      : null,
    typeof params.nextSpecs.designer_notes === "string"
      ? params.nextSpecs.designer_notes
      : null
  )) {
    chunks.push(entry.text);
  }
  if (chunks.length === 0) return;

  const { data: memberships } = await params.client
    .from("memberships")
    .select("user_id")
    .eq("tenant_id", params.tenantId);

  const memberIds = ((memberships ?? []) as { user_id: string }[])
    .map((m) => m.user_id)
    .filter(Boolean);
  if (memberIds.length === 0) return;

  const { data: profiles } = await params.client
    .from("profiles")
    .select("id, full_name")
    .in("id", memberIds);

  const members = ((profiles ?? []) as { id: string; full_name: string | null }[])
    .map((p) => ({
      id: p.id,
      fullName: (p.full_name ?? "").trim(),
    }))
    .filter((p) => p.fullName.length > 0);
  if (members.length === 0) return;

  const snippetByUser = new Map<string, string>();
  for (const text of chunks) {
    for (const userId of mentionedUserIds(text, members)) {
      if (userId === params.actorId) continue;
      if (!snippetByUser.has(userId)) {
        snippetByUser.set(userId, trimSnippet(text, 400));
      }
    }
  }
  if (snippetByUser.size === 0) return;

  const title =
    formatShortOrderNumber(params.orderTitle) || params.orderTitle || "Job";
  const rows = [...snippetByUser.entries()].map(([user_id, body]) => ({
    tenant_id: params.tenantId,
    user_id,
    type: "note_mention",
    title,
    body,
    order_id: params.orderId,
    actor_id: params.actorId,
    actor_name: params.actorName,
  }));

  const { error } = await params.client.from("user_notifications").insert(rows);
  if (error) {
    console.error("[user-notifications] note mention insert failed:", error.message);
  }
}

/**
 * When a job enters Hold, ping the card owner and teammate Rafayel in the
 * in-app inbox.
 */
export async function notifyHoldWatchers(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  ownerId: string | null;
  columnName: string;
  actorId: string | null;
  reason?: string | null;
}): Promise<void> {
  const { data: memberships } = await params.client
    .from("memberships")
    .select("user_id")
    .eq("tenant_id", params.tenantId);

  const memberIds = ((memberships ?? []) as { user_id: string }[])
    .map((m) => m.user_id)
    .filter(Boolean);

  let watcherIds: string[] = [];
  if (memberIds.length > 0) {
    const { data: profiles } = await params.client
      .from("profiles")
      .select("id, full_name")
      .in("id", memberIds);
    watcherIds = ((profiles ?? []) as { id: string; full_name: string | null }[])
      .filter((p) => isHoldWatchTeammateName(p.full_name))
      .map((p) => p.id);
  }

  const recipientIds = holdNotificationRecipientIds(
    params.ownerId,
    watcherIds,
    params.actorId
  );
  if (recipientIds.length === 0) return;

  let actorName: string | null = null;
  if (params.actorId) {
    const { data: actor } = await params.client
      .from("profiles")
      .select("full_name")
      .eq("id", params.actorId)
      .maybeSingle();
    actorName =
      typeof actor?.full_name === "string" ? actor.full_name.trim() || null : null;
  }

  const short = formatShortOrderNumber(params.orderTitle) || params.orderTitle;
  const col = params.columnName.trim() || "Hold";
  const reason = params.reason?.trim() || "";
  const title = `${short} is on ${col}`;
  const who = actorName ? `${actorName} moved this job to ${col}` : `This job is on ${col}`;
  const body = reason ? `${who}. Reason: ${reason}` : who;

  const rows = recipientIds.map((user_id) => ({
    tenant_id: params.tenantId,
    user_id,
    type: "order_hold",
    title,
    body,
    order_id: params.orderId,
    actor_id: params.actorId,
    actor_name: actorName,
  }));

  const { error } = await params.client.from("user_notifications").insert(rows);
  if (error) {
    console.error("[user-notifications] hold watch insert failed:", error.message);
  }
}

/**
 * Notification center (Hayk 2026-11-29): tell a designer when a job is
 * assigned to them (by a teammate — not when they pick it up themselves).
 * Additive, best-effort: never blocks the save.
 */
export async function notifyDesignerAssigned(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  designerId: string;
  actorId: string | null;
  actorName: string | null;
}): Promise<void> {
  if (!params.designerId || params.designerId === params.actorId) return;
  const short = formatShortOrderNumber(params.orderTitle) || params.orderTitle;
  const { error } = await params.client.from("user_notifications").insert({
    tenant_id: params.tenantId,
    user_id: params.designerId,
    type: "designer_assigned",
    title: `${short} was assigned to you`,
    body: params.actorName ? `${params.actorName} assigned this job to you.` : null,
    order_id: params.orderId,
    actor_id: params.actorId,
    actor_name: params.actorName,
  });
  if (error) {
    console.error("[user-notifications] assigned insert failed:", error.message);
  }
}

/**
 * Customer approved / rejected the proof → tell the card's designer and owner.
 */
export async function notifyApprovalDecision(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  designerId: string | null;
  ownerId: string | null;
  decision: "approved" | "rejected";
  note?: string | null;
}): Promise<void> {
  const recipients = [
    ...new Set([params.designerId, params.ownerId].filter((x): x is string => Boolean(x))),
  ];
  if (recipients.length === 0) return;
  const short = formatShortOrderNumber(params.orderTitle) || params.orderTitle;
  const approved = params.decision === "approved";
  const title = approved
    ? `Customer approved the proof for ${short}`
    : `Customer asked for changes on ${short}`;
  const note = params.note?.trim() ? trimSnippet(params.note.trim(), 160) : null;
  const rows = recipients.map((user_id) => ({
    tenant_id: params.tenantId,
    user_id,
    type: "approval_response",
    title,
    body: note ? `"${note}"` : approved ? "Ready to move into production." : null,
    order_id: params.orderId,
    actor_id: null,
    actor_name: "Customer",
  }));
  const { error } = await params.client.from("user_notifications").insert(rows);
  if (error) {
    console.error("[user-notifications] approval insert failed:", error.message);
  }
}

/**
 * Pulse Prepress sent a job back (card → Hold with a reason). Pop it up for the
 * card's account manager (owner, else the webhook request owner by name) and the
 * assigned designer, the same must-acknowledge pop-up as an @mention, so the job
 * never sits silently on Hold (Hayk 2026-12-15). Additive, best-effort.
 */
export async function notifySentBackFromPrepress(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  author: string;
  reason: string;
}): Promise<number> {
  const { data: order } = await params.client
    .from("orders")
    .select("id, title, created_by, specs")
    .eq("id", params.orderId)
    .eq("tenant_id", params.tenantId)
    .maybeSingle();
  if (!order) return 0;
  const specs =
    order.specs && typeof order.specs === "object" && !Array.isArray(order.specs)
      ? (order.specs as Record<string, unknown>)
      : {};
  const ids = new Set<string>();
  const owner = typeof order.created_by === "string" ? order.created_by.trim() : "";
  if (owner) ids.add(owner);
  const designer = typeof specs.designer_id === "string" ? specs.designer_id.trim() : "";
  if (designer) ids.add(designer);
  const ownerName =
    typeof specs.request_owner_name === "string" ? specs.request_owner_name.trim().toLowerCase() : "";
  if (!owner && ownerName) {
    const { data: memberships } = await params.client
      .from("memberships")
      .select("user_id")
      .eq("tenant_id", params.tenantId);
    const memberIds = ((memberships ?? []) as { user_id: string }[]).map((m) => m.user_id).filter(Boolean);
    if (memberIds.length) {
      const { data: profiles } = await params.client
        .from("profiles")
        .select("id, full_name")
        .in("id", memberIds);
      for (const p of (profiles ?? []) as { id: string; full_name: string | null }[]) {
        if ((p.full_name ?? "").trim().toLowerCase() === ownerName) ids.add(p.id);
      }
    }
  }
  if (!ids.size) return 0;
  const title0 = String(order.title ?? "order");
  const short = formatShortOrderNumber(title0) || title0;
  const reason = trimSnippet(params.reason, 300);
  const rows = [...ids].map((user_id) => ({
    tenant_id: params.tenantId,
    user_id,
    type: "note_mention",
    title: `${short} sent back from Prepress`,
    body: reason ? `${params.author}: ${reason}` : `${params.author} sent this job back to Hold`,
    order_id: params.orderId,
    actor_id: null,
    actor_name: params.author || "Prepress",
  }));
  const { error } = await params.client.from("user_notifications").insert(rows);
  if (error) {
    console.error("[user-notifications] sent-back insert failed:", error.message);
    return 0;
  }
  return rows.length;
}

/**
 * A customer approval is still held after several minutes. Must-acknowledge
 * pop-up (same as an @mention) for whoever sent it, else the card's owner, so a
 * proof never sits unsent without anyone knowing (Hayk 2026-12-23).
 * Returns true when someone was told.
 */
export async function notifyApprovalNotSent(params: {
  client: NotifyClient;
  tenantId: string;
  orderId: string;
  orderTitle: string;
  senderId: string | null;
  ownerId: string | null;
  reason: string | null;
}): Promise<boolean> {
  const userId = params.senderId || params.ownerId;
  if (!userId) return false;
  const short = formatShortOrderNumber(params.orderTitle) || params.orderTitle;
  const why = params.reason?.trim()
    ? trimSnippet(params.reason, 200)
    : "The proof picture is still not ready. Check the Final PDF, then send it again from the Approval tab.";
  const { error } = await params.client.from("user_notifications").insert({
    tenant_id: params.tenantId,
    user_id: userId,
    type: "note_mention",
    title: `${short}: the customer has NOT received the proof yet`,
    body: why,
    order_id: params.orderId,
    actor_id: null,
    actor_name: "Approval sending",
  });
  if (error) {
    console.error("[user-notifications] approval not sent insert failed:", error.message);
    return false;
  }
  return true;
}
