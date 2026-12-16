import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { appOrigin } from "@/lib/app-url";
import { logActivity } from "@/lib/automation";
import { fetchCrmCallCheck } from "@/lib/crm-last-call";
import {
  CALL_ME_ESCALATE_HOURS,
  openReplyAlert,
  REPLY_ESCALATED_ACTION,
  REPLY_HANDLED_ACTION,
  replyOwnerId,
  replyStaffMessage,
  shopHoursBetween,
  staffTextAllowed,
  type AlertMember,
  type CustomerReplyKind,
  type ReplyLogRow,
} from "@/lib/customer-reply-alert";
import { sendTransactionalEmail } from "@/lib/email";
import { messageToEmailHtml } from "@/lib/notification-messages";
import { formatShortOrderNumber } from "@/lib/order-number-tokens";
import { sendSms } from "@/lib/sms";

type Client = SupabaseClient;
type Member = AlertMember & { phone: string | null };

const ALERT_ACTIONS = ["customer_replied", "texted", REPLY_HANDLED_ACTION, REPLY_ESCALATED_ACTION];

/** Off until Hayk says go: without it only the card and the in-app pop-up work. */
export function replyAlertSendsLive(): boolean {
  return process.env.CUSTOMER_REPLY_ALERTS_LIVE?.trim() === "true";
}

async function loadMembers(admin: Client, tenantId: string): Promise<Member[]> {
  const { data: ms } = await admin
    .from("memberships")
    .select("user_id, role")
    .eq("tenant_id", tenantId);
  const rows = (ms ?? []) as { user_id: string; role: string }[];
  if (!rows.length) return [];
  const { data: ps } = await admin
    .from("profiles")
    .select("id, full_name, phone")
    .in("id", rows.map((m) => m.user_id));
  const role = new Map(rows.map((m) => [m.user_id, m.role]));
  return ((ps ?? []) as { id: string; full_name: string | null; phone: string | null }[]).map(
    (p) => ({ ...p, role: role.get(p.id) ?? "" })
  );
}

/** Person who gets ownerless replies and overdue "call me" texts. */
function bossOf(members: Member[]): Member | null {
  const name = (process.env.CUSTOMER_REPLY_BACKUP_NAME?.trim() || "Hayk").toLowerCase();
  return (
    members.find((m) => m.role === "admin" && (m.full_name ?? "").trim().toLowerCase() === name) ??
    null
  );
}

const last10 = (p: string | null | undefined) => (p ?? "").replace(/\D/g, "").slice(-10);

/** A teammate texting our number is not a customer reply. */
export async function isStaffPhone(admin: Client, tenantId: string, phone: string): Promise<boolean> {
  const d = last10(phone);
  return d.length === 10 && (await loadMembers(admin, tenantId)).some((m) => last10(m.phone) === d);
}

async function tell(
  admin: Client,
  to: Member,
  input: {
    tenantId: string;
    orderId: string;
    kind: CustomerReplyKind;
    job: string;
    customer: string;
    phone: string | null;
    text: string;
    overdue?: { owner: string | null; callCheck: "none" | "unknown" };
  }
): Promise<void> {
  const msg = replyStaffMessage({
    ...input,
    url: `${appOrigin()}/board?order=${encodeURIComponent(input.orderId)}`,
  });
  const body = [
    `"${input.text.slice(0, 500)}"`,
    input.phone,
    input.overdue ? `Owner: ${input.overdue.owner || "nobody"}. ${
      input.overdue.callCheck === "none"
        ? "JustCall shows no call with them since."
        : "JustCall could not be checked."
    }` : null,
  ].filter(Boolean).join("\n");
  const { error } = await admin.from("user_notifications").insert({
    tenant_id: input.tenantId,
    user_id: to.id,
    type: "customer_reply",
    title: msg.subject,
    body,
    order_id: input.orderId,
    actor_id: null,
    actor_name: input.customer || "Customer",
  });
  if (error) console.error("[customer-reply-alert] pop-up failed:", error.message);

  if (!replyAlertSendsLive()) return;
  const { data: u } = await admin.auth.admin.getUserById(to.id);
  const jobs: Promise<unknown>[] = [];
  if (u?.user?.email) {
    jobs.push(
      sendTransactionalEmail({
        to: u.user.email,
        subject: msg.subject,
        html: messageToEmailHtml(msg.body),
        text: msg.body,
        brand: "BAZAAR",
      })
    );
  }
  if (to.phone && staffTextAllowed(Date.now())) {
    jobs.push(sendSms({ to: to.phone, body: msg.body }));
  }
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === "rejected") console.error("[customer-reply-alert] send failed:", r.reason);
  }
}

async function loadOrder(admin: Client, tenantId: string, orderId: string) {
  const { data } = await admin
    .from("orders")
    .select("id, title, created_by, specs, removed_at, customer:customers(name)")
    .eq("tenant_id", tenantId)
    .eq("id", orderId)
    .maybeSingle();
  if (!data) return null;
  const o = data as unknown as {
    title: string | null;
    created_by: string | null;
    specs: Record<string, unknown> | null;
    removed_at: string | null;
    customer: { name: string | null } | null;
  };
  const title = o.title ?? "order";
  return { ...o, job: formatShortOrderNumber(title) || title, customer: o.customer?.name?.trim() ?? "" };
}

/** Right after a customer text: pop-up, text and email to the order owner. */
export async function alertOwnerOfCustomerReply(
  admin: Client,
  input: { tenantId: string; orderId: string; phone: string; text: string; kind: CustomerReplyKind }
): Promise<void> {
  const [order, members] = await Promise.all([
    loadOrder(admin, input.tenantId, input.orderId),
    loadMembers(admin, input.tenantId),
  ]);
  if (!order) return;
  const ownerId = replyOwnerId(order, members);
  const to = members.find((m) => m.id === ownerId) ?? bossOf(members);
  if (!to) {
    console.error("[customer-reply-alert] nobody to tell for order", input.orderId);
    return;
  }
  await tell(admin, to, { ...input, job: order.job, customer: order.customer });
}

/** Closes the alert: card goes back to normal and waiting pop-ups stop. */
export async function markCustomerReplyHandled(
  admin: Client,
  input: {
    tenantId: string;
    orderId: string;
    actor: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await logActivity(admin, {
    tenantId: input.tenantId,
    orderId: input.orderId,
    actor: input.actor,
    action: REPLY_HANDLED_ACTION,
    metadata: input.metadata ?? {},
  });
  await admin
    .from("user_notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("tenant_id", input.tenantId)
    .eq("order_id", input.orderId)
    .eq("type", "customer_reply")
    .is("read_at", null);
}

export type ReplyFollowUpResult = {
  orderId: string;
  result: "spoke_by_phone" | "escalated" | "waiting" | "would_close" | "would_escalate";
  openHours: number;
};

/**
 * Every 15 minutes: close alerts JustCall shows were answered by phone, and
 * tell Hayk about a "call me" nobody answered for 2 open hours (once).
 */
export async function runCustomerReplyFollowUps(
  admin: Client,
  opts: { dry: boolean; now?: number }
): Promise<ReplyFollowUpResult[]> {
  const now = opts.now ?? Date.now();
  const since = new Date(now - 5 * 86_400_000).toISOString();
  const { data: replies, error } = await admin
    .from("activity_log")
    .select("tenant_id, order_id")
    .eq("action", "customer_replied")
    .not("metadata->alert", "is", null)
    .gte("created_at", since)
    .limit(500);
  if (error) throw new Error(error.message);
  const tenantByOrder = new Map(
    ((replies ?? []) as { tenant_id: string; order_id: string | null }[])
      .filter((r) => r.order_id)
      .map((r) => [r.order_id as string, r.tenant_id])
  );
  const out: ReplyFollowUpResult[] = [];
  for (const [orderId, tenantId] of tenantByOrder) {
    const { data: rows } = await admin
      .from("activity_log")
      .select("action, created_at, metadata")
      .eq("order_id", orderId)
      .in("action", ALERT_ACTIONS)
      .gte("created_at", since);
    const alert = openReplyAlert((rows ?? []) as ReplyLogRow[]);
    if (!alert) continue;
    const openHours = Math.round(shopHoursBetween(new Date(alert.at).getTime(), now) * 100) / 100;
    const call = alert.phone
      ? await fetchCrmCallCheck(alert.phone, alert.at)
      : ({ status: "unknown" } as const);
    if (call.status === "spoke") {
      if (!opts.dry) {
        await markCustomerReplyHandled(admin, {
          tenantId,
          orderId,
          actor: null,
          metadata: { via: "justcall", agent: call.agent, call_at: call.at, seconds: call.seconds },
        });
      }
      out.push({ orderId, result: opts.dry ? "would_close" : "spoke_by_phone", openHours });
      continue;
    }
    if (alert.kind !== "call" || alert.escalated || openHours < CALL_ME_ESCALATE_HOURS) {
      out.push({ orderId, result: "waiting", openHours });
      continue;
    }
    if (opts.dry) {
      out.push({ orderId, result: "would_escalate", openHours });
      continue;
    }
    const [order, members] = await Promise.all([
      loadOrder(admin, tenantId, orderId),
      loadMembers(admin, tenantId),
    ]);
    const boss = bossOf(members);
    if (!order || order.removed_at || !boss) continue;
    const owner = members.find((m) => m.id === replyOwnerId(order, members)) ?? null;
    // Logged first so a crash can never repeat the message every 15 minutes.
    await logActivity(admin, {
      tenantId,
      orderId,
      actor: null,
      action: REPLY_ESCALATED_ACTION,
      metadata: { to: boss.full_name, call_check: call.status },
    });
    await tell(admin, boss, {
      tenantId,
      orderId,
      kind: "call",
      job: order.job,
      customer: order.customer,
      phone: alert.phone,
      text: alert.text,
      overdue: { owner: owner?.full_name ?? null, callCheck: call.status },
    });
    out.push({ orderId, result: "escalated", openHours });
  }
  return out;
}
